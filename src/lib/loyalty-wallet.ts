import "server-only";
import http2 from "node:http2";
import sharp from "sharp";
import { PKPass } from "passkit-generator";
import { KIARA_SPA_LOGO_PNG } from "@/lib/loyalty-assets/logo";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import {
  arDate,
  arNumber,
  programLines,
  trackLine,
  type LoyaltySettings,
  type LoyaltyTrack,
} from "@/lib/loyalty-types";
import {
  appOrigin,
  listHeldRewards,
  toProgramView,
  trackViews,
  welcomeOf,
  type LoyaltyCardRow,
} from "@/lib/loyalty";

/**
 * Apple Wallet for the loyalty card: building the signed .pkpass and telling
 * phones that a pass changed.
 *
 * Configuration (Vercel env). The certificate is the Pass Type ID certificate
 * from the Apple Developer account that publishes the Kiara app, exported as
 * PEM; values may be raw PEM or base64 of the PEM (easier to paste):
 *   APPLE_PASS_TYPE_ID        e.g. pass.com.kiara.loyalty
 *   APPLE_TEAM_ID             the 10-character team id
 *   APPLE_PASS_CERT           the pass certificate (PEM)
 *   APPLE_PASS_KEY            its private key (PEM)
 *   APPLE_PASS_KEY_PASSPHRASE optional
 *   APPLE_WWDR_CERT           Apple WWDR G4 intermediate (PEM)
 * The same certificate signs the pass and authenticates the APNs push.
 *
 * Until all are set, `walletConfigured()` is false: the web card still works
 * and the «إضافة إلى Apple Wallet» button is hidden.
 */

// Kiara Spa's identity, sampled from the logo: forest green wordmark, warm
// gold leaves, on ivory.
const GREEN = "#11361d";
const GREEN_SOFT = "#1d4a2b";
const GOLD = "#d5c09a";
const IVORY = { r: 250, g: 246, b: 238 };

function pem(name: string): string | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  if (raw.includes("-----BEGIN")) return raw.replace(/\\n/g, "\n");
  try {
    const decoded = Buffer.from(raw, "base64").toString("utf8");
    return decoded.includes("-----BEGIN") ? decoded : null;
  } catch {
    return null;
  }
}

interface WalletConfig {
  passTypeId: string;
  teamId: string;
  cert: string;
  key: string;
  passphrase?: string;
  wwdr: string;
  webServiceUrl: string;
}

function walletConfig(): WalletConfig | null {
  const passTypeId = process.env.APPLE_PASS_TYPE_ID?.trim();
  const teamId = process.env.APPLE_TEAM_ID?.trim();
  const cert = pem("APPLE_PASS_CERT");
  const key = pem("APPLE_PASS_KEY");
  const wwdr = pem("APPLE_WWDR_CERT");
  const origin = appOrigin();
  if (!passTypeId || !teamId || !cert || !key || !wwdr || !origin) return null;
  return {
    passTypeId,
    teamId,
    cert,
    key,
    wwdr,
    passphrase: process.env.APPLE_PASS_KEY_PASSPHRASE || undefined,
    webServiceUrl: `${origin}/api/wallet`,
  };
}

let logoUrl: Promise<string> | null = null;

/**
 * The logo as a data URL for the customer's page. Inline because that page
 * opens the Wallet sheet by itself, and leaving for the pass cancels any image
 * still downloading: the logo came up broken on a real iPhone.
 */
export function logoDataUrl(): Promise<string> {
  logoUrl ??= sharp(KIARA_SPA_LOGO_PNG)
    .resize({ width: 260 })
    .png({ palette: true })
    .toBuffer()
    .then((png) => `data:image/png;base64,${png.toString("base64")}`);
  return logoUrl;
}

export function walletConfigured(): boolean {
  return walletConfig() !== null;
}

export function walletPassTypeId(): string | null {
  return process.env.APPLE_PASS_TYPE_ID?.trim() || null;
}

// ------------------------------------------------------------------ images
// Shapes only, no text: the server has no Arabic fonts, and Wallet prints the
// words itself from the pass fields.

/** A leaf pointing up from (0,0) to (0,-1), like the two in the logo. */
function leaf(x: number, y: number, size: number, angle: number, fill: string, vein?: string): string {
  const shape = `<path d="M0 0 C 0.42 -0.25 0.42 -0.78 0 -1 C -0.42 -0.78 -0.42 -0.25 0 0 Z" fill="${fill}"/>`;
  const rib = vein
    ? `<path d="M0 -0.12 L0 -0.72" stroke="${vein}" stroke-width="0.035" stroke-linecap="round" fill="none"/>`
    : "";
  return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${angle}) scale(${size.toFixed(1)})">${shape}${rib}</g>`;
}

/** The logo's sprig: a large leaf and a smaller one off the same stem. */
function sprig(cx: number, cy: number, size: number, big: string, small: string, vein?: string): string {
  const base = cy + size * 0.42;
  return (
    leaf(cx - size * 0.06, base, size * 0.95, 28, big, vein) +
    leaf(cx - size * 0.1, base, size * 0.62, -38, small, vein)
  );
}

async function png(svg: string, width: number, height: number): Promise<Buffer> {
  return sharp(Buffer.from(svg)).resize(width, height).png().toBuffer();
}

function iconSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <rect width="100" height="100" rx="22" fill="${GREEN}"/>
    ${sprig(50, 46, 52, GOLD, "#b9a27a", GREEN)}</svg>`;
}

/**
 * The Kiara Spa logo, fitted into Wallet's logo area (max 160×50 pt) and kept
 * to the left like the wordmark itself.
 */
async function logoPng(scale: 1 | 2 | 3): Promise<Buffer> {
  const height = 46 * scale;
  return sharp(KIARA_SPA_LOGO_PNG)
    .resize({ height, kernel: "lanczos3" })
    .png()
    .toBuffer();
}

/** The images every pass shares, drawn once per server instance. */
let fixed: Promise<Buffer[]> | null = null;
function fixedImages(): Promise<Buffer[]> {
  fixed ??= Promise.all([
    png(iconSvg(), 29, 29),
    png(iconSvg(), 58, 58),
    png(iconSvg(), 87, 87),
    logoPng(1),
    logoPng(2),
    logoPng(3),
  ]).catch((error) => {
    fixed = null;
    throw error;
  });
  return fixed;
}

/**
 * The picture on the chat invite: the logo over an empty card. No words in it
 * (no Arabic fonts on the server); the message text carries those.
 */
export async function invitePng(settings: LoyaltySettings): Promise<Buffer> {
  const W = 1200;
  const H = 800;
  const logoWidth = 500;
  const [logo, strip] = await Promise.all([
    sharp(KIARA_SPA_LOGO_PNG).resize({ width: logoWidth }).png().toBuffer({ resolveWithObject: true }),
    sharp(Buffer.from(
      stripSvg([
        { key: "services", stamps: 0, required: settings.servicesRequired },
        { key: "massage", stamps: 0, required: settings.massageRequired },
      ]),
    )).resize({ width: W }).png().toBuffer({ resolveWithObject: true }),
  ]);
  const stripTop = H - strip.info.height;
  return sharp({ create: { width: W, height: H, channels: 3, background: IVORY } })
    .composite([
      { input: strip.data, left: 0, top: stripTop },
      {
        input: logo.data,
        left: Math.round((W - logoWidth) / 2),
        top: Math.max(0, Math.round((stripTop - logo.info.height) / 2)),
      },
    ])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

interface StampRow {
  key: LoyaltyTrack;
  stamps: number;
  required: number;
}

/** Stacked massage stones: the massage row's mark, beside the services' leaf. */
function stones(cx: number, cy: number, size: number, fill: string): string {
  const layer = (dy: number, rx: number) =>
    `<ellipse cx="${cx.toFixed(1)}" cy="${(cy + size * dy).toFixed(1)}" rx="${(size * rx).toFixed(1)}" ry="${(size * 0.13).toFixed(1)}" fill="${fill}"/>`;
  return layer(0.27, 0.42) + layer(0, 0.32) + layer(-0.25, 0.21);
}

/**
 * Both rows of stamps across the card, on ivory with a faint sprig behind
 * them: services above (leaves), massage below (stones). Filled from the
 * right, since the card is read right to left; each row ends in a star, the
 * free one, lit when the row is full.
 */
export function stripSvg(rows: StampRow[]): string {
  const W = 750;
  const H = 246;
  // Wallet fills the strip's height and crops its sides: about 640 of the 750
  // show on an iPhone 16e, so the stamps stay well inside that.
  const safe = 590;
  const gap = 14;
  const most = Math.max(...rows.map((row) => row.required + 1));
  const size = Math.min((safe - gap * (most - 1)) / most, (H - 40 - gap * (rows.length - 1)) / rows.length);
  const radius = size / 2;
  const top = (H - rows.length * size - (rows.length - 1) * gap) / 2;

  let circles = "";
  rows.forEach((row, line) => {
    const count = row.required + 1;
    const right = (W + count * size + (count - 1) * gap) / 2;
    const cy = top + line * (size + gap) + radius;
    const full = row.stamps >= row.required;
    const mark = (cx: number, on: boolean) =>
      row.key === "massage"
        ? stones(cx, cy, size * 0.62, on ? GOLD : "#e9dcc2")
        : on
          ? sprig(cx, cy - radius * 0.02, radius * 1.05, GOLD, "#b9a27a", GREEN)
          : sprig(cx, cy - radius * 0.02, radius * 1.05, "#e9dcc2", "#efe5d0");
    for (let i = 0; i < count; i++) {
      const cx = right - radius - i * (size + gap);
      if (i === row.required) {
        circles += full
          ? `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${GOLD}"/><circle cx="${cx}" cy="${cy}" r="${radius - 6}" fill="none" stroke="${GREEN}" stroke-width="2.5"/>` +
            star(cx, cy, radius * 0.5, GREEN)
          : `<circle cx="${cx}" cy="${cy}" r="${radius - 2}" fill="#fffdf8" stroke="${GOLD}" stroke-width="4"/>` +
            star(cx, cy, radius * 0.46, GOLD);
      } else if (i < row.stamps) {
        circles += `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${GREEN}"/>` + mark(cx, true);
      } else {
        circles +=
          `<circle cx="${cx}" cy="${cy}" r="${radius - 2}" fill="#fffdf8" stroke="${GOLD}" stroke-width="3" stroke-dasharray="9 7"/>` +
          mark(cx, false);
      }
    }
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#f6efe2"/><stop offset="1" stop-color="#ece0c9"/>
    </linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    <g opacity=".06">${sprig(W - 40, H - 10, 230, GREEN, GREEN)}${sprig(46, 70, 120, GREEN_SOFT, GREEN_SOFT)}</g>
    <rect y="${H - 3}" width="${W}" height="3" fill="${GOLD}" opacity=".7"/>
    ${circles}</svg>`;
}

function star(cx: number, cy: number, r: number, fill: string): string {
  const points: string[] = [];
  for (let i = 0; i < 10; i++) {
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    const radius = i % 2 === 0 ? r : r * 0.45;
    points.push(`${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)}`);
  }
  return `<polygon points="${points.join(" ")}" fill="${fill}"/>`;
}

async function stripPng(rows: StampRow[], scale: number): Promise<Buffer> {
  return png(stripSvg(rows), 375 * scale, 123 * scale);
}

// -------------------------------------------------------------------- pass

/** The signed .pkpass for this card, or null when Wallet is not configured. */
export async function buildPass(
  card: LoyaltyCardRow,
  settings: LoyaltySettings,
): Promise<Buffer | null> {
  const config = walletConfig();
  if (!config) return null;

  const tracks = trackViews(card, settings);
  const [[icon, icon2, icon3, logo, logo2, logo3], strip, strip2, strip3, held] = await Promise.all([
    fixedImages(),
    stripPng(tracks, 1),
    stripPng(tracks, 2),
    stripPng(tracks, 3),
    listHeldRewards(card.id),
  ]);

  const webCard = `${appOrigin()}/card/${card.public_token}`;
  const welcome = welcomeOf(card);
  const ready = tracks.filter((track) => track.ready);
  const passJson = {
    formatVersion: 1,
    passTypeIdentifier: config.passTypeId,
    teamIdentifier: config.teamId,
    serialNumber: card.serial_number,
    authenticationToken: card.auth_token,
    webServiceURL: config.webServiceUrl,
    organizationName: "كيارا سبا",
    description: settings.cardTitle,
    // No logoText: the logo already carries the wordmark.
    backgroundColor: `rgb(${IVORY.r},${IVORY.g},${IVORY.b})`,
    foregroundColor: "rgb(17,54,29)",
    labelColor: "rgb(154,123,72)",
    sharingProhibited: true,
    // Only the message field carries a changeMessage: the text staff approved is
    // the whole lock-screen notice, once per change.
    storeCard: {
      headerFields: welcome
        ? [
            {
              key: "welcome",
              label: `حتى ${arDate(welcome.until)}`,
              value: `خصم ${arNumber(welcome.percent)}٪`,
            },
          ]
        : [],
      secondaryFields: tracks.map((track) => ({
        key: track.key,
        label: track.title,
        value: track.ready
          ? "مكافأتك جاهزة"
          : `${arNumber(track.stamps)} من ${arNumber(track.required)}`,
      })),
      auxiliaryFields: held.length
        ? [
            {
              key: "held",
              label: held[0].until ? `مكافأة محجوزة حتى ${arDate(held[0].until)}` : "مكافأة محجوزة",
              value: held[0].rewardText + (held.length > 1 ? ` +${arNumber(held.length - 1)}` : ""),
            },
          ]
        : card.customer_name
          ? [{ key: "name", label: "الاسم", value: card.customer_name }]
          : [],
      backFields: [
        // Wallet passes have no buttons; a link on the back is the closest.
        ...(ready.length
          ? [
              {
                key: "claim",
                label: ready.map(trackLine).join("\n"),
                value: `احصلي على المكافأة: ${webCard}`,
                attributedValue: `<a href="${webCard}">احصلي على المكافأة</a>`,
              },
            ]
          : []),
        {
          key: "message",
          label: "رسالة من كيارا",
          value: card.last_message ?? "أهلاً بك في برنامج ولاء كيارا",
          changeMessage: "%@",
        },
        {
          key: "how",
          label: "مزايا البطاقة",
          value: programLines(toProgramView(settings), { welcome }).join("\n"),
        },
        ...(settings.terms ? [{ key: "terms", label: "الشروط", value: settings.terms }] : []),
        { key: "link", label: "بطاقتك على الويب", value: webCard },
      ],
    },
  };

  const pass = new PKPass(
    {
      "pass.json": Buffer.from(JSON.stringify(passJson)),
      "icon.png": icon,
      "icon@2x.png": icon2,
      "icon@3x.png": icon3,
      "logo.png": logo,
      "logo@2x.png": logo2,
      "logo@3x.png": logo3,
      "strip.png": strip,
      "strip@2x.png": strip2,
      "strip@3x.png": strip3,
    },
    {
      wwdr: config.wwdr,
      signerCert: config.cert,
      signerKey: config.key,
      signerKeyPassphrase: config.passphrase,
    },
  );
  return pass.getAsBuffer();
}

// -------------------------------------------------------------------- push

/**
 * Tells every phone holding these passes to fetch them again. An empty APNs
 * message on the pass type topic is all Apple wants; the phone then calls the
 * web service. Returns how many devices were reached. Never throws — a push
 * failure must not undo a recorded visit.
 */
export async function pushWalletUpdate(serials: string[]): Promise<number> {
  const config = walletConfig();
  if (!config || serials.length === 0) return 0;

  const supabase = getAdminSupabaseClient();
  const tokens = new Map<string, string[]>();
  for (let i = 0; i < serials.length; i += 200) {
    const { data, error } = await supabase
      .from("loyalty_wallet_registrations")
      .select("push_token, device_library_id")
      .in("serial_number", serials.slice(i, i + 200));
    if (error) {
      console.error("[loyalty] could not read wallet registrations", error);
      return 0;
    }
    for (const row of data ?? []) {
      tokens.set(row.push_token, [...(tokens.get(row.push_token) ?? []), row.device_library_id]);
    }
  }
  if (tokens.size === 0) return 0;

  let reached = 0;
  const gone: string[] = [];
  let client: http2.ClientHttp2Session | null = null;
  try {
    client = http2.connect("https://api.push.apple.com:443", {
      cert: config.cert,
      key: config.key,
      passphrase: config.passphrase,
    });
    client.on("error", (error) => console.error("[loyalty] APNs connection", error));

    const send = (pushToken: string) =>
      new Promise<void>((resolve) => {
        const request = client!.request({
          ":method": "POST",
          ":path": `/3/device/${pushToken}`,
          "apns-topic": config.passTypeId,
          "content-type": "application/json",
        });
        let status = 0;
        request.setTimeout(10_000, () => {
          request.close();
          resolve();
        });
        request.on("response", (headers) => {
          status = Number(headers[":status"] ?? 0);
        });
        request.on("data", () => {});
        request.on("end", () => {
          if (status === 200) reached += 1;
          else if (status === 410 || status === 400) gone.push(pushToken);
          else console.warn(`[loyalty] APNs answered ${status} for a pass push`);
          resolve();
        });
        request.on("error", () => resolve());
        request.end("{}");
      });

    const all = [...tokens.keys()];
    for (let i = 0; i < all.length; i += 50) {
      await Promise.all(all.slice(i, i + 50).map(send));
    }
  } catch (error) {
    console.error("[loyalty] APNs push failed", error);
  } finally {
    client?.close();
  }

  if (gone.length) {
    await supabase.from("loyalty_wallet_registrations").delete().in("push_token", gone);
  }
  return reached;
}
