"use client";
// The yes before an automation runs, asking for one, and what can be done with one from a list or the builder.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { triggerWords, type Graph } from "@climbos/cloud/graph";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { ApprovalSheet, type Ready } from "@/ui/approval";
import { Button, Confirm, Field, Notice, Sheet, TextArea } from "@/ui/kit";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { ago, doesWords, useAdmins, type Auto } from "./choices";

export const changed = () => refresh("automations.get", "automations.list", "automations.runs", "automations.counts");
type Estimate = Answer<"automations.estimate">;
export function guess(e: Estimate | undefined) {
  if (!e) return "Working out how many people that is…"; const n = e.n.toLocaleString();
  if (e.a === "month") return e.n ? `About ${e.more ? "or more than " : ""}${n} a month, going by the last 90 days` : "Nobody in the last 90 days, so we can’t say how many a month";
  if (e.a === "time") return `${e.more ? "Up to " : ""}${n} would enter each time, going by today`;
  return "How many that will be can’t be known yet";
}
export function TurnOn({ data: a, graph: g, names, open, onClose, onTest }: { data: Auto; graph: Graph; names: Record<string, string>; open: boolean; onClose: () => void; onTest: () => void }) {
  const { team } = useApp(), router = useRouter(), admins = useAdmins(), { data: e, error } = useData("automations.estimate", open ? { team, id: a.id } : null), does = doesWords(g), limits = g.steps.flatMap((s) => (s.kind === "test" ? [s.limit ?? 0] : [])), emails = g.steps.some((s) => s.kind === "email"), asked = a.state === "asked" ? a.ask : null;
  const checks: Ready[] = [
    a.tested?.fresh ? { state: "pass", text: `Tested ${ago(a.tested.at)} with ${a.tested.name}` } : { state: "warn", text: a.tested ? "Not tested since the last change" : "Not tested yet", fix: { title: "Test run", onClick: () => { onClose(); onTest(); } } },
    ...(a.blocked ? [{ state: "stop" as const, text: a.blocked, fix: { title: "Set up sending", onClick: () => router.push("/app/settings/sending") } }] : emails ? [{ state: "pass" as const, text: "Email can be sent" }] : []), ...a.problems.map((p) => ({ state: "stop" as const, text: p.text })), ...(a.problem ? [{ state: "warn" as const, text: `climbOS paused it: ${a.problem}` }] : []),
  ];
  const stops = ["reply", "unsubscribe", g.stops.won && "win a deal", g.stops.booked && "book a meeting", g.stops.paid && "pay"].filter(Boolean) as string[], line = (title: string, text: string) => <p><span className="text-fg-2">{title}: </span>{text}</p>;
  return (
    <ApprovalSheet open={open} onClose={onClose} title={asked ? `${asked.by?.name ?? "Someone"} asks to turn this on` : "Turn on this automation?"} checks={checks} when="From the moment you turn it on, until you pause it"
      what={<div className="flex flex-col gap-2"><div><b className="font-semibold">{a.name}</b>{does.length ? <ul className="text-fg-2">{does.map((d) => <li key={d}>{d}</li>)}</ul> : <p className="text-fg-2">Nothing leaves climbOS</p>}</div>
        {line("Starts when", `${triggerWords(g.trigger, names)}${g.segment ? `, only people in ${names[g.segment] ?? "a segment"}` : ""}`)}<p className="text-fg-2">{error ? "How many that will be couldn’t be worked out" : guess(e)}</p>
        {line("Each person enters", g.again === null ? "once" : g.again === 0 ? "every time it happens" : `again after ${g.again} days at the earliest`)}{emails && line("Limit", `at most ${g.cap.emails} ${g.cap.emails === 1 ? "email" : "emails"} to one person in ${g.cap.days} days. People who haven’t agreed to email skip the emails`)}{line("Pauses by itself", `after ${g.perDay.toLocaleString()} people in a day`)}{line("Stops when they", `${stops.slice(0, -1).join(", ")} or ${stops.at(-1)}`)}{asked?.note && line("Their note", asked.note)}</div>}
      cost={limits.length ? { amount: limits.reduce((x, n) => x + n, 0), note: limits.includes(0) ? "or more for each person: one test has no limit" : "at most for each person" } : { amount: null }}
      act={{ title: "Turn on", doing: "Turning on", run: async () => { await call("automations.approve", { team, id: a.id, rev: a.rev }); changed(); toast({ text: `${a.name} is on.` }); } }}
      ask={a.can.approve ? undefined : { admins: admins ?? [], run: async (of, note) => { await call("automations.ask", { team, id: a.id, rev: a.rev, of: of as never, note: note || undefined }); changed(); } }} />
  );
}
/** An admin says what has to change first. */
export function SendBack({ id, name, open, onClose }: { id: string; name: string; open: boolean; onClose: () => void }) {
  const { team } = useApp(), [why, setWhy] = useState(""), { busy, error, act } = useAct();
  return <Sheet open={open} title={`Send back ${name}`} width="max-w-[420px]" onClose={onClose} onSubmit={() => { if (why.trim()) void act(async () => { await call("automations.sendBack", { team, id, why: why.trim() }); changed(); setWhy(""); onClose(); toast({ text: "Sent back. They get your words by email." }); }); }} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !why.trim()}>{busy ? "Sending back…" : "Send it back"}</Button></>}><div className="flex flex-col gap-2">{error && <Notice text={error} />}<span className="font-medium">What should change first?</span><TextArea label="What should change first" value={why} onChange={setWhy} maxLength={1000} /></div></Sheet>;
}

type About = { id: string; name: string; inside: number };
const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? "person" : "people"}`;
/** Pause, resume, rename, duplicate and delete, with what they say first. `ask` opens one of them. */
export function useManage(onGone?: () => void) {
  const { team } = useApp(), router = useRouter(), [open, setOpen] = useState<{ what: "resume" | "delete" | "rename"; a: About } | null>(null), [text, setText] = useState(""), { busy, error, setError, act } = useAct(), a = open?.a;
  const pause = (x: About) => void act(async () => { const r = await call("automations.pause", { team, id: x.id }); changed(); toast({ text: r.inside ? `Paused. ${people(r.inside)} ${r.inside === 1 ? "is inside and waits where they are" : "are inside and wait where they are"}.` : `Paused ${x.name}.` }); });
  const copy = (x: About) => void act(async () => { const r = await call("automations.copy", { team, id: x.id }); changed(); router.push(`/app/automations/${r.id}`); });
  const ask = (what: "resume" | "delete" | "rename", x: About) => { setError(null); setText(x.name); setOpen({ what, a: x }); };
  const shown = <>
    <Confirm open={open?.what === "resume"} title={`Resume ${a?.name ?? ""}?`} text={`${a?.inside ? `${people(a.inside)} inside ${a.inside === 1 ? "goes" : "go"} on from where they are. Waits that ended meanwhile end now, so emails may go out at once.` : "Nobody is inside now."} New people can enter again.`} onClose={() => setOpen(null)} actions={[{ title: "Resume", onClick: () => void act(async () => { await call("automations.resume", { team, id: a!.id }); changed(); toast({ text: `${a!.name} is on again.` }); }) }]} />
    <Confirm open={open?.what === "delete"} title={`Delete ${a?.name ?? ""}?`} text={`${a?.inside ? `${people(a.inside)} ${a.inside === 1 ? "is" : "are"} inside it. They stop where they are. ` : ""}Its run history goes too. This can’t be undone.`} onClose={() => setOpen(null)} actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("automations.remove", { team, id: a!.id }); onGone?.(); refresh("automations.list"); toast({ text: `Deleted ${a!.name}.` }); }) }]} />
    <Sheet open={open?.what === "rename"} title="Rename" width="max-w-[380px]" onClose={() => setOpen(null)} onSubmit={() => { if (text.trim()) void act(async () => { const now = await call("automations.get", { team, id: a!.id }); await call("automations.save", { team, id: a!.id, rev: now.rev, name: text.trim() }); changed(); setOpen(null); }); }} footer={<><Button disabled={busy} onClick={() => setOpen(null)}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !text.trim()}>{busy ? "Renaming…" : "Rename"}</Button></>}>{open?.what === "rename" && <>{error && <Notice text={error} />}<Field focus label="Name" value={text} onChange={setText} maxLength={100} /></>}</Sheet>
  </>;
  return { pause, copy, ask, shown, busy, error: open?.what === "rename" ? null : error };
}
