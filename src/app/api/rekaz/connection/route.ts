import { NextResponse } from "next/server";

import { fetchRekazReservations, isCancelledReservation } from "@/lib/rekaz";
import {
  disconnectRekaz,
  getRekazConnectionStatus,
  RekazLinkError,
  sendRekazCode,
  startRekazLink,
  verifyRekazCode,
} from "@/lib/rekaz-connection";
import type { RekazCodeMethod } from "@/lib/rekaz-sign-in-steps";
import { applyRekazSync } from "@/lib/rekaz-sync";
import { publishReservationsSnapshot } from "@/lib/reservations";
import { getKiaraSession, type KiaraSession } from "@/lib/tenant";

/**
 * «ربط ركاز» — an admin links the salon's Rekaz account from the web.
 *
 *   GET                                   the link's state (never the cookies)
 *   POST {action:"start", email, password} sign in; usually answers "code"
 *   POST {action:"send", method}           Rekaz sends the code by SMS/email
 *   POST {action:"verify", method, code}   finish; pulls bookings right away
 *   POST {action:"disconnect"}             forget the session
 *
 * The password goes to Rekaz in the same request and is not stored or logged.
 */
export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

async function requireAdminApi(): Promise<KiaraSession | NextResponse> {
  const session = await getKiaraSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.role !== "admin") {
    return NextResponse.json({ error: "ربط ركاز متاح للمدير فقط" }, { status: 403 });
  }
  return session;
}

const isMethod = (value: unknown): value is RekazCodeMethod =>
  value === "phone" || value === "email";

/**
 * Bring the schedule up to date the moment the link works, instead of waiting
 * up to two minutes for the cron. Best effort: the link itself already
 * succeeded, and the cron will catch up if this does not.
 */
async function pullNow(session: KiaraSession) {
  try {
    const { reservations, window } = await fetchRekazReservations();
    const changes = await applyRekazSync({ reservations, window, session });
    await publishReservationsSnapshot({
      syncedAt: new Date().toISOString(),
      reservations: reservations.filter((r) => !isCancelledReservation(r)),
    });
    return { ok: true as const, changes };
  } catch (error) {
    console.error("[rekaz/connection] first pull after linking failed", error);
    return { ok: false as const };
  }
}

export async function GET() {
  const session = await requireAdminApi();
  if (session instanceof NextResponse) return session;
  return NextResponse.json({ connection: await getRekazConnectionStatus() });
}

export async function POST(request: Request) {
  const session = await requireAdminApi();
  if (session instanceof NextResponse) return session;

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    switch (body.action) {
      case "start": {
        const result = await startRekazLink({
          email: String(body.email ?? ""),
          password: String(body.password ?? ""),
          session,
        });
        if (result.step === "connected") {
          return NextResponse.json({ step: "connected", pull: await pullNow(session) });
        }
        return NextResponse.json(result);
      }
      case "send": {
        if (!isMethod(body.method)) {
          return NextResponse.json({ error: "اختاري الجوال أو البريد" }, { status: 400 });
        }
        await sendRekazCode(body.method);
        return NextResponse.json({ ok: true });
      }
      case "verify": {
        if (!isMethod(body.method)) {
          return NextResponse.json({ error: "اختاري الجوال أو البريد" }, { status: 400 });
        }
        await verifyRekazCode({ method: body.method, code: String(body.code ?? ""), session });
        return NextResponse.json({ step: "connected", pull: await pullNow(session) });
      }
      case "disconnect": {
        await disconnectRekaz();
        return NextResponse.json({ ok: true });
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof RekazLinkError) {
      return NextResponse.json(
        { error: error.message, phoneSetup: error.phoneSetup },
        { status: error.status },
      );
    }
    // Never log the request body: it carries the password.
    console.error("[rekaz/connection] link step failed", body.action, error);
    return NextResponse.json({ error: "تعذّر إكمال ربط ركاز" }, { status: 500 });
  }
}
