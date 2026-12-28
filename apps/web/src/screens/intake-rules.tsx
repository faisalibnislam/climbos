"use client";
// How audits from one website are handled. Every change is saved by itself.
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { NEEDS } from "@/lib/ask-needs";
import { call, refresh, useAct, type Answer } from "@/lib/call";
import { CREDIT } from "@climbos/cloud/money";
import { typeLook } from "@/lib/test-types";
import { Check, Field, Notice, NumberField, Row, Select, Switch, inlineLink } from "@/ui/kit";
import type { SubjectType } from "@climbos/engine";
import { useApp } from "./app";
import { useSets } from "./sets";

type Intake = Answer<"intake.list">["intakes"][number];
type Rules = Intake["rules"];
const RUN: Record<Rules["run"], [string, string]> = { checksFirst: ["Checks at once, visitors after", "Technical checks come back in a minute or two, then three visitors try it. Usually under 200 credits."], quick: ["Quick check", "Three visitors and a short answer, all at once. Usually under 200 credits."], full: ["Full test", "A complete graded report. About 300 credits each."], checks: ["Technical checks only", "No visitors and no report page. Costs next to nothing."] };
const START: Record<Rules["start"], [string, string]> = { confirm: ["When they confirm their email", "They press a link first, so a made-up address costs nothing."], once: ["At once", "Anyone who fills in the form starts an audit."], approve: ["When you say yes", "Each one waits in the list until someone in the team starts it."] };
const REPORT: Record<Rules["report"], [string, string]> = { all: ["Summary, link and PDF", "The main problems, the whole report and a file to pass on."], link: ["Summary and link", "The main problems and the whole report."], part: ["Part of it", "The main problems and the overview. The rest when they get in touch."] };
const MAILS: Record<Rules["mails"], [string, string]> = { own: ["Your own system", "climbOS tells it by webhook when to write."], climbos: ["climbOS, in your name", "With your company name and color, and replies come to you."] };
const ASKED: Record<Rules["ask"]["name"], string> = { no: "Don’t ask", optional: "Optional", needed: "Needed" };
const TYPES = Object.keys(NEEDS) as SubjectType[];
const idsOf = <T extends string>(o: Record<T, unknown>) => Object.keys(o) as T[];

export function IntakeRules({ intake, hears }: { intake: Intake; hears: { confirm: boolean; ready: boolean } }) {
  const { team } = useApp(), { sets } = useSets(), { error, act } = useAct(), [name, setName] = useState(intake.name), [r, setR] = useState<Rules>(intake.rules), [mails, setMails] = useState(intake.rules.tell.join(", ")), [saved, setSaved] = useState<"" | "Saving…" | "Saved">("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined), next = useRef({ name, r });
  const send = () => { clearTimeout(timer.current); timer.current = undefined; void act(async () => { await call("intake.change", { team, id: intake.id, name: next.current.name, rules: next.current.r }); setSaved("Saved"); refresh("intake.list"); }); };
  const later = () => { setSaved("Saving…"); clearTimeout(timer.current); timer.current = setTimeout(send, 700); };
  // Closing the settings saves what is still waiting.
  useEffect(() => () => { if (timer.current) send(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (part: Partial<Rules>) => { const now = { ...next.current.r, ...part }; next.current.r = now; setR(now); later(); };
  const Pick = <K extends "run" | "start" | "report" | "mails">({ k, title, of }: { k: K; title: string; of: Record<Rules[K], [string, string]> }) => <Row title={title} note={of[r[k]][1]}><Select label={title} value={r[k]} options={idsOf(of)} title={(x) => of[x][0]} onChange={(v) => set({ [k]: v } as Partial<Rules>)} className="w-64" /></Row>;
  const all = r.types.length === 0, on = (t: string) => all || r.types.includes(t), tick = (t: string, yes: boolean) => { const now = TYPES.filter((x) => (x === t ? yes : on(x))); if (now.length) set({ types: now.length === TYPES.length ? [] : now }); };
  return (
    <div className="divide-y divide-line border-t border-line bg-surface-2">
      {error && <div className="p-4"><Notice text={error} /></div>}
      <Row title="Name"><Field label="Name" maxLength={60} className="sm:w-64" value={name} onChange={(v) => { setName(v); next.current.name = v; if (v.trim()) later(); }} /></Row>
      {Pick({ k: "run", title: "What runs", of: RUN })}
      {Pick({ k: "start", title: "When it starts", of: START })}
      {Pick({ k: "report", title: "What they get", of: REPORT })}
      {Pick({ k: "mails", title: "Who writes to them", of: intake.app && intake.hook ? { ...MAILS, own: ["Your own system", `climbOS tells ${intake.app.name} at ${new URL(intake.hook).host} when to write.`] } : MAILS })}
      {r.mails === "own" && !hears.ready && intake.app && <p className="px-4 py-2.5 text-meta text-fg-2">{intake.app.name} isn’t listening, so climbOS writes to people in your name.</p>}
      {r.mails === "own" && !hears.ready && !intake.app && <div className="px-4 py-3"><Notice tone="amber" text="No webhook listens for finished audits yet, so nobody would be told."><Link href="/app/settings/connections" className={inlineLink}>Add a webhook</Link></Notice></div>}
      {r.mails === "own" && r.start === "confirm" && hears.ready && !hears.confirm && <p className="px-4 py-2.5 text-meta text-fg-2">Your webhook doesn’t listen for request.confirm, so climbOS sends the email that confirms an address.</p>}
      {(["name", "company", "phone"] as const).map((k) => <Row key={k} title={{ name: "Ask for their name", company: "Ask for their company", phone: "Ask for their phone number" }[k]}><Select label={`Ask for ${k}`} value={r.ask[k]} options={idsOf(ASKED)} title={(x) => ASKED[x]} onChange={(v) => set({ ask: { ...next.current.r.ask, [k]: v } })} className="w-40" /></Row>)}
      <Row title="Most it may cost in a month" note="In credits. After that, new requests wait for you. You hear at 80% and when it is reached."><NumberField label="Most it may cost in a month" min={100} max={500_000} value={Math.round(r.monthLimit / CREDIT)} onChange={(n) => set({ monthLimit: Math.round(n) * CREDIT })} /></Row>
      <Row title="For one person" note="Audits in 30 days for one email address"><NumberField label="Audits for one person" min={1} max={100} value={r.perPerson} onChange={(n) => set({ perPerson: Math.round(n) })} /></Row>
      <Row title="For one website" note="Audits in 30 days of the same website"><NumberField label="Audits of one website" min={1} max={100} value={r.perSite} onChange={(n) => set({ perSite: Math.round(n) })} /></Row>
      <Row title="Who takes part" note={r.set ? undefined : "People who fit what is audited, such as journalists for a press release"}><Select label="Who takes part" value={r.set ?? ""} options={["", ...sets.map((s) => s.id)]} title={(id) => (id ? (sets.find((s) => s.id === id)?.name ?? "A deleted group") : "Whoever fits")} onChange={(v) => set({ set: v || undefined })} className="w-64" /></Row>
      {r.run === "full" && <Row title="How many visitors"><NumberField label="How many visitors" min={1} max={50} value={r.visitors ?? 10} onChange={(n) => set({ visitors: Math.round(n) })} /></Row>}
      <Row title="Tell these addresses" note={intake.unconfirmed.length ? `Waiting for a yes from ${intake.unconfirmed.join(", ")}.` : "Up to five, with a comma between them. One outside the team confirms first."}><Field label="Tell these addresses" className="sm:w-64" value={mails} onChange={setMails} onBlur={() => { const tell = mails.split(/[,\s]+/).filter(Boolean); if (tell.join() !== next.current.r.tell.join()) set({ tell }); }} /></Row>
      <Row title="Tell Slack and Teams" note="In every channel you connected"><Switch label="Tell Slack and Teams" on={r.channels} onChange={(channels) => set({ channels })} /></Row>
      <div className="px-4 py-3"><p>What can be audited</p><div className="mt-1.5 grid gap-x-4 sm:grid-cols-3">{TYPES.map((t) => <Check key={t} label={typeLook(t).title} on={on(t)} onChange={(v) => tick(t, v)} />)}</div></div>
      <p role="status" className="min-h-9 px-4 py-2 text-meta text-fg-2">{error ? "" : saved || "Changes are saved by themselves."}</p>
    </div>
  );
}
