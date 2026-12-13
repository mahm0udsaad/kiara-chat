/**
 * The pure parts of signing in to Rekaz's web app: the cookie jar and how to
 * read each answer. No imports, so `tests/rekaz-sign-in-steps.test.mjs` can
 * load it directly.
 *
 * Contracts, read from Rekaz's own web app (platform-spa) on 2026-12-07 and
 * checked against the live endpoint with a made-up email:
 *
 *   GET  /api/abp/application-configuration   sets XSRF-TOKEN + antiforgery cookie
 *   POST /api/app/login/login                 {email, password, rememberMe}
 *        → {success, errorMessage, redirectUrl, tenantId}; a code is needed when
 *          success is false and redirectUrl starts with /Account/TwoFactor.
 *          Without the XSRF token it answers a bare 400.
 *   GET  /api/app/two-factor/login/options    {methods:number[], maskedPhoneNumber, maskedEmail, expiresAt}
 *   POST /api/app/two-factor/login/phone/send (no body)
 *   POST /api/app/two-factor/login/email/send (no body)
 *   POST /api/app/two-factor/login/verify     {method, code, rememberMe}
 *        → {succeeded, isLockedOut, errorMessage, method, stepUpToken}
 *
 * Read again on 2026-12-14: any API call can answer 403 with
 * `{error: {code: "SP:TwoFactor:SetupRequired"}}`. The session is alive, but
 * Rekaz makes the account verify its phone (/Account/TwoFactorSetup) before it
 * may do anything else. A dead session answers 401.
 */

export type CookieJar = Record<string, string>;

/** Rekaz's TwoFactorMethod enum. */
export const REKAZ_TWO_FACTOR_METHOD = {
  passkey: 0,
  authenticator: 1,
  phone: 2,
  recoveryCode: 3,
  email: 4,
} as const;

/** The two methods a person can complete from Kiara's screen. */
export type RekazCodeMethod = "phone" | "email";

/**
 * Fold `Set-Cookie` lines into the jar. A cookie set to an empty value, or
 * with an expiry in the past / `Max-Age` ≤ 0, is the server deleting it.
 */
export function mergeSetCookies(
  jar: CookieJar,
  setCookieLines: string[],
  now: number = Date.now(),
): { jar: CookieJar; changed: boolean } {
  const next: CookieJar = { ...jar };
  let changed = false;
  for (const line of setCookieLines) {
    const [pair, ...attributes] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    let deleted = value === "" || value === '""';
    for (const attribute of attributes) {
      const [rawKey, ...rest] = attribute.split("=");
      const key = rawKey.trim().toLowerCase();
      const attrValue = rest.join("=").trim();
      if (key === "max-age" && Number(attrValue) <= 0) deleted = true;
      if (key === "expires") {
        const at = Date.parse(attrValue);
        if (Number.isFinite(at) && at <= now) deleted = true;
      }
    }
    if (deleted) {
      if (name in next) {
        delete next[name];
        changed = true;
      }
    } else if (next[name] !== value) {
      next[name] = value;
      changed = true;
    }
  }
  return { jar: next, changed };
}

export function cookieHeader(jar: CookieJar): string {
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

/** ABP checks the XSRF-TOKEN cookie against this header on every POST. */
export function antiForgeryToken(jar: CookieJar): string | null {
  const raw = jar["XSRF-TOKEN"];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export type LoginOutcome =
  | { kind: "signed_in" }
  | { kind: "needs_code" }
  | { kind: "rejected"; message: string | null };

export function readLoginAnswer(body: unknown): LoginOutcome {
  const answer = (body ?? {}) as {
    success?: boolean;
    errorMessage?: string | null;
    redirectUrl?: string | null;
  };
  if (answer.success === true) return { kind: "signed_in" };
  if (
    typeof answer.redirectUrl === "string" &&
    answer.redirectUrl.toLowerCase().startsWith("/account/twofactor")
  ) {
    return { kind: "needs_code" };
  }
  return { kind: "rejected", message: answer.errorMessage?.trim() || null };
}

/** Why Rekaz refused a request, as far as its answer says. */
export interface RekazRefusal {
  status: number;
  code: string | null;
  message: string | null;
}

/** The two spellings Rekaz's own web app checks for. */
const PHONE_SETUP_CODES = ["SP:TwoFactor:SetupRequired", "two_factor_setup_required"];

const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** ABP wraps failures as `{error: {code, message}}`; some answers are flat. */
export function readRefusal(status: number, body: unknown): RekazRefusal {
  const answer = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const source = (
    answer.error && typeof answer.error === "object" ? answer.error : answer
  ) as Record<string, unknown>;
  return { status, code: textOrNull(source.code), message: textOrNull(source.message) };
}

/**
 * The refusal as it is stored in `rekaz_connections.last_error`. Rekaz's code
 * is kept verbatim: `needsPhoneSetup` finds it there again.
 */
export function describeRefusal(prefix: string, refusal: RekazRefusal): string {
  const facts = [`HTTP ${refusal.status}`, refusal.code, refusal.message].filter(Boolean);
  return `${prefix} (${facts.join(" · ")})`;
}

/** True when a code, or a stored reason carrying one, means "verify the phone first". */
export function needsPhoneSetup(reason: string | null | undefined): boolean {
  return Boolean(reason) && PHONE_SETUP_CODES.some((code) => reason!.includes(code));
}

export interface CodeOptions {
  methods: RekazCodeMethod[];
  maskedPhone: string | null;
  maskedEmail: string | null;
  expiresAt: string | null;
}

/** Only SMS and email can be finished from Kiara; passkeys need a device. */
export function readCodeOptions(body: unknown): CodeOptions {
  const answer = (body ?? {}) as {
    methods?: unknown;
    maskedPhoneNumber?: string | null;
    maskedEmail?: string | null;
    expiresAt?: string | null;
  };
  const raw = Array.isArray(answer.methods) ? answer.methods : [];
  const methods: RekazCodeMethod[] = [];
  if (raw.includes(REKAZ_TWO_FACTOR_METHOD.phone)) methods.push("phone");
  if (raw.includes(REKAZ_TWO_FACTOR_METHOD.email)) methods.push("email");
  return {
    methods,
    maskedPhone: answer.maskedPhoneNumber ?? null,
    maskedEmail: answer.maskedEmail ?? null,
    expiresAt: answer.expiresAt ?? null,
  };
}

export type VerifyOutcome =
  | { kind: "verified" }
  | { kind: "locked" }
  | { kind: "wrong_code"; message: string | null };

export function readVerifyAnswer(body: unknown): VerifyOutcome {
  const answer = (body ?? {}) as {
    succeeded?: boolean;
    isLockedOut?: boolean;
    errorMessage?: string | null;
  };
  if (answer.succeeded === true) return { kind: "verified" };
  if (answer.isLockedOut === true) return { kind: "locked" };
  return { kind: "wrong_code", message: answer.errorMessage?.trim() || null };
}
