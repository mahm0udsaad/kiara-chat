import {
  Alert as NativeAlert,
  Platform,
  type AlertButton,
  type AlertOptions,
} from "react-native";

/**
 * React Native Web ships Alert as a no-op. Keep the native dialog on phones,
 * and provide the same two-button confirmation semantics in the browser.
 */
export const Alert = {
  alert(
    title: string,
    message?: string,
    buttons?: AlertButton[],
    options?: AlertOptions,
  ) {
    if (Platform.OS !== "web") {
      NativeAlert.alert(title, message, buttons, options);
      return;
    }

    if (typeof window === "undefined") return;

    const detail = message ? `${title}\n\n${message}` : title;
    if (!buttons?.length) {
      window.alert(detail);
      return;
    }

    const cancelButton = buttons.find((button) => button.style === "cancel");
    const confirmButton = buttons.find((button) => button.style !== "cancel");

    if (confirmButton && window.confirm(detail)) {
      confirmButton.onPress?.();
      return;
    }

    cancelButton?.onPress?.();
  },
};
