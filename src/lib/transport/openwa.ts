import type { MessageTransport, SendResult } from "./types";

/**
 * OpenWA transport — HTTP client to the persistent OpenWA service (VPS) that
 * holds Kiara's linked number. The send token never leaves the server.
 */
/** One engine process: its URL and send token, both server-only. */
export interface EngineConfig {
  url: string | undefined;
  token: string | undefined;
}

/** The orders number (pm2 `kiara-wa`): field-team notifications and threads. */
export const ORDERS_ENGINE: EngineConfig = {
  url: process.env.OPENWA_URL,
  token: process.env.OPENWA_SEND_TOKEN,
};

export function isEngineConfigured(engine: EngineConfig): boolean {
  return Boolean(engine.url && engine.token);
}

export function isOpenWaConfigured(): boolean {
  return isEngineConfigured(ORDERS_ENGINE);
}

/**
 * Every call to the engine is bounded.
 *
 * The engine runs on a VPS that can be reachable at the TCP level while far too
 * busy to answer — the worst shape of failure, because a bare `fetch` then waits
 * far longer than any caller intended. That wait is not confined to WhatsApp
 * features: dispatching an order awaits a notification send, so an engine that
 * is merely unwell would hang the order screen and burn the whole function
 * budget before returning nothing useful.
 *
 * A fast, explicit failure lets each caller decide what to do without one — and
 * every caller here already has that branch.
 */
const ENGINE_TIMEOUT_MS = 8_000;

/** A send crosses to WhatsApp itself, so it gets more room than a status poll. */
const ENGINE_SEND_TIMEOUT_MS = 15_000;

/**
 * The orders number cannot send at all right now — the engine is unreachable,
 * or it answered that its WhatsApp session is down. Told apart from a send the
 * engine refused for this one message (a bad number, a missing file), because
 * only this kind means every staff notification is failing until someone acts.
 */
export class EngineUnavailableError extends Error {
  /** `unreachable` needs the server looked at; `disconnected` needs a QR scan. */
  readonly reason: "unreachable" | "disconnected";

  constructor(
    message: string,
    options?: { cause?: unknown; reason?: "unreachable" | "disconnected" },
  ) {
    super(message, options);
    this.name = "EngineUnavailableError";
    this.reason = options?.reason ?? "unreachable";
  }
}

async function engineFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
  } catch (cause) {
    throw new EngineUnavailableError(
      controller.signal.aborted
        ? `OpenWA engine did not respond within ${timeoutMs}ms`
        : "OpenWA engine unreachable",
      { cause },
    );
  } finally {
    clearTimeout(timer);
  }
}

async function post(
  path: string,
  body: unknown,
  timeoutMs = ENGINE_TIMEOUT_MS,
  engine: EngineConfig = ORDERS_ENGINE,
): Promise<Response> {
  if (!engine.url || !engine.token) {
    throw new EngineUnavailableError("OpenWA engine not configured", { reason: "unreachable" });
  }
  return engineFetch(
    `${engine.url.replace(/\/+$/, "")}${path}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${engine.token}`,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
}

async function parse(res: Response): Promise<SendResult> {
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    const message = `OpenWA send failed (${res.status}): ${detail}`;
    // The engine answers 503 when its own WhatsApp session is not connected.
    if (res.status === 503) {
      throw new EngineUnavailableError(message, { reason: "disconnected" });
    }
    throw new Error(message);
  }
  const data = await res.json();
  return { providerMessageId: data.waMessageId ?? data.id ?? "" };
}

/**
 * A transport bound to one engine. Each engine is one linked number, so the
 * engine *is* the choice of sender; there is no `from` to pass.
 */
export function createOpenWaTransport(engine: EngineConfig): MessageTransport {
  return {
  provider: "openwa",
  async sendText(toE164, body, options) {
    // An engine that predates quotes ignores `quoted` and sends the text alone.
    const quoted = options?.quoted;
    return parse(
      await post(
        "/messages",
        { to: toE164, body, ...(quoted ? { quoted } : {}) },
        ENGINE_SEND_TIMEOUT_MS,
        engine,
      ),
    );
  },
  async sendMedia(toE164, media) {
    // `storagePath` is Twilio's way in; a linked device takes the bytes.
    const blob = {
      base64: media.base64,
      contentType: media.contentType,
      filename: media.filename,
      caption: media.caption,
      ptt: media.ptt,
    };
    return parse(
      await post("/messages", { to: toE164, media: blob }, ENGINE_SEND_TIMEOUT_MS, engine),
    );
  },
  /**
   * A linked device has no notion of an approved template — it is a phone, and
   * a phone can say anything to anyone. Callers on this transport send the text
   * directly; only the Business Platform needs a content sid, so reaching here
   * means a caller resolved the wrong transport rather than that a send failed.
   */
  async sendTemplate() {
    throw new Error("TEMPLATES_NOT_SUPPORTED: OpenWA sends free-form text");
  },
  };
}

export const openWaTransport: MessageTransport = createOpenWaTransport(ORDERS_ENGINE);

export interface EngineState {
  configured: boolean;
  state: string; // not_configured | unreachable | awaiting_qr | authenticated | ready | disconnected | error | initializing
  number: string | null;
  qrDataUrl: string | null;
  /** When the engine minted the current QR (epoch ms), for the expiry countdown. */
  qrUpdatedAt: number | null;
  /** How long the engine considers a QR usable before cycling it (ms). */
  qrMaxAgeMs: number | null;
}

/** Poll the engine for its connection state + QR (for the Connect page). */
export async function getEngineState(engine: EngineConfig = ORDERS_ENGINE): Promise<EngineState> {
  if (!engine.url || !engine.token) {
    return {
      configured: false,
      state: "not_configured",
      number: null,
      qrDataUrl: null,
      qrUpdatedAt: null,
      qrMaxAgeMs: null,
    };
  }
  const base = engine.url.replace(/\/+$/, "");
  const headers = { Authorization: `Bearer ${engine.token}` };
  try {
    const [statusRes, qrRes] = await Promise.all([
      engineFetch(`${base}/status`, { headers }, ENGINE_TIMEOUT_MS),
      engineFetch(`${base}/qr`, { headers }, ENGINE_TIMEOUT_MS),
    ]);
    const status = statusRes.ok ? await statusRes.json() : {};
    const qr = qrRes.ok ? await qrRes.json() : {};
    return {
      configured: true,
      state: status.state ?? qr.state ?? "unknown",
      number: status.number ?? null,
      qrDataUrl: qr.qrDataUrl ?? null,
      qrUpdatedAt: qr.qrUpdatedAt ?? null,
      qrMaxAgeMs: qr.qrMaxAgeMs ?? null,
    };
  } catch {
    return {
      configured: true,
      state: "unreachable",
      number: null,
      qrDataUrl: null,
      qrUpdatedAt: null,
      qrMaxAgeMs: null,
    };
  }
}

/**
 * Ask the engine to mint a brand-new QR. Needed because whatsapp-web.js cannot
 * refresh one in place against current WhatsApp Web builds, so a displayed code
 * silently dies after ~60s.
 */
export async function refreshEngineQr(engine: EngineConfig = ORDERS_ENGINE): Promise<void> {
  const res = await post("/qr/refresh", {}, ENGINE_TIMEOUT_MS, engine);
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`QR refresh failed (${res.status}): ${detail}`);
  }
}

/**
 * Have the engine learn the hidden lid of each of these phones ahead of time.
 *
 * WhatsApp addresses some chats only by an anonymized lid, and a message that
 * arrives that way can be placed only if the engine can map it back to a
 * phone. Seeding the roster means a driver's first reply to the orders number
 * lands in his thread instead of being dropped. The engine only asks WhatsApp
 * about phones it has not mapped yet.
 */
export async function seedEngineLids(phones: string[]): Promise<{ mapped: number }> {
  if (!phones.length) return { mapped: 0 };
  const res = await post("/lids/seed", { phones });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`lid seed failed (${res.status}): ${detail}`);
  }
  const data = (await res.json().catch(() => ({}))) as { mapped?: number };
  return { mapped: Number(data.mapped ?? 0) };
}

/**
 * Ask the engine to watch these chats for typing indicators. WhatsApp only
 * pushes presence for subscribed chats, and the subscriptions die with the
 * socket — so the inbox re-sends its list rather than assuming they stuck.
 */
export async function watchPresence(phones: string[]): Promise<void> {
  if (!phones.length) return;
  const res = await post("/presence/watch", { phones });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`presence watch failed (${res.status}): ${detail}`);
  }
}
