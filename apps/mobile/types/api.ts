export type StaffRole = "admin" | "agent" | "specialist" | "driver";

export type OrderStatus = "pending" | "sent" | "failed" | "cancelled";

export type TripType = "one_way" | "round_trip";

export type CsStatus = "open" | "waiting" | "resolved";

export type ContactOutcome = "booked" | "not_booked" | "no_reply";

export type BookingStage =
  | "collecting_details"
  | "awaiting_confirmation"
  | "booking_confirmed"
  | "invoice_required"
  | "in_progress"
  | "completed";

export type LabelColor =
  | "slate"
  | "red"
  | "amber"
  | "emerald"
  | "blue"
  | "indigo"
  | "fuchsia"
  | "rose";

export type ConversationLabel = {
  id: string;
  name: string;
  color: LabelColor;
};

export type BootstrapResponse = {
  apiVersion: 1;
  session: {
    userId: string;
    email: string | null;
    role: StaffRole;
    isOwner: boolean;
    teamMemberId: string | null;
    fieldStaffAccountId: string | null;
    rosterId: string | null;
    displayName: string | null;
    nationality: string | null;
    preferredLanguage: string | null;
  };
  capabilities: {
    canTakeConversations: boolean;
    canManageTeam: boolean;
    canViewOrderPrices: boolean;
    canViewReports: boolean;
    /** Admins add, price and remove districts. Absent on older API builds. */
    canManageDistricts?: boolean;
  };
  inbox: {
    dangerAfterSeconds: number;
    views: { id: InboxView; label: string }[];
  };
  bookingStages: { id: BookingStage; label: string }[];
  agents: { id: string; fullName: string | null; email: string | null }[];
  labels: ConversationLabel[];
  savedReplies: SavedReply[];
};

/** A canned reply the team keeps for the questions that repeat. */
export type SavedReply = {
  id: string;
  title: string;
  body: string;
};

export type InboxView =
  | "all"
  | "today"
  | "new"
  | "mine"
  | "unassigned"
  | "specialists"
  | "drivers"
  | "groups"
  | "danger";

export type ConversationSummary = {
  id: string;
  customer_name: string | null;
  customer_phone: string;
  status: "active" | "resolved" | "escalated";
  started_at: string;
  last_message_at: string;
  last_inbound_at: string | null;
  assigned_to: string | null;
  unread_count: number | null;
  csStatus: CsStatus;
  /**
   * Somebody answered from the phone's WhatsApp app rather than from here.
   * Optional: older API builds don't send it.
   */
  handledOnWhatsApp?: boolean;
  /**
   * A WhatsApp group rather than a person. Optional: older API builds never
   * send groups at all, so an absent flag correctly means "not a group".
   */
  isGroup?: boolean;
  bookingStage: BookingStage | null;
  contactOutcome: ContactOutcome | null;
  dangerMinutes: number | null;
  /** Every label currently assigned to the conversation. */
  labels?: ConversationLabel[];
  /**
   * The last line of the thread, for the list row. Absent on older API builds
   * — the row falls back to the number rather than showing an empty line.
   */
  lastMessage?: ConversationPreview | null;
};

/** The newest message in a thread, as the inbox list renders it. */
export type ConversationPreview = {
  at: string;
  role: "customer" | "agent" | "system";
  /** Who spoke, in a group. Absent on a 1:1 chat — there it is the customer. */
  participantName?: string | null;
  messageType: string;
  text: string;
  deliveryStatus: string | null;
};

/** One stored attachment on a message, as the engine and composer record it. */
export type MediaSlot = {
  storage_path: string | null;
  content_type: string;
  size_bytes: number | null;
  original_filename?: string | null;
  /** "stored" is the only state with bytes behind it. */
  delivery_status?: "stored" | "too_large" | "failed" | string;
  /** Provider URL kept when the ingest fetch failed, so it can be retried. */
  source_url?: string | null;
  fetch_error?: string | null;
};

/** The durable invoice/receipt attached to the booking workflow. */
export type BookingReceipt = {
  storagePath: string;
  contentType: string;
  sizeBytes: number | null;
  originalFilename: string | null;
  uploadedAt: string;
};

export type ConversationMessage = {
  id: string;
  conversation_id: string;
  role: "customer" | "agent" | "system";
  content: string;
  /** text | image | audio | voice | video | document | location | … */
  message_type: string;
  metadata?: { media?: MediaSlot[] } & Record<string, unknown> | null;
  delivery_status?: string | null;
  created_at: string;
};

/** A service or package from the spa's price list. */
export type CatalogItem = {
  id: string;
  name: string;
  description: string;
  price: number | null;
  currency: string;
  category: string;
  imageUrl: string | null;
  isAvailable: boolean;
};

/** The refinements that narrow whichever inbox view is open. */
export type ConversationFilters = {
  status: CsStatus | null;
  contactOutcome: ContactOutcome | null;
  section: ConversationSection | null;
  labelId: string | null;
  /** Where the booking stands — مرحلة متابعة الحجز, as filed on the thread. */
  bookingStage: BookingStage | null;
  /** Who has dealt with the thread so far — المتابعة. */
  handling: ConversationHandling | null;
  /** Riyadh calendar day (YYYY-MM-DD) of the thread's latest activity. */
  date: string | null;
};

/**
 * The three ways a thread gets left behind, as the salon names them:
 * answered from the WhatsApp app instead of here, never opened at all, or
 * opened and then claimed by nobody.
 */
export type ConversationHandling = "whatsapp" | "unread" | "read_unclaimed";

/** قسم الطلبات / قسم الردود / قسم الشكاوى — how the team files a thread. */
export type ConversationSection = "orders" | "replies" | "complaints";

export type InternalNote = {
  id: string;
  body: string;
  author_user_id: string | null;
  created_at: string;
};

/** Booking details the assistant collected, still waiting on a human. */
export type BookingRequest = {
  status: "pending";
  summary: string;
  service: string;
  time: string;
  location: string;
  /** ISO — when the assistant captured it. */
  at: string;
};

/** Where the customer already said she is, best evidence first. */
export type SharedLocation = {
  /** One line, ready to drop into the order's location field. */
  value: string;
  url: string | null;
  label: string | null;
  source: "pin" | "link" | "text";
  at: string;
};

export type ConversationDetail = {
  conversation: ConversationSummary & {
    reminderConfirmation: ReminderConfirmation | null;
    labelIds: string[];
    /** Detail-only; older API builds omit both. */
    section?: ConversationSection | null;
    routedTo?: string | null;
    /** Detail-only; older API builds omit it. */
    bookingRequest?: BookingRequest | null;
    /** Detail-only; older API builds omit it. */
    bookingReceipt?: BookingReceipt | null;
  };
  messages: ConversationMessage[];
  /** Detail-only; older API builds omit it. */
  sharedLocation?: SharedLocation | null;
  hasMore: boolean;
  nextBefore: string | null;
};

export type ConversationMessagesPage = {
  conversationId: string;
  messages: ConversationMessage[];
  hasMore: boolean;
  nextBefore: string | null;
};

/** What the chat screen's booking sheet sends to confirm an appointment. */
export type CreateOrderInput = {
  arrivalAt: string;
  customerLocation: string;
  durationMinutes: number;
  tripType: TripType;
  /** Optional. Prices the trip; without it the order starts with no cost. */
  districtId?: string | null;
};

export type ReminderConfirmationStatus =
  | "not_recorded"
  | "awaiting_reply"
  | "confirmed"
  | "cancelled";

export type ReminderConfirmation = {
  dayKey: string;
  status: ReminderConfirmationStatus;
  remindedAt: string | null;
  updatedAt: string | null;
};

export type ConversationActionsInput = {
  csStatus: CsStatus;
  bookingStage: BookingStage | null;
  contactOutcome: ContactOutcome | null;
  labelIds: string[];
  reminderConfirmation: {
    dayKey: string;
    status: "awaiting_reply" | "confirmed";
  } | null;
};

export type OrderSummary = {
  id: string;
  conversation_id: string;
  customer_name: string | null;
  customer_phone: string;
  arrival_at: string;
  customer_location: string;
  duration_minutes: number;
  trip_type: TripType;
  status: OrderStatus;
  specialist_id: string | null;
  second_specialist_id?: string | null;
  driver_id: string | null;
  return_driver_id?: string | null;
  second_return_driver_id?: string | null;
  specialist_name: string | null;
  second_specialist_name?: string | null;
  /** The specialist's dispatch message as it was sent. */
  specialist_note?: string | null;
  driver_name: string | null;
  driver_phone: string | null;
  return_driver_name?: string | null;
  return_driver_phone?: string | null;
  second_return_driver_name?: string | null;
  second_return_driver_phone?: string | null;
  price: number | null;
  return_price?: number | null;
  second_return_price?: number | null;
  /** The customer's district, which prices the trip. Optional at every step. */
  district_id?: string | null;
  district_name?: string | null;
  door_photo_path?: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at?: string | null;
  updated_by_name: string | null;
  version: number;
  dispatch_state:
    | "idle"
    | "processing"
    | "sent"
    | "failed"
    | "uncertain"
    | "cancelled";
  specialist_session?: FieldSessionState;
  driver_session?: FieldSessionState;
  /**
   * Where the visit stands in the app's step machine. Null when the order was
   * never dispatched, and absent on older API builds — the screens fall back
   * to `specialist_session`/`driver_session` rather than blanking.
   */
  field_progress?: FieldOrderProgress | null;
  /** Set when the order was raised from a Rekaz visit; the merge key. */
  rekaz_source_id?: string | null;
  expected_end_at?: string;
  approved_services?: {
    /** `order_visit_services.id`; null for a Rekaz fallback row not yet captured. */
    id?: string | null;
    sourceId: string | null;
    name: string;
    minutes: number;
    /** Set once the visit's work is split between two specialists. */
    assignedSpecialistId?: string | null;
  }[];
};

export type CustomerAnalysisResult = {
  satisfaction: {
    score: number;
    label: string;
    summary: string;
  };
  trend: "improving" | "steady" | "declining" | "unknown";
  staff: {
    rating: number;
    strengths: string[];
    issues: string[];
  };
  recommendations: string[];
  redFlags: string[];
  basis: {
    messages: number;
    bookings: number;
    conversationId: string | null;
  };
};

export type RosterOption = {
  id: string;
  full_name: string;
  phone: string | null;
};

export type OrderDetailResponse = {
  order: OrderSummary;
};

export type OrderCustomerReminder = {
  body: string;
  status: "ready" | "sending" | "sent" | "failed" | "uncertain";
  sentAt: string | null;
};

/** A district and its trip fare. `trip_price` is null for non-admins. */
export type District = {
  id: string;
  name: string;
  trip_price: number | null;
  is_active: boolean;
};

export type DispatchOptionsResponse = {
  specialists: RosterOption[];
  drivers: RosterOption[];
  /** Active districts. Absent on API builds older than the districts change. */
  districts?: District[];
};

export type OrderPatch = {
  arrivalAt?: string;
  customerLocation?: string;
  durationMinutes?: number;
  tripType?: TripType;
  specialistId?: string | null;
  /**
   * A colleague in the same car for the same visit. Send it only when it
   * changed: an API without the field refuses any edit that carries it.
   */
  secondSpecialistId?: string | null;
  /** The WhatsApp copy for a newly added specialist, as the employee confirmed it. */
  secondSpecialistMessage?: string;
  driverId?: string | null;
  returnDriverId?: string | null;
  secondReturnDriverId?: string | null;
  /** Owner-entered driver fare based on the customer's distance. */
  price?: number | null;
  /** Owner-entered fare for the return-only driver. */
  returnPrice?: number | null;
  secondReturnPrice?: number | null;
  /** Any employee. The trip cost follows from it; null clears both. */
  districtId?: string | null;
  expectedVersion: number;
};

export type DispatchInput = {
  specialistId: string;
  secondSpecialistId?: string | null;
  /** `{ serviceId: specialistId }` when the visit's work is split in two. */
  serviceAssignments?: Record<string, string> | null;
  driverId: string;
  /** Settled at dispatch — the server refuses a blank or placeholder address. */
  customerLocation: string;
  /** Optional. Prices the trip; without it the order goes out with no cost. */
  districtId?: string | null;
  driverMessage: string;
  specialistMessage: string;
  expectedVersion: number;
  /**
   * A recording for the specialist, stored with her written note and played
   * back in her app. Spoken instructions carry further than written ones for a
   * specialist who reads little Arabic.
   */
  specialistVoice?: { uri: string; name: string; type: string } | null;
  /**
   * A photo of the customer's door, for the driver. A pin drops him on the
   * street; this tells him which gate is hers. Optional on every order.
   */
  doorPhoto?: { uri: string; name: string; type: string } | null;
};

export type DispatchPreview = {
  driverMessage: string;
  specialistMessage: string;
  specialistLanguage: string;
  automaticAdditions: string[];
  /** Differences from Rekaz and gaps in the text. Absent on an older server. */
  notices?: string[];
  /** Confirmed Rekaz bookings that day which this order does not include. */
  missingServices?: {
    sourceId: string;
    name: string;
    minutes: number;
    startsAt: string;
    providers: string[];
  }[];
};

export type MobilePage<T> = {
  items: T[];
  offset: number;
  limit: number;
  total: number;
  hasMore: boolean;
  nextOffset: number | null;
};

export type ConversationsResponse = {
  view: InboxView;
  query: string;
  counts: Record<InboxView, number>;
  /** Exact full-number match across the inbox, before tab/filter refinement. */
  exactPhoneMatch?: {
    id: string;
    customerName: string | null;
    customerPhone: string;
  } | null;
  conversations: MobilePage<ConversationSummary>;
};

export type OrdersResponse = { query: string; orders: MobilePage<OrderSummary> };

export type RekazReservation = {
  id: string;
  arrivalAt: string;
  durationMinutes: number;
  service: string;
  quantity: number;
  customerName: string;
  customerPhone: string;
  providers: string[];
  status: string;
  payment: string;
  amount: number;
  location: { lat: number; lng: number; label: string } | null;
  source: string;
  createdBy: string;
  bookedAt: string;
  order: { id: string; status: string; total: number; refunded: number } | null;
  notes: string;
};

export type OrdersCalendarResponse = {
  from: string;
  to: string;
  reservations: RekazReservation[];
  orders: OrderSummary[];
  sync: {
    id: string;
    completedAt: string;
    incoming: number;
    added: number;
    updated: number;
    removed: number;
  } | null;
};

export type OperationsRole = "specialist" | "driver";

export type OperationsPerson = {
  id: string;
  name: string;
  isActive: boolean;
  source: "roster" | "rekaz";
  assignedCount: number;
  completedCount: number;
  scheduledMinutes: number;
  completedMinutes: number;
  /** A driver's two arrival steps over the range; absent from an older server. */
  lateness?: DriverLateness | null;
  /** How long specialists waited for this driver to take them home; absent from an older server. */
  returnWait?: ReturnWaitSummary | null;
  /** A specialist's timed services against their booked length; absent from an older server. */
  serviceTiming?: SpecialistServiceTiming | null;
  /** A driver's kilometres from the orders' distance bands; absent from an older server. */
  distance?: DriverDistance | null;
  /** A specialist's days, first service start to last service end; absent from an older server. */
  workHours?: WorkHoursSummary | null;
};

export type WorkDay = {
  /** YYYY-MM-DD in Riyadh. */
  day: string;
  startAt: string;
  endAt: string;
  minutes: number;
  visits: number;
  /** Both ends came from her own taps, not the bookings. */
  fromTaps: boolean;
};

export type WorkHoursSummary = {
  days: WorkDay[];
  totalMinutes: number;
  averageMinutes: number | null;
  longestMinutes: number | null;
};

/**
 * Kilometres from the «كيلو» band on each order: twice the band when one
 * driver does the round trip, once for a one-way or return leg.
 */
export type DriverDistance = {
  km: number;
  completedKm: number;
  /** Legs with no band, so no kilometres. */
  unmeasuredTrips: number;
};

/**
 * Did she finish when the booking said: expected end = booking time + the
 * booked services' durations summed, against her «إنهاء الخدمة» tap.
 */
export type ServiceTiming = {
  bookedAt: string;
  bookedMinutes: number;
  expectedEndAt: string;
  completedAt: string;
  /** Minutes from the expected end to her tap: positive after, negative before. */
  varianceMinutes: number;
  /** "unreliable": end tapped hours after the expected end. */
  verdict: "on_time" | "late" | "early" | "unreliable";
};

export type SpecialistServiceTiming = {
  timed: number;
  onTime: number;
  late: number;
  early: number;
  unreliable: number;
  medianLateMinutes: number | null;
};

export type DriverStepStatus = "on_time" | "late" | "missing" | "upcoming";

/** One of the driver's arrival confirmations against the time he was due. */
/**
 * Where the driver's phone was when he tapped a step, from the trip GPS
 * (never asked for at tap time). Distance is a straight line to the pin.
 */
export type TapLocation = {
  status: "located" | "no_gps" | "no_fix_near_tap";
  fix: {
    lat: number;
    lng: number;
    accuracyMetres: number | null;
    capturedAt: string;
    /** Negative when the fix came before the tap. */
    secondsFromTap: number;
  } | null;
  target: { lat: number; lng: number } | null;
  distanceMetres: number | null;
  far: boolean | null;
  /** Server path of a map picture, signed; null when maps are off. */
  mapPath: string | null;
};

export type TapLocationSummary = {
  located: number;
  far: number;
  unknown: number;
  medianMetres: number | null;
};

export type DriverStep = {
  dueAt: string;
  at: string | null;
  /** "missing": never confirmed although due; "upcoming": not due yet. */
  status: DriverStepStatus;
  /** Minutes past `dueAt`, set only when late. */
  lateMinutes: number | null;
  /** Null when not tapped; absent from an older server. */
  location?: TapLocation | null;
};

export type DriverTripSteps = {
  specialist: DriverStep;
  client: DriverStep;
  specialistDueBasis: "plan" | "lead";
};

export type DriverStepSummary = {
  onTime: number;
  late: number;
  missing: number;
  medianLateMinutes: number | null;
  /** Absent from an older server. */
  location?: TapLocationSummary;
};

export type DriverLateness = {
  trips: number;
  specialist: DriverStepSummary;
  client: DriverStepSummary;
};

/** One specialist's wait from the end of her service to the return car. */
export type ReturnWait = {
  specialistId: string;
  specialistName: string | null;
  serviceEndedAt: string;
  pickedUpAt: string | null;
  waitMinutes: number | null;
  /** "recorded": no allowed wait is set; "missing": never tapped, not lateness. */
  status: "on_time" | "late" | "recorded" | "waiting" | "missing";
};

export type ReturnWaitSummary = {
  recorded: number;
  missing: number;
  /** Null while no allowed wait is set. */
  late: number | null;
  medianWaitMinutes: number | null;
  longestWaitMinutes: number | null;
};

export type OperationsEvent = {
  id: string;
  visitKey: string;
  source: "rekaz" | "whatsapp";
  sourceLabel: "حجز ركاز" | "طلب واتساب";
  orderId: string | null;
  personIds: string[];
  arrivalAt: string;
  endsAt: string;
  durationMinutes: number;
  customerName: string;
  customerPhone: string;
  service: string;
  status: string;
  completed: boolean;
  completedAt: string | null;
  tripCost: number | null;
  /** Kilometres of this driver leg; absent from an older server. */
  tripKm?: number | null;
  punctualityClassification: string | null;
  lateReasonCode: string | null;
  lateReasonNote: string | null;
  driverLeg?: "outbound" | "return" | null;
  /** «وصلت للأخصائية» and «وصلت للعميلة» on a dispatched outbound leg. */
  driverSteps?: DriverTripSteps | null;
  /** The specialists this leg takes home; absent from an older server. */
  returnWaits?: ReturnWait[];
  /** The visit's service as the specialist timed it, on her events only. */
  serviceTiming?: ServiceTiming | null;
};

export type OperationsReport = {
  from: string;
  to: string;
  startTime: string;
  endTime: string;
  timeZone: "Asia/Riyadh";
  generatedAt: string;
  people: Record<OperationsRole, OperationsPerson[]>;
  events: Record<OperationsRole, OperationsEvent[]>;
  punctuality?: {
    onTime: number;
    driverLateToSpecialist: number;
    specialistDelayedDeparture: number;
    driverTripLateToClient: number;
    uncertain: number;
    missingReason: number;
  };
  driverStepRules?: {
    specialistLeadMinutes: number;
    graceMinutes: number;
    returnWaitMinutes?: number | null;
  };
  serviceToleranceMinutes?: number;
};

export type OrdersReportDay = {
  day: string;
  total: number;
  completed: number;
  notDone: number;
  active: number;
  cancelled: number;
  edited: number;
  revenue: number;
};

export type OrderProblemKind = "late" | "service_overrun" | "missing_trip_cost" | "not_done";

export type OrderProblem = {
  orderId: string;
  customerName: string | null;
  customerPhone: string;
  driverName: string | null;
  arrivalAt: string;
  bookedServiceMinutes: number;
  actualServiceMinutes: number | null;
  lateMinutes: number;
  overrunMinutes: number;
  tripCost: number | null;
  completionNote: string | null;
  kinds: OrderProblemKind[];
};

export type OrderOutcomeAudit = {
  orderId: string;
  customerName: string | null;
  customerPhone: string;
  arrivalAt: string;
  completedAt: string;
  outcome: "done" | "not_done";
  note: string | null;
  specialistName: string | null;
};

/** One order counted under «ملغاة» in the orders report. */
export type CancelledOrder = {
  key: string;
  /** The app order, when there is one. */
  orderId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  arrivalAt: string;
  services: string[];
  cancelledIn: "app" | "rekaz";
  /** Null when Rekaz's change log never caught the cancel. */
  cancelledAt: string | null;
  /** `cancelledAt` is "no later than": Rekaz cancelled it before the sync saw it. */
  cancelledAtIsUpperBound: boolean;
  /** Who cancelled it in the app. Rekaz does not say. */
  cancelledBy: string | null;
  /** Who the order went out to; null when it was never sent. */
  sentTo: { drivers: string[]; specialists: string[] } | null;
  rekazProviders: string[];
};

export type DriverSettlement = {
  driverId: string;
  driverName: string;
  orders: number;
  recordedCosts: number;
  missingCosts: number;
  totalTripCost: number;
};

export type OrdersReport = {
  from: string;
  to: string;
  timeZone: "Asia/Riyadh";
  generatedAt: string;
  totals: {
    total: number;
    completed: number;
    notDone: number;
    rekazDone: number;
    fieldCompleted: number;
    active: number;
    cancelled: number;
    edited: number;
    dispatched: number;
    completionRate: number;
    serviceRevenue: number;
    transportRevenue: number;
    refunded: number;
    totalRevenue: number;
    problemOrders: number;
    lateOrders: number;
    serviceOverruns: number;
    missingTripCosts: number;
    timedOrders: number;
    bookedServiceMinutes: number;
    actualServiceMinutes: number;
    serviceVarianceMinutes: number;
    tripCosts: number;
    netAfterTripCosts: number;
  };
  daily: OrdersReportDay[];
  problems: OrderProblem[];
  outcomes: OrderOutcomeAudit[];
  /** Missing from servers deployed before 2026-10-26. */
  cancelledOrders?: CancelledOrder[];
  driverSettlements: DriverSettlement[];
};

export type CustomerServiceActionKind =
  | "reply"
  | "claim"
  | "release"
  | "transfer"
  | "takeover"
  | "status"
  | "booking"
  | "note"
  | "order"
  | "other";

export type CustomerServiceActivity = {
  id: string;
  at: string;
  kind: CustomerServiceActionKind;
  title: string;
  conversationId: string;
  customerName: string | null;
  customerPhone: string | null;
};

export type CustomerServiceDailyActivity = {
  day: string;
  handledConversations: number;
  messagesSent: number;
  actions: number;
  /** Foreground app time that day. Absent on reports served before it existed. */
  activeMinutes?: number;
  /** Time inside an open conversation, actually interacting. Absent on older servers. */
  chatMinutes?: number;
};

export type CustomerServiceEmployee = {
  teamMemberId: string;
  name: string;
  email: string | null;
  role: "admin" | "agent";
  isEmploymentActive: boolean;
  activeNow: boolean;
  appState: "active" | "background" | null;
  platform: "ios" | "android" | "web" | null;
  lastSeenAt: string | null;
  lastActionAt: string | null;
  currentAssigned: number;
  currentRunning: number;
  currentWaiting: number;
  currentResolved: number;
  handledConversations: number;
  resolvedConversations: number;
  averageFirstResponseMinutes: number | null;
  messagesSent: number;
  actions: number;
  claims: number;
  releases: number;
  transfers: number;
  takeovers: number;
  statusChanges: number;
  bookingActions: number;
  notesAdded: number;
  ordersCreated: number;
  /**
   * Bookings she entered into Rekaz, and how many were for a customer she had
   * answered herself. Absent on reports served before these existed.
   */
  rekazBookings?: number;
  bookingsFromHerChats?: number;
  /** `bookingsFromHerChats` over the chats she handled, 0–1. */
  chatToBookingRate?: number | null;
  bookedRevenue?: number;
  medianHoursToBooking?: number | null;
  /** Foreground app time across the period. Absent on older report responses. */
  activeMinutes?: number;
  /** Time inside an open conversation, actually interacting. Absent on older servers. */
  chatMinutes?: number;
  sessions?: number;
  daily: CustomerServiceDailyActivity[];
  recentActivity?: CustomerServiceActivity[];
};

export type CustomerServiceEmployeeActivitiesResponse = {
  chats: CustomerServiceHandledChat[];
  activities: CustomerServiceActivity[];
  total: number;
  hasMore: boolean;
  nextOffset: number | null;
};

export type CustomerServiceHandledChat = {
  conversationId: string;
  customerName: string | null;
  customerPhone: string | null;
  firstHandledAt: string;
  lastHandledAt: string;
  replies: number;
  actions: number;
};

export type AgentVerdict = "excellent" | "good" | "needs_coaching" | "needs_intervention";
export type AgentDimensionKey =
  | "responsiveness"
  | "clarity"
  | "courtesy"
  | "resolution"
  | "follow_up"
  | "accuracy"
  | "sales";
export type AgentIncidentSeverity = "high" | "medium" | "low";
export type AgentIncidentCategory =
  | "slow_reply"
  | "no_reply"
  | "wrong_info"
  | "tone"
  | "unresolved"
  | "broken_promise"
  | "missed_booking"
  | "policy"
  | "other";

/** Mirrors src/lib/customer-service-analysis.ts. Fields added after 1.1.1 are optional so an older server still renders. */
export type CustomerServiceAgentAnalysis = {
  score: number;
  summary: string;
  strengths: string[];
  improvements: string[];
  repeatedPatterns: string[];
  risks: string[];
  recommendations: string[];
  verdict?: AgentVerdict;
  dimensions?: {
    key: AgentDimensionKey;
    score: number;
    confidence: "low" | "medium" | "high";
    finding: string;
  }[];
  incidents?: {
    conversationId: string;
    customerName: string | null;
    severity: AgentIncidentSeverity;
    category: AgentIncidentCategory;
    whatHappened: string;
    quote: string | null;
    impact: string;
    betterResponse: string;
  }[];
  goodExamples?: {
    conversationId: string;
    customerName: string | null;
    whatHappened: string;
    quote: string | null;
  }[];
  ownerActions?: { priority: "now" | "this_week" | "ongoing"; action: string; reason: string }[];
  talkingPoints?: string[];
  evidenceNote?: string;
  conversionInsight?: string;
  lostBookingReasons?: string[];
  /** The AI part failed or ran out of time; the counted numbers are still real. */
  aiUnavailable?: boolean;
  /** Counted from Rekaz and the actions sheet, not by the model. */
  bookings?: {
    conversion: {
      handled: number;
      booked: number;
      bookedByHer: number;
      bookedByColleague: number;
      bookedOnline: number;
      cancelled: number;
      notBooked: number;
      notBookedMarked: { notBooked: number; noReply: number; unmarked: number };
      rate: number | null;
      notBookedChats: {
        conversationId: string;
        customerName: string | null;
        sheetOutcome: "booked" | "not_booked" | "no_reply" | null;
      }[];
      graceDays: number;
    };
    retention: {
      repeatHandled: number;
      repeatBookers: number;
      rate: number | null;
      customers: {
        conversationId: string;
        customerName: string | null;
        handledDays: number;
        bookings: number;
        lastBookedAt: string | null;
      }[];
    };
  };
  facts?: {
    measuredReplies: number;
    medianReplyMinutes: number | null;
    p90ReplyMinutes: number | null;
    slowReplies: number;
    slowReplyMinutes: number;
    leftWaiting: { conversationId: string; customerName: string | null; waitingSince: string }[];
    comparison: {
      key: "first_response_minutes" | "booking_rate" | "resolved_share" | "replies_per_chat";
      her: number | null;
      team: number | null;
    }[];
  };
  basis: {
    conversations: number;
    conversationsReviewed?: number;
    messages: number;
    agentReplies: number;
  };
};

/** A business WhatsApp number a reply can go out from. No credentials. */
export type WhatsAppSender = {
  id: string;
  provider: "meta" | "openwa";
  phone: string | null;
  label: string;
  available: boolean;
  unavailableReason: "disabled" | "not_configured" | "disconnected" | "unreachable" | null;
  isDefault: boolean;
};

/** Live state of one OpenWA engine, including the short-lived QR when pairing. */
export type WhatsAppEngineState = {
  configured: boolean;
  state: string;
  number: string | null;
  qrDataUrl: string | null;
  qrUpdatedAt: number | null;
  qrMaxAgeMs: number | null;
};

export type WhatsAppProviderState = {
  configured: boolean;
  provider: "twilio" | "meta";
  number: string | null;
  state: string;
  error: string | null;
};

export type WhatsAppLinkedSender = {
  id: string;
  label: string;
  phone: string | null;
  enabled: boolean;
  engine: WhatsAppEngineState;
};

/** Admin-only connection health used by the QR pairing screen. */
export type WhatsAppConnectionState = {
  openwa: WhatsAppEngineState;
  twilio: WhatsAppProviderState;
  meta: WhatsAppProviderState;
  linkedSenders: WhatsAppLinkedSender[];
  customerProvider: "openwa" | "twilio" | "meta";
  inboxProvider: "openwa" | "twilio" | "meta";
};

/** Which number answers this customer, and whether the thread offers a choice. */
export type ConversationSenderState = {
  senderAccountId: string;
  /** Driver and specialist threads always use the orders number. */
  fieldTeam: boolean;
};

/** A chat the daily summary points at; opens in the inbox. */
export type DailySummaryChat = { conversationId: string; customerName: string | null };

type DailyBookingChat = DailySummaryChat & {
  evidence?: string;
  followUp?: { waitingFor: string; nextAction: string };
};

export type DailyBookingOutcomes = {
  teamFunnel?: true;
  contacted: number;
  booked: number;
  notBooked: number;
  pending: DailyBookingChat[];
  unknown: DailyBookingChat[];
  reasons: { label: string; chats: DailyBookingChat[] }[];
};

/** The AI read of one day's chats (server: src/lib/daily-chat-summary.ts). */
export type DailyChatSummary = {
  day: string;
  coveredUntil: string;
  bookingOutcomes?: DailyBookingOutcomes | null;
  headline: string;
  overview: string;
  sentiment: "positive" | "mixed" | "negative";
  topics: { title: string; summary: string; chats: DailySummaryChat[] }[];
  labels: {
    id: string;
    name: string;
    color: LabelColor;
    count: number;
    addedToday: number;
    summary: string;
    chats: DailySummaryChat[];
  }[];
  unlabelled: { count: number; summary: string };
  attention: {
    severity: "high" | "medium" | "low";
    reason: string;
    suggestedAction: string;
    chat: DailySummaryChat;
  }[];
  opportunities: { note: string; chat: DailySummaryChat }[];
  teamNote: string;
  facts: {
    chats: number;
    newCustomers: number;
    customerMessages: number;
    staffReplies: number;
    automatedReplies: number;
    waitingNow: (DailySummaryChat & { waitingSince: string })[];
    chatsRead: number;
  };
  aiUnavailable?: boolean;
};

export type SavedDailySummary = { id: string | null; createdAt: string; summary: DailyChatSummary };

/** One saved run of the AI review, with the period it covered. */
export type SavedAgentReport = {
  id: string;
  createdAt: string;
  from: string;
  to: string;
  startTime: string;
  endTime: string;
  analysis: CustomerServiceAgentAnalysis;
};

export type CustomerServiceReport = {
  from: string;
  to: string;
  startTime: string;
  endTime: string;
  timeZone: "Asia/Riyadh";
  generatedAt: string;
  onlineWindowSeconds: number;
  totals: {
    employees: number;
    activeNow: number;
    handledConversations: number;
    currentAssigned: number;
    messagesSent: number;
    actions: number;
    /** Team app time across the period. Absent on older report responses. */
    activeMinutes?: number;
    /** Team time inside conversations. Absent on older servers. */
    chatMinutes?: number;
    /** Rekaz bookings the team entered. Absent on older report responses. */
    rekazBookings?: number;
    bookingsFromHerChats?: number;
    bookedRevenue?: number;
  };
  last24Hours?: CustomerServiceInboundSummary;
  last24HourConversations?: CustomerServiceLast24Conversation[];
  /** The same funnel over the selected days. Absent on older servers. */
  period?: CustomerServiceInboundSummary;
  periodConversations?: CustomerServiceLast24Conversation[];
  /** Messages we sent customers in the period. Absent on older servers. */
  outbound?: { total: number; team: number; automated: number };
  /** The period's customers: new, or already Rekaz customers. Absent on older servers. */
  customerTypes?: { new: number; returning: number; unknown: number };
  /** Conversations closed in the period. Absent on older servers. */
  closed?: { total: number; booked: number; notBooked: number };
  closedConversations?: CustomerServiceLast24Conversation[];
  /** WhatsApp Cloud API cost over the period in SAR. Absent on older servers; null when unknown. */
  metaSpend?: MetaSpend | null;
  /** Tracked conversation labels ticked in the period. Absent on older servers. */
  labelTallies?: LabelTally[];
  employees: CustomerServiceEmployee[];
};

export type LabelTally = {
  id: string;
  name: string;
  color: LabelColor;
  total: number;
  /** Who ticked the label in the period, most first. */
  employees: { memberId: string | null; name: string; count: number }[];
};

export type MetaSpendCategory = "marketing" | "utility" | "authentication" | "service";

export type MetaSpendDay = {
  /** YYYY-MM-DD, a UTC day as Meta buckets it. */
  day: string;
  costSar: number;
  marketing: number;
  utility: number;
  authentication: number;
  /** Charged free-form replies; absent on older servers. */
  service?: number;
  /** Deliveries Meta did not charge for. */
  free: number;
  /** Meta had not published this day yet; priced from our sends. */
  estimated?: boolean;
};

/** Mirrors `MetaSpend` in src/lib/meta-spend.ts. */
export type MetaSpend = {
  /** "mixed": Meta for the days it has published, an estimate for the rest. */
  source: "meta" | "estimate" | "mixed";
  currency: "SAR";
  costSar: number;
  byCategory: Record<Exclude<MetaSpendCategory, "service">, { count: number; costSar: number }> & {
    service?: { count: number; costSar: number };
  };
  free: number;
  days: MetaSpendDay[];
  rates: { effectiveFrom: string; marketing: number; utility: number; authentication: number; service?: number };
  /** Meta's bill in the WABA's own currency when it is not SAR (Kiara's is ARS). */
  billed?: { currency: string; amount: number } | null;
  note: string | null;
};

export type CustomerServiceInboundSummary = {
  inboundMessages: number;
  inboundConversations: number;
  booked: number;
  notBooked: number;
  noReply: number;
  awaitingOutcome: number;
};

export type CustomerServiceLast24Conversation = {
  conversationId: string;
  customerName: string | null;
  customerPhone: string;
  inboundMessages: number;
  lastInboundAt: string;
  outcome: "booked" | "not_booked" | "no_reply" | null;
  /** Period rows: was she a Rekaz customer before writing in; null when Rekaz could not say. */
  customerType?: "new" | "returning" | null;
  /** Closed rows: when the conversation was closed. */
  closedAt?: string;
};

/**
 * The customer record, keyed on normalized phone. There is no `customers`
 * table — a conversation row is the customer — so this is Rekaz's lifetime
 * booking history stitched onto this app's conversation, orders and notes.
 * Mirrors `CustomerTimeline` in src/lib/customer-timeline.ts.
 */
export type TimelineEvent =
  | { kind: "contact"; at: string }
  | {
      kind: "message";
      at: string;
      role: "customer" | "agent" | "system";
      content: string;
      messageType: string;
      hasMedia: boolean;
    }
  | {
      kind: "booking";
      at: string;
      id: string;
      /** The Rekaz order this service was booked under; one visit, one id. */
      orderId?: string;
      orderTotal?: number;
      service: string;
      providers: string[];
      status: string;
      payment: string;
      amount: number;
      source: string;
      location: { lat: number; lng: number; label: string } | null;
    }
  | {
      kind: "driver";
      at: string;
      status: string;
      driverName: string | null;
      specialistName: string | null;
      tripType: string;
    }
  | { kind: "note"; at: string; body: string; author: string | null };

/** Mirrors `CustomerInsights` in src/lib/customer-timeline.ts. */
export type CustomerInsights = {
  topServices: { name: string; count: number; spend: number }[];
  favoriteProvider: { name: string; visits: number } | null;
  cancelledRate: number;
  avgSpend: number;
  lastVisitAt: string | null;
  nextVisitAt: string | null;
  daysSinceLastVisit: number | null;
  bookedOnline: number;
  bookedByStaff: number;
};

export type CustomerTimeline = {
  customer: {
    phone: string;
    name: string | null;
    conversationId: string | null;
    firstContactAt: string | null;
    lastActivityAt: string | null;
    labels: { name: string; color: string }[];
  };
  revenue: {
    net: number;
    booked: number;
    refunded: number;
    orders: number;
    bookings: number;
    cancelled: number;
  };
  // Older API builds predate the profile screen and omit this; the screen
  // falls back rather than crashing on a deploy skew.
  insights?: CustomerInsights;
  events: TimelineEvent[];
  messagesShown: number;
  messagesTotal: number;
  /** True when Rekaz was unreachable — the app half still renders. */
  rekazError: boolean;
};

/** The bounds a Rekaz fetch covered. Absence only means removal inside it. */
export type RekazWindow = { start: string; end: string };

export type RekazSyncCounts = {
  incoming: number;
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
  /** added + updated + removed — what the banner counts as "not pulled yet". */
  pending: number;
};

export type RekazLastSync = {
  id: string;
  completedAt: string | null;
  added: number;
  updated: number;
  removed: number;
} | null;

export type RekazCheckResponse = {
  checkedAt: string;
  window: RekazWindow;
  preview: RekazSyncCounts;
  lastSync: RekazLastSync;
};

export type RekazPullResponse = {
  syncedAt: string;
  window: RekazWindow;
  changes: RekazSyncCounts & { syncRunId: string; replayed: boolean };
  lastSync: RekazLastSync;
};

export type FieldSessionState = {
  started_at: string | null;
  completed_at: string | null;
};

export type FieldSessionVisit = {
  id: string;
  arrivalAt: string;
  durationMinutes: number;
  tripType: TripType;
  customerName: string | null;
  customerPhone: string;
  customerLocation: string;
  specialistName: string | null;
  driverName: string | null;
  state: FieldSessionState;
};

export type FieldSessionRole = "specialist" | "driver";

export type FieldSessionDashboard = {
  role: FieldSessionRole;
  personName: string;
  visits: FieldSessionVisit[];
};

export type FieldOrderAction =
  | "confirm_ride"
  | "driver_arrived"
  | "confirm_pickup"
  | "driver_client_arrived"
  | "start_service"
  | "complete_order"
  | "driver_return"
  /** The specialist's own, after the chain: see {@link FieldOrder.returnPickup}. */
  | "confirm_return_pickup"
  /** The return driver's, beside the chain: see {@link FieldOrder.returnArrival}. */
  | "confirm_return_arrival";

export type FieldOrderListView = "today" | "upcoming" | "previous" | "done";

export type FieldOrderProgress = {
  driverConfirmedAt: string | null;
  driverArrivedAt: string | null;
  specialistPickupAt: string | null;
  driverClientArrivedAt: string | null;
  serviceStartedAt: string | null;
  completedAt: string | null;
  completionOutcome: "done" | "not_done" | null;
  completionNote: string | null;
  driverReturnedAt: string | null;
  /** Each specialist in the car that takes her home; absent from an older server. */
  specialistReturnPickupAt?: string | null;
  secondSpecialistReturnPickupAt?: string | null;
  /** «رجعت للأخصائية»: her return driver back at the door; absent from an older server. */
  driverReturnArrivedAt?: string | null;
  secondDriverReturnArrivedAt?: string | null;
  lastActivityAt: string;
  lastReminderAt: string | null;
  version: number;
};

/** One person the reminder composer can address. */
export type OrderReminderRecipient = {
  role: FieldSessionRole;
  rosterId: string | null;
  name: string | null;
  phone: string | null;
  /** A live app account with at least one registered device. */
  canPush: boolean;
  /** A roster phone plus a connected WhatsApp engine. */
  canWhatsapp: boolean;
  /** True when the chain is currently waiting on this person. */
  isPending: boolean;
  pendingAction: FieldOrderAction | null;
  pendingLabel: string | null;
  /** The suggested text; fully editable before it is sent. */
  message: string;
};

export type OrderReminderContext = {
  orderId: string;
  customerName: string | null;
  customerPhone: string;
  arrivalAt: string;
  customerLocation: string;
  progress: FieldOrderProgress | null;
  pendingRole: FieldSessionRole | null;
  pendingAction: FieldOrderAction | null;
  pendingLabel: string | null;
  lastReminderAt: string | null;
  /** Minutes since anyone last touched the order. */
  stalledMinutes: number | null;
  /** False when OPENWA is not configured — the composer hides that channel. */
  whatsappConfigured: boolean;
  recipients: OrderReminderRecipient[];
};

export type OrderReminderChannel = "push" | "whatsapp";

export type SendOrderReminderInput = {
  role: FieldSessionRole;
  message: string;
  channels: OrderReminderChannel[];
};

export type OrderReminderDelivery = {
  role: FieldSessionRole;
  remindedAt: string;
  push: {
    attempted: number;
    accepted: number;
    delivered: number;
    pending: number;
    failed: number;
    errors: string[];
  } | null;
  whatsapp: { sent: boolean; error: string | null } | null;
  /** At least one requested channel actually left the building. */
  delivered: boolean;
};

export type FieldOrder = {
  id: string;
  viewerRole: FieldSessionRole;
  status: OrderStatus;
  specialistId: string | null;
  secondSpecialistId: string | null;
  driverId: string | null;
  returnDriverId: string | null;
  secondReturnDriverId: string | null;
  arrivalAt: string;
  durationMinutes: number;
  tripType: TripType;
  customerName: string | null;
  customerPhone: string;
  customerLocation: string;
  specialistName: string | null;
  secondSpecialistName: string | null;
  driverName: string | null;
  returnDriverName: string | null;
  secondReturnDriverName: string | null;
  /** Approved visit services in the order the specialist should perform them. */
  services: { id: string; name: string; minutes: number }[];
  progress: FieldOrderProgress;
  nextAction: FieldOrderAction | null;
  nextActionLabel: string | null;
  canAct: boolean;
  /**
   * The specialist's last tap, once the driver taking her home has her. Null
   * when nobody does, or the time to record it has passed; absent from an
   * older server.
   */
  returnPickup?: { at: string | null; canAct: boolean; driverName: string | null } | null;
  /**
   * The return driver's «رجعت للأخصائية», open from the start of the service.
   * Null for specialists and drivers who take nobody home; absent from an
   * older server.
   */
  returnArrival?: { at: string | null; canAct: boolean; specialistNames: string[] } | null;
  /** Driver may cancel after accepting, until the specialist confirms pickup. */
  canCancel: boolean;
  /**
   * The dispatch note written for whoever is reading — the driver's copy for a
   * driver, the specialist's (in her own language) for a specialist. Null on
   * orders dispatched before the app carried the note itself.
   */
  note: string | null;
  /** Signed, short-lived URL for the specialist's recorded note, if any. */
  voiceNoteUrl: string | null;
  /**
   * The customer's door, for the driver only — a pin puts him on the street,
   * this shows him which gate. Null for the specialist, who is driven there.
   */
  doorPhotoUrl: string | null;
  punctuality: PunctualitySummary | null;
  /**
   * Whether this phone should be sending trip GPS for the order now. Absent on
   * servers older than the field; null when unknown.
   */
  tripTrackingActive?: boolean | null;
};

/* ── Driver tracking (order screen) ──────────────────────────────────────── */

export type LocationPermissionState =
  | "granted"
  | "denied"
  | "blocked"
  | "undetermined"
  | "unavailable";

export type TrackingPoint = { lat: number; lng: number; at: string };
export type GeoPoint = { lat: number; lng: number };

export type TrackingMilestone = {
  key:
    | "confirmed"
    | "departed"
    | "specialist_arrived"
    | "pickup"
    | "client_arrived"
    | "service_started";
  at: string | null;
  source: "gps" | "tap" | null;
  plannedAt: string | null;
  tapDistanceMetres: number | null;
};

export type TrackingFlag =
  | { code: "tap_far_from_specialist"; metres: number }
  | { code: "tap_far_from_client"; metres: number }
  | { code: "gps_gap"; minutes: number }
  | { code: "stale"; minutes: number }
  | { code: "no_fixes" }
  | { code: "expected_late"; minutes: number; target: "specialist" | "client" };

export type OrderTracking = {
  enabled: boolean;
  disabledReason: "switched_off" | "order_before_tracking" | null;
  driver: {
    id: string;
    name: string | null;
    status: {
      permission: LocationPermissionState;
      servicesEnabled: boolean | null;
      backgroundCapable: boolean | null;
      platform: string | null;
      appVersion: string | null;
      reportedAt: string;
    } | null;
    canReceivePush: boolean;
    lastRequestAt: string | null;
  } | null;
  trip: {
    state: "not_started" | "active" | "finished" | "cancelled";
    startedAt: string | null;
    endedAt: string | null;
  };
  points: TrackingPoint[];
  latest: (TrackingPoint & {
    accuracyMeters: number;
    speedKph: number | null;
    freshnessSeconds: number;
  }) | null;
  places: { start: GeoPoint | null; specialist: GeoPoint | null; client: GeoPoint | null };
  eta: {
    target: "specialist" | "client";
    at: string;
    remainingSeconds: number;
    distanceMetres: number;
    source: "live_speed" | "osrm" | "estimate";
    scheduledAt: string | null;
    lateByMinutes: number | null;
  } | null;
  /** Arrival at the client whatever the next stop is; absent on older servers. */
  clientEta?: {
    at: string;
    remainingSeconds: number;
    distanceMetres: number;
    scheduledAt: string;
    lateByMinutes: number;
    stage: "to_specialist" | "waiting_specialist" | "to_client";
    approximate: boolean;
    source: "live_speed" | "osrm" | "estimate";
  } | null;
  stats: {
    distanceMetres: number;
    fixes: number;
    coverage: number | null;
    longestGapSeconds: number | null;
    averageSpeedKph: number | null;
  };
  milestones: TrackingMilestone[];
  flags: TrackingFlag[];
  punctuality: PunctualitySummary | null;
};

export type LateReasonCode =
  | "traffic"
  | "specialist_not_ready"
  | "incorrect_specialist_location"
  | "incorrect_client_location"
  | "vehicle_issue"
  | "previous_order_finished_late"
  | "other";

export type PunctualitySummary = {
  plannedSpecialistArrivalAt: string | null;
  plannedDriverDepartureAt: string | null;
  driverDepartedAt: string | null;
  specialistArrivedAt: string | null;
  /** GPS fence, or the driver's own "arrived" tap. */
  specialistArrivalSource: "geofence" | "driver_step" | null;
  specialistPickupAt: string | null;
  clientArrivedAt: string | null;
  /** GPS fence, or the service-start tap as an upper bound. */
  clientArrivalSource: "geofence" | "driver_step" | "service_start" | null;
  serviceStartedAt: string | null;
  specialistClientDistanceMetres: number | null;
  specialistClientDurationSeconds: number | null;
  driverStartDistanceMetres: number | null;
  driverStartDurationSeconds: number | null;
  routeSource: "osrm" | "haversine" | null;
  locationFreshnessSeconds: number | null;
  classification:
    | "pending"
    | "on_time"
    | "driver_late_to_specialist"
    | "specialist_delayed_departure"
    | "driver_trip_late_to_client"
    | "uncertain";
  certainty: "confirmed" | "uncertain";
  uncertaintyCode: string | null;
  graceMinutes: number;
  geofenceMetres: number;
  pickupBufferMinutes: number;
  lateReasonCode: LateReasonCode | null;
  lateReasonNote: string | null;
  requiresLateReason: boolean;
  trackingActive: boolean;
};

/* ── Responsibility trail ────────────────────────────────────────────────── */

/** Whoever acted: an employee, the owner, field staff, or the system itself. */
export type AuditPerson = {
  key: string;
  name: string;
  role: string;
};

export type AuditEntry = {
  at: string;
  type: string;
  title: string;
  detail: string | null;
  actor: AuditPerson | null;
};

/** One stretch of time a single person was responsible for the thread. */
export type CustodyPeriod = {
  holder: AuditPerson | null;
  from: string;
  to: string | null;
  startedBy: "start" | "claim" | "reassign" | "takeover" | "release" | "bot";
  startedByActor: AuditPerson | null;
  inboundMessages: number;
  outboundMessages: number;
  actions: AuditEntry[];
};

export type ConversationAuditReport = {
  conversationId: string;
  customerName: string | null;
  customerPhone: string;
  startedAt: string | null;
  currentHolder: AuditPerson | null;
  periods: CustodyPeriod[];
  messagesByPerson: { person: AuditPerson; messages: number }[];
  totals: { inbound: number; outbound: number; actions: number; handovers: number };
};

export type OrderAuditLog = {
  orderId: string;
  createdAt: string;
  createdBy: AuditPerson | null;
  customerName: string | null;
  customerPhone: string;
  arrivalAt: string;
  entries: AuditEntry[];
};

/**
 * An approved WhatsApp template the composer can send.
 *
 * These exist because Meta delivers nothing else to a customer who has not
 * written in the last 24 hours — so a template is how the team starts a
 * conversation rather than merely a canned reply. Only templates that are
 * actually configured and approved are listed.
 */
export type MessageTemplateVariable = {
  key: string;
  label: string;
  /** "customer_name" means the app fills it from the thread. */
  prefill: string | null;
  maxLength: number | null;
};

export type MessageTemplate = {
  key: string;
  label: string;
  description: string;
  category: "utility" | "marketing";
  /** Approved body with `{{n}}` placeholders, for the live preview. */
  body: string;
  buttons: string[];
  variables: MessageTemplateVariable[];
};

export type MessageTemplatesResponse = { templates: MessageTemplate[] };

/** استهدافات — approved-template campaigns to customer segments. */
export type CampaignTemplate = {
  sid: string;
  name: string;
  language: string;
  contentType: string;
  category: "MARKETING" | "UTILITY" | "AUTHENTICATION" | null;
  status: "received" | "pending" | "approved" | "rejected" | "unsubmitted";
  rejectionReason: string | null;
  body: string;
  dateCreated: string | null;
};
export type CampaignTemplatesResponse = { templates: CampaignTemplate[]; configured: boolean };

/** One woman the campaign could reach, with what the inbox knows about her. */
export type CampaignAudienceMember = {
  /** `customers.id` — what a hand-picked campaign is sent against. */
  id: string;
  phone: string;
  name: string | null;
  lastBookingAt: string | null;
  nextBookingAt: string | null;
  bookings: number;
  /** This template's send state for her, if it has been tried. */
  state: "sent" | "failed" | null;
  conversationId: string | null;
  csStatus: CsStatus | null;
  bookingStage: BookingStage | null;
  contactOutcome: ContactOutcome | null;
  labelIds: string[];
};

export type CampaignAudienceResponse = {
  members: CampaignAudienceMember[];
  labels: { id: string; name: string; color: string }[];
};

/** The chat list's own vocabulary, narrowing who a campaign would reach. */
export type CampaignAudienceFilters = {
  labelId: string | null;
  status: CsStatus | null;
  bookingStage: BookingStage | null;
  contactOutcome: ContactOutcome | null;
  search: string;
  /** Include women this template already reached. Off by default. */
  includeSent: boolean;
};

export const EMPTY_CAMPAIGN_AUDIENCE_FILTERS: CampaignAudienceFilters = {
  labelId: null,
  status: null,
  bookingStage: null,
  contactOutcome: null,
  search: "",
  includeSent: false,
};

export type CampaignSegment = "all" | "week" | "month" | "upcoming" | "dormant";

export type Campaign = {
  id: string;
  contentSid: string;
  templateName: string;
  category: string;
  segment: CampaignSegment;
  status: "active" | "paused" | "done";
  createdBy: string | null;
  createdAt: string;
  total: number;
  sent: number;
  failed: number;
  remaining: number;
};
export type CampaignsResponse = {
  campaigns: Campaign[];
  segments: { key: CampaignSegment; label: string; hint: string }[];
  segmentCounts: Record<CampaignSegment, number>;
};

/**
 * Whether the spa may call this customer over WhatsApp, and whether it may
 * ask. `requestAvailable` folds together Meta's two independent limits —
 * the ask quota (1 per 24h, 2 per 7 days) and the 24-hour service window —
 * so the screen never has to reason about them separately.
 */
export type CallPermission = {
  conversationId: string;
  callable: boolean;
  status: "none" | "requested" | "granted" | "declined" | "expired" | "revoked";
  expiresAt: string | null;
  canRequest: boolean;
  /** False when Graph was unreachable and this is the remembered answer. */
  authoritative: boolean;
  requestChannel: "free_form" | "template";
  requestAvailable: boolean;
};

/** One ICE server, as `RTCPeerConnection` wants it. */
export type IceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

/**
 * ICE configuration for a call about to be placed.
 *
 * `relayAvailable` is false when only STUN is configured. The call still goes
 * ahead — refusing to dial would be worse — but on a carrier-grade NAT it can
 * ring, connect, and carry no audio, so the screen warns rather than pretending.
 */
export type CallIceConfig = {
  iceServers: IceServer[];
  relayAvailable: boolean;
};

export type CallStatus =
  | "initiated"
  | "ringing"
  | "accepted"
  | "connected"
  | "rejected"
  | "completed"
  | "failed";

/**
 * A call row as the API returns it.
 *
 * `remoteSdp` is Meta's answer to our offer, and it is nulled once the call
 * ends — a finished call's SDP is a spent handshake artefact, not history.
 */
export type CallRecord = {
  id: string;
  waCallId: string;
  conversationId: string | null;
  customerPhone: string;
  direction: "business_initiated" | "user_initiated";
  status: CallStatus;
  remoteSdp: string | null;
  remoteSdpType: "offer" | "answer" | null;
  startedAt: string | null;
  endedAt: string | null;
  durationSeconds: number | null;
  error: string | null;
};

/**
 * One employee, for the owner's permissions screen — the same list the web
 * /team page shows, minus password/active-state controls this screen doesn't
 * expose. `permissions` are owner-granted extras beyond what `role` already
 * covers, keyed by the same strings the server's GRANTABLE_PERMISSIONS uses.
 */
export type TeamMember = {
  id: string;
  role: string;
  fullName: string | null;
  email: string | null;
  isActive?: boolean;
  permissions: string[];
  /** Added by newer servers; OTA clients must tolerate older API responses. */
  assignedConversationCount?: number;
};

export type TeamResponse = {
  team: TeamMember[];
};
