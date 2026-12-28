"use client";
// Admin > Tests: what every team's tests are doing, and who may watch one live.
import { useState } from "react";
import type { SubjectType } from "@climbos/engine";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { money, when } from "@/lib/format";
import { typeLook } from "@/lib/type-looks";
import { Button, Card, cx, Icon, Notice, Pad, Row, Segmented, Select, Tag, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { STATUS } from "./admin-teams";

type Test = Answer<"admin.tests">["rows"][number];
const WHICH = [{ id: "all", title: "All" }, { id: "going", title: "Going on" }, { id: "broken", title: "Broken" }] as const;
const NONE = { all: "No tests yet", going: "Nothing is running or waiting", broken: "No test broke" } as const;
const TONE: Record<string, "green" | "red" | "amber" | "gray"> = { finished: "green", failed: "red", interrupted: "amber", running: "green", paused: "amber" };
function Page({ which, before, last, onMore, onTeam }: { which: (typeof WHICH)[number]["id"]; before: number | null; last: boolean; onMore: (before: number) => void; onTeam: (id: string) => void }) {
  const { data, error } = useData("admin.tests", { which, before }, before === null ? 15_000 : undefined);
  if (!data) return <Pad>{error ? <Notice text={error.message} /> : <Waiting text="Reading the tests" />}</Pad>;
  return <>{data.rows.map((t) => <One key={t.id} t={t} onTeam={onTeam} />)}{before === null && !data.rows.length && <Row title={<span className="text-fg-2">{NONE[which]}</span>} />}{last && data.next !== null && <Pad><Button size="small" onClick={() => onMore(data.next!)}>Show more</Button></Pad>}</>;
}
function One({ t, onTeam }: { t: Test; onTeam: (id: string) => void }) {
  const look = t.subject ? typeLook(t.subject as SubjectType) : null, going = ["running", "queued", "paused"].includes(t.status);
  return (
    <Row title={<span className="flex min-w-0 items-center gap-2"><Icon name={look?.icon ?? "globe"} size={14} className="shrink-0 text-fg-2" /><span className="truncate font-medium">{t.title ?? t.host}</span></span>}
      note={<><button type="button" onClick={() => onTeam(t.team)} className="underline-offset-2 hover:underline">{t.teamName}</button>. {t.title ? `${t.host}. ` : ""}{when(t.at)}{t.place === "mac" ? ". On a Mac" : ""}{t.chat ? `, by ${t.chat}` : ""}{t.attempts > 1 ? `. Picked up ${t.attempts} times` : ""}{going && t.stage ? `. ${t.stage}` : ""}</>}>
      <span className="tabular-nums text-fg-2">{t.done} of {t.visitors}</span>{t.cost !== null && <span className="w-16 text-right tabular-nums">{money(t.cost)}</span>}<span className="flex w-28 justify-end"><Tag text={STATUS[t.status] ?? t.status} tone={TONE[t.status] ?? "gray"} /></span>
    </Row>
  );
}
export function AdminTests({ onTeam }: { onTeam: (id: string) => void }) {
  const [which, setWhich] = useState<(typeof WHICH)[number]["id"]>("all"), [pages, setPages] = useState<(number | null)[]>([null]);
  return (
    <>
      <LiveView />
      <div className="w-full max-w-80"><Segmented label="Which tests" value={which} options={[...WHICH]} onChange={(w) => { setWhich(w); setPages([null]); }} /></div>
      <Card>{pages.map((p, n) => <Page key={`${which}${p}`} which={which} before={p} last={n === pages.length - 1} onMore={(next) => setPages((all) => [...all, next])} onTeam={onTeam} />)}</Card>
    </>
  );
}

const LIVE_TO = ["everyone", "staff", "nobody"] as const;
/** Whether a running test shows each visitor step by step, and to whom. */
function LiveView() {
  const owner = useApp().me.platformOwner, { data, error: lost } = useData("models.account", {}), { error, act } = useAct();
  if (!data) return lost ? <Notice text={lost.message} /> : <Waiting text="Reading the live view setting" />;
  return (
    <Card title="Live test view" note="Shows each visitor's screen, clicks and thoughts while a test runs. Anyone it's off for sees a simple card per visitor.">
      <Row title="Who sees it">
        <Select label="Who sees the live test view" className="w-56" disabled={!owner} value={data.liveView} options={LIVE_TO} title={(w) => ({ everyone: "Everyone", staff: "Only climbOS staff", nobody: "Nobody" })[w]} onChange={(to) => void act(async () => { await call("models.setLiveView", { to }); refresh("models.account"); })} />
      </Row>
      {error && <Pad><Notice text={error} /></Pad>}
    </Card>
  );
}
