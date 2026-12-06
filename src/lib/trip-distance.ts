/**
 * Kilometres a driver drove, read from the order's distance band.
 *
 * Kiara's districts are distance bands named «5كيلو», «8كيلو» … «50كيلو»:
 * the distance one way to the customer. A band's fare is the round trip and a
 * single leg is half (see `kiara_private.apply_district_trip_cost`), so the
 * kilometres follow the fare exactly:
 *   - one driver, round trip → he drives the band twice;
 *   - one way, or a return driver's leg → the band once.
 * An order with no band, or one of the older named districts with no number
 * in its name, has no distance: it is counted, not guessed.
 */

/** The number before «كيلو» / «كم» / «k» in a band's name, or null. */
export function districtKm(name: string | null | undefined): number | null {
  if (!name) return null;
  const digits = name.replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
  const match = digits.match(/(\d+(?:[.,]\d+)?)\s*(?:كيلو|كم|km|k)/i);
  if (!match) return null;
  const km = Number(match[1].replace(",", "."));
  return Number.isFinite(km) && km > 0 ? km : null;
}

/** Kilometres of one driver's leg of an order, or null when it has no band. */
export function legKm(
  bandKm: number | null,
  tripType: "one_way" | "round_trip",
  leg: "outbound" | "return",
): number | null {
  if (bandKm == null) return null;
  return leg === "outbound" && tripType === "round_trip" ? bandKm * 2 : bandKm;
}

export type DriverDistance = {
  /** Every leg he had in the range that carries a band. */
  km: number;
  /** The same, for legs he finished in the app. */
  completedKm: number;
  /** Legs with no band (no district, or a district with no kilometres). */
  unmeasuredTrips: number;
};

export function summarizeDriverDistance(
  legs: { tripKm: number | null; completed: boolean }[],
): DriverDistance {
  let km = 0;
  let completedKm = 0;
  let unmeasuredTrips = 0;
  for (const leg of legs) {
    if (leg.tripKm == null) {
      unmeasuredTrips += 1;
      continue;
    }
    km += leg.tripKm;
    if (leg.completed) completedKm += leg.tripKm;
  }
  return { km, completedKm, unmeasuredTrips };
}
