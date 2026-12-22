"use client";
// Competitor watches: the section on Schedules, the sheet that sets one up, and one watch's page.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { estimate, isPrivate, letter, webAddress } from "@climbos/engine";
import { LEAST_WATCHERS, MOST_WATCHERS } from "@climbos/cloud/audiences";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { firstTime, hourName } from "@/lib/first-time";
import { about, day, money, plural, when } from "@/lib/format";
import { rowLook } from "@/lib/test-types";
import { Button, ButtonLink, Card, Confirm, Empty, Field, Grade, Icon, Notice, NumberField, Pad, PageHeader, Row, Scroll, Select, Sheet, Switch, Tag, Waiting } from "@/ui/kit";
import { EVERYDAY, spends, useApp } from "./app";
import { useSets } from "./sets";

type Watch = Answer<"watches.list">[number];
type Test = Answer<"watches.tests">[number];
export const HOW = "climbOS tests their public site once a month, as a visitor would, and leaves if the site refuses.";
const REFUSED = "This site refuses automated visits, so climbOS stopped watching it.", NEVER = "Simulated visitors are good at finding problems. They don’t predict sales.";
const stands = (w: Watch) => (w.on && !w.refused ? `Next test ${day(w.nextAt)}` : "Off");

/** The watches, one row each. */
export function Competitors({ watches, onAdd }: { watches: Watch[]; onAdd: () => void }) {
  const { role } = useApp();
  return (
    <Card title="Competitors" note={HOW} action={spends(role) && <Button size="small" icon="plus" onClick={onAdd}>Watch a competitor</Button>}>
      {watches.map((w) => { const score = w.grades.at(-1)?.score ?? null, on = w.on && !w.refused; return (
        <Row key={w.id} title={<span className="flex min-w-0 items-center gap-2"><Link href={`/app/schedules/${w.id}`} className="truncate font-medium hover:underline">{w.name}</Link>{!on && <Tag text="Off" />}</span>}
          note={<><span className="block truncate tabular-nums">{[w.host, ...(on ? [stands(w)] : []), `up to ${money(w.limit)} a month`].join(" · ")}</span><span className="block truncate tabular-nums">{w.refused ? REFUSED : (w.problem ?? w.note ?? "No report yet")}</span></>}>
          {score !== null && <Grade letter={letter(score)} size={26} />}
        </Row>
      ); })}
    </Card>
  );
}

type Typed = { name: string; address: string; set: string; visitors: number; /** As typed. Empty until the person sets one. */ limit: string; day: number; hour: number };
const blank = (): Typed => ({ name: "", address: "", set: EVERYDAY, visitors: 5, limit: "", day: new Date().getDate(), hour: 9 });
/** The typed limit in dollars, or null for anything that isn't an amount climbOS takes. */
export function limitOf(typed: string): number | null {
  const t = typed.trim().replace(/^\$\s*/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= 500 ? n : null;
}
/** What is still missing, or null when the watch can start. */
export function watchWhy(d: Pick<Typed, "name" | "address" | "limit">): string | null {
  const url = webAddress(d.address);
  return !d.name.trim() ? "Give the competitor a name." : !url ? "Type the website’s address." : isPrivate(url) ? "That address isn’t open to the internet." : !d.limit.trim() ? "Set a spending limit for each month’s test." : limitOf(d.limit) === null ? "The limit must be from $1 to $500." : null;
}

export function WatchSheet({ onClose, start }: { onClose: () => void; start?: Partial<Typed> }) {
  const { team, me } = useApp(), router = useRouter(), { sets } = useSets(), { data: t } = useData("teams.get", { team }), { busy, error, act } = useAct(), [d, setD] = useState<Typed>(() => ({ ...blank(), ...start }));
  const set = (part: Partial<Typed>) => setD((old) => ({ ...old, ...part })), why = watchWhy(d), group = sets.find((s) => s.id === d.set) ?? sets[0], first = firstTime("month", d.day, d.hour);
  const cost = t ? estimate(t.use, d.visitors) * (t.pays !== "credit" || me.staff ? 1 : 1.5) : null;
  const save = () => void (!why && !busy && act(async () => {
    const id = await call("watches.create", { team, name: d.name.trim(), url: webAddress(d.address)!, set: group?.id, visitors: d.visitors, limit: limitOf(d.limit), firstAt: first });
    refresh("watches.list");
    onClose();
    router.push(`/app/schedules/${id}`);
  }));
  return (
    <Sheet open title="Watch a competitor" width="max-w-[560px]" onClose={onClose} onSubmit={save} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || why !== null}>{busy ? "Saving…" : "Start watching"}</Button></>}>
      <div className="flex flex-col gap-4">
        <p className="text-fg-2">{HOW}</p>
        <div className="flex flex-col gap-2"><Field label="Name" focus placeholder="Their name" maxLength={80} value={d.name} onChange={(name) => set({ name })} /><Field label="Website address" placeholder="Their website, such as rival.com" maxLength={2000} value={d.address} onChange={(address) => set({ address })} autoCapitalize="none" spellCheck={false} /></div>
        <Card>
          <Row title="Who visits">{group && <Select label="Who visits" value={group.id} options={sets.map((s) => s.id)} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} onChange={(id) => set({ set: id })} />}</Row>
          <Row title="Number of visitors" note={`${LEAST_WATCHERS} to ${MOST_WATCHERS}`}><NumberField label="Number of visitors" min={LEAST_WATCHERS} max={MOST_WATCHERS} value={d.visitors} onChange={(n) => set({ visitors: Math.round(n) })} /></Row>
          <Row title="Spending limit for each month’s test" note={<span className="tabular-nums">{cost === null ? "Working out the estimate" : `Estimate for each test: ${about(cost).toLowerCase()}`}</span>}><span aria-hidden className="text-fg-2">$</span><Field label="Spending limit for each month’s test" inputMode="decimal" aria-required placeholder="Amount" value={d.limit} onChange={(limit) => set({ limit })} className="!w-24 text-right tabular-nums" /></Row>
          <Row title="Every month on" note={`First test ${when(first)}`}><Select label="Day" value={d.day} options={Array.from({ length: 31 }, (_, n) => n + 1)} title={(n) => `Day ${n}`} onChange={(n) => set({ day: n })} /><Select label="Hour" value={d.hour} options={Array.from({ length: 24 }, (_, n) => n)} title={hourName} onChange={(hour) => set({ hour })} /></Row>
        </Card>
        <p className="text-meta text-fg-2">When a test reaches the limit, it pauses and the watch turns off until you turn it on again.</p>
        {busy ? <Waiting now text="Setting up the watch" /> : error ? <Notice text={error} /> : why && (d.name || d.address || d.limit) ? <p role="status" className="text-meta text-fg-2">{why}</p> : null}
      </div>
    </Sheet>
  );
}

const monthName = (at: number) => new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(new Date(at));
/** The tests by month, in the order they come: the newest first. */
export function byMonth(tests: Test[]) {
  const out: { month: string; tests: Test[] }[] = [];
  for (const t of tests) { const month = monthName(t.date), last = out.at(-1); if (last?.month === month) last.tests.push(t); else out.push({ month, tests: [t] }); }
  return out;
}
const STATUS: Record<Test["status"], string | null> = { queued: "Waiting to start", running: null, paused: "Paused", finished: null, failed: "Didn’t finish", interrupted: "Stopped" };
function One({ t }: { t: Test }) {
  const look = rowLook(t), going = t.status === "queued" || t.status === "running";
  return (
    <Row title={<span className="flex min-w-0 items-center gap-2"><Icon name={look.icon} size={14} label={look.type ?? "Website"} className="shrink-0 text-fg-3" /><Link href={`/app/tests/${t.uuid}`} className="truncate font-medium hover:underline">{look.title ?? (t.scheduled ? "This month’s test" : (look.type ?? t.host))}</Link></span>}
      note={<span className="tabular-nums">{[when(t.date), look.type, t.scheduled ? null : "Added by hand", t.status === "running" ? `${t.done} of ${t.visitors} done` : STATUS[t.status]].filter(Boolean).join(" · ")}</span>}>
      {t.score !== null ? <Grade letter={letter(t.score)} size={26} /> : going ? <span role="img" aria-label="Running" className="size-4 animate-spin rounded-full border-2 border-leaf border-t-transparent motion-reduce:animate-none" /> : null}
    </Row>
  );
}

export function WatchPage({ id }: { id: string }) {
  const { team, role } = useApp(), router = useRouter(), { data: all, error: lost } = useData("watches.list", { team }, 20_000), { data: tests, error } = useData("watches.tests", { team, id }, 20_000), { busy, error: failed, act } = useAct(), [deletes, setDeletes] = useState(false);
  const w = all?.find((x) => x.id === id), may = spends(role), wrong = lost ?? error;
  if (wrong || (all && !w)) return <Empty fill icon="circle-exclamation" title="This watch can’t be opened" text={wrong?.message ?? "It was deleted, or it belongs to another team."}><ButtonLink href="/app/schedules">Schedules</ButtonLink></Empty>;
  if (!w || !tests) return <div className="p-gutter"><Waiting text="Opening the watch" /></div>;
  const add = (type: string) => `/app?${new URLSearchParams({ type, site: `https://${w.host}`, watch: w.id })}`;
  const turn = (on: boolean) => void act(async () => { await call("schedules.change", { team, id, on }); refresh("watches.list"); });
  return (
    <>
      <PageHeader title={w.name} subtitle={<span className="tabular-nums">{`${w.host} · ${stands(w)}`}</span>}>
        {may && <><ButtonLink icon="envelope" href={add("newsletter")}>Add their newsletter</ButtonLink><ButtonLink icon="bullhorn" href={add("socialAd")}>Add their ad</ButtonLink></>}
      </PageHeader>
      <Scroll>
        <div className="flex flex-col gap-6">
          {failed ? <Notice text={failed} /> : w.refused ? <Notice tone="amber" text={REFUSED} /> : w.problem ? <Notice tone="amber" text={w.problem} /> : null}
          <Card title="Each month’s test" note={HOW}>
            <Row title={plural(w.visitors, "visitor")} note={`Set up by ${w.by || "someone who left"}`}><span className="tabular-nums text-fg-2">Pauses at {money(w.limit)}</span></Row>
            {!w.refused && <Row title="Watch this site" note={w.on ? `Next test ${when(w.nextAt)}` : "It starts no tests while it is off."}><Switch label={`Watch ${w.name}`} on={w.on} disabled={busy || !may} onChange={turn} /></Row>}
            {may && <Pad className="flex justify-end"><Button disabled={busy} onClick={() => setDeletes(true)}>Delete…</Button></Pad>}
          </Card>
          {byMonth(tests).map((m) => <Card key={m.month} title={m.month}>{m.tests.map((t) => t.note && <Pad key={`${t.uuid} note`}><p className="text-pretty tabular-nums">{t.note}</p></Pad>)}{m.tests.map((t) => <One key={t.uuid} t={t} />)}</Card>)}
          {tests.length ? <p className="text-meta text-fg-2">{NEVER}</p> : <Empty icon="eye" title="No tests yet" text={w.on ? `The first one starts ${when(w.nextAt)}.` : "It starts no tests while it is off."} />}
        </div>
      </Scroll>
      <Confirm open={deletes} title={`Stop watching ${w.name}?`} text="No more tests start from it. Its reports stay." actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("schedules.remove", { team, id }); refresh("watches.list"); router.push("/app/schedules"); }) }]} onClose={() => setDeletes(false)} />
    </>
  );
}
