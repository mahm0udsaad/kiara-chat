type ConversationMetadata = { metadata: Record<string, unknown> | null };

export type ContactOutcomeValue = "booked" | "not_booked" | "no_reply" | null;

const asOutcome = (value: unknown): ContactOutcomeValue =>
  value === "booked" || value === "not_booked" || value === "no_reply" ? value : null;

/**
 * Booking stages that can only be reached once the customer has booked. The
 * orders team moves a chat along these («تم التنفيذ» above all) and rarely
 * touches the separate outcome control, so reading the outcome alone left 27
 * of 2026-10-19's booked chats under «بلا نتيجة».
 */
const BOOKED_STAGES = new Set(["booking_confirmed", "invoice_required", "in_progress", "completed"]);

/**
 * The latest moment a driver or specialist tapped a step of a visit for this
 * chat, or NaN. The field app moves the chat to «قيد التنفيذ / تم التنفيذ»
 * itself and records no stage event — only these stamps under
 * `metadata.field_sessions[orderId]`.
 */
function lastVisitStamp(metadata: Record<string, unknown> | null | undefined): number {
  const sessions = metadata?.field_sessions;
  if (!sessions || typeof sessions !== "object" || Array.isArray(sessions)) return NaN;
  let latest = NaN;
  for (const session of Object.values(sessions as Record<string, unknown>)) {
    if (!session || typeof session !== "object") continue;
    for (const side of [(session as Record<string, unknown>).driver, (session as Record<string, unknown>).specialist]) {
      if (!side || typeof side !== "object") continue;
      for (const stamp of Object.values(side as Record<string, unknown>)) {
        const ms = typeof stamp === "string" ? Date.parse(stamp) : NaN;
        if (Number.isFinite(ms) && !(ms <= latest)) latest = ms;
      }
    }
  }
  return latest;
}

/**
 * Booked stage set while the outcome says «لم يتم الحجز / لم ترد»: the two
 * controls of the actions sheet disagree, and the report has to pick one.
 */
export function sheetConflicts(conversation: ConversationMetadata): boolean {
  const metadata = conversation.metadata;
  const outcome = asOutcome(metadata?.contact_outcome);
  return BOOKED_STAGES.has(String(metadata?.booking_stage)) && (outcome === "not_booked" || outcome === "no_reply");
}

/**
 * A chat's outcome as the team set it in the actions sheet — «نتيجة التواصل»
 * and «مرحلة متابعة الحجز» — which is what the team works from, so the report
 * reads nothing else (no Rekaz matching, no event history of its own).
 *
 * A booked stage means booked. When the outcome says otherwise, whichever the
 * team set last wins: a customer served in September who asked again in
 * October and did not book is «لم يتم الحجز»; one marked «لم ترد» and then
 * booked and served is booked. `stageSetAt` is when the stage last moved to
 * its current value; a visit step counts as setting it. With no time to
 * compare, the stage wins — «تم التنفيذ» is not reached without a booking.
 */
export function sheetOutcome(conversation: ConversationMetadata | undefined, stageSetAt = NaN): ContactOutcomeValue {
  const metadata = conversation?.metadata;
  const outcome = asOutcome(metadata?.contact_outcome);
  if (!BOOKED_STAGES.has(String(metadata?.booking_stage))) return outcome;
  if (outcome !== "not_booked" && outcome !== "no_reply") return "booked";
  const outcomeAt = Date.parse(String(metadata?.contact_outcome_at ?? ""));
  const stageAt = Math.max(
    Number.isFinite(stageSetAt) ? stageSetAt : -Infinity,
    Number.isFinite(lastVisitStamp(metadata)) ? lastVisitStamp(metadata) : -Infinity,
  );
  return Number.isFinite(outcomeAt) && stageAt > -Infinity && outcomeAt > stageAt ? outcome : "booked";
}

