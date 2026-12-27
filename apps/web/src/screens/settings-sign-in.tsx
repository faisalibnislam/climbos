"use client";
// Settings > Account > Sign-in: the password, and two-factor authentication for whoever wants it. It is off until someone turns it on here.
import { useState } from "react";
import { call, Problem, refresh, useAct } from "@/lib/call";
import { plural } from "@/lib/format";
import { Button, Card, Confirm, Field, Notice, Row, Sheet } from "@/ui/kit";
import { useApp } from "./app";
import { Authenticator, CodeField, Codes } from "./sign-in";

type Secret = { secret: string; uri: string };
export function SignInCard() {
  const { me } = useApp(), { busy, error, act } = useAct(), on = me.twoFactor;
  const [secret, setSecret] = useState<Secret | null>(null), [codes, setCodes] = useState<{ all: string[]; first: boolean } | null>(null), [changes, setChanges] = useState(false), [ends, setEnds] = useState(false);
  const begin = () => void act(async () => setSecret(await call("auth.beginTotp", {})));
  const how = me.hasPassword ? "your password" : "Google";
  return (
    <>
      <Card title="Sign-in" note={on ? `You sign in with ${how}, then a code from your authenticator app.` : `You sign in with ${how}.`}>
        <Row title="Password" note={me.hasPassword ? "A new one signs out your other devices." : "You can add one, to sign in without Google."}><Button onClick={() => setChanges(true)}>{me.hasPassword ? "Change…" : "Add…"}</Button></Row>
        <Row title="Two-factor authentication" note={on ? "On. Signing in also takes a code from your authenticator app." : "Off. Turn it on to also ask for a code from an app on your phone."}>{on ? <Button disabled={busy} onClick={() => setEnds(true)}>Turn off…</Button> : <Button disabled={busy} onClick={begin}>Turn on…</Button>}</Row>
        {on && <Row title="Authenticator app" note="A new one signs out your other devices."><Button disabled={busy} onClick={begin}>Change…</Button></Row>}
        {on && <Row title="Recovery codes" note={<span className={me.recoveryLeft < 4 ? "text-amber" : undefined}>{plural(me.recoveryLeft, "code")} left</span>}><Button disabled={busy} onClick={() => void act(async () => { setCodes({ all: await call("auth.renewRecovery", {}), first: false }); refresh("auth.me"); })}>Make new codes…</Button></Row>}
      </Card>
      {error && <Notice text={error} />}
      {changes && <NewPassword onClose={() => setChanges(false)} />}
      {secret && <NewAuthenticator secret={secret} first={!on} onClose={() => setSecret(null)} onDone={(all) => { setSecret(null); setCodes({ all, first: !on }); refresh("auth.me", "auth.sessions"); }} />}
      {codes && <Sheet open title={codes.first ? "Save your recovery codes" : "Your new recovery codes"} onClose={() => setCodes(null)} footer={<Button kind="primary" onClick={() => setCodes(null)}>I’ve saved them</Button>}><div className="flex flex-col gap-3"><p className="text-fg-2">{codes.first ? "Two-factor authentication is on. If you lose your phone, these codes are the way back in." : "The old codes no longer work."} Each of these works once, and we won’t show them again.</p><Codes codes={codes.all} /></div></Sheet>}
      <Confirm open={ends} title="Turn off two-factor authentication?" text={`You’ll sign in with only ${how}. Your recovery codes stop working.`} actions={[{ title: "Turn off", danger: true, onClick: () => void act(async () => { await call("auth.turnOffTotp", {}); refresh("auth.me"); }) }]} onClose={() => setEnds(false)} />
    </>
  );
}
function NewPassword({ onClose }: { onClose: () => void }) {
  const { me } = useApp(), [password, setPassword] = useState(""), { busy, error, act } = useAct();
  return (
    <Sheet open title={me.hasPassword ? "Change your password" : "Add a password"} width="max-w-[420px]" onClose={onClose} onSubmit={() => void act(async () => { await call("auth.changePassword", { password }); refresh("auth.sessions", "auth.me"); onClose(); })} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || password.length < 10}>{busy ? "Saving…" : me.hasPassword ? "Change" : "Add"}</Button></>}>
      <div className="flex flex-col gap-3"><input type="email" name="email" autoComplete="username" value={me.email} readOnly hidden /><Field focus label="New password" type="password" name="new-password" autoComplete="new-password" maxLength={200} height="h-10" value={password} onChange={setPassword} /><p className="text-meta text-fg-2">At least 10 characters. A few unrelated words work well.</p>{error && <Notice text={error} />}</div>
    </Sheet>
  );
}
function NewAuthenticator({ secret, first, onClose, onDone }: { secret: Secret; /** They had none until now. */ first: boolean; onClose: () => void; onDone: (codes: string[]) => void }) {
  const [code, setCode] = useState(""), { busy, error, act } = useAct();
  const confirm = (c: string) => act(async () => { const r = await call("auth.confirmTotp", { code: c }); if (!r.ok) { setCode(""); throw new Problem("wrong", r.message); } onDone(r.recovery); });
  return (
    <Sheet open title={first ? "Turn on two-factor authentication" : "Change your authenticator app"} width="max-w-[420px]" onClose={onClose} onSubmit={() => void confirm(code)} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || code.length < 6}>{busy ? "Checking…" : first ? "Turn on" : "Change"}</Button></>}>
      <div className="flex flex-col gap-4"><p className="text-fg-2">{first ? "Scan this with an app such as Apple Passwords, 1Password or Google Authenticator, then type the code it shows. Your other devices are signed out." : "Scan this with the new app, then type the code it shows. The old app works until then."}</p><Authenticator {...secret} /><CodeField label={first ? "Code from the app" : "Code from the new app"} value={code} onChange={setCode} onDone={(c) => void confirm(c)} />{error && <Notice text={error} />}</div>
    </Sheet>
  );
}
