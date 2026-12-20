import { createElement, type ChangeEvent, type CSSProperties } from "react";
import { Platform } from "react-native";

const overlayStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  margin: 0,
  padding: 0,
  border: 0,
  opacity: 0,
  cursor: "pointer",
  fontSize: 16,
  touchAction: "manipulation",
};

/** A real browser input over the styled field so mobile Safari opens its picker. */
export function WebDateTimeInputOverlay({
  type,
  value,
  accessibilityLabel,
  testID,
  onChange,
}: {
  type: "date" | "time";
  value: string;
  accessibilityLabel: string;
  testID: string;
  onChange: (value: string) => void;
}) {
  if (Platform.OS !== "web") return null;

  return createElement("input", {
    type,
    value,
    "aria-label": accessibilityLabel,
    "data-testid": testID,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      if (event.currentTarget.value) onChange(event.currentTarget.value);
    },
    style: overlayStyle,
  });
}
