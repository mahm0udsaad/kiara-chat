import { authorizeMobileRequest, mobileData, mobileError, mobileServerError } from "@/lib/mobile/http";
import { customerProvider, inboxProvider } from "@/lib/transport";
import { getMetaSenderStatus } from "@/lib/transport/meta";
import { getEngineState } from "@/lib/transport/openwa";
import { getTwilioSenderStatus } from "@/lib/transport/twilio";
import { linkedSenderStates } from "@/lib/whatsapp-senders";

/** Admin-only connection health and live QR codes for the mobile/web app. */
export async function GET(request: Request) {
  const auth = await authorizeMobileRequest(request);
  if (auth.response) return auth.response;
  if (auth.session.role !== "admin") {
    return mobileError(403, "ADMIN_REQUIRED", "هذا الإجراء متاح للإدارة فقط");
  }

  try {
    const [openwa, twilio, meta, linkedSenders] = await Promise.all([
      getEngineState(),
      Promise.resolve(getTwilioSenderStatus()),
      Promise.resolve(getMetaSenderStatus()),
      linkedSenderStates().catch(() => []),
    ]);
    return mobileData({
      openwa,
      twilio,
      meta,
      linkedSenders,
      customerProvider: customerProvider(),
      inboxProvider: inboxProvider(),
    });
  } catch (error) {
    return mobileServerError(error, "WHATSAPP_STATE_FAILED", "تعذّر تحميل حالة أرقام واتساب");
  }
}
