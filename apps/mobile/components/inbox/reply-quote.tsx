import { Image } from "expo-image";
import { I18nManager, Text, View, type TextStyle, type ViewStyle } from "react-native";

import { radius, spacing, type } from "@/constants/theme";
import { useMediaUrl } from "@/lib/queries";
import {
  replyQuoteAuthor,
  replyQuoteImagePath,
  replyQuoteText,
  type ReplyTo,
} from "@/lib/reply-quote";
import { useTheme } from "@/providers/theme-provider";

/**
 * The message a swipe-reply answers, quoted above it as WhatsApp does. Without
 * it "أبي هذا" under two offers reads as whichever one staff guess.
 */
export function ReplyQuote({ replyTo, outbound }: { replyTo: ReplyTo; outbound: boolean }) {
  const { colors } = useTheme();
  const imagePath = replyQuoteImagePath(replyTo);
  const media = useMediaUrl(imagePath, Boolean(imagePath));
  const accent = outbound ? colors.onBrand : colors.brand;
  // Bar, picture and text all start from the right edge. Once the app runs in
  // RTL, React Native swaps physical sides (`row-reverse`, `borderRight*` and
  // `textAlign: "right"` all land on the left), so spell out both modes.
  const rtl = I18nManager.isRTL;
  const bar: ViewStyle = rtl
    ? { borderStartWidth: 3, borderStartColor: accent }
    : { borderEndWidth: 3, borderEndColor: accent };
  const alignRight: TextStyle = { textAlign: rtl ? "left" : "right", writingDirection: "rtl" };
  return (
    <View
      style={{
        // The text below takes whatever width the row has, so a one-word reply
        // in a narrow bubble would squeeze the quote to a few letters a line.
        minWidth: 200,
        flexDirection: rtl ? "row" : "row-reverse",
        alignItems: "center",
        gap: spacing.sm,
        paddingHorizontal: spacing.sm,
        paddingVertical: spacing.xs + 1,
        borderRadius: radius.sm,
        ...bar,
        backgroundColor: outbound ? "rgba(255,255,255,0.15)" : colors.surfaceSunken,
      }}
    >
      {media.data?.url ? (
        <Image
          source={media.data.url}
          contentFit="cover"
          transition={120}
          accessibilityLabel="الصورة التي تم الرد عليها"
          style={{
            width: 58,
            height: 58,
            borderRadius: radius.sm,
            backgroundColor: outbound ? "rgba(255,255,255,0.12)" : colors.surface,
          }}
        />
      ) : null}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ ...type.caption, fontWeight: "600", color: accent, ...alignRight }}>
          {`↩︎ ردًا على ${replyQuoteAuthor(replyTo)}`}
        </Text>
        <Text
          numberOfLines={3}
          style={{ ...type.footnote, color: outbound ? colors.onBrand : colors.textSecondary, ...alignRight }}
        >
          {replyQuoteText(replyTo)}
        </Text>
      </View>
    </View>
  );
}
