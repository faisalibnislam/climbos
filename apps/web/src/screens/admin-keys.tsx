"use client";
// Admin > Keys and limits: climbOS's keys at Anthropic and Google, and what each may spend in a month.
import { useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { day, DOLLAR, money } from "@/lib/format";
import { Button, Card, Confirm, cx, Field, Meter, Notice, NumberField, Pad, Row, Select, Switch, Waiting } from "@/ui/kit";
import { useApp } from "./app";

export const OWNER_ONLY = "Only the platform owner changes this.";
/** climbOS's own Anthropic key and what it may spend. */
export function Account() {
  const owner = useApp().me.platformOwner, { data: a, error: lost } = useData("models.account", {}, 15_000), [key, setKey] = useState(""), [edits, setEdits] = useState(false), [removes, setRemoves] = useState(false), { busy, error, act } = useAct();
  if (!a) return lost ? <Notice text={lost.message} /> : <Waiting text="Opening the account" />;
  const again = () => refresh("models.account");
  const form = <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call("models.saveKey", { key }); setKey(""); setEdits(false); again(); }); }}><Field focus={edits} label="Anthropic API key" type="password" autoComplete="off" placeholder="sk-ant-…" value={key} onChange={setKey} />{edits && <Button onClick={() => { setEdits(false); setKey(""); }}>Cancel</Button>}<Button kind="primary" type="submit" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Check and save"}</Button></form>;
  return (
    <Card title="Claude" note={owner ? "One Anthropic key plays every test, unless a team uses its own. It’s kept encrypted and never shown again. The month is counted in UTC, and tests pause at the limit." : `${OWNER_ONLY} The month is counted in UTC, and tests pause at the limit.`}>
      {!a.key && <Pad className="flex flex-col gap-3"><Notice tone="amber" text="Tests can’t run until climbOS’s Anthropic key is added." />{owner && form}</Pad>}
      {a.key && (edits ? <Pad>{form}</Pad> : <Row title={`Key ending in ${a.key.tail}`} note={`Added ${day(a.key.addedAt)}`}>{owner && <><Button disabled={busy} onClick={() => setEdits(true)}>Replace…</Button><Button disabled={busy} onClick={() => setRemoves(true)}>Remove…</Button></>}</Row>)}
      <Month of={a} owner={owner} busy={busy} onSave={(dollars) => act(async () => { await call("models.setMonthLimit", { dollars }); again(); })} />
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={removes} title="Remove climbOS’s key?" text="Every test that uses it stops, and new ones can’t run until you add another." actions={[{ title: "Remove", danger: true, onClick: () => void act(async () => { await call("models.removeKey", {}); again(); }) }]} onClose={() => setRemoves(false)} />
    </Card>
  );
}
/** What a key has spent this month, and where it stops. */
function Month({ of: a, owner = true, busy, onSave }: { of: { spent: number; held: number; monthLimit: number }; owner?: boolean; busy: boolean; onSave: (dollars: number) => Promise<boolean> }) {
  const [most, setMost] = useState<number | null>(null), limit = most ?? a.monthLimit / DOLLAR, share = Math.min(100, (a.spent / a.monthLimit) * 100);
  return (
    <>
      <Row title="Spent this month" note={a.held > 0 ? `${money(a.held)} more is set aside for requests in progress` : undefined}><Meter value={share} label="Share of the monthly limit" className="w-40" /><span className={cx("tabular-nums", share >= 100 && "text-amber")}>{money(a.spent)} of {money(a.monthLimit)}</span></Row>
      <Row title="Stop at">{!owner ? <span className="tabular-nums text-fg-2">{money(a.monthLimit)}</span> : <><NumberField label="Monthly limit" prefix="$" min={1} max={100_000} value={limit} onChange={setMost} /><Button disabled={busy || most === null || Math.round(limit * DOLLAR) === a.monthLimit} onClick={() => void onSave(limit).then((saved) => { if (saved) setMost(null); })}>Save</Button></>}</Row>
    </>
  );
}
/** Google's key, which hears and watches what customers test, since Claude can't. Customers only ever read "listening". */
export function Listening() {
  const { data: a, error: lost } = useData("models.listenAccount", {}, 15_000), [key, setKey] = useState(""), [edits, setEdits] = useState(false), [removes, setRemoves] = useState(false), { busy, error, act } = useAct();
  if (!a) return lost ? <Notice text={lost.message} /> : <Waiting text="Opening the settings for listening" />;
  const again = () => refresh("models.listenAccount"), set = (to: { model?: string; links?: boolean; dollars?: number }) => act(async () => { await call("models.setListen", to); again(); }), of = (id: string) => a.models.find((m) => m.id === id)!;
  const form = <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call("models.saveListenKey", { key }); setKey(""); setEdits(false); again(); }); }}><Field focus={edits} label="Google AI key" type="password" autoComplete="off" placeholder="Google AI key" value={key} onChange={setKey} />{edits && <Button onClick={() => { setEdits(false); setKey(""); }}>Cancel</Button>}<Button kind="primary" type="submit" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Check and save"}</Button></form>;
  return (
    <Card title="Listening" note="Claude can’t hear or watch, so a Google model describes videos and recordings for the visitors. It always takes credits. Use a key on a paid plan: it’s kept encrypted and never shown again. At the limit new listening stops, and other tests go on.">
      {!a.key && <Pad className="flex flex-col gap-3"><Notice tone="amber" text="Videos and recordings can’t be tested until Google’s key is added." />{form}</Pad>}
      {a.key && (edits ? <Pad>{form}</Pad> : <Row title={`Key ending in ${a.key.tail}`} note={`Added ${day(a.key.addedAt)}`}><Button disabled={busy} onClick={() => setEdits(true)}>Replace…</Button><Button disabled={busy} onClick={() => setRemoves(true)}>Remove…</Button></Row>)}
      <Month of={a} busy={busy} onSave={(dollars) => set({ dollars })} />
      <Row title="Model" note={`${money(of(a.model).input * DOLLAR)} for a million tokens read and ${money(of(a.model).output * DOLLAR)} for a million written, today`}><Select label="Model that listens" className="w-56" disabled={busy} value={a.model} options={a.models.map((m) => m.id)} title={(id) => of(id).title} onChange={(model) => void set({ model })} /></Row>
      <Row title="YouTube links" note="Google calls links a trial that may change. Off, people can only add files."><Switch label="YouTube links" on={a.links} disabled={busy} onChange={(links) => void set({ links })} /></Row>
      {error && <Pad><Notice text={error} /></Pad>}
      <Confirm open={removes} title="Remove Google’s key?" text="Videos and recordings can’t be tested until you add another. Tests that were listened to already go on." actions={[{ title: "Remove", danger: true, onClick: () => void act(async () => { await call("models.removeListenKey", {}); again(); }) }]} onClose={() => setRemoves(false)} />
    </Card>
  );
}
