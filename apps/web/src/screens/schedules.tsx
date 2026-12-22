"use client";
// Tests that start by themselves.
import { useEffect, useState } from "react";
import { letter } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { DOLLAR, money, plural, when } from "@/lib/format";
import { Button, ButtonLink, Card, Confirm, Copy, Empty, Grade, Notice, NumberField, Pad, PageHeader, Row, Scroll, Select, Switch, Tag, Waiting } from "@/ui/kit";
import { Competitors, HOW, WatchSheet } from "./watch";
import { useApp, spends, VIEWER_NOTE } from "./app";

type Schedule = Answer<"schedules.list">[number];
export const REPEATS = { week: "Every week", month: "Every month", update: "After each website update" } as const;

/** The grades so far as a line, newest on the right. Each point opens its report. */
function Grades({ grades }: { grades: Schedule["grades"] }) {
  const all = grades.filter((g): g is typeof g & { score: number } => g.score !== null), last = all.at(-1);
  if (!last) return <p className="text-fg-2">No report yet</p>;
  const w = 220, h = 44, x = (n: number) => (all.length < 2 ? w / 2 : 8 + (n / (all.length - 1)) * (w - 16)), y = (s: number) => h - 6 - (s / 100) * (h - 12);
  return (
    <div className="flex items-center gap-4">
      <a href={`/app/tests/${last.uuid}`} aria-label={`Latest report: ${Math.round(last.score)} of 100`} className="flex items-center gap-2.5"><Grade letter={letter(last.score)} size={32} /><span className="tabular-nums">{Math.round(last.score)}<span className="text-fg-2"> of 100</span></span></a>
      {all.length > 1 && <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={`Grades, oldest first: ${all.map((g) => Math.round(g.score)).join(", ")}`} className="max-w-full"><polyline points={all.map((g, n) => `${x(n)},${y(g.score)}`).join(" ")} fill="none" strokeWidth={2} className="stroke-leaf" />{all.map((g, n) => <a key={g.uuid} href={`/app/tests/${g.uuid}`}><circle cx={x(n)} cy={y(g.score)} r={10} fill="transparent" /><circle cx={x(n)} cy={y(g.score)} r={4} strokeWidth={2} className="fill-leaf stroke-surface" /><title>{`${Math.round(g.score)} on ${when(g.date)}`}</title></a>)}</svg>}
    </div>
  );
}

function One({ s }: { s: Schedule }) {
  const { team, role } = useApp(), { busy: working, error, act } = useAct(), [deletes, setDeletes] = useState(false), [started, setStarted] = useState(false), busy = working || !spends(role);
  // Says it worked for a moment, then another test can be started.
  useEffect(() => { if (!started) return; const t = setTimeout(() => setStarted(false), 4000); return () => clearTimeout(t); }, [started]);
  const change = (part: { on?: boolean; drop?: number; now?: boolean }) => act(async () => { await call("schedules.change", { team, id: s.id, ...part }); refresh("schedules.list", "runs.list"); });
  return (
    <Card title={s.host} action={<span className="flex items-center gap-2.5 text-fg-2">{s.on ? "On" : "Off"}<Switch label={`Schedule for ${s.host}`} on={s.on} disabled={busy} onChange={(on) => void change({ on })} /></span>}>
      <Pad className="flex flex-wrap items-center justify-between gap-4">
        <div><p className="flex items-center gap-2">{REPEATS[s.every]}{s.kind === "quick" && <Tag text="Quick check" />}</p><p className="text-meta text-fg-2">{!s.on ? "It starts no tests while it is off." : s.every === "update" ? (s.lastAt ? `Last test ${when(s.lastAt)}` : "Looking at the website for the first time") : `Next test ${when(s.nextAt)}`}</p><p className="text-meta text-fg-2">{s.audiences ? `${s.audiences.length} audiences (${s.audiences.join(", ")}), up to ${money(s.limit * s.audiences.length)} in all each time.` : `${plural(s.visitors, "visitor")}, up to ${money(s.limit)} each time.`} Set up by {s.by || "someone who left"}.</p></div>
        <Grades grades={s.grades} />
      </Pad>
      {(error ?? s.problem) && <Pad><Notice text={(error ?? s.problem)!} tone={error ? undefined : "amber"}>{!error && role === "owner" && /credit/i.test(s.problem!) && <ButtonLink size="small" href="/app/settings/credits">Add credit</ButtonLink>}</Notice></Pad>}
      {s.every === "update" && <Row title="Tell climbOS about an update" note={`Add this address as a deploy hook or webhook with your website’s host, sent as POST. Without it, climbOS looks for changed words once a day. Tests start at most once in 20 hours.`}><Copy text={s.hook} label="Copy address" /></Row>}
      <Row title="Email me when the grade drops by" note="Grades move a few points between tests of the same website.">{spends(role) ? <NumberField label="Points the grade drops" min={1} max={50} value={s.drop} onChange={(drop) => void change({ drop })} /> : <span className="tabular-nums">{s.drop}</span>}<span className="text-fg-2">points</span></Row>
      <Pad className="flex justify-end gap-2"><Button disabled={busy} onClick={() => setDeletes(true)}>Delete…</Button><Button icon="play" disabled={busy || started} onClick={() => void change({ now: true }).then((ok) => { if (ok) setStarted(true); })}>{started ? "Started" : "Test now"}</Button></Pad>
      <Confirm open={deletes} title="Delete this schedule?" text="No more tests start from it. Its reports stay." actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("schedules.remove", { team, id: s.id }); refresh("schedules.list"); }) }]} onClose={() => setDeletes(false)} />
    </Card>
  );
}

export function Schedules() {
  const { team, role } = useApp(), list = useData("schedules.list", { team }, 20_000), watched = useData("watches.list", { team }, 20_000), [adding, setAdding] = useState(false);
  const { data } = list, watches = watched.data, error = list.error ?? watched.error, add = () => setAdding(true);
  const most = (data ?? []).filter((s) => s.on && s.every !== "update").reduce((n, s) => n + s.limit * (s.audiences?.length ?? 1) * (s.every === "week" ? 52 / 12 : 1), 0) + (watches ?? []).filter((w) => w.on).reduce((n, w) => n + w.limit, 0);
  return (
    <>
      <PageHeader title="Schedules" subtitle="Tests that start by themselves, and an email when a grade drops">{spends(role) ? <ButtonLink kind="primary" icon="plus" href="/app?repeat=week">New schedule</ButtonLink> : <span className="text-meta text-fg-2">{VIEWER_NOTE}</span>}</PageHeader>
      <Scroll center={!error && data?.length === 0 && watches?.length === 0}>
        {error ? <Notice text={error.message} /> : !data || !watches ? <Waiting text="Loading schedules" /> : !data.length && !watches.length ? <Empty icon="clock" title="No schedules yet" text="Test a website every week, every month or after each update, and hear about it when the grade drops.">{spends(role) && <><ButtonLink kind="primary" href="/app?repeat=week">New schedule</ButtonLink><Button onClick={add}>Watch a competitor</Button></>}</Empty>
          : <div className="flex flex-col gap-6">{most > 0 && <p className="text-fg-2">Weekly and monthly tests use at most {money(Math.ceil(most / DOLLAR) * DOLLAR)} of credit a month. Most use less than their limit.</p>}{data.map((s) => <One key={s.id} s={s} />)}{watches.length ? <Competitors watches={watches} onAdd={add} /> : spends(role) && <Card title="Competitors"><Row title="See what changes at a competitor each month" note={HOW}><Button onClick={add}>Watch a competitor</Button></Row></Card>}</div>}
      </Scroll>
      {adding && <WatchSheet onClose={() => setAdding(false)} />}
    </>
  );
}
