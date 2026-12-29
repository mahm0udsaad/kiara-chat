import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import * as Crypto from "expo-crypto";
import * as ImagePicker from "expo-image-picker";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import {
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import { PLAYBACK_AUDIO_MODE } from "@/components/inbox/media-attachment";
import { VOICE_NOTE_RECORDING } from "@/lib/audio-recording";

import {
  AttachmentPreview,
  type PendingAttachment,
} from "@/components/inbox/attachment-preview";
import { CatalogSheet } from "@/components/inbox/catalog-sheet";
import { LoyaltySheet } from "@/components/inbox/loyalty-sheet";
import { PrimaryButton } from "@/components/primary-button";
import { SavedRepliesSheet } from "@/components/inbox/saved-replies-sheet";
import { TemplatesSheet } from "@/components/inbox/templates-sheet";
import { InlineAlert } from "@/components/screen-state";
import { IconSymbol, type IconName } from "@/components/ui/icon-symbol";
import { hitSize, radius, rtlText, spacing, type } from "@/constants/theme";
import { commitFeedback, errorFeedback, tapFeedback } from "@/lib/haptics";
import { formatMegabytes, maxDirectUploadBytes } from "@/lib/api";
import {
  useBootstrap,
  useConversationSender,
  useSendMedia,
  useSenders,
  useSetConversationSender,
} from "@/lib/queries";
import { SenderSheet, senderSummary } from "@/components/inbox/sender-sheet";
import { sendToOutbox } from "@/lib/outbox";
import { useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@/providers/theme-provider";
import type { CatalogItem } from "@/types/api";

export type ReplyTarget = {
  id: string;
  role: string;
  content: string;
  messageType: string;
};

/** The longest edge a photo is re-encoded to before it leaves the phone. */
const MAX_IMAGE_EDGE = 1280;
/** Keep a generous batch size without overwhelming the attachment preview. */
const MAX_MEDIA_SELECTION = 10;

/**
 * The reply box: text, attachments, voice notes, and the service picker —
 * the same four things the web composer offers.
 *
 * Attachments are staged for review rather than sent on pick (WhatsApp's
 * order of operations), while a voice note sends the moment recording stops
 * because there is nothing to preview.
 */
export function Composer({
  conversationId,
  templateOnly = false,
  initialDraft = "",
  replyTarget,
  onClearReply,
  customer = null,
}: {
  conversationId: string;
  /** An empty outbound thread must begin with an approved WhatsApp template. */
  templateOnly?: boolean;
  /** Forwarded copy is staged here and remains editable until Send is tapped. */
  initialDraft?: string;
  replyTarget?: ReplyTarget | null;
  onClearReply?: () => void;
  /** Who the chat is with; null in a group, which has no loyalty card. */
  customer?: { phone: string; name: string | null } | null;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const sendMedia = useSendMedia(conversationId);
  const bootstrap = useBootstrap().data;
  const savedReplies = bootstrap?.savedReplies ?? [];

  const [draft, setDraft] = useState(initialDraft);
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);

  // Which business number replies go out from. Field-team threads always use
  // the orders number, so they offer no choice and send no sender.
  const senderState = useConversationSender(conversationId).data;
  const fieldTeam = senderState?.fieldTeam ?? false;
  const sendersQuery = useSenders(Boolean(senderState) && !fieldTeam);
  const senders = sendersQuery.data?.senders ?? [];
  const setSender = useSetConversationSender(conversationId);
  const [senderSheetOpen, setSenderSheetOpen] = useState(false);
  const [senderNotice, setSenderNotice] = useState<{ text: string; error: boolean } | null>(null);
  const selectedSenderId = senderState?.senderAccountId ?? "meta";
  const selectedSender = senders.find((sender) => sender.id === selectedSenderId) ?? null;
  const canChooseSender = Boolean(senderState) && !fieldTeam && senders.length > 1;
  // Sent with every message so the server uses exactly what she sees. Before
  // the state loads it is left out and the server uses the saved choice.
  const outgoingSender = senderState && !fieldTeam ? selectedSenderId : undefined;

  useEffect(() => {
    if (!senderNotice) return;
    const timer = setTimeout(() => setSenderNotice(null), senderNotice.error ? 6000 : 3500);
    return () => clearTimeout(timer);
  }, [senderNotice]);

  const chooseSender = (id: string) => {
    setSenderSheetOpen(false);
    if (id === selectedSenderId) return;
    // The draft is separate state, so switching never touches what she typed.
    setSender.mutate(id, {
      onSuccess: () =>
        setSenderNotice({ text: "ستُرسل الرسائل الآن من رقم واتساب مختلف.", error: false }),
      onError: (error) =>
        setSenderNotice({
          text: error instanceof Error && error.message ? error.message : "تعذّر تغيير رقم الإرسال",
          error: true,
        }),
    });
  };
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [loyaltyOpen, setLoyaltyOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const recorder = useAudioRecorder(VOICE_NOTE_RECORDING);
  const recorderState = useAudioRecorderState(recorder, 250);
  const [recording, setRecording] = useState(false);
  const inputRef = useRef<TextInput>(null);

  const canSendText = Boolean(draft.trim());

  /**
   * Stage picked files. Whatever was already typed rides along as the first
   * file's caption instead of being left behind in the box.
   */
  const stage = useCallback(
    (files: Omit<PendingAttachment, "caption">[]) => {
      if (!files.length) return;
      setMediaError(null);
      setPending((previous) => {
        const typed = previous.length === 0 ? draft.trim() : "";
        if (typed) setDraft("");
        return [
          ...previous,
          ...files.map((file, index) => ({
            ...file,
            caption: index === 0 ? typed : "",
          })),
        ];
      });
    },
    [draft],
  );

  const pickFromLibrary = useCallback(async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setMediaError("لا يوجد إذن للوصول إلى الصور. فعّليه من إعدادات الجهاز.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images", "videos"],
      allowsMultipleSelection: true,
      selectionLimit: MAX_MEDIA_SELECTION,
      quality: 0.85,
      // WhatsApp accepts MP4 video with H.264 video and AAC audio. iOS's
      // default passthrough can otherwise return HEVC/MOV that Twilio rejects.
      videoExportPreset: ImagePicker.VideoExportPreset.H264_1280x720,
      preferredAssetRepresentationMode:
        ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    });
    if (result.canceled) return;

    const selected = result.assets.map((asset) => {
      const isImage = asset.type !== "video";
      const mimeType = asset.mimeType ?? (isImage ? "image/jpeg" : "video/mp4");
      return { asset, isImage, mimeType };
    });
    const oversized = selected.filter(
      ({ asset, mimeType }) =>
        (asset.fileSize ?? 0) > maxDirectUploadBytes(mimeType),
    );
    if (oversized.length) {
      setMediaError(
        "بعض الملفات أكبر من حد واتساب (5 ميجابايت للصور و16 ميجابايت للفيديو والملفات).",
      );
    }
    stage(
      selected
        .filter(
          ({ asset, mimeType }) =>
            (asset.fileSize ?? 0) <= maxDirectUploadBytes(mimeType),
        )
        .map(({ asset, isImage, mimeType }) => {
          return {
            id: Crypto.randomUUID(),
            uri: asset.uri,
            name: asset.fileName ?? fallbackName(asset.uri, isImage ? "jpg" : "mp4"),
            mimeType,
            isImage,
          };
        }),
    );
  }, [stage]);

  const takePhoto = useCallback(async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      setMediaError("لا يوجد إذن للكاميرا. فعّليه من إعدادات الجهاز.");
      return;
    }
    const result = await ImagePicker.launchCameraAsync({ quality: 0.85 });
    if (result.canceled) return;
    const asset = result.assets[0];
    if (!asset) return;
    stage([
      {
        id: Crypto.randomUUID(),
        uri: asset.uri,
        name: asset.fileName ?? fallbackName(asset.uri, "jpg"),
        mimeType: asset.mimeType ?? "image/jpeg",
        isImage: true,
      },
    ]);
  }, [stage]);

  const pickDocument = useCallback(async () => {
    const result = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
    });
    if (result.canceled) return;
    const asset = result.assets[0];
    if (!asset) return;
    const mimeType = asset.mimeType ?? "application/octet-stream";
    const sizeLimit = maxDirectUploadBytes(mimeType);
    if ((asset.size ?? 0) > sizeLimit) {
      setMediaError(
        `الملف أكبر من الحد المسموح (${formatMegabytes(sizeLimit)}).`,
      );
      return;
    }
    stage([
      {
        id: Crypto.randomUUID(),
        uri: asset.uri,
        name: asset.name || fallbackName(asset.uri, "bin"),
        mimeType,
        isImage: mimeType.startsWith("image/"),
      },
    ]);
  }, [stage]);

  /**
   * A picked service goes in as its photo plus the price text as the caption,
   * so one send carries both. Services with no photo — or whose photo won't
   * decode — still fill the draft the way the text-only picker always did.
   */
  const pickCatalogItem = useCallback(
    async (item: CatalogItem, text: string) => {
      const appendToDraft = () =>
        setDraft((current) => (current.trim() ? `${current.trim()}\n${text}` : text));

      if (!item.imageUrl) {
        appendToDraft();
        return;
      }
      setCatalogBusy(true);
      const uri = await catalogImageUri(item.imageUrl).catch(() => null);
      setCatalogBusy(false);
      if (!uri) {
        appendToDraft();
        return;
      }
      setPending((previous) => {
        const typed = previous.length === 0 ? draft.trim() : "";
        if (typed) setDraft("");
        return [
          ...previous,
          {
            id: Crypto.randomUUID(),
            uri,
            name: `${item.name.replace(/[^\p{L}\p{N}\s-]/gu, "").trim().slice(0, 40) || "service"}.jpg`,
            mimeType: "image/jpeg",
            isImage: true,
            caption: typed ? `${typed}\n${text}` : text,
          },
        ];
      });
    },
    [draft],
  );

  const discardPending = useCallback(() => {
    setPending([]);
    setActiveIndex(0);
    setMediaError(null);
  }, []);

  const removePending = useCallback((id: string) => {
    setPending((previous) => {
      const next = previous.filter((attachment) => attachment.id !== id);
      setActiveIndex((index) => Math.max(0, Math.min(index, next.length - 1)));
      return next;
    });
  }, []);

  /** Send every staged file in order, each with its own caption. */
  const sendPending = useCallback(async () => {
    if (!pending.length) return;
    setMediaError(null);
    setUploading(true);
    try {
      for (const attachment of pending) {
        await sendMedia.mutateAsync({
          file: {
            uri: attachment.uri,
            name: attachment.name,
            type: attachment.mimeType,
          },
          caption: attachment.caption.trim(),
          voiceNote: attachment.voiceNote,
          idempotencyKey: attachment.id,
          senderAccountId: outgoingSender,
        });
        // Remove each success immediately. If a later file fails, retrying the
        // modal contains only work the server has not already accepted.
        removePending(attachment.id);
      }
      commitFeedback();
      setMediaError(null);
    } catch (error) {
      errorFeedback();
      setMediaError(error instanceof Error ? error.message : "تعذّر إرسال الملف");
    } finally {
      setUploading(false);
    }
  }, [pending, sendMedia, removePending, outgoingSender]);

  const startRecording = useCallback(async () => {
    setMediaError(null);
    const permission = await requestRecordingPermissionsAsync();
    if (!permission.granted) {
      setMediaError("لا يوجد إذن للميكروفون. فعّليه من إعدادات الجهاز.");
      return;
    }
    try {
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setRecording(true);
      tapFeedback();
    } catch {
      setMediaError("تعذّر بدء التسجيل. حاولي مرة أخرى.");
    }
  }, [recorder]);

  const finishRecording = useCallback(
    async (send: boolean) => {
      setRecording(false);
      let uri: string | null = null;
      try {
        await recorder.stop();
        uri = recorder.uri;
      } catch {
        setMediaError("تعذّر إنهاء التسجيل.");
      }
      // Hand the session back so playback isn't stuck on the earpiece — and
    // with the whole mode, or iOS drops back to a silent-switch-muted session.
      await setAudioModeAsync(PLAYBACK_AUDIO_MODE).catch(() => {});
      if (!send || !uri) return;

      setUploading(true);
      const idempotencyKey = Crypto.randomUUID();
      try {
        await sendMedia.mutateAsync({
          file: { uri, name: `voice-${Date.now()}.m4a`, type: "audio/mp4" },
          voiceNote: true,
          idempotencyKey,
          senderAccountId: outgoingSender,
        });
        commitFeedback();
      } catch (error) {
        errorFeedback();
        // Keep the exact recording and request id. The employee can retry it
        // from the ordinary attachment review instead of recording it again.
        setPending([
          {
            id: idempotencyKey,
            uri,
            name: `voice-${Date.now()}.m4a`,
            mimeType: "audio/mp4",
            isImage: false,
            caption: "",
            voiceNote: true,
          },
        ]);
        setMediaError(
          error instanceof Error ? error.message : "تعذّر إرسال الملاحظة الصوتية",
        );
      } finally {
        setUploading(false);
      }
    },
    [recorder, sendMedia, outgoingSender],
  );

  const sendText = () => {
    const text = draft.trim();
    if (!text) return;
    commitFeedback();
    // Into the thread at once, like WhatsApp: the bubble shows it sending,
    // and if it fails it turns red with a retry button (see lib/outbox.ts)
    // instead of leaving an error under the box that leaving the chat erased.
    sendToOutbox(
      { conversationId, text, replyToMessageId: replyTarget?.id, senderAccountId: outgoingSender },
      queryClient,
    );
    setDraft("");
    onClearReply?.();
  };

  const runFromMenu = (action: () => void | Promise<void>) => {
    setMenuOpen(false);
    // Let the sheet finish dismissing before a system picker takes the screen;
    // presenting both at once leaves iOS showing neither.
    setTimeout(() => void action(), 220);
  };

  return (
    <View style={{ gap: spacing.sm }}>
      {senderNotice ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{
            ...type.caption,
            ...rtlText,
            color: senderNotice.error ? colors.danger : colors.textSecondary,
            paddingHorizontal: spacing.sm,
          }}
        >
          {senderNotice.text}
        </Text>
      ) : null}
      {canChooseSender && selectedSender && !selectedSender.isDefault ? (
        // Only when it is not the usual number, so the common case stays clean.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`يُرسل من ${senderSummary(selectedSender)}. تغيير الرقم`}
          onPress={() => {
            void sendersQuery.refetch();
            setSenderSheetOpen(true);
          }}
          style={({ pressed }) => ({
            alignSelf: "flex-end",
            flexDirection: "row-reverse",
            alignItems: "center",
            gap: spacing.xs,
            paddingHorizontal: spacing.md,
            paddingVertical: spacing.xs,
            borderRadius: radius.full,
            backgroundColor: selectedSender.available ? colors.brandSoft : colors.dangerSoft,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <IconSymbol
            name="phone"
            size={12}
            color={selectedSender.available ? colors.onBrandSoft : colors.onDangerSoft}
          />
          <Text
            style={{
              ...type.caption,
              color: selectedSender.available ? colors.onBrandSoft : colors.onDangerSoft,
            }}
          >
            يُرسل من {senderSummary(selectedSender)}
            {selectedSender.available ? "" : " · غير متصل"}
          </Text>
        </Pressable>
      ) : null}
      {templateOnly ? (
        <View style={{ gap: spacing.sm }}>
          <InlineAlert
            tone="info"
            message="لم تبدأ المحادثة بعد. يجب إرسال قالب واتساب معتمد أولًا."
          />
          <PrimaryButton
            testID="start-with-template"
            label="إرسال قالب لبدء المحادثة"
            icon="paperplane.fill"
            onPress={() => {
              tapFeedback();
              setTemplatesOpen(true);
            }}
          />
        </View>
      ) : (
        <>
          {replyTarget ? (
            <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: spacing.sm, padding: spacing.sm, borderRadius: radius.md, backgroundColor: colors.surfaceSunken, borderRightWidth: 3, borderRightColor: colors.brand }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ ...type.caption, color: colors.brand, fontWeight: "600", ...rtlText }}>{replyTarget.role === "customer" ? "ردًا على رسالة العميلة" : "ردًا على رسالتك"}</Text>
                <Text numberOfLines={2} style={{ ...type.footnote, color: colors.textSecondary, ...rtlText }}>{replyTarget.content || "📎 وسائط"}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="إلغاء الرد" hitSlop={spacing.sm} onPress={onClearReply} style={{ width: hitSize.min, height: hitSize.min, alignItems: "center", justifyContent: "center" }}>
                <IconSymbol name="xmark" color={colors.textSecondary} size={16} />
              </Pressable>
            </View>
          ) : null}
          {mediaError ? <InlineAlert message={mediaError} /> : null}

          {recording ? (
            <RecordingBar
              seconds={Math.floor(recorderState.durationMillis / 1000)}
              onCancel={() => void finishRecording(false)}
              onSend={() => void finishRecording(true)}
            />
          ) : (
            <View
              style={{
                flexDirection: "row-reverse",
                alignItems: "flex-end",
                gap: spacing.sm,
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إرفاق ملف أو باقة"
                disabled={uploading || catalogBusy}
                onPress={() => {
                  tapFeedback();
                  setMenuOpen(true);
                }}
                style={({ pressed }) => ({
                  width: hitSize.comfortable,
                  height: hitSize.comfortable,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: radius.full,
                  backgroundColor: colors.surfaceSunken,
                  opacity: uploading || catalogBusy ? 0.5 : pressed ? 0.7 : 1,
                })}
              >
                {catalogBusy ? (
                  <ActivityIndicator color={colors.textSecondary} />
                ) : (
                  <IconSymbol name="plus" color={colors.textSecondary} size={22} />
                )}
              </Pressable>

              <TextInput
                ref={inputRef}
                accessibilityLabel="نص الرد"
                multiline
                showSoftInputOnFocus
                submitBehavior="newline"
                placeholder="اكتبي الرد…"
                placeholderTextColor={colors.textTertiary}
                value={draft}
                onChangeText={setDraft}
                onPressIn={() => inputRef.current?.focus()}
                style={{
                  flex: 1,
                  minHeight: hitSize.comfortable,
                  maxHeight: 132,
                  paddingHorizontal: spacing.lg,
                  paddingVertical: spacing.md,
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: radius["2xl"],
                  borderCurve: "continuous",
                  backgroundColor: colors.surfaceSunken,
                  ...type.body,
                  color: colors.text,
                  ...rtlText,
                }}
              />

              {/* One button, two jobs — the microphone becomes send as soon as
                  there is something to send, exactly like WhatsApp. */}
              {draft.trim() ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="إرسال الرد"
                  accessibilityState={{ disabled: !canSendText }}
                  disabled={!canSendText}
                  onPress={sendText}
                  style={({ pressed }) => ({
                    width: hitSize.comfortable,
                    height: hitSize.comfortable,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: radius.full,
                    backgroundColor: colors.brand,
                    opacity: !canSendText ? 0.4 : pressed ? 0.75 : 1,
                    transform: [{ scale: pressed && canSendText ? 0.92 : 1 }],
                  })}
                >
                  <IconSymbol name="arrow.up" color={colors.onBrand} size={22} />
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="تسجيل ملاحظة صوتية"
                  disabled={uploading}
                  onPress={() => void startRecording()}
                  style={({ pressed }) => ({
                    width: hitSize.comfortable,
                    height: hitSize.comfortable,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: radius.full,
                    backgroundColor: colors.brand,
                    opacity: uploading ? 0.5 : pressed ? 0.75 : 1,
                  })}
                >
                  {uploading ? (
                    <ActivityIndicator color={colors.onBrand} />
                  ) : (
                    <IconSymbol name="mic.fill" color={colors.onBrand} size={22} />
                  )}
                </Pressable>
              )}
            </View>
          )}
        </>
      )}

      <Modal
        visible={menuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuOpen(false)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إغلاق القائمة"
          onPress={() => setMenuOpen(false)}
          style={{ flex: 1, justifyContent: "flex-end", backgroundColor: colors.overlay }}
        >
          <Pressable
            // Swallows the taps that would otherwise dismiss through the scrim.
            onPress={() => {}}
            style={{
              gap: spacing.xs,
              padding: spacing.lg,
              paddingBottom: spacing.lg + insets.bottom,
              borderTopLeftRadius: radius["2xl"],
              borderTopRightRadius: radius["2xl"],
              borderCurve: "continuous",
              backgroundColor: colors.surface,
            }}
          >
            {savedReplies.length ? (
              <MenuRow
                icon="doc.text"
                label="الرسائل الجاهزة"
                onPress={() => runFromMenu(() => setRepliesOpen(true))}
              />
            ) : null}
            <MenuRow
              icon="paperplane.fill"
              label="قوالب"
              onPress={() => runFromMenu(() => setTemplatesOpen(true))}
            />
            <MenuRow
              icon="sparkles"
              label="الباقات والخدمات"
              onPress={() => runFromMenu(() => setCatalogOpen(true))}
            />
            {customer && !fieldTeam ? (
              <MenuRow
                icon="checkmark.circle"
                label="بطاقة الولاء"
                onPress={() => runFromMenu(() => setLoyaltyOpen(true))}
              />
            ) : null}
            <MenuRow
              icon="photo"
              label="صورة أو فيديو"
              onPress={() => runFromMenu(pickFromLibrary)}
            />
            <MenuRow icon="camera" label="التقاط صورة" onPress={() => runFromMenu(takePhoto)} />
            <MenuRow icon="doc" label="ملف" onPress={() => runFromMenu(pickDocument)} />
            {canChooseSender ? (
              <MenuRow
                icon="phone"
                label="الإرسال من رقم آخر"
                detail={selectedSender ? senderSummary(selectedSender) : undefined}
                onPress={() =>
                  runFromMenu(() => {
                    // Fresh connection state every time the list opens.
                    void sendersQuery.refetch();
                    setSenderSheetOpen(true);
                  })
                }
              />
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>

      <SenderSheet
        open={senderSheetOpen}
        senders={senders}
        selectedId={selectedSenderId}
        onPick={chooseSender}
        onClose={() => setSenderSheetOpen(false)}
      />

      <SavedRepliesSheet
        open={repliesOpen}
        replies={savedReplies}
        canManageReplies={Boolean(bootstrap?.session)}
        onClose={() => setRepliesOpen(false)}
        onPick={(saved) =>
          setDraft((current) =>
            current.trim() ? `${current.trim()}\n${saved.body}` : saved.body,
          )
        }
      />

      <TemplatesSheet
        open={templatesOpen}
        conversationId={conversationId}
        onClose={() => setTemplatesOpen(false)}
      />

      <CatalogSheet
        open={catalogOpen}
        onClose={() => setCatalogOpen(false)}
        onPick={(item, text) => void pickCatalogItem(item, text)}
      />

      {customer ? (
        <LoyaltySheet
          open={loyaltyOpen}
          onClose={() => setLoyaltyOpen(false)}
          conversationId={conversationId}
          senderAccountId={outgoingSender}
          linkAsButton={selectedSender?.provider === "meta"}
          phone={customer.phone}
          name={customer.name}
        />
      ) : null}

      <AttachmentPreview
        attachments={pending}
        activeIndex={activeIndex}
        sending={uploading}
        error={mediaError}
        onSetActive={setActiveIndex}
        onChangeCaption={(id, caption) =>
          setPending((previous) =>
            previous.map((attachment) =>
              attachment.id === id ? { ...attachment, caption } : attachment,
            ),
          )
        }
        onRemove={removePending}
        onClose={discardPending}
        onSend={() => void sendPending()}
      />
    </View>
  );
}

function RecordingBar({
  seconds,
  onCancel,
  onSend,
}: {
  seconds: number;
  onCancel: () => void;
  onSend: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: spacing.sm }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="إلغاء التسجيل"
        onPress={onCancel}
        style={({ pressed }) => ({
          width: hitSize.comfortable,
          height: hitSize.comfortable,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: radius.full,
          backgroundColor: colors.surfaceSunken,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <IconSymbol name="trash" color={colors.danger} size={20} />
      </Pressable>

      <View
        style={{
          flex: 1,
          flexDirection: "row-reverse",
          alignItems: "center",
          gap: spacing.sm,
          minHeight: hitSize.comfortable,
          paddingHorizontal: spacing.lg,
          borderRadius: radius["2xl"],
          borderCurve: "continuous",
          backgroundColor: colors.dangerSoft,
        }}
      >
        <View
          style={{
            width: 10,
            height: 10,
            borderRadius: radius.full,
            backgroundColor: colors.danger,
          }}
        />
        <Text
          style={{
            ...type.bodyStrong,
            color: colors.onDangerSoft,
            fontVariant: ["tabular-nums"],
          }}
        >
          {formatDuration(seconds)}
        </Text>
        <Text style={{ flex: 1, ...type.footnote, color: colors.onDangerSoft, ...rtlText }}>
          جارٍ التسجيل…
        </Text>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="إيقاف التسجيل وإرسال"
        onPress={onSend}
        style={({ pressed }) => ({
          width: hitSize.comfortable,
          height: hitSize.comfortable,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: radius.full,
          backgroundColor: colors.brand,
          opacity: pressed ? 0.75 : 1,
        })}
      >
        <IconSymbol name="arrow.up" color={colors.onBrand} size={22} />
      </Pressable>
    </View>
  );
}

function MenuRow({
  icon,
  label,
  detail,
  onPress,
}: {
  icon: IconName;
  label: string;
  /** A second line, e.g. the number currently in use. */
  detail?: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => {
        tapFeedback();
        onPress();
      }}
      style={({ pressed }) => ({
        flexDirection: "row-reverse",
        alignItems: "center",
        gap: spacing.md,
        minHeight: hitSize.control,
        paddingHorizontal: spacing.md,
        borderRadius: radius.lg,
        borderCurve: "continuous",
        backgroundColor: pressed ? colors.surfaceSunken : "transparent",
      })}
    >
      <View
        style={{
          width: 36,
          height: 36,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: radius.full,
          backgroundColor: colors.brandSoft,
        }}
      >
        <IconSymbol name={icon} color={colors.onBrandSoft} size={18} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ ...type.body, color: colors.text, ...rtlText }}>{label}</Text>
        {detail ? (
          <Text style={{ ...type.caption, color: colors.textSecondary, ...rtlText }}>{detail}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function fallbackName(uri: string, extension: string): string {
  const guess = uri.split("/").pop();
  return guess && guess.includes(".") ? guess : `file-${Date.now()}.${extension}`;
}

/**
 * The service photo, re-encoded as a JPEG the phone can upload.
 *
 * Rekaz serves multi-megabyte WebP, and WhatsApp treats `image/webp` as a
 * sticker rather than a photo — the same two problems the web composer solves
 * with a canvas.
 */
async function catalogImageUri(imageUrl: string): Promise<string> {
  const loaded = await ImageManipulator.manipulate(imageUrl).renderAsync();
  const longestEdge = Math.max(loaded.width, loaded.height);
  const sized =
    longestEdge > MAX_IMAGE_EDGE
      ? await ImageManipulator.manipulate(loaded)
          .resize(
            loaded.width >= loaded.height
              ? { width: MAX_IMAGE_EDGE }
              : { height: MAX_IMAGE_EDGE },
          )
          .renderAsync()
      : loaded;
  const saved = await sized.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
  return saved.uri;
}
