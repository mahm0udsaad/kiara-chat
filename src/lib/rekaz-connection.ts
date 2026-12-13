import "server-only";

import { fetchWithTimeout } from "@/lib/http-timeout";
import {
  antiForgeryToken,
  cookieHeader,
  describeRefusal,
  mergeSetCookies,
  needsPhoneSetup,
  readCodeOptions,
  readLoginAnswer,
  readRefusal,
  readVerifyAnswer,
  REKAZ_TWO_FACTOR_METHOD,
  type CookieJar,
  type RekazCodeMethod,
} from "@/lib/rekaz-sign-in-steps";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { KIARA_RESTAURANT_ID, type KiaraSession } from "@/lib/tenant";

/**
 * The salon's Rekaz session, linked by an admin from «الإعدادات ← ربط ركاز».
 *
 * Since 2026-12-06 Rekaz asks for a one-time code (SMS or email) at every
 * sign-in, so the server cannot log in on its own any more. Instead an admin
 * signs in once through Kiara: Kiara forwards the email and password to
 * Rekaz's own login, Rekaz sends the code to the admin, the admin types it
 * into Kiara, and Kiara keeps the session cookies Rekaz hands back (with
 * "remember me" on, so the session lasts as long as Rekaz allows). The
 * password is used for that one request and never stored.
 *
 * The booking pull reads with those cookies and saves the ones Rekaz rotates.
 * When Rekaz refuses the session the row goes to `expired` and every pull
 * stops at once — no retrying a dead session every two minutes — until an
 * admin links again.
 *
 * Endpoint contracts live in `src/lib/rekaz-sign-in-steps.ts`.
 */

const PLATFORM = "https://platform.rekaz.io";
const TABLE = "rekaz_connections";

/** Kept in step with `src/lib/rekaz.ts` and `src/lib/rekaz-auth.ts`. */
function rekazTenantId(): string {
  return process.env.REKAZ_TENANT_ID ?? "3a1f3638-e6dc-d864-4aa7-df60cdbb1146";
}

/** A link step that failed, in words the admin can act on. */
export class RekazLinkError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
    /** Rekaz wants the account's phone verified on its own site first. */
    readonly phoneSetup: boolean = false,
  ) {
    super(message);
    this.name = "RekazLinkError";
  }
}

interface ConnectionRow {
  status: "none" | "connected" | "expired";
  session_cookies: CookieJar | null;
  pending_cookies: CookieJar | null;
  pending_expires_at: string | null;
  pending_methods: RekazCodeMethod[] | null;
  pending_masked_phone: string | null;
  pending_masked_email: string | null;
  rekaz_email: string | null;
  connected_by: string | null;
  connected_at: string | null;
  last_ok_at: string | null;
  expired_at: string | null;
  last_error: string | null;
}

async function loadRow(): Promise<ConnectionRow | null> {
  const { data, error } = await getAdminSupabaseClient()
    .from(TABLE)
    .select("*")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (error) throw new Error(`REKAZ_CONNECTION_UNAVAILABLE: ${error.message}`);
  return (data as ConnectionRow | null) ?? null;
}

async function saveRow(patch: Partial<ConnectionRow>): Promise<void> {
  const { error } = await getAdminSupabaseClient()
    .from(TABLE)
    .upsert(
      {
        restaurant_id: KIARA_RESTAURANT_ID,
        ...patch,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "restaurant_id" },
    );
  if (error) throw new Error(`REKAZ_CONNECTION_SAVE_FAILED: ${error.message}`);
}

/** One request to Rekaz's web app with the jar's cookies; folds back what it sets. */
async function platformRequest(
  path: string,
  options: { method?: "GET" | "POST"; jar: CookieJar; body?: unknown },
): Promise<{ response: Response; body: unknown; jar: CookieJar }> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {
    __tenant: rekazTenantId(),
    Accept: "application/json",
    "X-Requested-With": "XMLHttpRequest",
  };
  const cookies = cookieHeader(options.jar);
  if (cookies) headers.Cookie = cookies;
  if (method === "POST") {
    const token = antiForgeryToken(options.jar);
    if (token) {
      headers.RequestVerificationToken = token;
      headers["X-XSRF-TOKEN"] = token;
    }
  }
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetchWithTimeout(
      `${PLATFORM}${path}`,
      {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        cache: "no-store",
        redirect: "manual",
      },
      { label: "Rekaz" },
    );
  } catch {
    throw new RekazLinkError("تعذّر الوصول إلى منصة ركاز — حاولي بعد قليل", 502);
  }
  const { jar } = mergeSetCookies(options.jar, response.headers.getSetCookie());
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { response, body, jar };
}

/** ABP wraps failures as `{ error: { message } }`. */
function rekazErrorMessage(body: unknown): string | null {
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === "string" && message.trim() ? message.trim() : null;
}

const RESERVATION_PROBE =
  "/api/app/reservation?MaxResultCount=1&SkipCount=0&Sorting=date%20desc";

/** Prove the session can read the schedule, then keep it. */
async function finishLink(jar: CookieJar, rekazEmail: string | null, session: KiaraSession) {
  const probe = await platformRequest(RESERVATION_PROBE, { jar });
  if (probe.response.status === 401 || probe.response.status === 403) {
    const refusal = readRefusal(probe.response.status, probe.body);
    const phoneSetup = needsPhoneSetup(refusal.code);
    // This sign-in is used up. `status` and any session that still works stay
    // as they are; only the reason is recorded.
    await saveRow({
      pending_cookies: null,
      pending_expires_at: null,
      pending_methods: null,
      pending_masked_phone: null,
      pending_masked_email: null,
      last_error: describeRefusal("رفض ركاز الربط", refusal).slice(0, 500),
    });
    if (phoneSetup) {
      throw new RekazLinkError(
        "ركاز يطلب توثيق جوال هذا الحساب أولاً — وثّقيه في موقع ركاز ثم أعيدي الربط هنا",
        403,
        true,
      );
    }
    throw new RekazLinkError(
      "تم الدخول إلى ركاز لكن هذا الحساب لا يملك صلاحية عرض الحجوزات",
      403,
    );
  }
  if (!probe.response.ok) {
    throw new RekazLinkError(`ركاز لم يسمح بقراءة الحجوزات (HTTP ${probe.response.status})`, 502);
  }
  const now = new Date().toISOString();
  await saveRow({
    status: "connected",
    session_cookies: probe.jar,
    pending_cookies: null,
    pending_expires_at: null,
    pending_methods: null,
    pending_masked_phone: null,
    pending_masked_email: null,
    rekaz_email: rekazEmail,
    connected_by: session.teamMemberId,
    connected_at: now,
    last_ok_at: now,
    expired_at: null,
    last_error: null,
  });
}

export type StartLinkResult =
  | { step: "connected" }
  | {
      step: "code";
      methods: RekazCodeMethod[];
      maskedPhone: string | null;
      maskedEmail: string | null;
      expiresAt: string | null;
    };

/** Step 1: email + password. Rekaz usually answers by asking for a code. */
export async function startRekazLink(input: {
  email: string;
  password: string;
  session: KiaraSession;
}): Promise<StartLinkResult> {
  const email = input.email.trim();
  if (!email || !input.password) {
    throw new RekazLinkError("أدخلي البريد الإلكتروني وكلمة المرور");
  }

  // The login is a POST, and ABP refuses POSTs without its anti-forgery pair.
  const config = await platformRequest("/api/abp/application-configuration", { jar: {} });
  if (!antiForgeryToken(config.jar)) {
    throw new RekazLinkError("ركاز لم يُرسل رمز الحماية المطلوب لتسجيل الدخول", 502);
  }

  const login = await platformRequest("/api/app/login/login", {
    method: "POST",
    jar: config.jar,
    body: { email, password: input.password, rememberMe: true },
  });
  if (!login.response.ok) {
    throw new RekazLinkError(
      rekazErrorMessage(login.body) ?? `رفض ركاز طلب الدخول (HTTP ${login.response.status})`,
      502,
    );
  }

  const outcome = readLoginAnswer(login.body);
  if (outcome.kind === "rejected") {
    throw new RekazLinkError(outcome.message ?? "رفض ركاز البريد الإلكتروني أو كلمة المرور");
  }
  if (outcome.kind === "signed_in") {
    await finishLink(login.jar, email, input.session);
    return { step: "connected" };
  }

  const optionsAnswer = await platformRequest("/api/app/two-factor/login/options", {
    jar: login.jar,
  });
  if (!optionsAnswer.response.ok) {
    throw new RekazLinkError(
      rekazErrorMessage(optionsAnswer.body) ??
        `تعذّر جلب طرق إرسال الرمز من ركاز (HTTP ${optionsAnswer.response.status})`,
      502,
    );
  }
  const options = readCodeOptions(optionsAnswer.body);
  if (!options.methods.length) {
    throw new RekazLinkError(
      "هذا الحساب لا يقبل رمزاً عبر الجوال أو البريد — فعّلي أحدهما في إعدادات الأمان في ركاز",
    );
  }
  await saveRow({
    pending_cookies: optionsAnswer.jar,
    pending_expires_at: options.expiresAt,
    pending_methods: options.methods,
    pending_masked_phone: options.maskedPhone,
    pending_masked_email: options.maskedEmail,
    rekaz_email: email,
  });
  return { step: "code", ...options };
}

async function pendingSignIn(): Promise<{ row: ConnectionRow; jar: CookieJar }> {
  const row = await loadRow();
  if (!row?.pending_cookies) {
    throw new RekazLinkError("ابدئي من جديد بإدخال البريد وكلمة المرور", 409);
  }
  if (row.pending_expires_at && Date.parse(row.pending_expires_at) <= Date.now()) {
    throw new RekazLinkError("انتهت مهلة الرمز — ابدئي من جديد بإدخال البريد وكلمة المرور", 409);
  }
  return { row, jar: row.pending_cookies };
}

/** Step 2: ask Rekaz to send the code by SMS or email. */
export async function sendRekazCode(method: RekazCodeMethod): Promise<void> {
  const { row, jar } = await pendingSignIn();
  if (!row.pending_methods?.includes(method)) {
    throw new RekazLinkError("طريقة الإرسال هذه غير متاحة لهذا الحساب");
  }
  const sent = await platformRequest(`/api/app/two-factor/login/${method}/send`, {
    method: "POST",
    jar,
  });
  if (!sent.response.ok) {
    throw new RekazLinkError(
      rekazErrorMessage(sent.body) ?? `تعذّر إرسال الرمز (HTTP ${sent.response.status})`,
      sent.response.status === 429 ? 429 : 502,
    );
  }
  await saveRow({ pending_cookies: sent.jar });
}

/** Step 3: the code the admin received. On success the session is kept. */
export async function verifyRekazCode(input: {
  method: RekazCodeMethod;
  code: string;
  session: KiaraSession;
}): Promise<void> {
  const code = input.code.trim();
  if (!code) throw new RekazLinkError("أدخلي الرمز الذي وصلك");
  const { row, jar } = await pendingSignIn();
  const verified = await platformRequest("/api/app/two-factor/login/verify", {
    method: "POST",
    jar,
    body: {
      method: REKAZ_TWO_FACTOR_METHOD[input.method],
      code,
      rememberMe: true,
    },
  });
  if (!verified.response.ok) {
    throw new RekazLinkError(
      rekazErrorMessage(verified.body) ?? `رفض ركاز الرمز (HTTP ${verified.response.status})`,
      502,
    );
  }
  const outcome = readVerifyAnswer(verified.body);
  if (outcome.kind === "locked") {
    await saveRow({ pending_cookies: null, pending_expires_at: null, pending_methods: null });
    throw new RekazLinkError("قفل ركاز الحساب مؤقتاً بعد محاولات خاطئة — حاولي بعد دقائق", 423);
  }
  if (outcome.kind === "wrong_code") {
    await saveRow({ pending_cookies: verified.jar });
    throw new RekazLinkError(outcome.message ?? "الرمز غير صحيح");
  }
  await finishLink(verified.jar, row.rekaz_email, input.session);
}

/** Forget the session. The pull goes back to the server's own credentials, if any. */
export async function disconnectRekaz(): Promise<void> {
  await saveRow({
    status: "none",
    session_cookies: null,
    pending_cookies: null,
    pending_expires_at: null,
    pending_methods: null,
    pending_masked_phone: null,
    pending_masked_email: null,
    expired_at: null,
    last_error: null,
  });
}

export interface RekazConnectionStatus {
  status: "none" | "connected" | "expired";
  rekazEmail: string | null;
  connectedAt: string | null;
  connectedBy: string | null;
  lastOkAt: string | null;
  expiredAt: string | null;
  lastError: string | null;
  /** The link is down because Rekaz wants the account's phone verified first. */
  phoneSetup: boolean;
  pending: {
    methods: RekazCodeMethod[];
    maskedPhone: string | null;
    maskedEmail: string | null;
    expiresAt: string | null;
  } | null;
}

/** What the settings screen shows. Never includes the cookies. */
export async function getRekazConnectionStatus(): Promise<RekazConnectionStatus> {
  const row = await loadRow();
  let connectedBy: string | null = null;
  if (row?.connected_by) {
    const { data } = await getAdminSupabaseClient()
      .from("team_members")
      .select("full_name")
      .eq("id", row.connected_by)
      .maybeSingle();
    connectedBy = (data?.full_name as string | null) ?? null;
  }
  const pendingLive =
    row?.pending_cookies &&
    (!row.pending_expires_at || Date.parse(row.pending_expires_at) > Date.now());
  return {
    status: row?.status ?? "none",
    rekazEmail: row?.rekaz_email ?? null,
    connectedAt: row?.connected_at ?? null,
    connectedBy,
    lastOkAt: row?.last_ok_at ?? null,
    expiredAt: row?.expired_at ?? null,
    lastError: row?.last_error ?? null,
    phoneSetup: row?.status !== "connected" && needsPhoneSetup(row?.last_error),
    pending:
      pendingLive && row
        ? {
            methods: row.pending_methods ?? [],
            maskedPhone: row.pending_masked_phone,
            maskedEmail: row.pending_masked_email,
            expiresAt: row.pending_expires_at,
          }
        : null,
  };
}

// ── Used by the booking pull (src/lib/rekaz-auth.ts) ─────────────────────────

export type LinkedSession =
  | { state: "none" }
  | { state: "connected"; jar: CookieJar }
  | { state: "expired"; reason: string | null };

export async function linkedRekazSession(): Promise<LinkedSession> {
  const row = await loadRow();
  if (!row || row.status === "none") return { state: "none" };
  if (row.status === "expired" || !row.session_cookies) {
    return { state: "expired", reason: row.last_error };
  }
  return { state: "connected", jar: row.session_cookies };
}

/** Rekaz's own reason for a refusal. Reads a copy, so the caller keeps the body. */
export async function refusalReason(prefix: string, response: Response): Promise<string> {
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  return describeRefusal(prefix, readRefusal(response.status, body));
}

/** Last time `last_ok_at` was written from this instance; one write per few minutes is plenty. */
let lastOkWrite = 0;

/**
 * After a read with the linked session: keep whatever cookies Rekaz rotated
 * (ASP.NET re-issues the sign-in cookie as it slides), or, on a refusal,
 * pause every pull until an admin links again.
 */
export async function observeLinkedSessionResponse(
  jar: CookieJar,
  response: Response,
): Promise<void> {
  if (response.status === 401 || response.status === 403) {
    await pauseRekazPulls(await refusalReason("رفض ركاز الجلسة", response), { dropSession: true });
    return;
  }
  if (!response.ok) return;
  const merged = mergeSetCookies(jar, response.headers.getSetCookie());
  const now = Date.now();
  if (!merged.changed && now - lastOkWrite < 5 * 60_000) return;
  lastOkWrite = now;
  await saveRow({
    ...(merged.changed ? { session_cookies: merged.jar } : {}),
    last_ok_at: new Date(now).toISOString(),
  });
}

/**
 * Stop the pull from trying again. Used when the linked session is refused,
 * and when the server's stored password is — retrying either every two
 * minutes only counts toward Rekaz's lockout (5 failures → 5 minutes).
 */
export async function pauseRekazPulls(
  reason: string,
  options: { dropSession?: boolean } = {},
): Promise<void> {
  await saveRow({
    status: "expired",
    expired_at: new Date().toISOString(),
    last_error: reason.slice(0, 500),
    ...(options.dropSession ? { session_cookies: null } : {}),
  });
}
