"use client";
import { renderSVG } from "uqr";
import { useEffect, useState } from "react";
import { call, Problem, useAct } from "@/lib/call";
import { Button, Check, Copy, cx, Field, Notice, textLink, Waiting } from "@/ui/kit";
import { Logo } from "@/ui/logo";

type Step = "email" | "code" | "setup" | "second" | "recovery";
type Start = { stage: "setup" | "second"; email: string; needsName: boolean } | null;

/** Six digits in one field, sent as soon as they are all there. */
export function CodeField({ value, onChange, onDone, label, focus = true }: { focus?: boolean; value: string; onChange: (v: string) => void; onDone: (v: string) => void; label: string }) {
  return <Field focus={focus} label={label} value={value} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" height="h-11" className="!text-center !text-[20px] tracking-[0.3em] tabular-nums"
    onChange={(v) => { const d = v.replace(/\D/g, "").slice(0, 6); onChange(d); if (d.length === 6 && d !== value) onDone(d); }} />;
}
export function Codes({ codes }: { codes: string[] }) {
  const all = codes.join("\n");
  const save = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([`climbOS recovery codes\nEach one works once.\n\n${all}\n`], { type: "text/plain" })); a.download = "climbOS recovery codes.txt"; a.click(); URL.revokeObjectURL(a.href); };
  return (
    <div className="flex flex-col gap-3">
      <ul className="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-card border border-line-2 bg-surface-2 p-4 text-center font-mono text-ui tabular-nums">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="flex gap-2"><Copy text={all} label="Copy codes" /><Button onClick={save}>Save as file</Button></div>
    </div>
  );
}
export function Authenticator({ secret, uri }: { secret: string; uri: string }) {
  const [typed, setTyped] = useState(false);
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="size-44 rounded-card border border-line-2 bg-white p-2.5 [&_svg]:size-full" role="img" aria-label="QR code for your authenticator app" dangerouslySetInnerHTML={{ __html: renderSVG(uri, { border: 0 }) }} />
      {typed ? <div className="flex w-full flex-col items-center gap-2"><code className="break-all text-center font-mono text-ui">{secret.match(/.{1,4}/g)!.join(" ")}</code><Copy text={secret} label="Copy key" /></div>
        : <button type="button" onClick={() => setTyped(true)} className={textLink}>Can’t scan it? Type a key instead</button>}
    </div>
  );
}

export function SignIn({ next, isNew, start }: { next: string; isNew: boolean; start: Start }) {
  const [step, setStep] = useState<Step>(start?.stage ?? "email");
  const [email, setEmail] = useState(start?.email ?? ""), [code, setCode] = useState(""), [name, setName] = useState(""), [needsName, setNeedsName] = useState(start?.needsName ?? true);
  const [secret, setSecret] = useState<{ secret: string; uri: string } | null>(null), [recovery, setRecovery] = useState<string[]>([]), [kept, setKept] = useState(false), [usesRecovery, setUsesRecovery] = useState(false), [sent, setSent] = useState(false);
  const { busy, error, setError, act } = useAct();
  const go = (s: Step) => { setCode(""); setError(null); setSent(false); setUsesRecovery(false); setStep(s); };
  const enter = () => location.assign(next);
  const wrong = (message: string): never => { setCode(""); throw new Problem("wrong", message); };

  useEffect(() => {
    if (step !== "setup") return;
    void act(async () => { const me = await call("auth.me", {}); if (me.stage !== "full") setNeedsName(me.needsName!); setSecret(await call("auth.beginTotp", {})); });
  }, [step, act]);

  const sendCode = (again = false) => act(async () => { await call("auth.start", { email }); if (again) { setCode(""); setSent(true); } else go("code"); });
  const checkCode = (c: string) => act(async () => { const r = await call("auth.checkEmail", { email, code: c }); if (r.ok) go(r.stage); else wrong(r.message); });
  const confirm = (c: string) => act(async () => {
    if (needsName && !name.trim()) throw new Problem("name", "Type your name first.");
    const r = await call("auth.confirmTotp", { code: c, name: needsName ? name : undefined });
    if (!r.ok) return wrong(r.message);
    setRecovery(r.recovery); go("recovery");
  });
  const second = (c: string) => act(async () => { const r = await call("auth.checkSecond", { code: c }); if (r.ok) enter(); else wrong(r.message); });
  const submit = () => { if (busy) return; void { email: () => sendCode(), code: () => checkCode(code), setup: () => confirm(code), second: () => second(code), recovery: enter }[step](); };

  const words: Record<Step, [string, string]> = {
    email: isNew ? ["Create your account", "We’ll email you a code. There’s no password to remember."] : ["Sign in to climbOS", "We’ll email you a code. If you’re new, this makes your account too."],
    code: ["Check your email", `Type the code we sent to ${email}.`],
    setup: ["Add an authenticator app", "Scan this with an app such as Apple Passwords, 1Password or Google Authenticator. You’ll need its code each time you sign in."],
    second: usesRecovery ? ["Use a recovery code", "Each code works once."] : ["Enter your second code", "Open your authenticator app and type the code for climbOS."],
    recovery: ["Save your recovery codes", "If you lose your phone, these are the only way back in. We won’t show them again."],
  };
  const ready = step === "email" ? email.includes("@") : step === "recovery" ? kept : code.length >= (usesRecovery ? 8 : 6);
  return (
    <div className="flex h-full flex-col overflow-y-auto">
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/" className="self-start p-6"><Logo size={22} /></a>
      <main className="mx-auto mb-auto mt-[6vh] w-full max-w-[400px] px-5 pb-12">
        <form className="flex flex-col gap-5 rounded-panel border border-line-2 bg-surface p-7 shadow-sm" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div><h1 className="text-page-title">{words[step][0]}</h1><p className="mt-1 break-words text-fg-2">{words[step][1]}</p></div>
          {step === "email" && <Field focus label="Email" type="email" name="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={setEmail} height="h-10" required />}
          {step === "code" && <CodeField label="Code from your email" value={code} onChange={setCode} onDone={checkCode} />}
          {step === "setup" && <>
            {secret ? <Authenticator {...secret} /> : !error && <Waiting text="Making your key" />}
            {needsName && <label className="flex flex-col gap-1.5"><span className="font-medium">Your name</span><Field focus label="Your name" autoComplete="name" value={name} onChange={setName} height="h-10" /></label>}
            <div className="flex flex-col gap-1.5"><span className="font-medium">Code from the app</span><CodeField focus={!needsName} label="Code from the app" value={code} onChange={setCode} onDone={(c) => { if (!needsName || name.trim()) void confirm(c); }} /></div>
          </>}
          {step === "second" && (usesRecovery ? <Field focus label="Recovery code" value={code} onChange={setCode} height="h-11" className="!text-center font-mono" /> : <CodeField label="Code from your authenticator app" value={code} onChange={setCode} onDone={second} />)}
          {step === "recovery" && <><Codes codes={recovery} /><Check label="I’ve saved these codes" on={kept} onChange={setKept} /></>}
          {error && <Notice text={error} />}
          {sent && step === "code" && !error && <Notice tone="sage" text="Sent again. Only the newest code works." />}
          <Button type="submit" kind="primary" size="large" disabled={busy || !ready}>{{ email: busy ? "Sending…" : "Email me a code", code: busy ? "Checking…" : "Continue", setup: busy ? "Checking…" : "Turn on and continue", second: busy ? "Checking…" : "Sign in", recovery: "Open climbOS" }[step]}</Button>
          {step === "email" && <p className="text-center text-meta text-fg-2">By continuing you agree to the <a href="/terms" className="underline underline-offset-2">terms</a> and <a href="/privacy" className="underline underline-offset-2">privacy policy</a>.</p>}
          {step === "code" && <div className="flex justify-between"><button type="button" className={textLink} onClick={() => go("email")}>Use another address</button><button type="button" className={textLink} disabled={busy} onClick={() => void sendCode(true)}>Send a new code</button></div>}
          {(step === "second" || step === "setup") && <div className={cx("flex", step === "second" ? "justify-between" : "justify-center")}>
            {step === "second" && <button type="button" className={textLink} onClick={() => { setUsesRecovery(!usesRecovery); setCode(""); setError(null); }}>{usesRecovery ? "Use your authenticator app" : "Use a recovery code"}</button>}
            <button type="button" className={textLink} onClick={() => void act(async () => { await call("auth.signOut", {}); setEmail(""); setSecret(null); go("email"); })}>Use another address</button>
          </div>}
        </form>
      </main>
    </div>
  );
}
