"use client";

import { useCallback, useState } from "react";
import { AlertTriangle, CheckCircle2, Link2, Loader2 } from "lucide-react";
import type { RekazConnectionStatus } from "@/lib/rekaz-connection";
import type { RekazCodeMethod } from "@/lib/rekaz-sign-in-steps";
import { formatRelativeTime } from "@/lib/format";

/**
 * «ربط ركاز»: sign the salon's Rekaz account in once, with the code Rekaz
 * sends, so the booking pull can read the schedule again.
 *
 * Rekaz began asking for that code on 2026-12-06; a server cannot receive an
 * SMS, so this is the step a person does and the pull reuses the session
 * until Rekaz ends it. The password is sent to Rekaz and forgotten.
 */
type Step =
  | { kind: "idle" }
  | {
      kind: "code";
      methods: RekazCodeMethod[];
      maskedPhone: string | null;
      maskedEmail: string | null;
      method: RekazCodeMethod;
      sent: boolean;
    };

const METHOD_LABEL: Record<RekazCodeMethod, string> = {
  phone: "رسالة SMS للجوال",
  email: "البريد الإلكتروني",
};

/** Rekaz signed the account in but wants its phone verified on its own site. */
class PhoneSetupError extends Error {}

async function post(body: Record<string, unknown>) {
  const res = await fetch("/api/rekaz/connection", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data?.error ?? "تعذّر إكمال ربط ركاز";
    throw data?.phoneSetup ? new PhoneSetupError(message) : new Error(message);
  }
  return data;
}

export function RekazConnectCard({ initial }: { initial: RekazConnectionStatus | null }) {
  const [connection, setConnection] = useState(initial);
  const [step, setStep] = useState<Step>(() =>
    initial?.pending
      ? {
          kind: "code",
          methods: initial.pending.methods,
          maskedPhone: initial.pending.maskedPhone,
          maskedEmail: initial.pending.maskedEmail,
          method: initial.pending.methods[0] ?? "phone",
          sent: false,
        }
      : { kind: "idle" },
  );
  const [email, setEmail] = useState(initial?.rekazEmail ?? "");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [phoneSetup, setPhoneSetup] = useState(initial?.phoneSetup ?? false);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/rekaz/connection", { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (res.ok) setConnection(data.connection as RekazConnectionStatus);
  }, []);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await action();
    } catch (e) {
      if (e instanceof PhoneSetupError) {
        // The code was accepted and used up; the next try starts from the top.
        setPhoneSetup(true);
        setStep({ kind: "idle" });
        setPassword("");
        setCode("");
        return;
      }
      setError(e instanceof Error ? e.message : "تعذّر إكمال ربط ركاز");
    } finally {
      setBusy(false);
    }
  }, []);

  const connected = (data: { pull?: { ok: boolean; changes?: { added: number; updated: number; removed: number } } }) => {
    setStep({ kind: "idle" });
    setPhoneSetup(false);
    setPassword("");
    setCode("");
    const changes = data.pull?.ok ? data.pull.changes : null;
    setNote(
      changes
        ? `تم الربط وسُحبت الحجوزات: ${changes.added.toLocaleString("ar-SA")} جديد · ${changes.updated.toLocaleString("ar-SA")} تعديل · ${changes.removed.toLocaleString("ar-SA")} ملغي`
        : "تم الربط. ستُسحب الحجوزات خلال دقيقتين.",
    );
    void refresh();
  };

  const start = () =>
    run(async () => {
      // This attempt finds out again whether the phone still needs verifying.
      setPhoneSetup(false);
      const data = await post({ action: "start", email, password });
      // The password has done its job; do not keep it in the page either.
      setPassword("");
      if (data.step === "connected") return connected(data);
      setStep({
        kind: "code",
        methods: data.methods,
        maskedPhone: data.maskedPhone,
        maskedEmail: data.maskedEmail,
        method: data.methods[0] ?? "phone",
        sent: false,
      });
    });

  const send = () =>
    run(async () => {
      if (step.kind !== "code") return;
      await post({ action: "send", method: step.method });
      setStep({ ...step, sent: true });
      setNote(
        step.method === "phone"
          ? `أُرسل الرمز إلى ${step.maskedPhone ?? "الجوال"}`
          : `أُرسل الرمز إلى ${step.maskedEmail ?? "البريد"}`,
      );
    });

  const verify = () =>
    run(async () => {
      if (step.kind !== "code") return;
      connected(await post({ action: "verify", method: step.method, code }));
    });

  const disconnect = () =>
    run(async () => {
      await post({ action: "disconnect" });
      setStep({ kind: "idle" });
      await refresh();
    });

  const status = connection?.status ?? "none";
  const inputClass =
    "w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-[var(--brand)]";
  const primaryClass =
    "flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--brand)] px-4 font-medium text-white transition-opacity disabled:opacity-60";

  return (
    <section id="rekaz" className="mt-6 scroll-mt-6 space-y-4 rounded-2xl border bg-[var(--surface)] p-4">
      <div className="flex items-center gap-2">
        <Link2 size={18} className="text-[var(--brand)]" aria-hidden="true" />
        <h2 className="font-semibold text-[var(--foreground)]">ربط ركاز</h2>
      </div>

      {connection === null ? (
        <p className="text-sm text-rose-600">تعذّر قراءة حالة الربط.</p>
      ) : status === "connected" ? (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-medium">
              مربوط{connection.rekazEmail ? ` بحساب ${connection.rekazEmail}` : ""}
            </p>
            <p className="text-xs text-emerald-800">
              {connection.connectedAt
                ? `رُبط ${formatRelativeTime(connection.connectedAt)}${connection.connectedBy ? ` بواسطة ${connection.connectedBy}` : ""}`
                : null}
              {connection.lastOkAt ? ` · آخر قراءة ناجحة ${formatRelativeTime(connection.lastOkAt)}` : ""}
            </p>
          </div>
        </div>
      ) : status === "expired" ? (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-medium">انقطع الربط — سحب الحجوزات متوقف حتى إعادة الربط</p>
            <p className="text-xs text-rose-800">
              {connection.expiredAt ? `منذ ${formatRelativeTime(connection.expiredAt)}` : ""}
              {connection.lastError && !phoneSetup ? ` · ${connection.lastError}` : ""}
            </p>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          ركاز يطلب رمز تحقق عند كل تسجيل دخول، لذلك يسجّل المدير الدخول هنا مرة
          واحدة ويُدخل الرمز، وبعدها تُسحب الحجوزات تلقائياً.
        </p>
      )}

      {phoneSetup ? (
        <div
          role="status"
          className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950"
        >
          <p className="font-medium">ركاز يطلب توثيق جوال الحساب أولاً</p>
          <ol className="list-decimal space-y-1 ps-5">
            <li>
              سجّلي الدخول في{" "}
              <a
                href="https://platform.rekaz.io"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline"
              >
                موقع ركاز
              </a>{" "}
              بنفس الحساب.
            </li>
            <li>في صفحة «أمّن حسابك» أكّدي رقم الجوال بالرمز الذي يصلك.</li>
            <li>ارجعي إلى هنا وسجّلي الدخول من جديد لإعادة الربط.</li>
          </ol>
        </div>
      ) : null}

      {step.kind === "idle" ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <p className="text-sm text-muted-foreground">
            {status === "connected"
              ? "لتغيير الحساب أو تجديد الجلسة، سجّلي الدخول من جديد:"
              : "سجّلي الدخول بحساب ركاز الذي يرى الحجوزات:"}
          </p>
          <label className="block space-y-1">
            <span className="text-sm text-[var(--foreground)]">البريد الإلكتروني في ركاز</span>
            <input
              type="email"
              autoComplete="off"
              dir="ltr"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={inputClass}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-sm text-[var(--foreground)]">كلمة المرور</span>
            <input
              type="password"
              autoComplete="off"
              dir="ltr"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
            />
            <span className="block text-xs text-[var(--subtle)]">
              تُرسل إلى ركاز لتسجيل الدخول فقط ولا تُحفظ في Kiara.
            </span>
          </label>
          <button type="submit" disabled={busy || !email || !password} className={primaryClass}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : null}
            متابعة
          </button>
        </form>
      ) : (
        <div className="space-y-3">
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm text-[var(--foreground)]">أين يصلك رمز التحقق؟</legend>
            {step.methods.map((method) => (
              <label key={method} className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="rekaz-code-method"
                  checked={step.method === method}
                  onChange={() => setStep({ ...step, method, sent: false })}
                  className="size-4 accent-[var(--brand)]"
                />
                <span>
                  {METHOD_LABEL[method]}
                  <span className="text-muted-foreground" dir="ltr">
                    {" "}
                    {method === "phone" ? step.maskedPhone ?? "" : step.maskedEmail ?? ""}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>

          <button
            type="button"
            onClick={() => void send()}
            disabled={busy}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border px-4 font-medium transition-opacity disabled:opacity-60"
          >
            {busy && !step.sent ? <Loader2 size={16} className="animate-spin" /> : null}
            {step.sent ? "إعادة إرسال الرمز" : "أرسل الرمز"}
          </button>

          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void verify();
            }}
          >
            <label className="block space-y-1">
              <span className="text-sm text-[var(--foreground)]">الرمز الذي وصلك</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                dir="ltr"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className={`${inputClass} tracking-widest`}
              />
            </label>
            <button type="submit" disabled={busy || !code.trim()} className={primaryClass}>
              {busy && step.sent ? <Loader2 size={16} className="animate-spin" /> : null}
              تأكيد الربط
            </button>
          </form>

          <button
            type="button"
            onClick={() => {
              setStep({ kind: "idle" });
              setCode("");
              setError(null);
              setNote(null);
            }}
            className="w-full text-center text-sm text-muted-foreground hover:text-[var(--foreground)]"
          >
            البدء من جديد
          </button>
        </div>
      )}

      {note ? <p className="text-sm text-emerald-700" aria-live="polite">{note}</p> : null}
      {error ? <p className="text-sm text-rose-600" aria-live="polite">{error}</p> : null}

      {status === "connected" && step.kind === "idle" ? (
        <button
          type="button"
          onClick={() => void disconnect()}
          disabled={busy}
          className="w-full text-center text-sm text-rose-600 hover:underline disabled:opacity-60"
        >
          إلغاء الربط
        </button>
      ) : null}
    </section>
  );
}
