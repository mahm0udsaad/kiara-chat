import { fetch } from "expo/fetch";
import { File, UploadType } from "expo-file-system";

import { isAuthRetryableFetchError } from "@supabase/supabase-js";

import { classifySessionLookup } from "@/lib/auth-resilience";
import { recordRequestTiming } from "@/lib/diagnostics";
import { recordServerDate } from "@/lib/server-clock";
import {
  rememberSession,
  rememberedAccessToken,
  supabase,
} from "@/lib/supabase";

const apiUrl = (process.env.EXPO_PUBLIC_API_URL ?? "").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ApiEnvelope<T> = { data?: T; error?: { message?: string; code?: string } };

/**
 * Nothing waits forever.
 *
 * Without a deadline a request that never answers leaves the screen spinning
 * with no way back: no error, no retry, and on a button whose label is
 * replaced by the spinner, no clue what it is even waiting for. A phone on
 * salon wifi drops connections silently, so this is the common case, not the
 * exotic one.
 *
 * Most calls are small reads and 20s is already generous. Routes that
 * legitimately take longer name their own deadline.
 */
const TIMEOUT_MS = 20_000;

/** A model call sits inside this one; the server caps its own wait well below. */
/** A same-origin server path (e.g. a signed map picture) as a full URL for <Image>. */
export function apiAssetUrl(path: string): string {
  return `${apiUrl}${path.startsWith("/") ? path : `/${path}`}`;
}

export const AI_TIMEOUT_MS = 45_000;

/**
 * Deliberately past the server's own 60s ceiling.
 *
 * Giving up first on a send is the one case where a deadline does harm: the
 * engine may already have handed the message to WhatsApp, and an employee told
 * it failed will send it again. Letting the server answer — success, failure,
 * or its own timeout — keeps that decision in the one place that knows.
 */
export const SEND_TIMEOUT_MS = 65_000;

/**
 * Ceiling for legacy uploads that still cross a Vercel function.
 *
 * The API rejects above 16 MB, but that limit is never reached: the app is
 * served by Vercel functions, which refuse a request body over 4.5 MB before
 * our route runs at all (`FUNCTION_PAYLOAD_TOO_LARGE`). React Native reports
 * that mid-upload rejection as a plain transport failure, so the screen used
 * to blame the employee's connection for a photo that was simply too big.
 *
 * Kept under the platform number to leave room for the multipart envelope and
 * the caption travelling beside the file.
 */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/** Direct-to-Storage media avoids Vercel's body cap and uses WhatsApp's cap. */
export const MAX_DIRECT_MEDIA_UPLOAD_BYTES = 16 * 1024 * 1024;
export const MAX_DIRECT_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;

export function maxDirectUploadBytes(contentType: string): number {
  return contentType.toLowerCase().startsWith("image/")
    ? MAX_DIRECT_IMAGE_UPLOAD_BYTES
    : MAX_DIRECT_MEDIA_UPLOAD_BYTES;
}

/** `4.0 ميجابايت` — for an error the employee can act on. */
export function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} ميجابايت`;
}

/**
 * Rejects as soon as `signal` aborts, giving an otherwise untimed await the
 * caller's deadline. Used for work that must finish before the request starts
 * but has no cancellation of its own.
 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      if (signal.aborted) {
        reject(new Error("aborted"));
        return;
      }
      signal.addEventListener("abort", () => reject(new Error("aborted")), {
        once: true,
      });
    }),
  ]);
}

/**
 * Prefer the valid JWT AuthProvider already loaded into memory. Calling
 * getSession() for every request makes unrelated API reads join a proactive
 * refresh when the app has just foregrounded. We only ask Supabase when the
 * in-memory token is missing or actually expired.
 */
async function accessTokenUntilAborted(signal: AbortSignal): Promise<string> {
  const remembered = rememberedAccessToken();
  if (remembered) return remembered;

  const { data, error } = await untilAborted(supabase.auth.getSession(), signal);
  const lookup = classifySessionLookup(data.session, error, isAuthRetryableFetchError);
  if (lookup.kind === "network") {
    // The refresh failed on the connection; she is still signed in.
    throw new ApiError("تعذر الاتصال بالخادم. تحققي من الإنترنت.", 0, "NETWORK");
  }
  if (lookup.kind === "signed_out") {
    throw new ApiError("انتهت الجلسة. سجّلي الدخول مرة أخرى.", 401, "NO_SESSION");
  }
  rememberSession(data.session);
  return lookup.accessToken;
}

export type ApiRequestOptions = RequestInit & {
  /** Override the default deadline for a route known to take longer. */
  timeoutMs?: number;
};

export async function apiRequest<T>(
  path: string,
  init: ApiRequestOptions = {},
): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await performApiRequest<T>(path, init);
    recordRequestTiming(path, Date.now() - startedAt, "ok");
    return result;
  } catch (cause) {
    const code = cause instanceof ApiError ? cause.code : undefined;
    recordRequestTiming(
      path,
      Date.now() - startedAt,
      code === "TIMEOUT" ? "timeout" : code === "NETWORK" ? "network" : "http_error",
    );
    throw cause;
  }
}

async function performApiRequest<T>(
  path: string,
  init: ApiRequestOptions,
): Promise<T> {
  if (!apiUrl) {
    throw new ApiError("أضيفي EXPO_PUBLIC_API_URL في ملف .env", 0, "NO_API_URL");
  }

  const { timeoutMs = TIMEOUT_MS, ...requestInit } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  /**
   * The deadline covers the session read, not just the fetch.
   *
   * This await used to sit above the timer, outside the deadline it claims to
   * have. Close to expiry, supabase-js makes session readers join one refresh;
   * if the phone's network stalls during resume, those readers can all wait on
   * it. The remembered-token fast path above avoids that refresh for a JWT that
   * is still valid, while this deadline bounds the genuinely expired case.
   */
  let accessToken: string;
  try {
    accessToken = await accessTokenUntilAborted(controller.signal);
  } catch (cause) {
    clearTimeout(timer);
    if (cause instanceof ApiError) throw cause;
    throw new ApiError("الخادم تأخر في الرد. حاولي مرة أخرى.", 0, "TIMEOUT");
  }

  let response: Response;
  const sentAt = Date.now();
  try {
    response = await fetch(`${apiUrl}/api/mobile/v1${path}`, {
      ...requestInit,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "X-Kiara-Field-Workflow": "2",
        ...(requestInit.body ? { "Content-Type": "application/json" } : {}),
        ...requestInit.headers,
        Authorization: `Bearer ${accessToken}`,
      },
    });
  } catch {
    // An abort and a dropped connection are the same thing to the employee:
    // it did not go through, and she may try again.
    clearTimeout(timer);
    throw new ApiError(
      controller.signal.aborted
        ? "الخادم تأخر في الرد. حاولي مرة أخرى."
        : "تعذر الاتصال بالخادم. تحققي من الإنترنت.",
      0,
      controller.signal.aborted ? "TIMEOUT" : "NETWORK",
    );
  }
  recordServerDate(response.headers.get("date"), sentAt, Date.now());

  /**
   * `fetch` only resolves once headers arrive; the deadline above never covers
   * a body that stalls mid-read after a salon-wifi drop. Keep the same timer
   * running through `response.text()` so a stalled body times out too, instead
   * of leaving the caller's mutation (and the button showing its spinner)
   * pending forever.
   */
  try {
    return await untilAborted(unwrap<T>(response), controller.signal);
  } catch (cause) {
    if (controller.signal.aborted) {
      throw new ApiError("الخادم تأخر في الرد. حاولي مرة أخرى.", 0, "TIMEOUT");
    }
    throw cause;
  } finally {
    clearTimeout(timer);
  }
}

/** A file part, as React Native's `FormData` wants it. */
export type UploadFile = {
  uri: string;
  name: string;
  type: string;
};

/** Size of a picker-backed file without loading its bytes into JavaScript. */
export function localUploadFileSize(file: UploadFile): number {
  const size = new File(file.uri).size;
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new ApiError("تعذّر قراءة حجم الملف", 0, "INVALID_FILE");
  }
  return size;
}

/**
 * Stream a picker-backed file straight to a short-lived Supabase upload URL.
 * The signed URL carries its own narrow authorization; no session or storage
 * credential is attached to the request.
 */
export async function uploadFileToSignedUrl(
  signedUrl: string,
  file: UploadFile,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 3 * 60_000,
  );
  try {
    const result = await new File(file.uri).upload(signedUrl, {
      httpMethod: "PUT",
      uploadType: UploadType.BINARY_CONTENT,
      headers: {
        "cache-control": "max-age=3600",
        "content-type": file.type,
        "x-upsert": "true",
      },
      signal: controller.signal,
    });
    if (result.status < 200 || result.status >= 300) {
      let message = "تعذّر رفع الملف إلى التخزين";
      try {
        const payload = JSON.parse(result.body) as { message?: string };
        if (payload.message) message = payload.message;
      } catch {
        // Supabase can answer plain text at the proxy boundary.
      }
      throw new ApiError(message, result.status, "STORAGE_UPLOAD_FAILED");
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      controller.signal.aborted
        ? "استغرق رفع الفيديو وقتًا طويلًا. حاولي مرة أخرى."
        : "تعذّر رفع الملف. تحققي من الإنترنت.",
      0,
      controller.signal.aborted ? "TIMEOUT" : "STORAGE_UPLOAD_FAILED",
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Multipart POST to the mobile API.
 *
 * Deliberately uses the global `fetch` rather than `expo/fetch`: only React
 * Native's networking layer knows how to stream a `file://` part from a
 * `{ uri, name, type }` object, which is the one form every picker on the
 * device hands back. `Content-Type` is left unset on purpose so RN can attach
 * the multipart boundary it generated.
 */
export async function apiUpload<T>(
  path: string,
  parts: Record<string, string | UploadFile>,
  options: { timeoutMs?: number } = {},
): Promise<T> {
  if (!apiUrl) {
    throw new ApiError("أضيفي EXPO_PUBLIC_API_URL في ملف .env", 0, "NO_API_URL");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TIMEOUT_MS);
  let accessToken: string;
  try {
    accessToken = await accessTokenUntilAborted(controller.signal);
  } catch (cause) {
    clearTimeout(timer);
    if (cause instanceof ApiError) throw cause;
    throw new ApiError("الخادم تأخر في الرد. حاولي مرة أخرى.", 0, "TIMEOUT");
  }

  const form = new FormData();
  for (const [key, value] of Object.entries(parts)) {
    if (typeof value === "string") form.append(key, value);
    // RN's FormData accepts the file descriptor object; the DOM lib types
    // it takes here only know about `Blob`.
    else form.append(key, value as unknown as Blob);
  }

  /**
   * Uploads go over `XMLHttpRequest`, not `fetch`.
   *
   * This used to call `globalThis.fetch`, on the reasoning that React Native's
   * networking is the only thing that can stream a `file://` part. That was
   * right about the requirement and wrong about the global: Expo installs a
   * WinterCG `fetch`, which accepts only strings, Blobs and objects exposing
   * `bytes()`. Handed React Native's `{ uri, name, type }` descriptor it threw
   * `Unsupported FormDataPart implementation`, so every photo, document and
   * voice note failed — and because it threw rather than answering, the app
   * could only report it as a lost connection.
   *
   * `XMLHttpRequest` really is React Native's, and it uploads the file from
   * disk without loading it into JS memory. The deadline above still applies —
   * an upload that never answers used to hang the screen with no way back.
   */
  const { status, body: raw } = await new Promise<{ status: number; body: string }>(
    (resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${apiUrl}/api/mobile/v1${path}`);
      xhr.responseType = "text";
      xhr.setRequestHeader("Accept", "application/json");
      xhr.setRequestHeader("Authorization", `Bearer ${accessToken}`);
      // Content-Type is left unset so React Native attaches the multipart
      // boundary it generated for this body.
      xhr.onload = () =>
        resolve({ status: xhr.status, body: xhr.responseText ?? "" });
      xhr.onerror = () => reject(new Error("network"));
      xhr.onabort = () => reject(new Error("aborted"));
      const abort = () => xhr.abort();
      if (controller.signal.aborted) abort();
      else controller.signal.addEventListener("abort", abort, { once: true });
      xhr.send(form);
    },
  )
    .catch((cause: unknown) => {
      if (controller.signal.aborted) {
        throw new ApiError("الخادم تأخر في الرد. حاولي مرة أخرى.", 0, "TIMEOUT");
      }
      throw new ApiError(
        `تعذر رفع الملف. تحققي من الإنترنت. (${
          cause instanceof Error ? cause.message : String(cause)
        })`,
        0,
        "NETWORK",
      );
    })
    .finally(() => clearTimeout(timer));

  return unwrapPayload<T>(status, raw);
}

/** Reads the `{ data } | { error }` envelope every mobile endpoint returns. */
async function unwrap<T>(response: Response): Promise<T> {
  const raw = await response.text().catch(() => "");
  return unwrapPayload<T>(response.status, raw);
}

/**
 * The envelope, from a status and a raw body.
 *
 * Split out because uploads do not go through `fetch` at all (see
 * `apiUpload`), and a second copy of this would be a second place for the
 * error contract to drift.
 */
async function unwrapPayload<T>(status: number, raw: string): Promise<T> {
  // Vercel answers an oversized body itself, in plain text, so this never
  // reaches the JSON envelope every route of ours returns.
  if (status === 413) {
    throw new ApiError(
      `الملف أكبر من الحد المسموح (${formatMegabytes(MAX_UPLOAD_BYTES)}).`,
      413,
      "FILE_TOO_LARGE",
    );
  }
  let payload: ApiEnvelope<T> = {};
  try {
    payload = JSON.parse(raw) as ApiEnvelope<T>;
  } catch {
    payload = {};
  }
  if (status < 200 || status >= 300) {
    if (status === 401) await supabase.auth.signOut({ scope: "local" });
    throw new ApiError(
      payload.error?.message || "تعذر إكمال الطلب",
      status,
      payload.error?.code,
    );
  }

  if (!("data" in payload)) {
    throw new ApiError("استجابة الخادم غير مكتملة", status, "INVALID_RESPONSE");
  }
  return payload.data as T;
}

export async function publicApiRequest<T>(
  path: string,
  init: ApiRequestOptions = {},
): Promise<T> {
  if (!apiUrl) {
    throw new ApiError("تعذر تحديد عنوان خادم كيارا", 0, "NO_API_URL");
  }

  const { timeoutMs = TIMEOUT_MS, ...requestInit } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      ...requestInit,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(requestInit.body ? { "Content-Type": "application/json" } : {}),
        ...requestInit.headers,
      },
    });
  } catch {
    throw new ApiError(
      controller.signal.aborted
        ? "الخادم تأخر في الرد. حاولي مرة أخرى."
        : "تعذر الاتصال بالخادم. تحققي من الإنترنت.",
      0,
      controller.signal.aborted ? "TIMEOUT" : "NETWORK",
    );
  } finally {
    clearTimeout(timer);
  }

  const payload = (await response.json().catch(() => ({}))) as {
    error?: string | { code?: string; message?: string };
  } & T;
  if (!response.ok) {
    const message =
      typeof payload.error === "string"
        ? payload.error
        : payload.error?.message || "تعذر إكمال الطلب";
    const code = typeof payload.error === "object" ? payload.error?.code : undefined;
    throw new ApiError(message, response.status, code);
  }
  return payload;
}
