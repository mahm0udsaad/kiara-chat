/**
 * A specialist's working day as the owner counts it: from the start of her
 * first service to the end of her last, gaps included. Out at 10 in the
 * morning, last booking done at 10 at night, is twelve hours however few
 * bookings came between (Hanan, 21 Dec 2026).
 *
 * Only finished visits count. Each runs from her «بدء الخدمة» tap, else the
 * booked time, to her «إنهاء الخدمة» tap, else the booked end. An end tap
 * pressed hours late was forgotten (verdict "unreliable"), so the booked length
 * from her start stands in for it. A day belongs to the Riyadh date the first
 * visit started on.
 *
 * Pure and import-free, so the report, the screens and the tests share it.
 */

export type WorkSpanEvent = {
  visitKey: string;
  personIds: string[];
  arrivalAt: string;
  endsAt: string;
  completed: boolean;
  serviceTiming: {
    startedAt: string | null;
    expectedEndAt: string;
    completedAt: string;
    verdict: "on_time" | "late" | "early" | "unreliable";
  } | null;
};

export type WorkDay = {
  /** YYYY-MM-DD in Riyadh. */
  day: string;
  startAt: string;
  endAt: string;
  minutes: number;
  visits: number;
  /** Both ends of the day came from her own taps, not the bookings. */
  fromTaps: boolean;
};

export type WorkHoursSummary = {
  days: WorkDay[];
  totalMinutes: number;
  averageMinutes: number | null;
  longestMinutes: number | null;
};

const dayOf = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Riyadh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

type Visit = { startMs: number; endMs: number; startTapped: boolean; endTapped: boolean };

function visitOf(events: WorkSpanEvent[]): Visit | null {
  if (!events.some((event) => event.completed)) return null;
  const timing = events.find((event) => event.serviceTiming)?.serviceTiming ?? null;
  const booked = Math.min(...events.map((event) => Date.parse(event.arrivalAt)));
  const bookedEnd = Math.max(...events.map((event) => Date.parse(event.endsAt)));
  const tappedStart = timing?.startedAt ? Date.parse(timing.startedAt) : NaN;
  const startMs = Number.isFinite(tappedStart) ? tappedStart : booked;
  const reliableEnd = timing && timing.verdict !== "unreliable" ? Date.parse(timing.completedAt) : NaN;
  const endMs = Number.isFinite(reliableEnd)
    ? reliableEnd
    : timing
      ? Date.parse(timing.expectedEndAt)
      : bookedEnd;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  return {
    startMs,
    endMs,
    startTapped: Number.isFinite(tappedStart),
    endTapped: Number.isFinite(reliableEnd),
  };
}

export function workHoursOf(events: WorkSpanEvent[], personId: string): WorkHoursSummary {
  const byVisit = new Map<string, WorkSpanEvent[]>();
  for (const event of events) {
    if (!event.personIds.includes(personId)) continue;
    const group = byVisit.get(event.visitKey) ?? [];
    group.push(event);
    byVisit.set(event.visitKey, group);
  }
  const byDay = new Map<string, Visit[]>();
  for (const group of byVisit.values()) {
    const visit = visitOf(group);
    if (!visit) continue;
    const day = dayOf.format(new Date(visit.startMs));
    const visits = byDay.get(day) ?? [];
    visits.push(visit);
    byDay.set(day, visits);
  }
  const days = [...byDay.entries()]
    .map(([day, visits]): WorkDay => {
      const first = visits.reduce((a, b) => (b.startMs < a.startMs ? b : a));
      const last = visits.reduce((a, b) => (b.endMs > a.endMs ? b : a));
      return {
        day,
        startAt: new Date(first.startMs).toISOString(),
        endAt: new Date(last.endMs).toISOString(),
        minutes: Math.round((last.endMs - first.startMs) / 60_000),
        visits: visits.length,
        fromTaps: first.startTapped && last.endTapped,
      };
    })
    .sort((a, b) => a.day.localeCompare(b.day));
  const totalMinutes = days.reduce((sum, day) => sum + day.minutes, 0);
  return {
    days,
    totalMinutes,
    averageMinutes: days.length ? Math.round(totalMinutes / days.length) : null,
    longestMinutes: days.length ? Math.max(...days.map((day) => day.minutes)) : null,
  };
}
