"use client";
// A website's panel: the same people in every test of it, who remember the earlier ones. On the website's page, on New test and on a report.
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { everyVisit, faceUrl, hiddenAs, hostOf, kindOf, KINDS, noticedAgain, panelCss, panelFigures, remembering, webAddress, type Run, type SubjectType, type Visit } from "@climbos/engine";
import { LEAST_PANEL, MOST_PANEL } from "@climbos/cloud/panels";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { plural } from "@/lib/format";
import { Button, ButtonLink, Card, Confirm, Field, Notice, NumberField, Pad, Row, Segmented, Select, Sheet, Waiting } from "@/ui/kit";
import { blank, draft, EVERYDAY, spends, useApp, type Draft, type TeamId } from "./app";
import { Chart } from "./report";
import { useSets } from "./sets";
import { startIn } from "@/lib/home";

type Panel = NonNullable<Answer<"panels.ofHost">>;
/** A day the way people say it, with the year only when it isn't this one. */
const dayOf = (at: number) => { const d = new Date(at); return new Intl.DateTimeFormat("en-US", { day: "numeric", month: "long", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }).format(d); };
const usual = 20;

/** The panel of a website, on its page. */
export function ProjectPanel({ team, host }: { team: TeamId; host: string }) {
  const { role } = useApp(), can = spends(role), router = useRouter(), { data: panel, error } = useData("panels.ofHost", { team, host }), { data: remember } = useData("panels.remember", panel && can ? { team, panel: panel.id } : null);
  const [creating, setCreating] = useState(false), [retiring, setRetiring] = useState(false), { busy, error: failed, act } = useAct();
  const test = () => { draft.now = { ...blank(), ...startIn(host), panel: panel!.id }; router.push("/app/new"); };
  const retire = () => void act(async () => { await call("panels.retire", { team, panel: panel!.id }); refresh("panels.ofHost"); });
  return (
    <Card title="Panel" note={panel ? "The same people see every test of this website and remember the earlier ones." : undefined}>
      {error ? <Pad><Notice text={error.message} /></Pad> : panel === undefined ? <Pad><Waiting text="Looking for the panel" /></Pad>
        : panel ? <Row title={<span className="font-medium">{panel.name}</span>} note={<><span className="tabular-nums">{plural(panel.size, "person", "people")} · {panel.tests ? `${panel.more ? "more than " : ""}${plural(panel.tests, "test")} since ${dayOf(panel.at)}` : "no tests yet"}</span>{remember !== undefined && panel.tests > 0 && <span className="block tabular-nums">{remember} of {panel.size} remember an earlier visit. A test that climbOS ended by itself leaves no memories.</span>}</>}>
          {can && <><Button disabled={busy} onClick={() => setRetiring(true)}>Retire panel</Button><Button icon="play" disabled={busy} onClick={test}>Test with the panel</Button></>}
        </Row>
        : <Row title="A fixed group of people who see every test of this website and remember the earlier ones.">{can && <Button icon="plus" onClick={() => setCreating(true)}>Create a panel</Button>}</Row>}
      {failed && <Pad><Notice text={failed} /></Pad>}
      {creating && <CreatePanel team={team} host={host} onClose={() => setCreating(false)} />}
      <Confirm open={retiring} title="Retire this panel?" text="Its people and what they remember stay with the tests already run. New tests can’t use it." actions={[{ title: "Retire panel", danger: true, onClick: retire }]} onClose={() => setRetiring(false)} />
    </Card>
  );
}
/** `from` is what the form begins with. */
export function CreatePanel({ team, host, onClose, from }: { team: TeamId; host: string; onClose: () => void; from?: { name?: string; size?: number } }) {
  const { sets } = useSets(), [name, setName] = useState(from?.name ?? ""), [set, setSet] = useState(EVERYDAY), [size, setSize] = useState(from?.size ?? usual), { busy, error, act } = useAct();
  const group = sets.find((s) => s.id === set) ?? sets[0], few = group && group.people.length < size, ok = name.trim() !== "" && size >= LEAST_PANEL && size <= MOST_PANEL && group !== undefined && !few;
  const create = () => void act(async () => { await call("panels.create", { team, host, name: name.trim(), set: group!.id, size }); refresh("panels.ofHost"); onClose(); });
  return (
    <Sheet open title="Create a panel" onClose={onClose} onSubmit={() => { if (ok && !busy) create(); }} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !ok}>{busy ? "Creating…" : "Create panel"}</Button></>}>
      <div className="flex flex-col gap-4">
        <Field focus label="Name" placeholder="Name, such as Regular shoppers" maxLength={60} value={name} onChange={setName} />
        <Card note="They stay the same people for as long as the panel lasts.">
          <Row title="People from">{group && <Select label="People from" value={group.id} options={sets.map((s) => s.id)} title={(id) => sets.find((s) => s.id === id)?.name ?? ""} note={(id) => plural(sets.find((s) => s.id === id)?.people.length ?? 0, "person", "people")} onChange={setSet} />}</Row>
          <Row title="How many people" note={few ? `${group.name} has ${plural(group.people.length, "person", "people")}.` : `${LEAST_PANEL} to ${MOST_PANEL}`}><NumberField label="How many people" min={LEAST_PANEL} max={MOST_PANEL} value={size} onChange={setSize} /></Row>
        </Card>
        {busy && <Waiting text="Choosing the people" />}
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}

/** The panel of the website on New test. It is only looked up for a website the team has tested, or when the panel was chosen already. */
export function usePanel(d: Draft, projects: Answer<"projects.list"> | undefined): { panel: Panel | null; /** Chosen, but the website has none now. */ gone: boolean; /** Chosen, and not known yet. */ waits: boolean; lost?: string } {
  const { team } = useApp(), url = webAddress(d.address), host = url && hostOf(url), wanted = d.panel !== undefined;
  const { data, error } = useData("panels.ofHost", host && (wanted || projects?.some((p) => p.host === host)) ? { team, host } : null);
  return { panel: data ?? null, gone: wanted && data === null, waits: wanted && host !== null && data === undefined, lost: wanted ? error?.message : undefined };
}
/** Who tests it: a group or the website's panel, and what the panel changes. */
export function WhoTests({ panel, gone, lost, on, why, host, type, onChange }: { panel: Panel | null; gone: boolean; /** Why the chosen panel couldn't be looked up. */ lost?: string; on: boolean; why: string | null; host: string; type: SubjectType; onChange: (panel: boolean) => void }) {
  if (lost) return <Row title={<span className="text-amber">{lost}</span>}><Button onClick={() => onChange(false)}>Use a group instead</Button></Row>;
  if (!panel) return gone ? <Row title={<span className="text-amber">{host} has no panel, so a group tests it.</span>} /> : null;
  const again = noticedAgain(KINDS[type]);
  return (
    <>
      <Row title="Who tests it" note={why ?? undefined}><Segmented label="Who tests it" value={on ? "panel" : "group"} disabled={why !== null} options={[{ id: "group", title: "A group" }, { id: "panel", title: "The panel" }]} onChange={(id) => onChange(id === "panel")} /></Row>
      {on && <Pad className="flex flex-col gap-1"><p>The {panel.size} people of {panel.name}. {panel.tests ? `They remember the earlier tests of ${host}.` : `They will remember this one in later tests of ${host}.`}</p>{again && <p className="text-meta text-fg-2">{again}</p>}</Pad>}
    </>
  );
}

/** On a report a panel made: what changed for the people who were there last time. */
export function PanelChange({ run, uuid }: { run: Run; uuid: string }) {
  const { team } = useApp(), mine = run.setup.remembers !== undefined, trial = run.setup.condition !== undefined, { data: earlier, error } = useData("panels.previous", mine && !trial ? { team, uuid } : null), { data, error: lost } = useData("runs.get", earlier ? { team, uuid: earlier } : null);
  const before = useMemo(() => { if (!data) return null; const r = JSON.parse(data.body) as Run; return { ...r, visits: everyVisit(r.setup, data.visits.map((v) => JSON.parse(v.body) as Visit)) }; }, [data]);
  const figures = useMemo(() => (before ? panelFigures(before, run, (id) => faceUrl(id)) : ""), [before, run]);
  if (!mine) return null;
  const n = remembering(run.setup), problem = error ?? lost;
  return (
    <div className="mb-6 flex flex-col items-start gap-3 rounded-card border border-line-2 bg-surface p-4">
      {trial ? <p>A test with a trial condition isn’t compared with others.</p> : problem ? <Notice text={problem.message} /> : earlier === undefined || (earlier && !before) ? <Waiting className="w-full" text="Finding the panel’s earlier test" />
        : !earlier ? <p>There is no earlier test of this kind to compare with.</p>
        : figures ? <div className="w-full"><style>{panelCss}</style><Chart html={`<div class=rf>${figures}</div>`} /></div> : <p>{hiddenAs(kindOf(run.setup)) ? "Nobody noticed it both times" : "Nobody finished both tests"}, so there is nothing to compare.</p>}
      {n > 0 && <p className="text-meta tabular-nums text-fg-2">{n} of {plural(run.setup.personas.length, "person", "people")} remembered an earlier visit.</p>}
      {earlier && <ButtonLink size="small" href={`/app/tests/${earlier}`}>Open the earlier report</ButtonLink>}
    </div>
  );
}
