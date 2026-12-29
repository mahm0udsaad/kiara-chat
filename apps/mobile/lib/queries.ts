import type { LoyaltyPanelData, LoyaltyTrack } from "@/lib/loyalty-text";
import { readCachedReport, writeCachedReport } from "@/lib/report-cache";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as Crypto from "expo-crypto";

import {
  AI_TIMEOUT_MS,
  ApiError,
  apiRequest,
  apiUpload,
  formatMegabytes,
  localUploadFileSize,
  maxDirectUploadBytes,
  SEND_TIMEOUT_MS,
  uploadFileToSignedUrl,
  type UploadFile,
} from "@/lib/api";
import { fieldNotificationDeviceId } from "@/lib/notifications";
import type {
  BootstrapResponse,
  SavedDailySummary,
  BookingReceipt,
  CallPermission,
  CatalogItem,
  ConversationActionsInput,
  ConversationDetail,
  ConversationMessagesPage,
  ConversationSummary,
  ConversationLabel,
  LabelColor,
  ConversationSection,
  ConversationFilters,
  ConversationsResponse,
  CreateOrderInput,
  CustomerAnalysisResult,
  CustomerServiceReport,
  CustomerServiceAgentAnalysis,
  SavedAgentReport,
  WhatsAppSender,
  WhatsAppConnectionState,
  ConversationSenderState,
  CustomerServiceEmployeeActivitiesResponse,
  ConversationAuditReport,
  CustomerTimeline,
  InboxView,
  DispatchInput,
  DispatchPreview,
  DispatchOptionsResponse,
  FieldSessionDashboard,
  FieldSessionState,
  FieldOrder,
  FieldOrderAction,
  FieldOrderListView,
  InternalNote,
  MessageTemplatesResponse,
  CampaignAudienceFilters,
  CampaignAudienceResponse,
  CampaignTemplatesResponse,
  CampaignsResponse,
  OrderDetailResponse,
  OrderCustomerReminder,
  OrderPatch,
  OrderAuditLog,
  OrderReminderContext,
  OrderReminderDelivery,
  OrderSummary,
  OrdersResponse,
  OrdersCalendarResponse,
  OperationsReport,
  OrdersReport,
  RekazCheckResponse,
  RekazPullResponse,
  SavedReply,
  SendOrderReminderInput,
  TeamResponse,
  TripType,
  OrderTracking,
  District,
} from "@/types/api";
import { publicApiRequest } from "@/lib/api";

export const queryKeys = {
  bootstrap: ["bootstrap"] as const,
  conversations: (
    view: InboxView,
    search: string,
    filters: ConversationFilters = EMPTY_CONVERSATION_FILTERS,
  ) =>
    [
      "conversations",
      view,
      search,
      filters.status ?? "",
      filters.contactOutcome ?? "",
      filters.section ?? "",
      filters.labelId ?? "",
      filters.bookingStage ?? "",
      filters.handling ?? "",
      filters.date ?? "",
    ] as const,
  conversation: (id: string) => ["conversation", id] as const,
  conversationMessages: (id: string) => ["conversation-messages", id] as const,
  orders: (search: string) => ["orders", search] as const,
  ordersCalendar: (from: string, to: string) => ["orders-calendar", from, to] as const,
  operationsReport: (from: string, to: string, startTime: string, endTime: string) =>
    ["operations-report", from, to, startTime, endTime] as const,
  ordersReport: (from: string, to: string) => ["orders-report", from, to] as const,
  customerServiceReport: (from: string, to: string, startTime: string, endTime: string) =>
    ["customer-service-report", from, to, startTime, endTime] as const,
  agentAnalysisReports: (personId: string) => ["agent-analysis-reports", personId] as const,
  dailySummaries: ["daily-summaries"] as const,
  senders: ["whatsapp-senders"] as const,
  whatsappConnection: ["whatsapp-connection"] as const,
  conversationSender: (id: string) => ["conversation-sender", id] as const,
  customerServiceEmployeeActivities: (
    personId: string,
    from: string,
    to: string,
    startTime: string,
    endTime: string,
  ) => ["customer-service-activities", personId, from, to, startTime, endTime] as const,
  rekazCheck: ["rekaz-check"] as const,
  order: (id: string) => ["order", id] as const,
  orderReminder: (id: string) => ["order-reminder", id] as const,
  dispatchOptions: ["dispatch-options"] as const,
  districts: ["districts"] as const,
  fieldSession: (token: string) => ["field-session", token] as const,
  fieldOrders: (view?: FieldOrderListView, dayStart?: string) =>
    ["field-orders", view ?? "all", dayStart ?? ""] as const,
  fieldOrder: (id: string) => ["field-order", id] as const,
  customerTimeline: (phone: string) => ["customer-timeline", phone] as const,
  loyaltyCard: (phone: string) => ["loyalty-card", phone] as const,
  callPermission: (id: string) => ["call-permission", id] as const,
  conversationNotes: (id: string) => ["conversation-notes", id] as const,
  conversationAudit: (id: string) => ["conversation-audit", id] as const,
  orderAudit: (id: string) => ["order-audit", id] as const,
  catalog: ["catalog"] as const,
  mediaUrl: (path: string, format = "") => ["media-url", path, format] as const,
  team: ["team"] as const,
};

export function useBootstrap(enabled = true) {
  return useQuery({
    queryKey: queryKeys.bootstrap,
    queryFn: () =>
      apiRequest<BootstrapResponse>("/bootstrap", {
        // Bootstrap is a small database read. A shorter attempt plus one
        // transient retry recovers faster than one 20s foreground stall.
        timeoutMs: 10_000,
      }),
    enabled,
    retry: (failureCount, error) =>
      failureCount < 1 &&
      error instanceof ApiError &&
      (error.status === 0 || error.status >= 500),
    retryDelay: 750,
    staleTime: 5 * 60_000,
  });
}
/** No refinement beyond the open view — the inbox's resting state. */
export const EMPTY_CONVERSATION_FILTERS: ConversationFilters = {
  status: null,
  contactOutcome: null,
  section: null,
  labelId: null,
  bookingStage: null,
  handling: null,
  date: null,
};

export function useConversations(
  view: InboxView,
  search = "",
  options: {
    enabled?: boolean;
    filters?: ConversationFilters;
    /**
     * False while the list is off screen. Tabs keep the inbox mounted under
     * every other screen, and each refresh loads every conversation on the
     * server: an unwatched list stays cached and catches up once, when it is
     * shown again, instead of refreshing on every message.
     */
    subscribed?: boolean;
  } = {},
) {
  const filters = options.filters ?? EMPTY_CONVERSATION_FILTERS;
  return useInfiniteQuery({
    subscribed: options.subscribed ?? true,
    // An unsubscribed list has no listener, so the default 5 minutes would
    // drop it while she is still in a chat and show a blank inbox on return.
    gcTime: 30 * 60_000,
    queryKey: queryKeys.conversations(view, search, filters),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({
        view,
        offset: String(pageParam),
        limit: "50",
      });
      if (search) params.set("q", search);
      if (filters.status) params.set("status", filters.status);
      if (filters.contactOutcome) params.set("outcome", filters.contactOutcome);
      if (filters.section) params.set("section", filters.section);
      if (filters.labelId) params.set("label", filters.labelId);
      if (filters.bookingStage) params.set("stage", filters.bookingStage);
      if (filters.handling) params.set("handling", filters.handling);
      if (filters.date) params.set("date", filters.date);
      return apiRequest<ConversationsResponse>(`/conversations?${params.toString()}`);
    },
    getNextPageParam: (lastPage) =>
      lastPage.conversations.nextOffset ?? undefined,
    enabled: options.enabled ?? true,
    // Keep results while only the search text changes. Reusing one tab's rows
    // after the employee switches views would briefly put ordinary customers
    // under the specialist tab (or vice versa) while the new request resolves.
    placeholderData: (previous, previousQuery) => {
      const previousKey = previousQuery?.queryKey;
      const sameViewAndFilters =
        previousKey?.[1] === view &&
        previousKey?.[3] === (filters.status ?? "") &&
        previousKey?.[4] === (filters.contactOutcome ?? "") &&
        previousKey?.[5] === (filters.section ?? "") &&
        previousKey?.[6] === (filters.labelId ?? "") &&
        previousKey?.[7] === (filters.bookingStage ?? "") &&
        previousKey?.[8] === (filters.handling ?? "") &&
        previousKey?.[9] === (filters.date ?? "");
      return sameViewAndFilters ? previous : undefined;
    },
    // InboxLiveProvider invalidates this query when a conversation changes,
    // and React Query refreshes stale data when the app returns to the
    // foreground. Polling used to reload every conversation plus all of its
    // classification data from Supabase every 30 seconds on every active
    // device, even while nothing changed.
  });
}

/** The tab badge: unclaimed "new" threads, without loading a page of them. */
// Under "conversations" on purpose: every employee action that invalidates the
// lists (take, release, transfer…) refreshes the badge with them.
export const NEW_CONVERSATION_COUNT_KEY = ["conversations", "count", "new"] as const;

/**
 * Just the number for the inbox tab badge.
 *
 * Asks for a single row — the server's counts come with every list response —
 * and is refreshed by InboxLiveProvider at most every few seconds. While the
 * inbox itself is open, its own list response writes this number, so the badge
 * costs no request of its own.
 */
export function useNewConversationCount(enabled: boolean) {
  return useQuery({
    queryKey: NEW_CONVERSATION_COUNT_KEY,
    queryFn: async () => {
      const response = await apiRequest<ConversationsResponse>("/conversations?view=new&limit=1");
      return response.counts.new;
    },
    enabled,
    staleTime: 20_000,
  });
}

/** A reply is watched for its ticks for this long after it was sent. */
const TICKS_WATCH_MS = 10 * 60_000;

export function useConversation(id: string) {
  return useQuery({
    queryKey: queryKeys.conversation(id),
    queryFn: () => apiRequest<ConversationDetail>(`/conversations/${id}`),
    enabled: Boolean(id),
    // Realtime and push events invalidate the open conversation, but nothing
    // announces a delivered or read receipt. So the open thread looks again
    // only while a reply from the last few minutes is still waiting for its
    // blue ticks, and stops as soon as it has them or the window passes — it
    // is never an unconditional polling loop over a thread that sits unchanged.
    refetchInterval: (query) => {
      const now = Date.now();
      return query.state.data?.messages.some(
        (message) =>
          message.role === "agent" &&
          (message.delivery_status === "sent" || message.delivery_status === "delivered") &&
          now - Date.parse(message.created_at) < TICKS_WATCH_MS,
      )
        ? 15_000
        : false;
    },
    refetchIntervalInBackground: false,
  });
}

/**
 * May we call this customer, and may we ask?
 *
 * The server reconciles this against Meta rather than trusting its own table —
 * a permission can lapse with no webhook at all when the customer revokes it
 * or four calls go unanswered. `staleTime` keeps the screen from paying for
 * that round trip on every focus; the server holds its own short cache behind
 * this, so a stale badge self-corrects within a minute.
 */
export function useCallPermission(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.callPermission(id),
    queryFn: () => apiRequest<CallPermission>(`/conversations/${id}/call-permission`),
    enabled: Boolean(id) && enabled,
    staleTime: 60_000,
    // Never the reason a thread fails to open: the screen treats an error as
    // "unknown" and simply hides the pill.
    retry: 1,
  });
}

/** Ask the customer for permission to call her. */
export function useRequestCallPermission(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body?: string) =>
      apiRequest<{ conversationId: string; messageSid: string; status: string }>(
        `/conversations/${id}/call-permission`,
        {
          method: "POST",
          body: JSON.stringify(body?.trim() ? { body } : {}),
        },
      ),
    onSuccess: async () => {
      // The ask is posted into the thread, so the message list is the one the
      // employee is looking at and is awaited; the pill follows from the same
      // refetch.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.callPermission(id),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.conversationMessages(id),
      });
    },
  });
}

/** The thread history, newest page first and older pages on upward scroll. */
export function useConversationMessages(id: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: queryKeys.conversationMessages(id),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "25" });
      if (pageParam) params.set("before", pageParam);
      return apiRequest<ConversationMessagesPage>(
        `/conversations/${id}/messages?${params.toString()}`,
      );
    },
    getNextPageParam: (lastPage) => lastPage.nextBefore ?? undefined,
    enabled: Boolean(id) && enabled,
    // Free-form replies are recorded first and sent in the server's background
    // task. Keep checking only while the open conversation contains a queued
    // outbound message so its delivery pill updates as soon as the provider
    // result has been written back.
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.messages.some(
          (message) =>
            message.role === "agent" &&
            (message.delivery_status === "queued" ||
              message.delivery_status === "pending" ||
              message.delivery_status === "sending"),
        ),
      )
        ? 2_000
        : false,
    refetchIntervalInBackground: false,
  });
}

export function useTakeConversation(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<{ conversation: ConversationSummary }>(`/conversations/${id}/take`, { method: "POST" }),
    onSuccess: async () => {
      // The open thread is awaited because the screen renders it: the reply
      // should be in the list before the composer clears. The inbox list is
      // behind that screen and only its preview line changes, so it refreshes
      // on its own — awaiting it meant every send also waited on a refetch of
      // every page of the inbox the employee had scrolled through.
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.conversation(id),
      });
    },
  });
}

/**
 * Admin override: move a conversation away from the employee holding it.
 *
 * Separate from `useTakeConversation` on purpose — that one claims an
 * unassigned thread, this one overrides a colleague and therefore refuses to
 * run without a reason, which is stored on the accountability event.
 */
export function useTakeOverConversation(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (reason: string) =>
      apiRequest<{
        conversation: ConversationSummary;
        previousAssignee: string | null;
      }>(`/conversations/${id}/takeover`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      }),
    onSuccess: async () => {
      // The open thread is awaited because the screen renders it: the reply
      // should be in the list before the composer clears. The inbox list is
      // behind that screen and only its preview line changes, so it refreshes
      // on its own — awaiting it meant every send also waited on a refetch of
      // every page of the inbox the employee had scrolled through.
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.conversation(id),
      });
    },
  });
}

export function useMarkConversationRead(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<{ conversationId: string; unreadCount: 0 }>(
        `/conversations/${id}/read`,
        { method: "POST" },
      ),
    retry: 2,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["conversations"] }),
  });
}

export function useReply(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { text: string; idempotencyKey: string; replyToMessageId?: string }) =>
      apiRequest<{ conversationId: string; messageId: string; deliveryStatus: string }>(`/conversations/${id}/reply`, {
        method: "POST",
        body: JSON.stringify({
          body: input.text,
          idempotencyKey: input.idempotencyKey,
          replyToMessageId: input.replyToMessageId,
        }),
      }),
    onSuccess: async () => {
      // The open thread is awaited because the screen renders it: the reply
      // should be in the list before the composer clears. The inbox list is
      // behind that screen and only its preview line changes, so it refreshes
      // on its own — awaiting it meant every send also waited on a refetch of
      // every page of the inbox the employee had scrolled through.
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.conversationMessages(id),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.conversation(id),
      });
    },
  });
}

/**
 * Send one attachment — a photo, a document, or a voice note.
 *
 * `voiceNote` is what turns an audio file into a WhatsApp push-to-talk bubble
 * rather than a plain audio attachment, so it is set only for something the
 * microphone just captured.
 */
export function useSendMedia(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      file: UploadFile;
      caption?: string;
      voiceNote?: boolean;
      idempotencyKey: string;
      /** The number the composer showed; checked on the server. */
      senderAccountId?: string;
    }) => {
      const sizeBytes = localUploadFileSize(input.file);
      const sizeLimit = maxDirectUploadBytes(input.file.type);
      if (sizeBytes > sizeLimit) {
        throw new ApiError(
          `الملف أكبر من الحد المسموح (${formatMegabytes(sizeLimit)}).`,
          413,
          "FILE_TOO_LARGE",
        );
      }
      const ticket = await apiRequest<{
        signedUrl: string;
        storagePath: string;
      }>(`/conversations/${id}/media/upload`, {
        method: "POST",
        body: JSON.stringify({
          contentType: input.file.type,
          filename: input.file.name,
          idempotencyKey: input.idempotencyKey,
          sizeBytes,
        }),
      });
      await uploadFileToSignedUrl(ticket.signedUrl, input.file);
      return apiRequest<{
        conversationId: string;
        messageId: string | null;
        deliveryStatus: string;
      }>(`/conversations/${id}/media`, {
        method: "POST",
        body: JSON.stringify({
          caption: input.caption ?? "",
          contentType: input.file.type,
          filename: input.file.name,
          idempotencyKey: input.idempotencyKey,
          sizeBytes,
          storagePath: ticket.storagePath,
          voiceNote: input.voiceNote === true,
          senderAccountId: input.senderAccountId,
        }),
        timeoutMs: SEND_TIMEOUT_MS,
      });
    },
    onSuccess: async () => {
      // The open thread is awaited because the screen renders it: the reply
      // should be in the list before the composer clears. The inbox list is
      // behind that screen and only its preview line changes, so it refreshes
      // on its own — awaiting it meant every send also waited on a refetch of
      // every page of the inbox the employee had scrolled through.
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.conversationMessages(id),
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.conversation(id),
      });
    },
  });
}

/** The services and packages the composer can drop into a reply. */
export function useCatalog(enabled = true) {
  return useQuery({
    queryKey: queryKeys.catalog,
    queryFn: () => apiRequest<{ items: CatalogItem[] }>("/catalog"),
    enabled,
    // The price list changes a few times a year, not a few times an hour.
    staleTime: 30 * 60_000,
  });
}

/** What a pull from Rekaz changed in the services list. */
export type CatalogSyncResult = {
  checkedAt: string;
  rekazCount: number;
  added: string[];
  updated: { name: string; changes: string[] }[];
  notOnRekaz: string[];
};

/**
 * Pull new and changed services from Rekaz into the app. The catalogue is
 * cached for half an hour above, so a pull refreshes it at once rather than
 * leaving the new service invisible until the cache runs out.
 */
export function useSyncCatalogFromRekaz() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<CatalogSyncResult>("/catalog/sync", {
        method: "POST",
        // Two Rekaz reads and a batch of writes; more than the default allows.
        timeoutMs: 60_000,
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.catalog }),
  });
}

/**
 * A signed URL for one stored attachment. The signature lasts an hour, so the
 * cache is held just under that and never refetched in the background — a
 * thread being re-read should not re-sign every photo in it.
 *
 * `format: "caf"` asks the server for an iOS-playable remux of a WhatsApp
 * voice note instead of the stored Ogg. It is part of the cache key, so the
 * two containers never serve each other's signed URL.
 */
export function useMediaUrl(
  path: string | null,
  enabled = true,
  format?: "caf",
) {
  return useQuery({
    queryKey: queryKeys.mediaUrl(path ?? "", format ?? ""),
    queryFn: () =>
      apiRequest<{ url: string; expiresIn: number }>(
        `/media?path=${encodeURIComponent(path!)}` +
          (format ? `&format=${format}` : ""),
      ),
    enabled: Boolean(path) && enabled,
    staleTime: 50 * 60_000,
    gcTime: 55 * 60_000,
    retry: 1,
  });
}

/** Upload a receipt without sending it to the customer as a chat message. */
export function useSaveBookingReceipt(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: UploadFile) =>
      apiUpload<{ receipt: BookingReceipt }>(
        `/conversations/${id}/receipt`,
        { file },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.conversation(id),
      });
    },
  });
}

export function useUpdateConversationActions(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ConversationActionsInput) =>
      apiRequest<{ ok: true }>(`/conversations/${id}/actions`, {
        method: "PUT",
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      // The open thread is awaited because the screen renders it: the reply
      // should be in the list before the composer clears. The inbox list is
      // behind that screen and only its preview line changes, so it refreshes
      // on its own — awaiting it meant every send also waited on a refetch of
      // every page of the inbox the employee had scrolled through.
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.conversation(id),
      });
    },
  });
}

/**
 * Confirm the appointment from inside the chat.
 *
 * Creates the pending visit only — the caller then opens the dispatch screen,
 * where the exact driver and specialist messages are reviewed before anything
 * is sent. Creating the order also clears the assistant's booking request, so
 * the conversation is refetched alongside the order lists.
 */
export function useCreateConversationOrder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateOrderInput) =>
      apiRequest<{ order: OrderSummary }>(`/conversations/${id}/orders`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["orders"] }),
        queryClient.invalidateQueries({ queryKey: ["orders-calendar"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.conversation(id) }),
      ]);
    },
  });
}

/** Drop the assistant's booking request without booking anything. */
export function useDismissBookingRequest(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<{ ok: true }>(`/conversations/${id}/booking-request`, {
        method: "DELETE",
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.conversation(id),
      });
    },
  });
}

/**
 * Save a canned reply written on the phone. The sheet reads its list from the
 * bootstrap payload, so that is what has to come back fresh.
 */
export function useCreateSavedReply() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { title: string; body: string }) =>
      apiRequest<{ savedReply: SavedReply }>("/saved-replies", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap });
    },
  });
}

export function useUpdateSavedReply() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; title: string; body: string }) =>
      apiRequest<{ ok: true; savedReply: SavedReply }>(`/saved-replies/${input.id}`, {
        method: "PATCH",
        body: JSON.stringify({ title: input.title, body: input.body }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap }),
  });
}

export function useDeleteSavedReply() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: true }>(`/saved-replies/${id}`, { method: "DELETE" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap }),
  });
}

export function useOrders(search = "") {
  return useQuery({
    queryKey: queryKeys.orders(search),
    queryFn: () => {
      const params = new URLSearchParams();
      if (search) params.set("q", search);
      const query = params.toString();
      return apiRequest<OrdersResponse>(query ? `/orders?${query}` : "/orders");
    },
    placeholderData: (previous) => previous,
    refetchInterval: 60_000,
  });
}

export function useOrdersCalendar(from: string, to: string) {
  return useQuery({
    queryKey: queryKeys.ordersCalendar(from, to),
    queryFn: () =>
      apiRequest<OrdersCalendarResponse>(`/orders/calendar?from=${from}&to=${to}`),
    enabled: Boolean(from && to),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

export function useOperationsReport(
  from: string,
  to: string,
  startTime: string,
  endTime: string,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.operationsReport(from, to, startTime, endTime),
    queryFn: () => {
      const params = new URLSearchParams({ from, to, startTime, endTime });
      return apiRequest<OperationsReport>(`/reports/operations?${params.toString()}`);
    },
    enabled: enabled && Boolean(from && to && startTime && endTime),
    staleTime: 30_000,
  });
}

export function useOrdersReport(from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.ordersReport(from, to),
    queryFn: () => apiRequest<OrdersReport>(`/reports/orders?from=${from}&to=${to}`),
    enabled: enabled && Boolean(from && to),
    staleTime: 30_000,
  });
}

/**
 * A month of customer service reads every message in it and can take longer
 * than the usual 20 s. Giving up at 20 s threw away work the server was about
 * to finish: one load in three failed that way in late October 2026.
 */
const SLOW_REPORT_TIMEOUT_MS = 45_000;

export function useCustomerServiceReport(
  from: string,
  to: string,
  startTime: string,
  endTime: string,
  enabled = true,
) {
  const cacheKey = `customer-service:${from}:${to}:${startTime}:${endTime}`;
  return useQuery({
    queryKey: queryKeys.customerServiceReport(from, to, startTime, endTime),
    queryFn: async () => {
      const params = new URLSearchParams({ from, to, startTime, endTime });
      const report = await apiRequest<CustomerServiceReport>(
        `/reports/customer-service?${params.toString()}`,
        { timeoutMs: SLOW_REPORT_TIMEOUT_MS },
      );
      writeCachedReport(cacheKey, report);
      return report;
    },
    // Open on the last copy saved on the phone; being older than staleTime,
    // it is refreshed straight away behind it.
    initialData: () => readCachedReport<CustomerServiceReport>(cacheKey)?.data,
    initialDataUpdatedAt: () => readCachedReport(cacheKey)?.at,
    enabled: enabled && Boolean(from && to && startTime && endTime),
    // Building this report reads the full activity history. It refreshes on
    // focus and every report screen has pull-to-refresh; polling every 30 s
    // repeated that expensive work while the owner was reading it.
    staleTime: 2 * 60_000,
  });
}

export function useCustomerServiceEmployeeActivities(
  personId: string,
  from: string,
  to: string,
  startTime: string,
  endTime: string,
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: queryKeys.customerServiceEmployeeActivities(personId, from, to, startTime, endTime),
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({
        personId,
        from,
        to,
        startTime,
        endTime,
        offset: String(pageParam),
        limit: "20",
      });
      return apiRequest<CustomerServiceEmployeeActivitiesResponse>(
        `/reports/customer-service/activities?${params.toString()}`,
        { timeoutMs: SLOW_REPORT_TIMEOUT_MS },
      );
    },
    getNextPageParam: (lastPage) => lastPage.nextOffset ?? undefined,
    enabled: enabled && Boolean(personId && from && to && startTime && endTime),
  });
}

export function useAnalyzeCustomerServiceAgent(
  personId: string,
  from: string,
  to: string,
  startTime: string,
  endTime: string,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<{ analysis: CustomerServiceAgentAnalysis; report?: SavedAgentReport | null }>(
        "/reports/customer-service/analysis",
        {
          method: "POST",
          body: JSON.stringify({ personId, from, to, startTime, endTime }),
          // Reads up to 30 chats and writes a long review; the server allows 120 s.
          timeoutMs: AI_TIMEOUT_MS * 2.5,
        },
      ),
    onSuccess: ({ report }) => {
      const key = queryKeys.agentAnalysisReports(personId);
      // Show the new review at once; the refetch confirms what was saved.
      if (report) {
        queryClient.setQueryData<{ reports: SavedAgentReport[] }>(key, (current) => ({
          reports: [report, ...(current?.reports ?? []).filter((item) => item.id !== report.id)],
        }));
      }
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

/** Saved AI summaries of the day's chats, newest first, across days. */
export function useDailySummaries(enabled = true) {
  return useQuery({
    queryKey: queryKeys.dailySummaries,
    queryFn: () =>
      apiRequest<{ saved: SavedDailySummary | null; history?: SavedDailySummary[] }>("/reports/daily-summary"),
    enabled,
    staleTime: 60_000,
  });
}

/** The analyze button: a new run is added on top; earlier runs stay. */
export function useGenerateDailySummary(day: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<{ day: string; saved: SavedDailySummary }>("/reports/daily-summary", {
        method: "POST",
        body: JSON.stringify({ day }),
        // Reads up to 80 chats; the server allows 120 s.
        timeoutMs: AI_TIMEOUT_MS * 2.5,
      }),
    onSuccess: ({ saved }) => {
      queryClient.setQueryData<{ saved: SavedDailySummary | null; history?: SavedDailySummary[] }>(
        queryKeys.dailySummaries,
        (current) => ({
          saved,
          history: [saved, ...(current?.history ?? []).filter((item) => !saved.id || item.id !== saved.id)],
        }),
      );
    },
  });
}

/**
 * Her saved AI reviews, newest first. The screen opens on the latest one and
 * keeps the rest in a collapsed list until the owner runs a new review.
 */
export function useAgentAnalysisReports(personId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.agentAnalysisReports(personId),
    queryFn: () =>
      apiRequest<{ reports: SavedAgentReport[] }>(
        `/reports/customer-service/analysis?personId=${encodeURIComponent(personId)}`,
      ),
    enabled: enabled && Boolean(personId),
    staleTime: 5 * 60_000,
  });
}

/**
 * What a Rekaz pull would change. The server caches the upstream read for a
 * minute, so polling here costs the calendar nothing extra.
 */
export function useRekazCheck(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.rekazCheck,
    queryFn: () => apiRequest<RekazCheckResponse>("/rekaz/sync"),
    enabled: options.enabled ?? true,
    staleTime: 60_000,
    // A disconnected Rekaz account stays disconnected until someone fixes it
    // on the server, so polling it every five minutes is a login attempt per
    // phone per five minutes against an account that can be locked out.
    refetchInterval: (query) =>
      isRekazAuthError(query.state.error) ? false : 5 * 60_000,
    // Rekaz being unreachable is an integration warning, not a reason to
    // retry hard from every phone on the floor.
    retry: (failureCount, error) =>
      !isRekazAuthError(error) && failureCount < 1,
  });
}

/** A Rekaz failure a retry cannot fix — the salon account needs reconnecting. */
const isRekazAuthError = (error: unknown) =>
  error instanceof ApiError && error.code === "REKAZ_AUTH_REQUIRED";

/**
 * Raise the operational order for a Rekaz visit. Creates the pending visit
 * only — the caller then opens the dispatch confirmation, which is where the
 * exact outbound text is shown and edited.
 */
export function useCreateOrderFromReservation() {
  const queryClient = useQueryClient();
  return useMutation({
    // `intent: "open"` raises the order only to open the visit (to set its
    // district, say), so the server lets a completed or unconfirmed Rekaz
    // visit through. A bare id is «طلب سائق» and keeps the dispatch check.
    mutationFn: (
      input: string | { reservationId: string; intent: "dispatch" | "open" },
    ) =>
      apiRequest<{ order: OrderSummary }>("/orders/from-reservation", {
        method: "POST",
        body: JSON.stringify(
          typeof input === "string" ? { reservationId: input } : input,
        ),
      }),
    // Deliberately not awaited. `invalidateQueries` resolves only once every
    // active query has refetched, and react-query awaits this callback before
    // running the one passed to `mutate` — so awaiting it here held the
    // dispatch modal shut through a calendar refetch and an orders refetch
    // after the order already existed. The employee tapped طلب سائق and
    // watched nothing happen for several seconds. The lists catch up on their
    // own while she works in the modal.
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["orders-calendar"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}

/**
 * A second specialist and driver for a visit already dispatched. Creates only
 * the pending order; the caller opens its dispatch screen like any other.
 */
export function useCreateExtraTeamOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (orderId: string) =>
      apiRequest<{ order: OrderSummary }>(`/orders/${orderId}/extra-team`, {
        method: "POST",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["orders-calendar"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}

export function useRekazPull() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<RekazPullResponse>("/rekaz/sync", { method: "POST" }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["orders-calendar"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.rekazCheck }),
        queryClient.invalidateQueries({ queryKey: ["orders"] }),
      ]);
    },
  });
}

/**
 * Everything the actions sheet can do to a conversation beyond its editable
 * fields. These are immediate operations, not part of the sheet's draft: an
 * employee who hands a thread to a colleague has handed it over, whether or
 * not she then presses save.
 */
function useConversationMutation<TVariables>(
  id: string,
  request: (variables: TVariables) => Promise<unknown>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.conversation(id) }),
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
      ]);
    },
  });
}

/** Hand the thread back to the unassigned queue. */
export function useReleaseConversation(id: string) {
  return useConversationMutation(id, () =>
    apiRequest<{ conversation: ConversationSummary }>(
      `/conversations/${id}/release`,
      { method: "POST" },
    ),
  );
}

/** Hand the thread to a named colleague. */
export function useTransferConversation(id: string) {
  return useConversationMutation(id, (targetTeamMemberId: string) =>
    apiRequest<{ conversation: ConversationSummary }>(
      `/conversations/${id}/transfer`,
      {
        method: "POST",
        body: JSON.stringify({ targetTeamMemberId }),
      },
    ),
  );
}

/** Owner-only: route the thread to one employee, or clear the route. */
export function useSetConversationRouting(id: string) {
  return useConversationMutation(id, (targetTeamMemberId: string | null) =>
    apiRequest<{ conversation: ConversationSummary }>(
      `/conversations/${id}/routing`,
      {
        method: "PUT",
        body: JSON.stringify({ targetTeamMemberId }),
      },
    ),
  );
}

/** Whole team: file the thread under a section, or clear it. */
export function useSetConversationSection(id: string) {
  return useConversationMutation(id, (section: ConversationSection | null) =>
    apiRequest<{ conversation: ConversationSummary }>(
      `/conversations/${id}/section`,
      {
        method: "PUT",
        body: JSON.stringify({ section }),
      },
    ),
  );
}

/**
 * Owner-only: hide the whole thread from Kiara's own view. This never reaches
 * WhatsApp — the Business Platform has no "delete for everyone" call, so
 * nothing changes on the customer's phone. See the server's
 * `clearConversationMessages`.
 */
export function useClearConversation(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<{ ok: true }>(`/conversations/${id}/clear`, { method: "POST" }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.conversationMessages(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.conversation(id) }),
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
      ]);
    },
  });
}

/**
 * Hide one message from Kiara's own view of the thread. Same caveat as
 * `useClearConversation`: local to Kiara, not a WhatsApp unsend.
 */
export function useDeleteMessage(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) =>
      apiRequest<{ ok: true }>(`/conversations/${conversationId}/messages/${messageId}`, {
        method: "DELETE",
      }),
    // The chat screen falls back to `conversation.data.messages` (from
    // useConversation) whenever the infinite-query pages haven't loaded a
    // message yet, so that query has to be invalidated alongside the
    // messages one — otherwise its stale copy of the deleted message keeps
    // surfacing in the merged list even after the pages refetch clean.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.conversationMessages(conversationId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.conversation(conversationId) }),
      ]),
  });
}

/** Owner-only: the employee list for the permissions screen. */
export function useTeam(enabled = true) {
  return useQuery({
    queryKey: queryKeys.team,
    queryFn: () => apiRequest<TeamResponse>("/team"),
    enabled,
  });
}

/**
 * Owner-only: replace one employee's granted extras. Narrower than the web
 * route on purpose — this screen only ever touches `permissions`.
 */
export function useSetTeamMemberPermissions() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, permissions }: { id: string; permissions: string[] }) =>
      apiRequest<{ ok: true }>(`/team/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ permissions }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.team }),
  });
}

export type ReleaseConversationsScope =
  | { scope: "mine" }
  | { scope: "member"; teamMemberId: string }
  | { scope: "all" };

type ReleaseConversationsResult = {
  ok: true;
  count: number;
  conversationIds: string[];
};

/**
 * OTA compatibility for servers deployed before the bulk-release endpoint.
 *
 * Those servers already expose the paginated inbox and the authorized
 * one-conversation release route. Read every relevant page, then hand the
 * conversations back in small batches so an OTA can ship independently of a
 * web deployment. Once the new endpoint exists this path is never used.
 */
async function releaseConversationsWithLegacyApi(
  scope: ReleaseConversationsScope,
): Promise<ReleaseConversationsResult> {
  const view: InboxView = scope.scope === "mine" ? "mine" : "all";
  const targets: string[] = [];
  let offset = 0;

  while (true) {
    const params = new URLSearchParams({
      view,
      offset: String(offset),
      limit: "100",
    });
    const page = await apiRequest<ConversationsResponse>(
      `/conversations?${params.toString()}`,
    );
    for (const conversation of page.conversations.items) {
      const matches =
        scope.scope === "mine"
          ? Boolean(conversation.assigned_to)
          : scope.scope === "member"
            ? conversation.assigned_to === scope.teamMemberId
            : Boolean(conversation.assigned_to);
      if (matches) targets.push(conversation.id);
    }
    const nextOffset = page.conversations.nextOffset;
    if (nextOffset === null) break;
    offset = nextOffset;
  }

  const released: string[] = [];
  for (let start = 0; start < targets.length; start += 5) {
    const batch = targets.slice(start, start + 5);
    const results = await Promise.allSettled(
      batch.map(async (id) => {
        // The legacy single-release endpoint predates exclusive routing and
        // leaves `metadata.routed_to` intact. Admin scopes can clear it through
        // the routing endpoint that already exists on those same servers.
        if (scope.scope !== "mine") {
          await apiRequest<{ conversation: ConversationSummary }>(
            `/conversations/${id}/routing`,
            {
              method: "PUT",
              body: JSON.stringify({ targetTeamMemberId: null }),
            },
          );
        }
        return apiRequest<{ conversation: ConversationSummary }>(
          `/conversations/${id}/release`,
          { method: "POST" },
        );
      }),
    );
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        const conversationId = batch[index];
        if (conversationId) released.push(conversationId);
        return;
      }
      // The row can be transferred or deleted after the page read. It no
      // longer belongs to this release scope, so that race is already safe.
      if (
        result.reason instanceof ApiError &&
        (result.reason.status === 403 || result.reason.status === 404)
      ) {
        return;
      }
      throw result.reason;
    });
  }

  return { ok: true, count: released.length, conversationIds: released };
}

/** Shift-end handoff for the current employee, one employee, or the team. */
export function useReleaseAllConversations() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (scope: ReleaseConversationsScope) => {
      try {
        return await apiRequest<ReleaseConversationsResult>(
          "/conversations/release-all",
          { method: "POST", body: JSON.stringify(scope) },
        );
      } catch (error) {
        const bulkEndpointUnavailable =
          error instanceof ApiError &&
          (error.status === 404 ||
            error.status === 405 ||
            error.code === "CONVERSATIONS_RELEASE_FAILED");
        if (!bulkEndpointUnavailable) throw error;
        return releaseConversationsWithLegacyApi(scope);
      }
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.team }),
      ]),
  });
}

/** Internal notes — staff-only, never sent to the customer. */
export function useConversationNotes(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.conversationNotes(id),
    queryFn: () =>
      apiRequest<{ notes: InternalNote[] }>(`/conversations/${id}/notes`),
    enabled: Boolean(id) && enabled,
    staleTime: 30_000,
  });
}

export function useAddConversationNote(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: string) =>
      apiRequest<{ note: InternalNote }>(`/conversations/${id}/notes`, {
        method: "POST",
        body: JSON.stringify({ body }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.conversationNotes(id),
      });
    },
  });
}

export function useOrder(id: string) {
  return useQuery({
    queryKey: queryKeys.order(id),
    queryFn: () => apiRequest<OrderDetailResponse>(`/orders/${id}`),
    enabled: Boolean(id),
    refetchInterval: 20_000,
  });
}

export function useOrderCustomerReminder(id: string) {
  return useQuery({
    queryKey: ["order-customer-reminder", id] as const,
    queryFn: () => apiRequest<{ reminder: OrderCustomerReminder }>(`/orders/${id}/customer-reminder`),
    enabled: Boolean(id),
    refetchInterval: 20_000,
  });
}

export function useSendOrderCustomerReminder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: string) =>
      apiRequest<{ reminder: OrderCustomerReminder; messageId: string; sentAt: string }>(
        `/orders/${id}/customer-reminder`,
        { method: "POST", body: JSON.stringify({ body }) },
      ),
    onSettled: async () => {
      // An uncertain provider result must also refresh the button state.
      await queryClient.invalidateQueries({ queryKey: ["order-customer-reminder", id] });
    },
  });
}

/**
 * The AI read of one customer's experience, from her profile.
 *
 * A mutation rather than a query on purpose: it costs a model call, so it
 * happens when an employee asks for it and never on screen open.
 */
export function useAnalyzeCustomer(phone: string) {
  return useMutation({
    mutationFn: () =>
      apiRequest<{ analysis: CustomerAnalysisResult }>(
        `/customers/${encodeURIComponent(phone)}/analysis`,
        { method: "POST" },
      ),
  });
}

export function useAnalyzeOrder(id: string) {
  return useMutation({
    mutationFn: () =>
      apiRequest<{ analysis: CustomerAnalysisResult }>(`/orders/${id}/analysis`, {
        method: "POST",
      }),
  });
}

/**
 * One customer's whole record. The lifetime Rekaz lookup is a live upstream
 * call, so this is not polled — the screen refreshes on pull-to-refresh.
 */
export function useCustomerTimeline(phone: string) {
  return useQuery({
    queryKey: queryKeys.customerTimeline(phone),
    queryFn: () =>
      apiRequest<CustomerTimeline>(
        // The profile renders her visits, not her chat: asking for the
        // timeline without messages keeps the response to what it shows.
        `/customers/${encodeURIComponent(phone)}/timeline?messages=0`,
      ),
    enabled: Boolean(phone),
    staleTime: 2 * 60_000,
  });
}

export function useDispatchOptions() {
  return useQuery({
    queryKey: queryKeys.dispatchOptions,
    queryFn: () => apiRequest<DispatchOptionsResponse>("/dispatch-options"),
    staleTime: 5 * 60_000,
  });
}

export function useUpdateOrder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: OrderPatch) =>
      apiRequest<{ order: OrderDetailResponse["order"] }>(`/orders/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...patch,
          idempotencyKey: Crypto.randomUUID(),
        }),
      }),
    onSuccess: async ({ order }, patch) => {
      if ("price" in patch || "returnPrice" in patch) {
        const tripCost = "returnPrice" in patch
          ? order.return_price ?? null
          : order.price ?? null;
        const affectedDriverId = "returnPrice" in patch
          ? order.return_driver_id
          : order.driver_id;
        // The driver report may be behind this details screen in the native
        // stack. Put the saved value in its cached visit immediately, then
        // invalidate below to verify it against the server. Without this the
        // report can briefly keep saying SAR 0.00 after a successful save.
        queryClient.setQueriesData<OperationsReport>(
          { queryKey: ["operations-report"] },
          (current) =>
            current
              ? {
                  ...current,
                  events: {
                    specialist: current.events.specialist.map((event) =>
                      "price" in patch && event.orderId === id
                        ? { ...event, tripCost }
                        : event,
                    ),
                    driver: current.events.driver.map((event) =>
                      event.orderId === id &&
                      Boolean(affectedDriverId) &&
                      event.personIds.includes(affectedDriverId as string)
                        ? { ...event, tripCost }
                        : event,
                    ),
                  },
                }
              : current,
        );
      }
      // The agenda reads `orders-calendar`, which is a different key from
      // `orders` and is NOT covered by invalidating it — react-query matches
      // key arrays element by element, so "orders" never prefixes
      // "orders-calendar". Leaving it out is what let a card keep offering
      // "طلب سائق" for a minute after a driver had been assigned.
      void queryClient.invalidateQueries({ queryKey: ["orders-calendar"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      void queryClient.invalidateQueries({ queryKey: ["orders-report"] });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["operations-report"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.order(id) }),
      ]);
    },
  });
}

export function useAddOrderDoorPhoto(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      doorPhoto: UploadFile;
      expectedVersion: number;
    }) =>
      apiUpload<{ order: OrderDetailResponse["order"] }>(
        `/orders/${id}/door-photo`,
        {
          doorPhoto: input.doorPhoto,
          expectedVersion: String(input.expectedVersion),
          idempotencyKey: Crypto.randomUUID(),
        },
        { timeoutMs: SEND_TIMEOUT_MS },
      ),
    onSuccess: async ({ order }) => {
      queryClient.setQueryData<OrderDetailResponse>(queryKeys.order(id), (current) =>
        current ? { ...current, order } : current,
      );
      void queryClient.invalidateQueries({ queryKey: ["orders-calendar"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      await queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
    },
  });
}

export function useCancelOrder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest<{ order: OrderDetailResponse["order"] }>(`/orders/${id}`, {
        method: "DELETE",
      }),
    onSuccess: async () => {
      void queryClient.invalidateQueries({ queryKey: ["orders-calendar"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      await queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
    },
  });
}

export function useDispatchOrder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ specialistVoice, doorPhoto, ...input }: DispatchInput) => {
      // The order and its notes are stored by the command, so the dispatch
      // itself cannot half-succeed. What can miss is a nudge: `driverSent` and
      // `specialistSent` are the WhatsApp copies, `notified` the push.
      type Result = {
        order: OrderDetailResponse["order"];
        driverSent: boolean;
        specialistSent: boolean | null;
        notified: boolean;
      };
      const idempotencyKey = Crypto.randomUUID();
      // Either attachment has to travel as multipart — the same deadline
      // either way, because it is the same send.
      if (specialistVoice || doorPhoto) {
        return apiUpload<Result>(
          `/orders/${id}/dispatch`,
          {
            specialistId: input.specialistId,
            ...(input.secondSpecialistId
              ? { secondSpecialistId: input.secondSpecialistId }
              : {}),
            // Multipart carries no objects, so the split travels as JSON text.
            ...(input.serviceAssignments &&
            Object.keys(input.serviceAssignments).length
              ? { serviceAssignments: JSON.stringify(input.serviceAssignments) }
              : {}),
            driverId: input.driverId,
            customerLocation: input.customerLocation,
            ...(input.districtId ? { districtId: input.districtId } : {}),
            driverMessage: input.driverMessage,
            specialistMessage: input.specialistMessage,
            expectedVersion: String(input.expectedVersion),
            idempotencyKey,
            ...(specialistVoice ? { specialistVoice } : {}),
            ...(doorPhoto ? { doorPhoto } : {}),
          },
          { timeoutMs: SEND_TIMEOUT_MS },
        );
      }
      return apiRequest<Result>(
        `/orders/${id}/dispatch`,
        {
          method: "POST",
          timeoutMs: SEND_TIMEOUT_MS,
          body: JSON.stringify({ ...input, idempotencyKey }),
        },
      );
    },
    // Same reason as above: the screen closes on send, and holding it open
    // for the refetches only makes a finished action look unfinished.
    onSuccess: () => {
      // The agenda's own key — see useUpdateOrder. Without it the card the
      // employee returns to still says "طلب سائق" after she has just sent one.
      void queryClient.invalidateQueries({ queryKey: ["orders-calendar"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
    },
  });
}

/**
 * Where the visit stands plus the reminder text to open the composer with.
 *
 * Polled on the same cadence as the order itself: a field step confirmed on
 * the driver's phone should change what this screen says one refresh later,
 * not when the employee thinks to pull down.
 */
export function useOrderReminder(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.orderReminder(id),
    queryFn: () =>
      apiRequest<{ reminder: OrderReminderContext }>(`/orders/${id}/reminders`),
    enabled: Boolean(id) && enabled,
    refetchInterval: 20_000,
  });
}

export function useSendOrderReminder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SendOrderReminderInput) =>
      apiRequest<{ delivery: OrderReminderDelivery }>(`/orders/${id}/reminders`, {
        method: "POST",
        // A WhatsApp send sits inside this one, and the server — not the
        // phone — decides when it has failed.
        timeoutMs: SEND_TIMEOUT_MS,
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.orderReminder(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
    },
  });
}

export function useDispatchPreview(id: string) {
  return useMutation({
    mutationFn: (input: {
      specialistId: string;
      secondSpecialistId?: string | null;
      /** `{ serviceId: specialistId }`, so the preview names who does what. */
      serviceAssignments?: Record<string, string> | null;
      driverId: string;
      /** So the preview quotes the address about to be committed. */
      customerLocation: string;
      specialistNote: string;
      tripType: TripType;
      /** Rekaz bookings to add to the visit before the text is written. */
      addServiceSourceIds?: string[];
    }) =>
      apiRequest<{ preview: DispatchPreview }>(`/orders/${id}/dispatch/preview`, {
        method: "POST",
        // Writes the specialist's copy in her own language, so a model call
        // sits in the middle of this one.
        timeoutMs: AI_TIMEOUT_MS,
        body: JSON.stringify(input),
      }),
  });
}

export function useFieldSession(token: string) {
  return useQuery({
    queryKey: queryKeys.fieldSession(token),
    queryFn: async () => {
      const response = await publicApiRequest<{
        dashboard: FieldSessionDashboard;
      }>(`/api/session/${encodeURIComponent(token)}`);
      return response.dashboard;
    },
    enabled: Boolean(token),
    refetchInterval: 30_000,
  });
}

export function useFieldSessionAction(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { orderId: string; action: "start" | "complete" }) =>
      publicApiRequest<{ ok: true; state: FieldSessionState }>(
        `/api/session/${encodeURIComponent(token)}`,
        { method: "POST", body: JSON.stringify(input) },
      ),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.fieldSession(token) }),
  });
}

function localDayBounds(now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { dayStart: start.toISOString(), dayEnd: end.toISOString() };
}

export function useFieldOrders(view: FieldOrderListView = "today") {
  const { dayStart, dayEnd } = localDayBounds();
  const params = new URLSearchParams({ view });
  if (view !== "done") {
    params.set("dayStart", dayStart);
    params.set("dayEnd", dayEnd);
  }
  return useQuery({
    queryKey: queryKeys.fieldOrders(view, dayStart),
    queryFn: () =>
      apiRequest<{ orders: FieldOrder[] }>(`/field/orders?${params.toString()}`),
    refetchInterval: 30_000,
  });
}

export function useFieldOrder(id: string) {
  return useQuery({
    queryKey: queryKeys.fieldOrder(id),
    queryFn: () => apiRequest<{ order: FieldOrder }>(`/field/orders/${id}`),
    enabled: Boolean(id),
    refetchInterval: 20_000,
  });
}

export function useFieldOrderAction(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      action: FieldOrderAction;
      expectedVersion: number;
      /** Typed by the person when a position could not be fixed. */
      exceptionReason?: string;
      completionOutcome?: "done" | "not_done";
      completionNote?: string;
    }) => {
      // Location capture is switched off. It used to run before every step —
      // a permission check, sometimes an OS dialog, then up to six seconds
      // waiting for a fix — and the field team could not finish visits: three
      // specialists recorded 23 started services in a row with no completion.
      // The step itself is what the salon runs on, so it no longer waits on
      // anything. The server accepts a step without a position and simply
      // records no checkpoint for it.
      //
      // To restore it, send `location` again from `captureFieldLocation()` —
      // but put the request behind the step rather than in front of it, so a
      // phone that cannot fix a position can still advance the order.
      return apiRequest<{ order: FieldOrder }>(`/field/orders/${id}`, {
        method: "POST",
        body: JSON.stringify({
          action: input.action,
          expectedVersion: input.expectedVersion,
          idempotencyKey: Crypto.randomUUID(),
          completionOutcome: input.completionOutcome,
          completionNote: input.completionNote?.trim() || undefined,
        }),
      });
    },
    onSuccess: ({ order }) => {
      // A driver taps these standing beside the car, often on one bar of
      // signal. The POST already returns the authoritative next state, so put
      // it into the detail cache immediately. Refetching the same order here
      // used to force an avoidable second render/network transition exactly
      // when the driver confirmed arrival at the client.
      queryClient.setQueryData(queryKeys.fieldOrder(id), { order });
      void queryClient.invalidateQueries({ queryKey: ["field-orders"] });
    },
  });
}

export function useSubmitLateReason(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { code: import("@/types/api").LateReasonCode; note: string }) =>
      apiRequest<{ punctuality: import("@/types/api").PunctualitySummary }>(
        `/field/orders/${id}/punctuality`,
        { method: "PATCH", body: JSON.stringify(input) },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.fieldOrder(id) });
    },
  });
}

export function useCancelAcceptedFieldOrder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { reason: string; expectedVersion: number }) =>
      apiRequest<{ order: FieldOrder }>(`/field/orders/${id}/cancel`, {
        method: "POST",
        body: JSON.stringify({
          reason: input.reason,
          expectedVersion: input.expectedVersion,
          idempotencyKey: Crypto.randomUUID(),
        }),
      }),
    onSuccess: async () => {
      void queryClient.invalidateQueries({ queryKey: ["field-orders"] });
      await queryClient.invalidateQueries({ queryKey: queryKeys.fieldOrder(id) });
    },
  });
}

export type FieldPushDeliverySummary = {
  attempted: number;
  accepted: number;
  delivered: number;
  pending: number;
  failed: number;
  errors: string[];
};

export function useFieldPushTest() {
  return useMutation({
    mutationFn: async () => {
      const deviceId = await fieldNotificationDeviceId();
      if (!deviceId) {
        throw new ApiError(
          "لا يوجد معرّف إشعارات مسجل لهذا الجهاز.",
          0,
          "NO_FIELD_DEVICE_ID",
        );
      }
      return apiRequest<{ delivery: FieldPushDeliverySummary }>("/field/push-test", {
        method: "POST",
        body: JSON.stringify({ deviceId }),
      });
    },
  });
}

/**
 * The owner's responsibility trail for one thread: who held it, for how long,
 * and what they did while they did. Admin-only on the server, so the caller
 * passes `enabled` from the session rather than letting an agent 403 on open.
 */
export function useConversationAudit(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.conversationAudit(id),
    queryFn: () => apiRequest<ConversationAuditReport>(`/conversations/${id}/audit`),
    enabled: Boolean(id) && enabled,
    staleTime: 60_000,
  });
}

/** Every action taken on one order, oldest first. */
export function useOrderAudit(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.orderAudit(id),
    queryFn: () => apiRequest<OrderAuditLog>(`/orders/${id}/audit`),
    enabled: Boolean(id) && enabled,
    staleTime: 60_000,
  });
}

/**
 * The in-app thread for a phone number, opened rather than handed to WhatsApp.
 *
 * Used by the order screens' message buttons for the driver and the
 * specialist: replying as the salon means replying in the app, and the roster
 * knows a number where the inbox needs a conversation id.
 */
export function useConversationForPhone() {
  return useMutation({
    mutationFn: (input: { phone: string; name?: string | null }) =>
      apiRequest<{ conversationId: string; created: boolean }>(
        "/conversations/by-phone",
        {
          method: "POST",
          body: JSON.stringify({ phone: input.phone, name: input.name ?? "" }),
        },
      ),
  });
}

/**
 * Create (or resolve) a customer thread and claim it before opening it.
 *
 * Search uses this rather than `useConversationForPhone`: a brand-new empty
 * thread must already belong to the employee when its start-template button
 * appears, otherwise the first send would be rejected with "claim it first".
 */
export function useClaimedConversationForPhone() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { phone: string }) => {
      const resolved = await apiRequest<{
        conversationId: string;
        created: boolean;
      }>("/conversations/by-phone", {
        method: "POST",
        body: JSON.stringify({ phone: input.phone }),
      });

      try {
        await apiRequest<{ conversation: ConversationSummary }>(
          `/conversations/${resolved.conversationId}/take`,
          { method: "POST" },
        );
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.code === "CONVERSATION_ALREADY_TAKEN"
        ) {
          throw new ApiError(
            "هذه المحادثة مستلمة من موظفة أخرى.",
            error.status,
            error.code,
          );
        }
        throw error;
      }

      return resolved;
    },
    onSuccess: async ({ conversationId }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.conversation(conversationId),
        }),
      ]);
    },
  });
}

/**
 * The approved templates this account can send.
 *
 * Approval changes on Meta's clock. Treat the list as immediately stale so
 * reopening the sheet picks up a newly-approved template without restarting
 * the app.
 */
export function useMessageTemplates(enabled = true) {
  return useQuery({
    queryKey: ["message-templates"] as const,
    queryFn: () => apiRequest<MessageTemplatesResponse>("/templates"),
    enabled,
    staleTime: 0,
  });
}

/**
 * Send one. Unlike a free-form reply this resolves only once the provider has
 * accepted it — the employee filled the variables in herself and is watching,
 * and a silent failure would leave her believing a customer was contacted.
 */
export function useSendTemplate(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { key: string; variables: Record<string, string> }) =>
      apiRequest<{ conversationId: string; messageId: string | null }>(
        `/conversations/${id}/template`,
        { method: "POST", body: JSON.stringify(input) },
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.conversationMessages(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.conversation(id) }),
      ]);
    },
  });
}

/** استهدافات — templates (with live approval status) and campaigns. */
export function useCampaignTemplates(enabled = true) {
  return useQuery({
    queryKey: ["campaign-templates"] as const,
    queryFn: () => apiRequest<CampaignTemplatesResponse>("/campaign-templates"),
    enabled,
    // Approval status changes on Meta's clock; poll while the screen is open so
    // a freshly-submitted template flips to approved without a manual refresh.
    refetchInterval: 30_000,
  });
}

export function useCreateCampaignTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      name: string;
      contentType: string;
      category: string;
      body: string;
      variables?: Record<string, string>;
      mediaUrl?: string;
      quickReplies?: { title: string; id: string }[];
      ctaButtons?: unknown[];
    }) =>
      apiRequest<{ sid: string; name: string; status: string }>("/campaign-templates", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["campaign-templates"] });
    },
  });
}

export function useCampaigns(enabled = true) {
  return useQuery({
    queryKey: ["campaigns"] as const,
    queryFn: () => apiRequest<CampaignsResponse>("/campaigns"),
    enabled,
    refetchInterval: 20_000,
  });
}

/**
 * Who this campaign would reach, narrowed the way the chat list is read.
 *
 * Kept off until a template is chosen: the send state that hides women this
 * template already reached is per template, so a list built before one is
 * picked would be the wrong list.
 */
export function useCampaignAudience(input: {
  contentSid: string | null;
  segment: string;
  filters: CampaignAudienceFilters;
  enabled?: boolean;
}) {
  const { contentSid, segment, filters } = input;
  return useQuery({
    queryKey: [
      "campaign-audience",
      contentSid ?? "",
      segment,
      filters.labelId ?? "",
      filters.status ?? "",
      filters.bookingStage ?? "",
      filters.contactOutcome ?? "",
      filters.search,
      filters.includeSent ? "1" : "",
    ] as const,
    queryFn: () => {
      const params = new URLSearchParams({ contentSid: contentSid ?? "", segment });
      if (filters.labelId) params.set("labelId", filters.labelId);
      if (filters.status) params.set("status", filters.status);
      if (filters.bookingStage) params.set("bookingStage", filters.bookingStage);
      if (filters.contactOutcome) params.set("contactOutcome", filters.contactOutcome);
      if (filters.search.trim()) params.set("search", filters.search.trim());
      if (filters.includeSent) params.set("includeSent", "1");
      return apiRequest<CampaignAudienceResponse>(`/campaigns/audience?${params}`);
    },
    enabled: Boolean(contentSid) && input.enabled !== false,
    // The whole customer list is scanned server-side; it does not change from
    // one second to the next, and the sheet re-asks on every filter change.
    staleTime: 60_000,
  });
}

export function useCreateCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      contentSid: string;
      templateName: string;
      category: string;
      segment: string;
      /** Ticked women. Omitted entirely when the whole segment is the target. */
      customerIds?: string[];
    }) =>
      apiRequest<{ campaign: unknown }>("/campaigns", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["campaigns"] });
    },
  });
}

export function useSetCampaignStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; status: "active" | "paused" }) =>
      apiRequest<{ ok: boolean }>(`/campaigns/${input.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status: input.status }),
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["campaigns"] });
    },
  });
}

/**
 * Rename the customer on a thread (empty clears it). Restored: the caller
 * shipped without this hook, which crashed the customer screen.
 */
export function useRenameCustomer(conversationId: string, phone: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      apiRequest<{ ok: boolean; name: string | null }>(
        `/conversations/${conversationId}/name`,
        { method: "POST", body: JSON.stringify({ name }) },
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.customerTimeline(phone) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.conversation(conversationId) }),
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
      ]);
    },
  });
}

/**
 * Create a shared label from the conversation sheet. Restored: the caller
 * shipped without this hook, which crashed the conversation screen.
 */
export function useCreateConversationLabel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; color: LabelColor }) =>
      apiRequest<{ label: ConversationLabel; created: boolean }>("/labels", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap });
    },
  });
}

export function useUpdateConversationLabel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; name: string; color: LabelColor }) =>
      apiRequest<{ label: ConversationLabel }>(`/labels/${input.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: input.name, color: input.color }),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap }),
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
      ]);
    },
  });
}

export function useDeleteConversationLabel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (labelId: string) =>
      apiRequest<{ ok: true }>(`/labels/${labelId}`, { method: "DELETE" }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap }),
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
      ]);
    },
  });
}

/**
 * The order screen's driver-tracking section. Polled only while a trip is
 * live; otherwise the trail and verdict do not change on their own.
 */
export function useOrderTracking(id: string, enabled = true) {
  return useQuery({
    queryKey: ["order-tracking", id] as const,
    queryFn: () => apiRequest<{ tracking: OrderTracking }>(`/orders/${id}/tracking`),
    enabled: Boolean(id) && enabled,
    staleTime: 10_000,
    refetchInterval: (query) =>
      query.state.data?.tracking.trip.state === "active" ? 20_000 : false,
  });
}

/** Sends the driver the employee-approved "please allow location" notification. */
export function useSendDriverLocationRequest(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { title: string; body: string }) =>
      apiRequest<{ delivery: FieldPushDeliverySummary }>(
        `/orders/${id}/tracking/location-request`,
        { method: "POST", timeoutMs: SEND_TIMEOUT_MS, body: JSON.stringify(input) },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["order-tracking", id] });
    },
  });
}

/**
 * Districts and their trip fares. Admins get every district with its price,
 * archived ones included; everyone else gets the active names only.
 */
export function useDistricts(enabled = true) {
  return useQuery({
    queryKey: queryKeys.districts,
    queryFn: () => apiRequest<{ districts: District[] }>("/districts"),
    enabled,
  });
}

/** The pickers read districts from dispatch options, so both refresh together. */
function invalidateDistricts(queryClient: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.districts }),
    queryClient.invalidateQueries({ queryKey: queryKeys.dispatchOptions }),
  ]);
}

export function useCreateDistrict() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; tripPrice: string }) =>
      apiRequest<{ district: District }>("/districts", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => invalidateDistricts(queryClient),
  });
}

export function useUpdateDistrict() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...patch
    }: {
      id: string;
      name?: string;
      tripPrice?: string;
      isActive?: boolean;
    }) =>
      apiRequest<{ district: District }>(`/districts/${id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    onSuccess: () => invalidateDistricts(queryClient),
  });
}

/** Deletes an unused district; the server archives one that orders name. */
export function useDeleteDistrict() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ archived: boolean }>(`/districts/${id}`, { method: "DELETE" }),
    onSuccess: () => invalidateDistricts(queryClient),
  });
}

/** The business numbers she may reply from, with whether each is connected. */
export function useSenders(enabled = true) {
  return useQuery({
    queryKey: queryKeys.senders,
    queryFn: () => apiRequest<{ senders: WhatsAppSender[] }>("/senders"),
    enabled,
    staleTime: 30_000,
  });
}

/** Owner-only live state for the WhatsApp numbers and their pairing QR codes. */
export function useWhatsappConnectionState(enabled = true) {
  return useQuery({
    queryKey: queryKeys.whatsappConnection,
    queryFn: () => apiRequest<WhatsAppConnectionState>("/whatsapp/state"),
    enabled,
    refetchInterval: enabled ? 3_000 : false,
    staleTime: 1_000,
  });
}

/** Starts a fresh OpenWA pairing session for the orders number or a linked sender. */
export function useRefreshWhatsappQr() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (engineId: string | null) =>
      apiRequest<{ ok: true }>(
        `/whatsapp/refresh${engineId ? `?engine=${encodeURIComponent(engineId)}` : ""}`,
        { method: "POST" },
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.whatsappConnection }),
  });
}

/** Which number answers this customer. Shared by the team, saved on the server. */
export function useConversationSender(conversationId: string) {
  return useQuery({
    queryKey: queryKeys.conversationSender(conversationId),
    queryFn: () =>
      apiRequest<ConversationSenderState>(`/conversations/${conversationId}/sender`),
    enabled: Boolean(conversationId),
    staleTime: 60_000,
  });
}

/**
 * Switch the number for this customer. Applied at once on screen so the
 * composer never waits; put back if the server refuses.
 */
export function useSetConversationSender(conversationId: string) {
  const queryClient = useQueryClient();
  const key = queryKeys.conversationSender(conversationId);
  return useMutation({
    mutationFn: (senderAccountId: string) =>
      apiRequest<{ senderAccountId: string; changed: boolean }>(
        `/conversations/${conversationId}/sender`,
        { method: "PUT", body: JSON.stringify({ senderAccountId }) },
      ),
    onMutate: async (senderAccountId) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ConversationSenderState>(key);
      if (previous) queryClient.setQueryData(key, { ...previous, senderAccountId });
      return { previous };
    },
    onError: (_error, _id, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: key }),
  });
}

// ------------------------------------------------------------ loyalty card

/** Her loyalty card, with the Rekaz bookings not turned into stamps yet. */
export function useLoyaltyCard(phone: string) {
  return useQuery({
    queryKey: queryKeys.loyaltyCard(phone),
    queryFn: () =>
      apiRequest<LoyaltyPanelData>(`/loyalty/customers/${encodeURIComponent(phone)}`),
    enabled: Boolean(phone),
    staleTime: 30_000,
  });
}

export function useCreateLoyaltyCard(phone: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string | null) =>
      apiRequest<LoyaltyPanelData>(`/loyalty/customers/${encodeURIComponent(phone)}`, {
        method: "POST",
        body: JSON.stringify({ name }),
      }),
    onSuccess: (data) => queryClient.setQueryData(queryKeys.loyaltyCard(phone), data),
  });
}

export type LoyaltyChange =
  | { kind: "visit"; services: number; massage: number; bookings: string[] }
  | { kind: "visit_undo" }
  | { kind: "reward_redeemed"; track: LoyaltyTrack };

export function useLoyaltyAction(phone: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      cardId,
      ...change
    }: {
      cardId: string;
      /** The notice she approved; null records the change without one. */
      message?: string | null;
      /** The stamps on her screen, so a stale count is refused. */
      expected: Record<string, number>;
    } & LoyaltyChange) =>
      apiRequest<LoyaltyPanelData>(`/loyalty/cards/${cardId}/actions`, {
        method: "POST",
        body: JSON.stringify(change),
        timeoutMs: SEND_TIMEOUT_MS,
      }),
    onSuccess: (data) => queryClient.setQueryData(queryKeys.loyaltyCard(phone), data),
    // A refusal usually means the card changed elsewhere: show it as it is now.
    onError: () => void queryClient.invalidateQueries({ queryKey: queryKeys.loyaltyCard(phone) }),
  });
}

/** Sends the card (or a stamp update) into her chat. */
export function useSendLoyaltyInChat(conversationId: string, phone: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      kind: "invite" | "update";
      body: string;
      senderAccountId?: string;
      idempotencyKey: string;
    }) =>
      apiRequest<{ messageId: string | null }>(`/conversations/${conversationId}/loyalty`, {
        method: "POST",
        body: JSON.stringify(input),
        timeoutMs: SEND_TIMEOUT_MS,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversationMessages(conversationId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversation(conversationId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.loyaltyCard(phone) });
    },
  });
}
