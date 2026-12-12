"use client";

import { OrderServiceChanges } from "@/components/order-service-changes";
import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  CalendarCheck2,
  CalendarDays,
  Car,
  CheckCircle2,
  Clock3,
  ExternalLink,
  MapPin,
  RefreshCw,
  Send,
  UserRound,
  UserRoundPlus,
  Wallet,
} from "lucide-react";
import { OrderAuditPanel } from "@/components/audit-trail";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@/components/ui/toggle-group";
import { loadDispatchOptions } from "@/lib/dispatch-options-client";
import { fieldLegsOf } from "@/lib/field-timings";
import {
  districtFare,
  formatDuration,
  formatRelativeTime,
  locationLabel,
  locationLink,
  TRIP_TYPE_LABEL,
} from "@/lib/format";
import { phoneMatches } from "@/lib/phone";
import { riyadhDateInput, riyadhInputsToIso, riyadhTimeInput } from "@/lib/riyadh-time";
import { RekazReservations } from "@/components/rekaz-reservations";
import type { ReservationsSnapshot } from "@/lib/reservations";
import type { ReservationFollowUpMap } from "@/lib/reservation-follow-up";
import type {
  Driver,
  District,
  DriverOrderRow,
  DriverOrderStatus,
  Specialist,
  TripType,
} from "@/lib/types";

const ArabicCalendar = lazy(() =>
  import("@/components/arabic-calendar").then((module) => ({
    default: module.ArabicCalendar,
  }))
);
const loadDispatchDialog = () =>
  import("@/components/dispatch-dialog").then((module) => ({
    default: module.DispatchDialog,
  }));
const DispatchDialog = lazy(loadDispatchDialog);

const TZ = "Asia/Riyadh";
const DAY_FMT = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: TZ,
});
const TIME_FMT = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: TZ,
});
const DAY_KEY_FMT = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: TZ,
});

const dateOfKey = (key: string) => new Date(`${key}T12:00:00+03:00`);

type StatusFilter = "all" | DriverOrderStatus | "late";
type OrdersView = "daily" | "calendar" | "rekaz";

const STATUS_FILTERS: [StatusFilter, string][] = [
  ["all", "كل الحالات"],
  ["pending", "بانتظار التأكيد"],
  ["sent", "تم التأكيد"],
  ["failed", "تحتاج مراجعة"],
  ["late", "السائق متأخر"],
  ["cancelled", "ملغى"],
];

function isDriverLate(order: DriverOrderRow, now = Date.now()): boolean {
  if (!order.driver_id || order.driver_session?.started_at) return false;
  const arrival = new Date(order.arrival_at).getTime();
  // A short operational window avoids labeling old pre-feature history late.
  return now > arrival + 15 * 60_000 && now < arrival + 6 * 60 * 60_000;
}

function statusMeta(order: DriverOrderRow): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
} {
  if (order.status === "cancelled") {
    return { label: "ملغى", variant: "destructive" };
  }
  if (!order.driver_id) {
    return { label: "انتظار تأكيد الحجز", variant: "secondary" };
  }
  if (order.status === "sent") {
    return { label: "تم تأكيد الحجز", variant: "default" };
  }
  if (order.status === "failed") {
    return { label: "تعذّر تأكيد الحجز", variant: "destructive" };
  }
  return { label: "استلام البيانات", variant: "outline" };
}

/** Trip costs are the owner's alone; managers run orders without seeing them. */
const TripCostVisibility = createContext(false);

export function OrdersClient({
  initialOrders,
  isAdmin,
  canSeeTripCost = false,
  todayKey,
  reservationsSnapshot = null,
  initialReservationFollowUps = {},
}: {
  initialOrders: DriverOrderRow[];
  isAdmin: boolean;
  canSeeTripCost?: boolean;
  todayKey: string;
  reservationsSnapshot?: ReservationsSnapshot | null;
  initialReservationFollowUps?: ReservationFollowUpMap;
}) {
  const [orders, setOrders] = useState(initialOrders);
  // Reseed when the server sends a fresh list (router.refresh() after the
  // Rekaz tab creates an order) — otherwise the new order never appears.
  const [syncedOrders, setSyncedOrders] = useState(initialOrders);
  if (syncedOrders !== initialOrders) {
    setSyncedOrders(initialOrders);
    setOrders(initialOrders);
  }
  // Rekaz is the source of truth for the schedule, so its table is what /orders
  // opens on; the driver-order views sit behind it.
  const [view, setView] = useState<OrdersView>("rekaz");
  const [selectedDay, setSelectedDay] = useState(todayKey);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [driverId, setDriverId] = useState("all");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      const response = await fetch("/api/orders", { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data?.error ?? "تعذّر تحديث الطلبات");
        return;
      }
      setOrders((data.orders ?? []) as DriverOrderRow[]);
    } catch {
      setError("تعذّر تحديث الطلبات");
    } finally {
      setRefreshing(false);
    }
  }, []);

  // Also adds an order the list has not seen — the extra team's new order.
  const replaceOrder = useCallback((next: DriverOrderRow) => {
    setOrders((previous) =>
      previous.some((order) => order.id === next.id)
        ? previous.map((order) => (order.id === next.id ? next : order))
        : [...previous, next]
    );
  }, []);

  const driverOptions = useMemo(() => {
    const names = new Map<string, string>();
    for (const order of orders) {
      if (order.driver_id) {
        names.set(order.driver_id, order.driver_name ?? "سائق محذوف");
      }
    }
    return [...names].sort((a, b) => a[1].localeCompare(b[1], "ar"));
  }, [orders]);

  const matchesFilters = useCallback(
    (order: DriverOrderRow) => {
      if (status === "late" && !isDriverLate(order)) return false;
      if (status !== "all" && status !== "late" && order.status !== status) {
        return false;
      }
      if (driverId === "unassigned" && order.driver_id) return false;
      if (
        driverId !== "all" &&
        driverId !== "unassigned" &&
        order.driver_id !== driverId
      ) {
        return false;
      }
      return true;
    },
    [driverId, status]
  );

  const ordersByDay = useMemo(() => {
    const grouped = new Map<string, DriverOrderRow[]>();
    for (const order of orders) {
      const key = DAY_KEY_FMT.format(new Date(order.arrival_at));
      const rows = grouped.get(key);
      if (rows) rows.push(order);
      else grouped.set(key, [order]);
    }
    return grouped;
  }, [orders]);

  const dayRows = useMemo(
    () =>
      (ordersByDay.get(selectedDay) ?? [])
        .filter(matchesFilters)
        .toSorted((a, b) => a.arrival_at.localeCompare(b.arrival_at)),
    [matchesFilters, ordersByDay, selectedDay]
  );

  const searchRows = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return [];
    return orders.filter((order) => {
      if (!matchesFilters(order)) return false;
      // Phones are stored E.164 but get typed as "0502376231", so they match
      // on the normalized national number rather than as plain text.
      if (
        phoneMatches(order.customer_phone, normalized) ||
        phoneMatches(order.driver_phone, normalized)
      ) {
        return true;
      }
      return [
        order.driver_name,
        order.specialist_name,
        order.customer_name,
        order.customer_phone,
        order.driver_phone,
        order.customer_location,
      ]
        .filter(Boolean)
        .some((value) => (value as string).toLowerCase().includes(normalized));
    });
  }, [matchesFilters, orders, query]);

  const shown = query.trim() ? searchRows : dayRows;
  const stats = useMemo(() => {
    let sent = 0;
    let pending = 0;
    let failed = 0;
    let late = 0;
    let revenue = 0;
    for (const order of shown) {
      if (!order.driver_id || order.status === "pending") pending += 1;
      else if (order.status === "sent") sent += 1;
      else failed += 1;
      if (isDriverLate(order)) late += 1;
      revenue += order.price ?? 0;
    }
    return { total: shown.length, sent, pending, failed, late, revenue };
  }, [shown]);

  const bookedDates = useMemo(
    () => [...ordersByDay.keys()].map(dateOfKey),
    [ordersByDay]
  );
  const failedDates = useMemo(
    () =>
      [...ordersByDay.entries()]
        .filter(([, rows]) => rows.some((order) => order.status === "failed"))
        .map(([key]) => dateOfKey(key)),
    [ordersByDay]
  );

  const selectedLabel =
    selectedDay === todayKey ? "طلبات اليوم" : DAY_FMT.format(dateOfKey(selectedDay));

  return (
    <TripCostVisibility.Provider value={canSeeTripCost}>
    <div className="dashboard-page max-w-6xl">
      <div className="dashboard-page-header">
        <div>
          <h1>الطلبات</h1>
          <p>
            ابدئي بطلبات اليوم، أو افتحي التقويم لمراجعة الحجوزات القادمة وإرسال
            تفاصيل السائق في خطوتين واضحتين.
          </p>
        </div>
        <Button
          variant="outline"
          size="lg"
          className="min-h-11 shrink-0"
          onClick={refresh}
          disabled={refreshing}
        >
          {refreshing ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <RefreshCw data-icon="inline-start" />
          )}
          تحديث
        </Button>
      </div>

      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <StatCard icon={CalendarDays} label="كل الطلبات" value={stats.total} />
        <StatCard icon={Clock3} label="بانتظار التأكيد" value={stats.pending} />
        <StatCard icon={Send} label="تم تأكيدها" value={stats.sent} />
        <StatCard icon={AlertTriangle} label="تحتاج مراجعة" value={stats.failed} />
        <StatCard icon={Clock3} label="السائق متأخر" value={stats.late} />
        {canSeeTripCost ? (
          <StatCard
            icon={Wallet}
            label="إجمالي الأجرة"
            value={stats.revenue}
            suffix=" ر.س"
          />
        ) : null}
      </div>

      <Card className="mb-5">
        <CardHeader>
          <CardTitle>البحث والتصفية</CardTitle>
          <CardDescription>
            البحث يعرض النتائج من جميع الأيام، أما الفلاتر فتُطبّق على العرض الحالي.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="ابحثي بالزبونة أو الأخصائية أو السائق أو الموقع…"
            aria-label="البحث في الطلبات"
            className="min-h-11"
          />
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              type="single"
              value={status}
              onValueChange={(value) =>
                value && setStatus(value as StatusFilter)
              }
              variant="outline"
              spacing={1}
              className="flex-wrap"
              aria-label="تصفية حالة الطلب"
            >
              {STATUS_FILTERS.map(([value, label]) => (
                <ToggleGroupItem key={value} value={value} className="min-h-9">
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Select value={driverId} onValueChange={setDriverId}>
              <SelectTrigger className="min-h-9 min-w-40" aria-label="تصفية بالسائق">
                <SelectValue placeholder="كل السائقين" />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectGroup>
                  <SelectItem value="all">كل السائقين</SelectItem>
                  <SelectItem value="unassigned">دون سائق</SelectItem>
                  {driverOptions.map(([id, name]) => (
                    <SelectItem key={id} value={id}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {error ? (
        <Alert variant="destructive" className="mb-5">
          <AlertTriangle />
          <AlertTitle>تعذّر تحديث الطلبات</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {query.trim() ? (
        <OrdersGrid
          title={`نتائج البحث (${searchRows.length.toLocaleString("ar")})`}
          orders={searchRows}
          isAdmin={isAdmin}
          onUpdated={replaceOrder}
          emptyText="لا توجد طلبات مطابقة للبحث."
        />
      ) : (
        <Tabs
          value={view}
          onValueChange={(value) => setView(value as OrdersView)}
          className="gap-4"
        >
          <TabsList>
            <TabsTrigger value="rekaz" onClick={() => setView("rekaz")}>
              <CalendarCheck2 data-icon="inline-start" />
              حجوزات ركاز
            </TabsTrigger>
            <TabsTrigger value="daily" onClick={() => setView("daily")}>
              <Clock3 data-icon="inline-start" />
              العرض اليومي
            </TabsTrigger>
            <TabsTrigger value="calendar" onClick={() => setView("calendar")}>
              <CalendarDays data-icon="inline-start" />
              التقويم
            </TabsTrigger>
          </TabsList>

          <TabsContent value="daily">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">{selectedLabel}</h2>
                <p className="text-sm text-muted-foreground">
                  {dayRows.length.toLocaleString("ar")} حجز في هذا اليوم
                </p>
              </div>
              {selectedDay !== todayKey ? (
                <Button variant="outline" onClick={() => setSelectedDay(todayKey)}>
                  العودة إلى اليوم
                </Button>
              ) : null}
            </div>
            <OrdersGrid
              orders={dayRows}
              isAdmin={isAdmin}
              onUpdated={replaceOrder}
              emptyText={
                orders.length
                  ? "لا توجد حجوزات في هذا اليوم."
                  : "لا توجد حجوزات بعد. أنشئي أول حجز من زر «حجز» داخل المحادثة."
              }
            />
          </TabsContent>

          <TabsContent value="calendar">
            <div className="grid items-start gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
              <Card>
                <CardHeader>
                  <CardTitle>تقويم الحجوزات</CardTitle>
                  <CardDescription>
                    الأيام المعلّمة تحتوي حجوزات؛ الأحمر يعني وجود إرسال فاشل.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Suspense fallback={<Skeleton className="h-80 w-full" />}>
                    <ArabicCalendar
                      mode="single"
                      selected={dateOfKey(selectedDay)}
                      onSelect={(date) => {
                        if (date) setSelectedDay(DAY_KEY_FMT.format(date));
                      }}
                      modifiers={{ booked: bookedDates, failed: failedDates }}
                      modifiersClassNames={{
                        booked: "[&_button]:ring-1 [&_button]:ring-primary/30",
                        failed: "[&_button]:text-destructive [&_button]:ring-destructive/30",
                      }}
                      className="mx-auto w-full [--cell-size:2.75rem]"
                      captionLayout="dropdown"
                    />
                  </Suspense>
                </CardContent>
              </Card>

              <div>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-semibold">{selectedLabel}</h2>
                    <p className="text-sm text-muted-foreground">
                      اختاري أي حجز لعرض تفاصيله أو طلب السائق.
                    </p>
                  </div>
                  <Button variant="outline" onClick={() => setView("daily")}>
                    عرض القائمة
                  </Button>
                </div>
                <OrdersGrid
                  orders={dayRows}
                  isAdmin={isAdmin}
                  onUpdated={replaceOrder}
                  emptyText="لا توجد حجوزات في التاريخ المختار."
                />
              </div>
            </div>
          </TabsContent>

          <TabsContent value="rekaz">
            <RekazReservations
              snapshot={reservationsSnapshot}
              orders={orders}
              todayKey={todayKey}
              initialFollowUps={initialReservationFollowUps}
              isAdmin={isAdmin}
            />
          </TabsContent>
        </Tabs>
      )}
    </div>
    </TripCostVisibility.Provider>
  );
}

function OrdersGrid({
  title,
  orders,
  isAdmin,
  onUpdated,
  emptyText,
}: {
  title?: string;
  orders: DriverOrderRow[];
  isAdmin: boolean;
  onUpdated: (order: DriverOrderRow) => void;
  emptyText: string;
}) {
  if (!orders.length) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Car />
          </EmptyMedia>
          <EmptyTitle>لا توجد طلبات</EmptyTitle>
          <EmptyDescription>{emptyText}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <section className="flex flex-col gap-3">
      {title ? <h2 className="text-lg font-semibold">{title}</h2> : null}
      <ul className="grid gap-3 lg:grid-cols-2">
        {orders.map((order) => (
          <OrderCard
            key={order.id}
            order={order}
            isAdmin={isAdmin}
            onUpdated={onUpdated}
          />
        ))}
      </ul>
    </section>
  );
}

function OrderCard({
  order,
  isAdmin,
  onUpdated,
}: {
  order: DriverOrderRow;
  isAdmin: boolean;
  onUpdated: (order: DriverOrderRow) => void;
}) {
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [resending, setResending] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const arrival = new Date(order.arrival_at);
  const status = statusMeta(order);
  const mapsLink = locationLink(order.customer_location);
  const driverLate = isDriverLate(order);

  const resend = useCallback(async () => {
    setResending(true);
    setNote(null);
    try {
      const response = await fetch(`/api/orders/${order.id}/resend`, {
        method: "POST",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setNote({ ok: false, text: data?.error ?? "تعذّر إرسال التنبيه" });
        return;
      }
      onUpdated(data.order as DriverOrderRow);
      // The order has been in their app since it was assigned, so this reports
      // only on the nudges: the WhatsApp copy and the push. Either landing is
      // enough — the point is that he now knows, not which pipe carried it.
      setNote(
        data.sent
          ? { ok: true, text: "تم إرسال الطلب للسائق والأخصائية مرة أخرى." }
          : {
              ok: false,
              text: "لم يصل التنبيه ولا رسالة واتساب. الطلب ما زال ظاهرًا في تطبيقهما.",
            }
      );
    } catch {
      setNote({ ok: false, text: "تعذّر إعادة الإرسال" });
    } finally {
      setResending(false);
    }
  }, [onUpdated, order.id]);

  const [addingTeam, setAddingTeam] = useState(false);
  const addTeam = useCallback(async () => {
    if (!window.confirm("إرسال أخصائية وسائق إضافيين لنفس الزيارة؟ سيُنشأ طلب جديد بنفس الموعد والموقع.")) {
      return;
    }
    setAddingTeam(true);
    setNote(null);
    try {
      const response = await fetch(`/api/orders/${order.id}/extra-team`, {
        method: "POST",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setNote({ ok: false, text: data?.error ?? "تعذّر إنشاء طلب الفريق الإضافي" });
        return;
      }
      onUpdated(data.order as DriverOrderRow);
      setNote({
        ok: true,
        text: "تم إنشاء طلب جديد لنفس الزيارة — اضغطي «طلب سائق» عليه لاختيار الأخصائية والسائق.",
      });
    } catch {
      setNote({ ok: false, text: "تعذّر إنشاء طلب الفريق الإضافي" });
    } finally {
      setAddingTeam(false);
    }
  }, [onUpdated, order.id]);

  return (
    <li>
      <Card className="h-full">
        <CardHeader>
          <CardTitle>
            {TIME_FMT.format(arrival)} · {order.customer_name ?? "زبونة"}
          </CardTitle>
          <CardDescription>
            {formatDuration(order.duration_minutes)} · {TRIP_TYPE_LABEL[order.trip_type]}
          </CardDescription>
          <CardAction>
            <Badge variant={status.variant}>{status.label}</Badge>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-start gap-2 text-sm">
            <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            {mapsLink ? (
              <a
                href={mapsLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-primary underline underline-offset-4"
              >
                {locationLabel(order.customer_location)}
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            ) : (
              <span className="break-words">{order.customer_location}</span>
            )}
          </div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <UserRound className="size-4" aria-hidden="true" />
            {[order.specialist_name, order.second_specialist_name]
              .filter(Boolean)
              .join(" و ") || "لم تُحدد الأخصائية بعد"}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {driverLate ? <Badge variant="destructive">السائق متأخر</Badge> : null}
            {order.driver_session?.completed_at ? (
              <Badge variant="outline">انتهت رحلة السائق</Badge>
            ) : order.driver_session?.started_at ? (
              <Badge variant="secondary">السائق في الطريق</Badge>
            ) : null}
            {order.specialist_session?.completed_at ? (
              <Badge variant="default">انتهت الجلسة</Badge>
            ) : order.specialist_session?.started_at ? (
              <Badge variant="secondary">الجلسة جارية</Badge>
            ) : null}
          </div>
          {note ? (
            <Alert variant={note.ok ? "default" : "destructive"}>
              {note.ok ? <CheckCircle2 /> : <AlertTriangle />}
              <AlertDescription>{note.text}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
        <CardFooter className="justify-between gap-2">
          <Button variant="ghost" onClick={() => setDetailsOpen(true)}>
            المزيد من التفاصيل
          </Button>
          {!order.driver_id ? (
            <Button
              onClick={() => setDispatchOpen(true)}
              onPointerEnter={() => {
                void loadDispatchOptions();
                void loadDispatchDialog();
              }}
              onFocus={() => {
                void loadDispatchOptions();
                void loadDispatchDialog();
              }}
            >
              <Car data-icon="inline-start" />
              طلب سائق
            </Button>
          ) : (
            <Button
              variant={order.status === "failed" ? "default" : "outline"}
              onClick={resend}
              disabled={resending}
            >
              {resending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <Send data-icon="inline-start" />
              )}
              إعادة الإرسال
            </Button>
          )}
          {order.driver_id && order.status !== "cancelled" ? (
            <Button
              variant="outline"
              onClick={addTeam}
              disabled={addingTeam}
              // A colleague in the same car is added from the details sheet;
              // this one is a second car and costs the driver run a trip.
              title="بسيارة وسائق آخر. لأخصائية معها في نفس السيارة: افتحي تفاصيل الحجز"
            >
              {addingTeam ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <UserRoundPlus data-icon="inline-start" />
              )}
              فريق إضافي
            </Button>
          ) : null}
        </CardFooter>
      </Card>

      <OrderDetailsSheet
        order={order}
        isAdmin={isAdmin}
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        onUpdated={onUpdated}
      />
      {dispatchOpen ? (
        <Suspense fallback={null}>
          <DispatchDialog
            order={order}
            open
            onOpenChange={setDispatchOpen}
            onUpdated={onUpdated}
          />
        </Suspense>
      ) : null}
    </li>
  );
}

/** Native date/time inputs speak local wall-clock — the salon's own timezone. */
// Riyadh clock, not the browser's: staff in Cairo are an hour behind in winter.
const toDateInput = riyadhDateInput;
const toTimeInput = riyadhTimeInput;
const DURATION_PRESETS = [30, 45, 60, 90, 120] as const;

/**
 * Everything the booking sheet collected, editable afterwards: plans move, a
 * customer sends a better pin, a driver swaps out. An edit shows up in the
 * field team's app on their next refresh; the card's "إعادة الإرسال" is the
 * deliberate way to tell them a change happened now.
 */
function OrderDetailsSheet({
  order,
  isAdmin,
  open,
  onOpenChange,
  onUpdated,
}: {
  order: DriverOrderRow;
  isAdmin: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: (order: DriverOrderRow) => void;
}) {
  const arrival = new Date(order.arrival_at);
  const status = statusMeta(order);
  const canSeeTripCost = useContext(TripCostVisibility);

  const [date, setDate] = useState(() => toDateInput(arrival));
  const [time, setTime] = useState(() => toTimeInput(arrival));
  const [location, setLocation] = useState(order.customer_location);
  const [duration, setDuration] = useState(String(order.duration_minutes));
  const [tripType, setTripType] = useState<TripType>(order.trip_type);
  const [specialistId, setSpecialistId] = useState(order.specialist_id ?? "");
  const [secondSpecialistId, setSecondSpecialistId] = useState(
    order.second_specialist_id ?? "",
  );
  const [addedSpecialistMessage, setAddedSpecialistMessage] = useState(
    order.specialist_note ?? "",
  );
  const [driverId, setDriverId] = useState(order.driver_id ?? "");
  const [districtId, setDistrictId] = useState(order.district_id ?? "");
  const [districts, setDistricts] = useState<District[]>([]);
  const [specialists, setSpecialists] = useState<Specialist[]>([]);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [saving, setSaving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const handleCancel = async () => {
    if (!window.confirm("هل أنتِ متأكدة من إلغاء هذا الطلب؟ سيتم إرسال إشعار بذلك إلى السائق والأخصائية.")) {
      return;
    }
    setCancelling(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${order.id}`, { method: "DELETE" });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload?.error || "تعذّر إلغاء الطلب");
      }
      if (payload.order) {
        onUpdated(payload.order);
        onOpenChange(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر إلغاء الطلب");
    } finally {
      setCancelling(false);
    }
  };

  const seed = useCallback(() => {
    const next = new Date(order.arrival_at);
    setDate(toDateInput(next));
    setTime(toTimeInput(next));
    setLocation(order.customer_location);
    setDuration(String(order.duration_minutes));
    setTripType(order.trip_type);
    setSpecialistId(order.specialist_id ?? "");
    setSecondSpecialistId(order.second_specialist_id ?? "");
    setAddedSpecialistMessage(order.specialist_note ?? "");
    setDriverId(order.driver_id ?? "");
    setDistrictId(order.district_id ?? "");
    setError(null);
    setSaved(false);
  }, [order]);

  // Re-seed once per opening, so the sheet never shows a stale edit from a
  // previous visit (or values the dispatch dialog changed in the meantime) —
  // and never overwrites what is being typed while it stays open.
  const seededRef = useRef(false);
  useEffect(() => {
    if (!open) {
      seededRef.current = false;
      return;
    }
    if (seededRef.current) return;
    seededRef.current = true;
    seed();
  }, [open, seed]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadDispatchOptions()
      .then((options) => {
        if (cancelled) return;
        setSpecialists(options.specialists);
        setDrivers(options.drivers);
        setDistricts(options.districts ?? []);
      })
      .catch(() => {
        if (!cancelled) setError("تعذّر تحميل الأخصائيات والسائقين");
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const arrivalIso = useMemo(() => riyadhInputsToIso(date, time), [date, time]);

  const legs = fieldLegsOf(order.field_progress, order.sent_at);

  // A colleague added to a visit already sent is told: the push always, and
  // the WhatsApp copy below exactly as written.
  const secondChanged = (secondSpecialistId || null) !== (order.second_specialist_id ?? null);
  const addingSpecialist =
    (order.status === "sent" || order.dispatch_state === "sent") &&
    Boolean(secondSpecialistId) &&
    secondChanged;

  const dirty =
    secondChanged ||
    (arrivalIso !== null && arrivalIso !== new Date(order.arrival_at).toISOString()) ||
    location.trim() !== order.customer_location ||
    Number(duration) !== order.duration_minutes ||
    tripType !== order.trip_type ||
    (specialistId || null) !== order.specialist_id ||
    (driverId || null) !== order.driver_id ||
    (districtId || null) !== (order.district_id ?? null);

  const save = useCallback(async () => {
    setError(null);
    if (!arrivalIso) return setError("موعد الوصول غير صحيح");
    if (!location.trim()) return setError("موقع الزبونة مطلوب");
    const minutes = Number(duration);
    if (!Number.isFinite(minutes) || minutes < 5) return setError("مدة الجلسة غير صحيحة");
    if (secondSpecialistId && !specialistId) {
      return setError("حددي الأخصائية الأولى قبل إضافة أخصائية ثانية");
    }
    if (secondSpecialistId && secondSpecialistId === specialistId) {
      return setError("اختاري أخصائيتين مختلفتين");
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/orders/${order.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          arrivalAt: arrivalIso,
          customerLocation: location.trim(),
          durationMinutes: minutes,
          tripType,
          specialistId: specialistId || null,
          // Only when changed: an API without the field refuses any edit
          // that carries it.
          ...(secondChanged ? { secondSpecialistId: secondSpecialistId || null } : {}),
          ...(addingSpecialist
            ? { secondSpecialistMessage: addedSpecialistMessage.trim() }
            : {}),
          driverId: driverId || null,
          expectedVersion: order.version,
          idempotencyKey: crypto.randomUUID(),
          // Only when changed: choosing a district re-prices the trip.
          ...((districtId || null) !== (order.district_id ?? null)
            ? { districtId: districtId || null }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return setError(data?.error ?? "تعذّر حفظ التعديل");
      onUpdated(data.order as DriverOrderRow);
      setSaved(true);
    } catch {
      setError("تعذّر حفظ التعديل");
    } finally {
      setSaving(false);
    }
  }, [
    arrivalIso,
    location,
    duration,
    tripType,
    specialistId,
    secondChanged,
    secondSpecialistId,
    addingSpecialist,
    addedSpecialistMessage,
    driverId,
    districtId,
    order.district_id,
    order.id,
    order.version,
    onUpdated,
  ]);

  // Presets cover the usual sessions; an order booked at some other length
  // keeps its own chip rather than being rounded into one of ours.
  const durations = useMemo(() => {
    const values = new Set<number>(DURATION_PRESETS);
    values.add(order.duration_minutes);
    return [...values].sort((a, b) => a - b);
  }, [order.duration_minutes]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>تفاصيل الحجز</SheetTitle>
          <SheetDescription>{DAY_FMT.format(arrival)}</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-4 overflow-y-auto px-4 pb-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xl font-semibold tabular-nums">
              {TIME_FMT.format(arrival)}
            </span>
            <Badge variant={status.variant}>{status.label}</Badge>
          </div>

          <DetailRow label="الزبونة">
            {order.customer_name ?? "—"} · <span dir="ltr">{order.customer_phone}</span>
          </DetailRow>

          <Separator />

          <OrderServiceChanges key={order.id} orderId={order.id} onApproved={() => onOpenChange(false)} />
          <Separator />

          <FieldGroup>
            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel htmlFor={`date-${order.id}`}>يوم الموعد</FieldLabel>
                <Input
                  id={`date-${order.id}`}
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="min-h-11"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`time-${order.id}`}>وقت الوصول</FieldLabel>
                <Input
                  id={`time-${order.id}`}
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  className="min-h-11"
                />
              </Field>
            </div>

            <Field>
              <FieldLabel htmlFor={`location-${order.id}`}>موقع الزبونة</FieldLabel>
              <Input
                id={`location-${order.id}`}
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="الرابط أو العنوان"
                className="min-h-11"
              />
            </Field>

            <Field>
              <FieldLabel>مدة الجلسة</FieldLabel>
              <ToggleGroup
                type="single"
                value={duration}
                onValueChange={(value) => value && setDuration(value)}
                variant="outline"
                spacing={1}
                className="flex-wrap"
                aria-label="مدة الجلسة"
              >
                {durations.map((minutes) => (
                  <ToggleGroupItem key={minutes} value={String(minutes)} className="min-h-10">
                    {minutes} د
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Field>

            <Field>
              <FieldLabel>نوع الرحلة</FieldLabel>
              <ToggleGroup
                type="single"
                value={tripType}
                onValueChange={(value) => value && setTripType(value as TripType)}
                variant="outline"
                spacing={1}
                className="w-full"
                aria-label="نوع الرحلة"
              >
                <ToggleGroupItem value="one_way" className="min-h-10 flex-1">
                  ذهاب فقط
                </ToggleGroupItem>
                <ToggleGroupItem value="round_trip" className="min-h-10 flex-1">
                  ذهاب وعودة
                </ToggleGroupItem>
              </ToggleGroup>
            </Field>

            <Field>
              <FieldLabel htmlFor={`specialist-${order.id}`}>الأخصائية</FieldLabel>
              <Select
                value={specialistId || "none"}
                onValueChange={(value) => {
                  const next = value === "none" ? "" : value;
                  setSpecialistId(next);
                  if (next && next === secondSpecialistId) setSecondSpecialistId("");
                }}
              >
                <SelectTrigger id={`specialist-${order.id}`} className="min-h-11 w-full">
                  <SelectValue placeholder="لم تُحدد" />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="none">لم تُحدد</SelectItem>
                    {specialists.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.full_name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor={`second-specialist-${order.id}`}>
                أخصائية ثانية (اختياري)
              </FieldLabel>
              <Select
                value={secondSpecialistId || "none"}
                onValueChange={(value) => setSecondSpecialistId(value === "none" ? "" : value)}
              >
                <SelectTrigger id={`second-specialist-${order.id}`} className="min-h-11 w-full">
                  <SelectValue placeholder="بدون" />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="none">بدون</SelectItem>
                    {specialists
                      .filter((item) => item.id !== specialistId)
                      .map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.full_name}
                        </SelectItem>
                      ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                تركب مع نفس السائق في نفس الرحلة، فلا تُحسب له رحلة إضافية.
              </FieldDescription>
            </Field>

            {addingSpecialist ? (
              <Field>
                <FieldLabel htmlFor={`second-specialist-message-${order.id}`}>
                  رسالة الأخصائية الثانية على واتساب
                </FieldLabel>
                <Textarea
                  id={`second-specialist-message-${order.id}`}
                  value={addedSpecialistMessage}
                  onChange={(event) => setAddedSpecialistMessage(event.target.value)}
                  maxLength={3000}
                  rows={6}
                  placeholder="تفاصيل الموعد كما ستصلها"
                />
                <FieldDescription>
                  تصلها هذه الرسالة كما هي مع إشعار في التطبيق. اتركيها فارغة ليصلها الإشعار فقط.
                </FieldDescription>
              </Field>
            ) : null}

            <Field>
              <FieldLabel htmlFor={`driver-${order.id}`}>السائق</FieldLabel>
              <Select
                value={driverId || "none"}
                onValueChange={(value) => setDriverId(value === "none" ? "" : value)}
              >
                <SelectTrigger id={`driver-${order.id}`} className="min-h-11 w-full">
                  <SelectValue placeholder="لم يُحدد" />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="none">لم يُحدد</SelectItem>
                    {drivers.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.full_name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {order.driver_phone ? (
                <FieldDescription dir="ltr" className="text-start">
                  {order.driver_phone}
                </FieldDescription>
              ) : null}
            </Field>

            <Field>
              <FieldLabel htmlFor={`district-${order.id}`}>الحي (اختياري)</FieldLabel>
              <Select
                value={districtId || "none"}
                onValueChange={(value) => setDistrictId(value === "none" ? "" : value)}
              >
                <SelectTrigger id={`district-${order.id}`} className="min-h-11 w-full">
                  <SelectValue placeholder="بدون حي" />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="none">بدون حي</SelectItem>
                    {/* An archived district stays visible on the order that uses it. */}
                    {order.district_id && !districts.some((item) => item.id === order.district_id) ? (
                      <SelectItem value={order.district_id}>
                        {order.district_name ?? "حي مؤرشف"}
                      </SelectItem>
                    ) : null}
                    {districts.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {canSeeTripCost && item.trip_price != null
                          ? `${item.name} — ${districtFare(item.trip_price, tripType)} ر.س`
                          : item.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                {canSeeTripCost
                  ? order.price == null
                    ? "تكلفة المشوار تُحسب تلقائيًا من الحي، والذهاب فقط بنصف السعر. بدون حي لا تُسجل تكلفة."
                    : `تكلفة المشوار الحالية: ${order.price} ر.س${
                        order.return_price != null ? ` · العودة: ${order.return_price} ر.س` : ""
                      }`
                  : "تكلفة المشوار تُحسب تلقائيًا من الحي."}
              </FieldDescription>
            </Field>

            {error ? <FieldError>{error}</FieldError> : null}
          </FieldGroup>

          {/* What each leg of the visit actually cost. Measured from the
              field team's own confirmations, so it only appears once they
              have started confirming. */}
          {legs.length ? (
            <div className="space-y-2 rounded-xl border bg-[var(--surface)] p-3">
              <p className="text-xs text-muted-foreground">توقيت المراحل</p>
              <dl className="space-y-1.5">
                {legs.map((leg) => (
                  <div key={leg.key} className="flex items-center justify-between gap-3">
                    <dt className="text-sm text-muted-foreground">{leg.label}</dt>
                    <dd className="text-sm font-medium tabular-nums">
                      {leg.minutes >= 120
                        ? `${Math.floor(leg.minutes / 60)} س ${leg.minutes % 60 || ""} ${leg.minutes % 60 ? "د" : ""}`.trim()
                        : `${leg.minutes} د`}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}

          {order.status === "sent" && dirty ? (
            <Alert>
              <AlertTriangle />
              <AlertDescription>
                هذا الطلب مُسند بالفعل — بعد الحفظ أرسلي التنبيه ليعرف السائق بالتحديث.
              </AlertDescription>
            </Alert>
          ) : null}
          {saved && !dirty ? (
            <Alert>
              <CheckCircle2 />
              <AlertDescription>حُفظ التعديل.</AlertDescription>
            </Alert>
          ) : null}

          <div className="flex gap-2">
            <Button onClick={save} disabled={saving || cancelling || !dirty} className="flex-1">
              {saving ? <Spinner data-icon="inline-start" /> : null}
              {saving ? "جارٍ الحفظ…" : "حفظ التعديل"}
            </Button>
            {order.status !== "cancelled" ? (
              <Button
                variant="destructive"
                onClick={handleCancel}
                disabled={saving || cancelling}
              >
                {cancelling ? <Spinner data-icon="inline-start" /> : null}
                {cancelling ? "جارٍ الإلغاء…" : "إلغاء الطلب"}
              </Button>
            ) : null}
          </div>

          <Separator />
          <p className="text-xs text-muted-foreground">
            أُنشئ {formatRelativeTime(order.created_at)}
            {order.sent_at ? ` · أُرسل ${formatRelativeTime(order.sent_at)}` : ""}
          </p>
          <EditedLine order={order} className="-mt-2 text-xs text-muted-foreground" />

          {/* "عُدّل بواسطة" above names the last editor only. The owner needs
              the whole chain — who raised it, who changed what, who sent it,
              and every field step — so it lives one click away, hers alone. */}
          {isAdmin ? <OrderAuditPanel orderId={order.id} /> : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * "عُدّل بواسطة سارة · قبل ساعة" — only once an edit has actually happened.
 * `updated_at` starts life equal to `created_at`, and rows edited before the
 * `updated_by` column existed have no author to name.
 */
function EditedLine({
  order,
  className,
}: {
  order: DriverOrderRow;
  className?: string;
}) {
  const editedAt = order.updated_at;
  if (!editedAt) return null;
  const changed =
    new Date(editedAt).getTime() - new Date(order.created_at).getTime() > 1000;
  if (!changed) return null;
  return (
    <p className={className}>
      عُدّل بواسطة {order.updated_by_name ?? "أحد الموظفين"} ·{" "}
      {formatRelativeTime(editedAt)}
    </p>
  );
}

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm">{children}</dd>
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  suffix = "",
}: {
  icon: typeof CalendarDays;
  label: string;
  value: number;
  suffix?: string;
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription className="flex items-center gap-2">
          <Icon />
          {label}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <p className="text-2xl font-semibold tabular-nums">
          {value.toLocaleString("ar")}
          {suffix ? <span className="text-sm font-normal">{suffix}</span> : null}
        </p>
      </CardContent>
    </Card>
  );
}
