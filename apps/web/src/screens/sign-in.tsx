"use client";
import { renderSVG } from "uqr";
import { useCallback, useEffect, useState } from "react";
import { call, Problem, useAct } from "@/lib/call";
import { forgetWorks } from "@/lib/works-kept";
import { Button, ButtonLink, Check, Copy, cx, Field, Notice, textLink, Waiting } from "@/ui/kit";
import { ASKED } from "./asked";
import { usePersonCheck } from "@/ui/person-check";
import { Hillside } from "./sign-in-scene";

type Step = "enter" | "invite" | "asked" | "ask" | "choose" | "setup" | "second" | "recovery";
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
      {/* Nobody can scan a code on the phone that shows it, so there the app opens from here. */}
      <ButtonLink kind="primary" size="large" href={uri} prefetch={false} className="w-full md:hidden">Open your authenticator app</ButtonLink>
      <div className="size-44 rounded-card border border-line-2 bg-white p-2.5 [&_svg]:size-full" role="img" aria-label="QR code for your authenticator app" dangerouslySetInnerHTML={{ __html: renderSVG(uri, { border: 0 }) }} />
      {typed ? <div className="flex w-full flex-col items-center gap-2"><code className="break-all text-center font-mono text-ui">{secret.match(/.{1,4}/g)!.join(" ")}</code><Copy text={secret} label="Copy key" /></div>
        : <button type="button" onClick={() => setTyped(true)} className={textLink}>Can’t scan it? Type a key instead</button>}
    </div>
  );
}

/** Google's own mark, as its branding rules ask for on this button. */
const GoogleMark = () => (
  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

export function SignIn({ next, isNew, start, signUp = false, google = false, mac = false, problem = null, over = false }: { /** Nobody is signed in on this browser, for certain: not that climbOS couldn't be asked. */ over?: boolean; next: string; isNew: boolean; /** Anyone may make an account, not only invited people. */ signUp?: boolean; start: Start; google?: boolean; /** In the Mac app, where nobody makes an account. */ mac?: boolean; problem?: string | null }) {
  const [step, setStep] = useState<Step>(start?.stage ?? (isNew ? (signUp ? "ask" : "invite") : "enter")), [fresh, setFresh] = useState(isNew && signUp);
  const [email, setEmail] = useState(start?.email ?? ""), [password, setPassword] = useState(""), [code, setCode] = useState(""), [name, setName] = useState(""), [needsName, setNeedsName] = useState(start?.needsName ?? true);
  const [secret, setSecret] = useState<{ secret: string; uri: string } | null>(null), [recovery, setRecovery] = useState<string[]>([]), [kept, setKept] = useState(false), [usesRecovery, setUsesRecovery] = useState(false), [sent, setSent] = useState(false);
  const [asked, setAsked] = useState({ email: "", key: "" }), [site, setSite] = useState(""), [wants, setWants] = useState(""), [told, setTold] = useState(false);
  // Where the cursor starts is decided when a step opens. Deciding it while they type would move them to the password after one letter.
  const [known, setKnown] = useState(Boolean(start?.email));
  const { busy, error, setError, act } = useAct(), human = usePersonCheck(step === "ask" || step === "invite" || step === "choose");
  // A session can end without anybody pressing Sign out here, and a manuscript would wait in this browser for whoever opens it next.
  useEffect(() => { if (over) void forgetWorks(); }, [over]);
  const go = (s: Step) => { setCode(""); setPassword(""); setError(null); setSent(false); setUsesRecovery(false); setKnown(Boolean(email)); setStep(s); };
  const enter = () => location.assign(next);
  const wrong = (message: string): never => { setCode(""); throw new Problem("wrong", message); };

  // A request sent from the website carries on here, once.
  useEffect(() => {
    if (step !== "invite") return;
    try { const r = JSON.parse(sessionStorage.getItem(ASKED) ?? "null") as { email: string; key: string } | null; sessionStorage.removeItem(ASKED); if (r?.email && r.key) { setAsked(r); setStep("asked"); } } catch { /* no storage: the form is there */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const begin = useCallback(() => act(async () => { const me = await call("auth.me", {}); if (me.stage !== "full") setNeedsName(me.needsName!); setSecret(await call("auth.beginTotp", {})); }), [act]);
  useEffect(() => { if (step === "setup") void begin(); }, [step, begin]);

  const request = () => act(async () => { const { key } = await call("requests.ask", { email, answer: human.answer }).finally(human.spent); setAsked({ email: email.trim(), key }); go("asked"); });
  const tell = () => act(async () => { await call("requests.add", { ...asked, site, wants }); setTold(true); });
  const first = () => act(async () => { const r = await call("auth.enter", { email, password }); if (r.ok) go(r.stage); else { setPassword(""); throw new Problem("wrong", r.message); } });
  const sendCode = (again = false) => act(async () => { await call("auth.start", { email, answer: human.answer }).finally(human.spent); if (again) { setCode(""); setSent(true); } else go("choose"); });
  const choose = () => act(async () => { const r = await call("auth.choose", { email, code, password }); if (r.ok) go(r.stage); else wrong(r.message); });
  const confirm = (c: string) => act(async () => {
    if (needsName && !name.trim()) throw new Problem("name", "Type your name first.");
    const r = await call("auth.confirmTotp", { code: c, name: needsName ? name : undefined });
    if (!r.ok) return wrong(r.message);
    setRecovery(r.recovery); go("recovery");
  });
  const second = (c: string) => act(async () => { const r = await call("auth.checkSecond", { code: c }); if (r.ok) enter(); else wrong(r.message); });
  const submit = () => { if (busy) return; void { enter: first, invite: request, asked: tell, ask: () => sendCode(), choose, setup: () => confirm(code), second: () => second(code), recovery: enter }[step](); };

  const words: Record<Step, [string, string]> = {
    enter: ["Sign in to climbOS", signUp || mac ? "Use the email address of your account." : "climbOS is invite only for now."],
    invite: ["Request an invitation", "We’re opening climbOS to a few teams at a time. Leave your work email and we’ll write when there’s a place for you."],
    asked: told ? ["Thank you", `We’ll write to ${asked.email} when there’s a place for your team.`] : ["We have your request", `We’ll write to ${asked.email}. If you like, tell us what you have in mind.`],
    ask: fresh ? ["Create your account", "Type your work email. We’ll send it a code, then you choose a password."] : ["Set your password", signUp ? "Type the email address you sign in with. We’ll send it a code." : "Type the email address you were invited with, or the one you sign in with. We’ll send it a code."],
    choose: ["Check your email", signUp ? `A code is on its way to ${email}. Type it here and choose a password.` : `If ${email} has an invitation or an account, a code is on its way. Type it here and choose a password.`],
    setup: ["Add an authenticator app", "Scan this with an app such as Apple Passwords, 1Password or Google Authenticator. You’ll need its code each time you sign in."],
    second: usesRecovery ? ["Use a recovery code", "Each code works once."] : ["Enter your second code", "Open your authenticator app and type the code for climbOS."],
    recovery: ["Save your recovery codes", "If you lose your phone, these are the only way back in. We won’t show them again."],
  };
  const ready = step === "asked" ? Boolean(site.trim() || wants.trim()) : step === "ask" || step === "invite" ? email.includes("@") && human.ready : step === "enter" ? email.includes("@") && password.length > 0 : step === "choose" ? code.length === 6 && password.length >= 10 : step === "recovery" ? kept : code.length >= (usesRecovery ? 8 : 6);
  return (
    <div className="flex h-full flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      <Hillside step={step} done={(email.includes("@") ? 1 : 0) + (password || code ? 1 : 0)} words={fresh ? "fresh" : step}>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages, @next/next/no-img-element */}
        <a href="/" aria-label="climbOS home" className="inline-block rounded-tiny in-data-mac:mt-5"><img src="/brand/climbos-logo.svg" alt="climbOS" width={138} height={24} /></a>
      </Hillside>
      <main className="relative z-10 -mt-14 flex w-full flex-1 px-4 pb-10 sm:px-5 lg:mt-0 lg:overflow-y-auto lg:px-10 lg:py-12">
        <form className="mx-auto flex w-full max-w-[420px] flex-col gap-5 self-start rounded-panel border border-line-2 bg-surface p-7 shadow-md lg:my-auto lg:max-w-[372px] lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div><h1 className="text-[26px] font-semibold leading-8 tracking-[-0.02em]">{words[step][0]}</h1><p className="mt-1.5 break-words text-body text-fg-2">{words[step][1]}</p></div>
          {(step === "enter" || step === "ask" || step === "invite") && <label className="flex flex-col gap-1.5"><span className="font-medium">Email</span><Field focus={!known || step !== "enter"} label="Email" type="email" name="email" autoComplete="username" placeholder="you@example.com" value={email} onChange={setEmail} height="h-10" required /></label>}
          {step === "enter" && <label className="flex flex-col gap-1.5"><span className="font-medium">Password</span><Field focus={known} label="Password" type="password" name="password" autoComplete="current-password" maxLength={200} value={password} onChange={setPassword} height="h-10" required /></label>}
          {step === "asked" && !told && <>
            <label className="flex flex-col gap-1.5"><span className="font-medium">Your website <span className="font-normal text-fg-2">(optional)</span></span><Field label="Your website" autoComplete="url" placeholder="example.com" maxLength={200} value={site} onChange={setSite} height="h-10" /></label>
            <label className="flex flex-col gap-1.5"><span className="font-medium">What would you like to test? <span className="font-normal text-fg-2">(optional)</span></span><Field label="What would you like to test?" placeholder="Our checkout, before the spring sale" maxLength={500} value={wants} onChange={setWants} height="h-10" /></label>
          </>}
          {step === "choose" && <>
            <div className="flex flex-col gap-1.5"><span className="font-medium">Code from your email</span><CodeField label="Code from your email" value={code} onChange={setCode} onDone={() => {}} /></div>
            <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
            <label className="flex flex-col gap-1.5"><span className="font-medium">New password</span><Field label="New password" type="password" name="new-password" autoComplete="new-password" maxLength={200} value={password} onChange={setPassword} height="h-10" required /><span className="text-meta text-fg-2">At least 10 characters. A few unrelated words work well.</span></label>
          </>}
          {step === "setup" && <>
            {secret ? <Authenticator {...secret} /> : !error && <Waiting text="Making your key" />}
            {needsName && <label className="flex flex-col gap-1.5"><span className="font-medium">Your name</span><Field focus label="Your name" autoComplete="name" value={name} onChange={setName} height="h-10" /></label>}
            <div className="flex flex-col gap-1.5"><span className="font-medium">Code from the app</span><CodeField focus={!needsName} label="Code from the app" value={code} onChange={setCode} onDone={(c) => { if (!needsName || name.trim()) void confirm(c); }} /></div>
          </>}
          {step === "second" && (usesRecovery ? <Field focus label="Recovery code" value={code} onChange={setCode} height="h-11" className="!text-center font-mono" /> : <CodeField label="Code from your authenticator app" value={code} onChange={setCode} onDone={second} />)}
          {step === "recovery" && <><Codes codes={recovery} /><Check label="I’ve saved these codes" on={kept} onChange={setKept} /></>}
          {step === "enter" && problem && !error && <Notice text={problem} />}
          {human.box}
          {error && <Notice text={error}>{step === "setup" && !secret && <Button size="small" type="button" onClick={() => void begin()}>Try again</Button>}</Notice>}
          {sent && step === "choose" && !error && <Notice tone="sage" text="Sent again. Only the newest code works." />}
          {step === "asked" && told ? <ButtonLink kind="primary" size="large" href="/sample" prefetch={false}>Read an example report</ButtonLink> : <Button type="submit" kind="primary" size="large" disabled={busy || !ready}>{{ enter: busy ? "Checking…" : "Continue", invite: busy ? "Sending…" : "Request an invitation", asked: busy ? "Sending…" : "Send", ask: busy ? "Sending…" : "Email me a code", choose: busy ? "Saving…" : "Set password and continue", setup: busy ? "Checking…" : "Turn on and continue", second: busy ? "Checking…" : "Sign in", recovery: "Open climbOS" }[step]}</Button>}
          {step === "asked" && !told && <a href="/sample" className={cx(textLink, "self-center")}>Skip, and read an example report</a>}
          {(step === "enter" || (step === "ask" && fresh)) && google && <>
            <div className="flex items-center gap-3 text-meta text-fg-2"><span className="h-px flex-1 bg-line-2" />or<span className="h-px flex-1 bg-line-2" /></div>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href={`/auth/google?${new URLSearchParams({ next })}`} className="inline-flex h-10 select-none items-center justify-center gap-2.5 rounded-control border border-line-2 bg-surface px-4 text-ui font-medium text-fg shadow-xs hover:border-line-3 hover:bg-surface-2 active:scale-[0.97]"><GoogleMark />Continue with Google</a>
          </>}
          {step === "enter" && <button type="button" className={cx(textLink, "self-center")} onClick={() => { setFresh(false); go("ask"); }}>{signUp ? "Forgot your password?" : "Invited, or forgot your password? Set it here"}</button>}
          {step === "enter" && signUp && <button type="button" className={cx(textLink, "self-center")} onClick={() => { setFresh(true); go("ask"); }}>New here? Create an account</button>}
          {step === "enter" && !signUp && !mac && !next.startsWith("/connect") && <button type="button" className={cx(textLink, "-mt-2 self-center in-data-mac:hidden")} onClick={() => go("invite")}>No invitation yet? Request one</button>}
          {step === "invite" && <button type="button" className={cx(textLink, "self-center")} onClick={() => go("ask")}>I was invited. Set my password</button>}
          {step === "ask" && <button type="button" className={cx(textLink, "self-center")} onClick={() => go("enter")}>{fresh ? "I have an account" : "I have a password"}</button>}
          {step === "ask" && <p className="text-center text-meta text-fg-2">By continuing you agree to the <a href="/terms" className="underline underline-offset-2">terms</a> and <a href="/privacy" className="underline underline-offset-2">privacy policy</a>.</p>}
          {step === "choose" && <div className="flex justify-between"><button type="button" className={textLink} onClick={() => go("ask")}>Use another address</button><button type="button" className={textLink} disabled={busy || !human.ready} onClick={() => void sendCode(true)}>Send a new code</button></div>}
          {(step === "second" || step === "setup") && <div className={cx("flex", step === "second" ? "justify-between" : "justify-center")}>
            {step === "second" && <button type="button" className={textLink} onClick={() => { setUsesRecovery(!usesRecovery); setCode(""); setError(null); }}>{usesRecovery ? "Use your authenticator app" : "Use a recovery code"}</button>}
            <button type="button" className={textLink} onClick={() => void act(async () => { await call("auth.signOut", {}); await forgetWorks(); setEmail(""); setSecret(null); go("enter"); })}>Use another address</button>
          </div>}
        </form>
      </main>
    </div>
  );
}
