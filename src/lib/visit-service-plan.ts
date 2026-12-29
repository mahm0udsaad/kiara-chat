/**
 * What a specialist's message must say about the visit's services, compared
 * with Rekaz as it stands now.
 *
 * Pure on purpose: the dispatch code reads the rows, this decides, and the
 * tests can replay real visits without a database.
 */

export interface PlannedService {
  id?: string | null;
  sourceId?: string | null;
  name: string;
  minutes: number;
  startsAt: string;
  assignedSpecialistId?: string | null;
  /** The specialists Rekaz lists on this booking, as Rekaz spells them. */
  providers?: string[];
}

/** One Rekaz booking, live. */
export interface RekazServiceState {
  sourceId: string;
  name: string;
  minutes: number;
  startsAt: string;
  status: string | null;
  removed: boolean;
  providers: string[];
}

/** A booking on the same day that the order does not include yet. */
export interface MissingService {
  sourceId: string;
  name: string;
  minutes: number;
  startsAt: string;
  providers: string[];
}

export interface VisitReconciliation {
  /** Saved rows to rewrite with what Rekaz says now. */
  update: PlannedService[];
  /** Saved rows whose booking was cancelled or moved to another day. */
  remove: PlannedService[];
  /** Offered to the employee; never added without her choosing it. */
  missing: MissingService[];
  /** Arabic sentences for the employee, one per difference. */
  notices: string[];
}

/** A visit can cross midnight, so "another day" is a distance, not a date. */
const SAME_VISIT_MS = 12 * 60 * 60_000;

const clean = (name: string) => name.replace(/🍃/gu, "").replace(/\s+/g, " ").trim();

function sameInstant(a: string, b: string): boolean {
  return Date.parse(a) === Date.parse(b);
}

export function reconcileVisit(input: {
  arrivalAt: string;
  saved: PlannedService[];
  /** Live state of the saved bookings, by source id. */
  live: RekazServiceState[];
  /** The customer's other bookings that day which no order has claimed. */
  unclaimed: RekazServiceState[];
}): VisitReconciliation {
  const bySource = new Map(input.live.map((row) => [row.sourceId, row]));
  const result: VisitReconciliation = { update: [], remove: [], missing: [], notices: [] };
  const removalNotices: string[] = [];

  for (const service of input.saved) {
    const row = service.sourceId ? bySource.get(service.sourceId) : undefined;
    // Added by hand, or a booking we no longer hold: Rekaz has no say in it.
    if (!row) continue;
    if (row.removed || row.status === "Cancelled") {
      result.remove.push(service);
      removalNotices.push(`أُلغيت في ركاز وحُذفت من الرسالة: ${clean(service.name)}`);
      continue;
    }
    if (Math.abs(Date.parse(row.startsAt) - Date.parse(input.arrivalAt)) > SAME_VISIT_MS) {
      result.remove.push(service);
      removalNotices.push(`نُقلت في ركاز إلى يوم آخر وحُذفت من الرسالة: ${clean(service.name)}`);
      continue;
    }
    const name = row.name || service.name;
    const minutes = row.minutes > 0 ? row.minutes : service.minutes;
    const renamed = name !== service.name;
    const resized = minutes !== service.minutes;
    if (!renamed && !resized && sameInstant(row.startsAt, service.startsAt)) continue;
    result.update.push({ ...service, name, minutes, startsAt: row.startsAt, providers: row.providers });
    if (renamed) {
      result.notices.push(`تغيّرت الخدمة في ركاز: «${clean(service.name)}» أصبحت «${clean(name)}»`);
    }
    if (resized) {
      result.notices.push(
        `تغيّرت مدة «${clean(name)}» في ركاز من ${service.minutes} إلى ${minutes} دقيقة`,
      );
    }
  }

  // Every service gone means the visit itself was cancelled or moved. An empty
  // list would send a message with no work in it, so keep it and say so.
  if (result.remove.length && result.remove.length === input.saved.length) {
    result.remove = [];
    result.notices.push("كل خدمات هذه الزيارة أُلغيت أو نُقلت في ركاز. راجعي الحجز قبل الإرسال.");
  } else {
    result.notices.push(...removalNotices);
  }

  const known = new Set(input.saved.map((service) => service.sourceId).filter(Boolean));
  result.missing = input.unclaimed
    .filter(
      (row) =>
        !known.has(row.sourceId) &&
        !row.removed &&
        row.status === "Confirmed" &&
        Boolean(row.name) &&
        Math.abs(Date.parse(row.startsAt) - Date.parse(input.arrivalAt)) <= SAME_VISIT_MS,
    )
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
    .map(({ sourceId, name, minutes, startsAt, providers }) => ({
      sourceId,
      name,
      minutes,
      startsAt,
      providers,
    }));
  return result;
}

/** The first service's start and the order's arrival, when they disagree. */
export function arrivalNotice(
  arrivalAt: string,
  services: PlannedService[],
  format: (iso: string) => string,
): string | null {
  const starts = services
    .filter((service) => service.sourceId)
    .map((service) => Date.parse(service.startsAt))
    .filter(Number.isFinite);
  if (!starts.length) return null;
  const first = Math.min(...starts);
  if (Math.abs(first - Date.parse(arrivalAt)) < 15 * 60_000) return null;
  return `موعد الوصول في الطلب ${format(arrivalAt)}، وأول خدمة في ركاز ${format(
    new Date(first).toISOString(),
  )}. تأكدي من الوقت.`;
}

function normalizedName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLocaleLowerCase("ar");
}

/** Rekaz writes «جي جي» for the roster's «لاجيجي»; both are one person. */
export function isSamePerson(rekazName: string, rosterName: string): boolean {
  const a = normalizedName(rekazName);
  const b = normalizedName(rosterName);
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.endsWith(short);
}

export interface TeamMember {
  id: string;
  name: string;
}

export interface OwnedService {
  /** Names to print beside the service; empty means "whoever is coming". */
  owners: string[];
  /** Rekaz books this one for several people on the visit, so nobody owns it alone. */
  shared: boolean;
}

/**
 * Who performs each service.
 *
 * On a shared visit the employee's own split wins, and Rekaz fills in what she
 * left open. A lone specialist gets names only when Rekaz divides the visit
 * between her and someone else — that is the visit staffed by two separate
 * orders, where each used to receive the whole list as though it were hers.
 */
export function planServiceOwners(
  services: PlannedService[],
  team: TeamMember[],
): { owned: OwnedService[]; notices: string[] } {
  const notices: string[] = [];
  const onTeam = (service: PlannedService) =>
    team.filter((member) =>
      (service.providers ?? []).some((provider) => isSamePerson(provider, member.name)),
    );
  const strangers = (service: PlannedService) =>
    (service.providers ?? []).filter(
      (provider) => !team.some((member) => isSamePerson(provider, member.name)),
    );

  if (team.length > 1) {
    const owned = services.map((service): OwnedService => {
      const booked = onTeam(service);
      if (booked.length > 1) return { owners: booked.map((member) => member.name), shared: true };
      const chosen = team.find((member) => member.id === service.assignedSpecialistId);
      if (chosen) {
        const others = service.providers ?? [];
        if (others.length && !others.some((provider) => isSamePerson(provider, chosen.name))) {
          notices.push(
            `«${clean(service.name)}» مسندة إلى ${chosen.name}، وفي ركاز إلى ${others.join(" و")}.`,
          );
        }
        return { owners: [chosen.name], shared: false };
      }
      if (booked.length === 1) return { owners: [booked[0].name], shared: false };
      notices.push(`«${clean(service.name)}» بدون أخصائية محددة. اكتبي اسمها بجانب الخدمة.`);
      return { owners: [], shared: false };
    });
    return { owned, notices };
  }

  const [solo] = team;
  const nobody = services.map((): OwnedService => ({ owners: [], shared: false }));
  if (!solo) return { owned: nobody, notices };
  const hers = services.filter((service) => onTeam(service).length > 0);
  const elsewhere = services.filter(
    (service) => !onTeam(service).length && strangers(service).length > 0,
  );
  if (!elsewhere.length) return { owned: nobody, notices };

  const otherNames = [...new Set(elsewhere.flatMap(strangers))].join(" و");
  if (!hers.length) {
    // One person covering for another. Naming the absent one would only confuse.
    notices.push(`خدمات هذه الزيارة في ركاز مسندة إلى ${otherNames}، والطلب إلى ${solo.name}.`);
    return { owned: nobody, notices };
  }
  notices.push(
    `في ركاز: ${elsewhere.map((service) => `«${clean(service.name)}»`).join("، ")} مسندة إلى ${otherNames}. ` +
      `كتبنا اسم كل أخصائية بجانب خدمتها؛ إذا كانت ${solo.name} ستنفذ كل الخدمات فاحذفي الأسماء من الرسالة.`,
  );
  return {
    owned: services.map((service): OwnedService => {
      if (onTeam(service).length) return { owners: [solo.name], shared: false };
      return { owners: strangers(service), shared: false };
    }),
    notices,
  };
}
