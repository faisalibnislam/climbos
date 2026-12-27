"use client";
// Asks who is there before a sensitive change, then carries on with it. With two-factor on that takes a code from the app; otherwise the password, or a code by email.
import { useEffect, useRef, useState } from "react";
import { call, Problem, proof, useAct } from "@/lib/call";
import { Button, cx, Field, Notice, Sheet, textLink, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { CodeField } from "./sign-in";

type Way = "app" | "recovery" | "password" | "email";
export function Proof() {
  const { me } = useApp(), usual: Way = me.twoFactor ? "app" : me.hasPassword ? "password" : "email";
  const [open, setOpen] = useState(false), [way, setWay] = useState<Way>(usual), [typed, setTyped] = useState(""), [sent, setSent] = useState(false), answer = useRef<(ok: boolean) => void>(() => {});
  const { busy, error, setError, act } = useAct();
  const mail = () => act(async () => { setSent(false); setTyped(""); await call("auth.sendProof", {}); setSent(true); });
  const turn = (to: Way) => { setWay(to); setTyped(""); setError(null); if (to === "email") void mail(); };
  const start = useRef(turn); useEffect(() => { start.current = turn; });
  useEffect(() => { proof.ask = () => new Promise((done) => { answer.current = done; setOpen(true); start.current(usual); }); return () => { proof.ask = null; }; }, [usual]);
  const finish = (ok: boolean) => { setOpen(false); setTyped(""); answer.current(ok); };
  const check = (c: string) => act(async () => {
    const r = way === "password" ? await call("auth.proveByPassword", { password: c }) : way === "email" ? await call("auth.proveByCode", { code: c }) : await call("auth.checkSecond", { code: c });
    if (!r.ok) { setTyped(""); throw new Problem("wrong", r.message); }
    finish(true);
  });
  const words: Record<Way, string> = { app: "Type the code from your authenticator app.", recovery: "Type one of your recovery codes. Each works once.", password: "Type your password to go on.", email: sent ? `We sent a code to ${me.email}. Type it here.` : `We’re sending a code to ${me.email}.` };
  const ready = way === "password" ? typed.length > 0 : typed.length >= 6;
  return (
    <Sheet open={open} title="Confirm it’s you" width="max-w-[380px]" onClose={() => finish(false)} onSubmit={() => { if (ready && !busy) void check(typed); }} footer={<><Button onClick={() => finish(false)}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !ready}>{busy && (way !== "email" || sent) ? "Checking…" : "Confirm"}</Button></>}>
      <div className="flex flex-col gap-3">
        <p className="break-words text-fg-2">{words[way]}</p>
        {way === "recovery" ? <Field focus label="Recovery code" value={typed} onChange={setTyped} height="h-11" className="!text-center font-mono" />
          : way === "password" ? <><input type="email" name="email" autoComplete="username" value={me.email} readOnly hidden /><Field focus label="Your password" type="password" name="password" autoComplete="current-password" maxLength={200} value={typed} onChange={setTyped} height="h-10" /></>
          : way === "email" ? (sent ? <CodeField label="Code from your email" value={typed} onChange={setTyped} onDone={(c) => void check(c)} /> : !error && <Waiting text="Sending a code" />)
          : <CodeField label="Code from your authenticator app" value={typed} onChange={setTyped} onDone={(c) => void check(c)} />}
        {error && <Notice text={error} />}
        {(way === "app" || way === "recovery") && <button type="button" className={cx(textLink, "self-center")} onClick={() => turn(way === "app" ? "recovery" : "app")}>{way === "app" ? "Use a recovery code" : "Use your authenticator app"}</button>}
        {way === "password" && <button type="button" className={cx(textLink, "self-center")} onClick={() => turn("email")}>Email me a code instead</button>}
        {way === "email" && <button type="button" disabled={busy} className={cx(textLink, "self-center")} onClick={() => void mail()}>Send a new code</button>}
      </div>
    </Sheet>
  );
}
