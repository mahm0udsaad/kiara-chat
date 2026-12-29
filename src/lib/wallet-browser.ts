/**
 * Which browsers can open a Wallet pass.
 *
 * Only real browsers hand a .pkpass to iOS. The small browsers inside apps
 * (WhatsApp's opens our «إضافة البطاقة» button) print the file as garbage, so
 * they must never be sent to it.
 */
const OTHER_BROWSERS = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\//;
const IN_APP = /WhatsApp|Instagram|FBAN|FBAV|Snapchat|TikTok|musical_ly|Line\/|GSA\//i;

/** From the request alone: true when this is surely an app's own browser. */
export function isInAppBrowser(userAgent: string): boolean {
  if (!/iPhone|iPod|iPad/.test(userAgent)) return false;
  return IN_APP.test(userAgent) || !/Safari\//.test(userAgent);
}

/**
 * From inside the page, where an app's browser can be told from Safari even
 * when it copies Safari's name: iOS gives service workers to Safari only
 * (measured on iOS 26; `navigator.standalone` is in both, so it tells
 * nothing). When unsure the answer is no, which costs one extra tap instead of
 * a page of garbage.
 */
export function canOpenPass(nav: { userAgent: string }): boolean {
  if (!/iPhone|iPod|iPad/.test(nav.userAgent)) return !IN_APP.test(nav.userAgent);
  if (isInAppBrowser(nav.userAgent)) return false;
  return OTHER_BROWSERS.test(nav.userAgent) || "serviceWorker" in nav;
}
