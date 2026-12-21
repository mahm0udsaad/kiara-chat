import { addDays, dayKeyFromToday, dayKeyOf } from "@/lib/calendar";
import type {
  DriverStep,
  DriverTripSteps,
  OperationsEvent,
  OperationsRole,
  ReturnWait,
  ServiceTiming,
  TapLocation,
  TapLocationSummary,
} from "@/types/api";

export type ReportPeriod = "today" | "month" | "week";

/** Reports keep Arabic labels but use Gregorian dates and Latin digits. */
export const REPORT_LOCALE = "en-US-u-ca-gregory-nu-latn";
export const reportInteger = new Intl.NumberFormat(REPORT_LOCALE);
export const reportDecimal = new Intl.NumberFormat(REPORT_LOCALE, {
  maximumFractionDigits: 1,
});

export type VisitService = {
  name: string;
  count: number;
  durationMinutes: number;
};

export type OperationsVisit = {
  key: string;
  orderId: string | null;
  arrivalAt: string;
  endsAt: string;
  customerName: string;
  customerPhone: string;
  services: VisitService[];
  serviceCount: number;
  serviceMinutes: number;
  spanMinutes: number;
  completed: boolean;
  completedAt: string | null;
  tripCost: number | null;
  tripKm: number | null;
  sourceLabel: string;
  punctualityClassification: string | null;
  lateReasonCode: string | null;
  lateReasonNote: string | null;
  driverLeg: "outbound" | "return" | null;
  driverSteps: DriverTripSteps | null;
  returnWaits: ReturnWait[];
  serviceTiming: ServiceTiming | null;
};

/** Current Saudi working week (Sunday–Saturday) or current calendar month. */
export function reportRange(period: ReportPeriod, today = dayKeyFromToday(0)) {
  if (period === "today") return { from: today, to: today };
  if (period === "week") {
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
    const from = addDays(today, -weekday);
    return { from, to: addDays(from, 6) };
  }
  const [year = new Date().getUTCFullYear(), month = 1] = today.split("-").map(Number);
  const from = `${year}-${String(month).padStart(2, "0")}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from, to: `${year}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}` };
}

/**
 * Rekaz returns one row per service. A client booking three services is one
 * visit, not three duplicate orders, so the mobile timeline groups on the
 * server's stable visit key and keeps the services inside that visit card.
 */
export function groupOperationsVisits(events: OperationsEvent[]): OperationsVisit[] {
  const grouped = new Map<string, OperationsEvent[]>();
  for (const event of events) {
    const bucket = grouped.get(event.visitKey) ?? [];
    bucket.push(event);
    grouped.set(event.visitKey, bucket);
  }

  return [...grouped.entries()]
    .map(([key, unordered]) => {
      const rows = [...unordered].sort((a, b) => a.arrivalAt.localeCompare(b.arrivalAt));
      const first = rows[0]!;
      const starts = rows.map((event) => new Date(event.arrivalAt).getTime());
      const ends = rows.map((event) => new Date(event.endsAt).getTime());
      const serviceMap = new Map<string, VisitService>();
      for (const event of rows) {
        const name = event.service.trim() || "خدمة";
        const existing = serviceMap.get(name);
        if (existing) {
          existing.count += 1;
          existing.durationMinutes += event.durationMinutes;
        } else {
          serviceMap.set(name, { name, count: 1, durationMinutes: event.durationMinutes });
        }
      }
      const start = Math.min(...starts);
      const end = Math.max(...ends);
      return {
        key,
        orderId: rows.find((event) => event.orderId)?.orderId ?? null,
        arrivalAt: new Date(start).toISOString(),
        endsAt: new Date(end).toISOString(),
        customerName: first.customerName,
        customerPhone: first.customerPhone,
        services: [...serviceMap.values()],
        serviceCount: rows.length,
        serviceMinutes: rows.reduce((total, event) => total + event.durationMinutes, 0),
        spanMinutes: Math.max(0, Math.round((end - start) / 60_000)),
        completed: rows.every((event) => event.completed),
        completedAt: rows.find((event) => event.completedAt)?.completedAt ?? null,
        tripCost: rows.find((event) => event.tripCost != null)?.tripCost ?? null,
        tripKm: rows.find((event) => event.tripKm != null)?.tripKm ?? null,
        sourceLabel: rows.some((event) => event.source === "rekaz") ? "حجز ركاز" : "طلب واتساب",
        punctualityClassification: rows.find((event) => event.punctualityClassification)?.punctualityClassification ?? null,
        lateReasonCode: rows.find((event) => event.lateReasonCode)?.lateReasonCode ?? null,
        lateReasonNote: rows.find((event) => event.lateReasonNote)?.lateReasonNote ?? null,
        driverLeg: first.driverLeg ?? null,
        driverSteps: rows.find((event) => event.driverSteps)?.driverSteps ?? null,
        returnWaits: rows.flatMap((event) => event.returnWaits ?? []),
        serviceTiming: rows.find((event) => event.serviceTiming)?.serviceTiming ?? null,
      };
    })
    .sort((a, b) => b.arrivalAt.localeCompare(a.arrivalAt));
}

export function visitsByDay(visits: OperationsVisit[]) {
  const groups = new Map<string, OperationsVisit[]>();
  for (const visit of visits) {
    const day = dayKeyOf(visit.arrivalAt);
    const bucket = groups.get(day) ?? [];
    bucket.push(visit);
    groups.set(day, bucket);
  }
  return [...groups.entries()].sort(([a], [b]) => b.localeCompare(a));
}

/** «36 كم» for a driver's distance. */
export function kmLabel(km: number) {
  return `${reportDecimal.format(km)} كم`;
}

/** "24 د" up to two hours, then "2.5 س": a delay is read, not calculated. */
export function delayLabel(minutes: number) {
  return minutes >= 120
    ? `${reportDecimal.format(minutes / 60)} س`
    : `${reportInteger.format(minutes)} د`;
}

/** What one arrival step came to, in the words the report shows. */
export function driverStepVerdict(step: DriverStep): {
  label: string;
  tone: "success" | "danger" | "warning" | "neutral";
} {
  if (step.status === "late") {
    return { label: `متأخر ${delayLabel(step.lateMinutes ?? 0)}`, tone: "danger" };
  }
  if (step.status === "on_time") return { label: "في الموعد", tone: "success" };
  if (step.status === "missing") return { label: "لم يُسجَّل", tone: "warning" };
  return { label: "لم يحن موعده", tone: "neutral" };
}

/** "80 م" under a kilometre, "1.4 كم" above. */
export function metresLabel(metres: number): string {
  if (metres < 1000) return `${reportInteger.format(Math.round(metres / 10) * 10)} م`;
  return `${reportDecimal.format(metres / 1000)} كم`;
}

/**
 * One line for where a step was tapped: at the place, how far away, or why
 * there is no position. Null when the step carries no location (not tapped,
 * or an older server).
 */
export function tapLocationLine(
  location: TapLocation | null | undefined,
  placeName: string,
): { text: string; tone: "success" | "danger" | "neutral" } | null {
  if (!location) return null;
  if (location.status === "no_gps") {
    return { text: "لا يوجد موقع لهذا المشوار (الموقع غير مفعّل عند السائق)", tone: "neutral" };
  }
  if (location.status === "no_fix_near_tap") {
    return { text: "لا يوجد موقع وقت الضغط", tone: "neutral" };
  }
  if (location.distanceMetres == null) {
    return { text: `موقعه وقت الضغط مسجّل · لا يوجد دبوس لموقع ${placeName}`, tone: "neutral" };
  }
  if (location.far) {
    return { text: `ضغط وهو على بعد ${metresLabel(location.distanceMetres)} من ${placeName}`, tone: "danger" };
  }
  return { text: `ضغط عند ${placeName} (على بعد ${metresLabel(location.distanceMetres)})`, tone: "success" };
}

/** "3 بعيدة عن العميلة من 20 · 4 بلا موقع" over a range; null with nothing to say. */
export function tapLocationSummaryLine(summary: TapLocationSummary | undefined, placeName: string): string | null {
  if (!summary || !(summary.located + summary.unknown)) return null;
  const parts = [
    `مكان الضغط: ${reportInteger.format(summary.far)} بعيدة عن ${placeName} من ${reportInteger.format(summary.located)} بموقع`,
  ];
  if (summary.medianMetres != null) parts.push(`المعتاد ${metresLabel(summary.medianMetres)}`);
  if (summary.unknown) parts.push(`${reportInteger.format(summary.unknown)} بلا موقع`);
  return parts.join(" · ");
}

/** How long she waited for the return driver. A tap never made is not lateness. */
export function returnWaitVerdict(wait: ReturnWait): {
  label: string;
  tone: "success" | "danger" | "neutral";
} {
  if (wait.status === "missing") return { label: "لم يُسجَّل", tone: "neutral" };
  if (wait.status === "waiting") return { label: "بانتظار الركوب", tone: "neutral" };
  const waited = `انتظرت ${delayLabel(wait.waitMinutes ?? 0)}`;
  if (wait.status === "late") return { label: waited, tone: "danger" };
  return { label: waited, tone: wait.status === "on_time" ? "success" : "neutral" };
}

export type DriverTripFilter = "all" | "open" | "done" | "late_client" | "late_return";

export function matchesDriverTripFilter(visit: OperationsVisit, filter: DriverTripFilter) {
  if (filter === "open") return !visit.completed;
  if (filter === "done") return visit.completed;
  if (filter === "late_client") return visit.driverSteps?.client.status === "late";
  if (filter === "late_return") return visit.returnWaits.some((wait) => wait.status === "late");
  return true;
}

const endTime = new Intl.DateTimeFormat(REPORT_LOCALE, {
  timeZone: "Asia/Riyadh",
  hour: "numeric",
  minute: "2-digit",
});

/** "في الوقت المتوقع" / "أنهت متأخرة 20 د" / "أنهت مبكرة 25 د": her end tap against the expected end. */
export function serviceTimingVerdict(timing: ServiceTiming): {
  label: string;
  tone: "success" | "danger" | "warning" | "neutral";
} {
  if (timing.verdict === "unreliable") return { label: "ضُغط الإنهاء بعد ساعات", tone: "neutral" };
  if (timing.verdict === "late") {
    return { label: `أنهت متأخرة ${delayLabel(timing.varianceMinutes)}`, tone: "danger" };
  }
  if (timing.verdict === "early") {
    return { label: `أنهت مبكرة ${delayLabel(-timing.varianceMinutes)}`, tone: "warning" };
  }
  return { label: "في الوقت المتوقع", tone: "success" };
}

/** "المتوقع 1:30 PM · أنهت 1:52 PM" */
export function serviceTimingTimes(timing: ServiceTiming): string {
  return `الانتهاء المتوقع ${endTime.format(new Date(timing.expectedEndAt))} · أنهت ${endTime.format(new Date(timing.completedAt))}`;
}

export function completedWorkLabel(role: OperationsRole) {
  return role === "specialist" ? "الخدمات المكتملة" : "الطلبات المكتملة";
}
