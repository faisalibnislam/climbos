"use client";
// What is done with a problem: where it stands across tests, retesting it, and marking it as fixed. The page that lists them all is problems-page.tsx.
export { severity } from "./problem-looks";
import { statusLine } from "./problem-looks";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useContext, useState } from "react";
import { chatApp, kindOf, likelyVisit, problemId, type Finding, type Run, type Subject } from "@climbos/engine";
import { siteCost, type Costs } from "@/lib/more-cost";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { useRunHost, useWords } from "@/lib/test-types";
import { about, day, plural } from "@/lib/format";
import { Button, Notice, Sheet } from "@/ui/kit";
import { useApp, spends, TestAgain } from "./app";
import { Owner } from "./finding-owner";
import { RunOn, useLocalMcp } from "./chat-app";
import { useMacInfo } from "@/lib/mac";
import { macSays, type MacInfo } from "@/lib/mac-says";

type Problem = Answer<"problems.list">[number];

/** Where a problem stands, in words that don't claim more than is known. */
export function standing(p: Problem) {
  if (p.state === "fixed") return p.how === "measured" ? `Fixed. climbOS measured it on ${day(p.changed!)}.` : `Marked as fixed on ${day(p.changed!)}.`;
  const seen = `${p.times > 1 ? `Seen in ${p.times} tests since ${day(p.first)}.` : `First seen ${day(p.first)}.`}${p.copy ? " Last seen in a saved copy of the website." : ""}`;
  return `${p.back ? "It was marked as fixed, and a later test saw it again. " : ""}${seen}${p.missed ? ` ${p.missed === 1 ? "The last test" : `The last ${p.missed} tests`} didn’t see it, which isn’t proof that it’s gone.` : ""}`;
}

/**
 * Asks before it spends: the same visitors look for one problem again. A report a chat app made is retested by that chat app
 * unless the person picks credit; without local MCP here it says plainly that the retest uses credit.
 * `made.with`: the chat app that made the report, null for climbOS's own Claude. Without `made` the report is looked up.
 */
/** What the Retest sheet asks for. A test of anything but a website goes back to a Mac only when that Mac app said it plays it. */
export const retestArgs = ({ info, chat, ...at }: { team: Parameters<typeof call<"tests.retest">>[1]["team"]; uuid: string; finding: string; chat: string | null; info: MacInfo }) =>
  ({ ...at, chat, credit: !chat, ...macSays(info) });
type Tested = { subject?: Pick<Subject, "type"> };
/** What a retest is expected to cost, by how long a visit of its kind is. 1 is 100 credits. */
export const retestCost = (t: { costs: Costs }, count: number, setup: Tested) => siteCost(t.costs, count, likelyVisit(setup));
/** `made`: what the caller already knows about the report, so it isn't fetched again. */
export function Retest({ uuid, finding, visitors, made: known, onClose }: { uuid: string; finding: string; visitors?: number; made?: { with: string | null; setup: Tested }; onClose: () => void }) {
  const { team, me } = useApp(), w = useWords(), router = useRouter(), { data: t } = useData("teams.get", { team }), { busy, error, act } = useAct(), count = Math.min(10, Math.max(3, visitors ?? 3));
  const { data: stored, error: lost } = useData("runs.get", known ? null : { team, uuid });
  const setup = known?.setup ?? (stored ? (JSON.parse(stored.body) as { setup: Tested & { visitorModel: string } }).setup : lost ? {} : undefined);
  const made = known ? known.with : stored ? chatApp((setup as { visitorModel: string }).visitorModel) : lost ? null : undefined;
  const mcp = useLocalMcp(), macInfo = useMacInfo(), [picked, setPicked] = useState<string | null | undefined>(undefined), chat = mcp?.canStart ? (picked !== undefined ? picked : made ?? null) : null;
  const cost = t && setup && retestCost(t, count, setup);
  const start = () => act(async () => { const r = await call("tests.retest", retestArgs({ team, uuid, finding, chat, info: macInfo })); refresh("runs.list"); router.push(`/app/tests/${r.uuid}`); });
  return (
    <Sheet open title="Retest this problem" onClose={onClose} onSubmit={() => void start()} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" icon="play" disabled={busy || !t || made === undefined}>{busy ? "Starting…" : chat ? `Hand to ${chat}` : made ? "Start retest on credit" : "Start retest"}</Button></>}>
      <div className="flex flex-col gap-3">
        <p>{visitors ? `${plural(count, w.one)} from that test start on the same page again: those who hit the problem${visitors < 3 ? ", and others to make three" : ""}.` : `The ${w.many} who hit the problem start on the same page again, at least three of them.`}</p>
        <p className="text-fg-2">The report says whether anyone saw it this time. When climbOS can measure the problem, it checks that too.</p>
        {mcp?.canStart && <div className="flex items-center justify-between gap-3"><span className="font-medium">Done by</span><RunOn value={chat} also={made} onChange={setPicked} /></div>}
        {made && !chat && <Notice tone="amber" text={`${made} made this report. This retest uses the team’s credit instead.`} />}
        <p className="text-fg-2">{chat ? `${chat} plays the ${w.many} and writes the report on your own plan, with no credits.` : cost ? `It takes ${about(cost)}${visitors ? "" : " or more"}.` : "Working out the cost…"}</p>
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}

/** Under a finding: what earlier tests said about it, and what can be done now. */
export function Follow({ run, id, finding: f }: { run: Run; id: string; finding: Finding }) {
  const { team, role } = useApp(), host = useRunHost(run), { data } = useData("problems.list", host ? { team, host } : null), { busy, error, act } = useAct(), [asks, setAsks] = useState(false), testAgain = useContext(TestAgain), own = problemId(run, f), p = data?.find((x) => x.key === own || x.joined?.some((j) => j.key === own));
  // Each searcher sees other headlines, so an ad's finding is checked with Fix and test again or a new test.
  if (run.setup.quick || run.setup.condition || kindOf(run.setup).rotates) return null;
  return (
    <div className="flex flex-col gap-2 pt-1">
      {p && <p className="text-meta text-fg-2">{p.state === "fixed" ? standing(p) : statusLine(p)}</p>}
      {p && <Owner p={p} />}
      {spends(role) && <div className="flex flex-wrap gap-2">
        {/* A retest visits the website as it is now. An email or a document would be played as it was, so its new version is a new test. */}
        {!run.setup.subject ? <Button size="small" icon="arrows-rotate" onClick={() => setAsks(true)}>Retest this</Button> : testAgain && <Button size="small" icon="arrows-rotate" onClick={testAgain}>Test the new version</Button>}
        {p && <Button size="small" icon={p.state === "fixed" ? undefined : "circle-check"} disabled={busy} onClick={() => void act(async () => { await call("problems.mark", { team, key: p.key, fixed: p.state !== "fixed" }); refresh("problems.list"); })}>{p.state === "fixed" ? "Not fixed" : "Mark as fixed"}</Button>}
      </div>}
      {error && <Notice text={error} />}
      {asks && <Retest uuid={id} finding={f.id} visitors={f.visitors.length} made={{ with: chatApp(run.setup.visitorModel), setup: run.setup }} onClose={() => setAsks(false)} />}
    </div>
  );
}

/** Reads who hit a finding out of a stored report. Null when the report doesn't say. */
export function hitBy(body: string, finding: string): { hit: number; of: number } | null {
  try {
    const run = JSON.parse(body) as { setup?: { personas?: unknown[] }; analysis?: { findings?: { id: string; visitors?: string[] }[] } }, hit = run.analysis?.findings?.find((f) => f.id === finding)?.visitors?.length, of = run.setup?.personas?.length;
    return hit && of && hit <= of ? { hit, of } : null;
  } catch { return null; }
}
