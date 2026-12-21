import { authorizeMobileRequest, mobileData, mobileError, mobileServerError } from "@/lib/mobile/http";
import { refreshEngineQr } from "@/lib/transport/openwa";
import { engineConfigFor } from "@/lib/whatsapp-senders";
import { parseSenderId } from "@/lib/whatsapp-senders-core";

/** Starts a fresh pairing QR. No engine parameter means the orders number. */
export async function POST(request: Request) {
  const auth = await authorizeMobileRequest(request);
  if (auth.response) return auth.response;
  if (auth.session.role !== "admin") {
    return mobileError(403, "ADMIN_REQUIRED", "هذا الإجراء متاح للإدارة فقط");
  }

  const raw = new URL(request.url).searchParams.get("engine");
  const engine = raw ? engineConfigFor(parseSenderId(raw) ?? "") : undefined;
  if (raw && !engine) {
    return mobileError(400, "UNKNOWN_WHATSAPP_ENGINE", "رقم واتساب غير معروف");
  }

  try {
    await refreshEngineQr(engine ?? undefined);
    return mobileData({ ok: true as const });
  } catch (error) {
    return mobileServerError(error, "WHATSAPP_QR_REFRESH_FAILED", "تعذّر إنشاء رمز QR جديد");
  }
}
