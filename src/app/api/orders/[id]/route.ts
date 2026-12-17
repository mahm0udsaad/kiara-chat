import { NextResponse } from "next/server";
import {
  cancelDriverOrder,
  orderExists,
  specialistTeamErrorMessage,
  updateDriverOrder,
  type OrderPatch,
} from "@/lib/dispatch";
import { getKiaraSession } from "@/lib/tenant";
import { OperationalCommandError } from "@/lib/operational-commands";
import { canSeeTripCost } from "@/lib/orders-visibility";
import {
  DISTRICT_UNAVAILABLE_MESSAGE,
  isDistrictUnavailable,
  parseOrderDistrictId,
} from "@/lib/districts";
import type { TripType } from "@/lib/types";

const TRIP_TYPES: TripType[] = ["one_way", "round_trip"];
const MIN_MINUTES = 5;
const MAX_MINUTES = 8 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * PATCH /api/orders/[id] — edit a saved order from the details sheet.
 *
 * Any member may fix the details of a chat they can see; the driver's fare is
 * owner/manager-only, the same split the rest of the orders page uses.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getKiaraSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const patch: OrderPatch = {};
  const expectedVersion = Number(body?.expectedVersion);
  const idempotencyKey = String(body?.idempotencyKey ?? "").trim();
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return NextResponse.json(
      { error: "حدّثي الطلب ثم أعيدي المحاولة" },
      { status: 400 },
    );
  }
  if (!UUID.test(idempotencyKey)) {
    return NextResponse.json(
      { error: "معرّف العملية غير صحيح" },
      { status: 400 },
    );
  }

  if (body?.arrivalAt !== undefined) {
    const arrival = new Date(String(body.arrivalAt));
    if (Number.isNaN(arrival.getTime())) {
      return NextResponse.json({ error: "موعد الوصول غير صحيح" }, { status: 400 });
    }
    patch.arrivalAt = arrival.toISOString();
  }
  if (body?.customerLocation !== undefined) {
    const location = String(body.customerLocation).trim();
    if (!location) {
      return NextResponse.json({ error: "موقع الزبونة مطلوب" }, { status: 400 });
    }
    patch.customerLocation = location;
  }
  if (body?.durationMinutes !== undefined) {
    const minutes = Number(body.durationMinutes);
    if (!Number.isFinite(minutes) || minutes < MIN_MINUTES || minutes > MAX_MINUTES) {
      return NextResponse.json({ error: "مدة الجلسة غير صحيحة" }, { status: 400 });
    }
    patch.durationMinutes = Math.round(minutes);
  }
  if (body?.tripType !== undefined) {
    if (!TRIP_TYPES.includes(body.tripType as TripType)) {
      return NextResponse.json({ error: "نوع الرحلة غير صحيح" }, { status: 400 });
    }
    patch.tripType = body.tripType as TripType;
  }
  if (body?.specialistId !== undefined) {
    patch.specialistId = (String(body.specialistId ?? "").trim() || null) as string | null;
  }
  // Sent only when it changed, so an edit that leaves her alone still saves
  // on a database without the field.
  if (body?.secondSpecialistId !== undefined) {
    patch.secondSpecialistId =
      (String(body.secondSpecialistId ?? "").trim() || null) as string | null;
  }
  if (
    patch.secondSpecialistId &&
    patch.specialistId &&
    patch.secondSpecialistId === patch.specialistId
  ) {
    return NextResponse.json({ error: "اختاري أخصائيتين مختلفتين" }, { status: 400 });
  }
  const addedSpecialistMessage =
    typeof body?.secondSpecialistMessage === "string"
      ? body.secondSpecialistMessage.slice(0, 3000)
      : null;
  if (body?.driverId !== undefined) {
    patch.driverId = (String(body.driverId ?? "").trim() || null) as string | null;
  }
  if (body?.returnDriverId !== undefined) {
    patch.returnDriverId = (String(body.returnDriverId ?? "").trim() || null) as string | null;
  }
  if (body?.secondReturnDriverId !== undefined) {
    patch.secondReturnDriverId = (
      String(body.secondReturnDriverId ?? "").trim() || null
    ) as string | null;
  }
  if (body?.price !== undefined) {
    if (!canSeeTripCost(session)) {
      return NextResponse.json({ error: "تكلفة المشوار للمالكة فقط" }, { status: 403 });
    }
    const price = body.price === null || body.price === "" ? null : Number(body.price);
    if (price !== null && (!Number.isFinite(price) || price < 0)) {
      return NextResponse.json({ error: "الأجرة غير صحيحة" }, { status: 400 });
    }
    patch.price = price;
  }
  if (body?.returnPrice !== undefined) {
    if (!canSeeTripCost(session)) {
      return NextResponse.json({ error: "تكلفة العودة للمالكة فقط" }, { status: 403 });
    }
    const returnPrice = body.returnPrice === null || body.returnPrice === ""
      ? null
      : Number(body.returnPrice);
    if (returnPrice !== null && (!Number.isFinite(returnPrice) || returnPrice < 0)) {
      return NextResponse.json({ error: "أجرة العودة غير صحيحة" }, { status: 400 });
    }
    patch.returnPrice = returnPrice;
  }
  // Any member: the district is a fact about the address. Its fare is applied
  // by the database, which keeps the price itself admin-only.
  try {
    const districtId = parseOrderDistrictId(body?.districtId);
    if (districtId !== undefined) patch.districtId = districtId;
  } catch {
    return NextResponse.json({ error: "الحي غير صحيح" }, { status: 400 });
  }
  if (
    patch.returnDriverId &&
    patch.driverId &&
    patch.returnDriverId === patch.driverId
  ) {
    return NextResponse.json(
      { error: "سائق العودة يجب أن يكون مختلفًا عن سائق الذهاب" },
      { status: 400 },
    );
  }

  if (!Object.keys(patch).length) {
    return NextResponse.json({ error: "لا يوجد تعديل" }, { status: 400 });
  }

  try {
    // Any employee may act on any order: the schedule is shared work, and the
    // inbox's exclusive routing governs reading a chat, not dispatching a car.
    if (!(await orderExists(id))) {
      return NextResponse.json({ error: "الطلب غير موجود" }, { status: 404 });
    }

    const order = await updateDriverOrder(
      id,
      patch,
      {
        expectedVersion,
        idempotencyKey,
        actor: {
          userId: session.userId,
          teamMemberId: session.teamMemberId,
          role: session.role,
        },
      },
      { addedSpecialistMessage },
    );
    return NextResponse.json({
      ok: true,
      order: canSeeTripCost(session)
        ? order
        : { ...order, price: null, return_price: null },
    });
  } catch (error) {
    if (isDistrictUnavailable(error)) {
      return NextResponse.json({ error: DISTRICT_UNAVAILABLE_MESSAGE }, { status: 400 });
    }
    const teamError = specialistTeamErrorMessage(error);
    if (teamError) return NextResponse.json({ error: teamError }, { status: 400 });
    if (error instanceof OperationalCommandError && error.isConflict) {
      return NextResponse.json(
        {
          error: "عدّلت موظفة أخرى الطلب. تم إيقاف الحفظ لحماية بياناتها؛ حدّثي الطلب وراجعي التغيير.",
          code: error.code,
        },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "تعذّر حفظ التعديل" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getKiaraSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  try {
    if (!(await orderExists(id))) {
      return NextResponse.json({ error: "الطلب غير موجود" }, { status: 404 });
    }

    const order = await cancelDriverOrder(id, {
      actor: {
        userId: session.userId,
        teamMemberId: session.teamMemberId,
        role: session.role,
      },
    });

    return NextResponse.json({
      ok: true,
      order: canSeeTripCost(session) ? order : { ...order, price: null, return_price: null },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "تعذّر إلغاء الطلب" },
      { status: 500 },
    );
  }
}
