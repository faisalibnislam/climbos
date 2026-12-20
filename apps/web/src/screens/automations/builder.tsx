"use client";
// Builds one automation: its steps as a list and as a drawing, the settings of the chosen one, and a test run. Everything saves by itself.
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { orderOf, stepWords, triggerWords, type Graph, type Problem as Wrong, type Step } from "@climbos/cloud/graph";
import { call, Problem, refresh, useAct, useData } from "@/lib/call";
import { Button, Icon, IconButton, Menu, Notice, Sheet, Tag, Tip, useNarrow, Waiting } from "@/ui/kit";
import { Failed } from "@/ui/states";
import { toast, undoable } from "@/ui/toast";
import { Workspace } from "@/ui/workspace";
import { useApp } from "../app";
import { LOOK, newId, newStep, toSave, useChoices, type Auto } from "./choices";
import { begin, canMove, change, insert, move, nudge, push, redo, remove, START, stepOf, twin, undo, type Mark, type Past, type Slot } from "./edit";
import { EmailScreen } from "./email";
import { Fixes, Keys, StartSettings, StepSettings } from "./settings";
import { Rules, StepList } from "./steps";
import { TestRun } from "./test-run";
import { changed, SendBack, TurnOn, useManage } from "./turn-on";
import { RunsPage } from "./runs";

const Canvas = dynamic(() => import("./canvas"), { ssr: false, loading: () => <Waiting text="Drawing the steps" /> });

export function AutomationPage({ id }: { id: string }) {
  const { team } = useApp(), search = useSearchParams(), { data, error } = useData("automations.get", { team, id }, 15_000);
  if (data && search.get("tab") === "runs") return <RunsPage data={data} />;
  if (data) return <Builder key={id} data={data} mail={search.get("email")} />;
  return <div className="fixed inset-0 z-30 bg-shell">{error ? <div className="mx-auto flex max-w-[480px] flex-col items-start gap-3 p-gutter"><Failed text={error.message} onAgain={() => refresh("automations.get")} /><a href="/app/automations" className="rounded-tiny text-sage hover:underline">Back to all automations</a></div> : <Waiting text="Opening the automation" />}</div>;
}

/** Keeps the draft saved. One save at a time, always of the newest steps. */
function useDraft(data: Auto) {
  const { team } = useApp(), id = data.id, [past, setPast] = useState<Past>(() => begin(data.graph)), [name, setName] = useState(data.name), [problems, setProblems] = useState<Wrong[]>(data.problems), [state, setState] = useState<"Saved" | "Saving…" | "Not saved">("Saved"), [trouble, setTrouble] = useState<string | null>(null), [clash, setClash] = useState(false);
  const now = useRef(past), title = useRef(name), rev = useRef(data.rev), dirty = useRef<{ graph?: true; name?: true } | null>(null), going = useRef<Promise<boolean> | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined), stuck = useRef(false), again = useRef<() => void>(() => {});
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current); if (stuck.current) return Promise.resolve(false); if (going.current) return going.current;
    if (!dirty.current) return Promise.resolve(true);
    const work = async () => {
      while (dirty.current) {
        const part = dirty.current; dirty.current = null; setState("Saving…");
        try {
          const r = await call("automations.save", { team, id, rev: rev.current, ...(part.graph ? { graph: toSave(now.current.now) as never } : {}), ...(part.name ? { name: title.current } : {}) });
          rev.current = r.rev; setProblems(r.problems); setTrouble(null);
        } catch (e) {
          dirty.current = { ...part, ...(dirty.current as object | null) }; setState("Not saved"); const p = e instanceof Problem ? e : null;
          if (p?.code === "changed") { stuck.current = true; setClash(true); setTrouble(null); } else { setTrouble(p?.message || "Your last change isn’t saved yet."); if (p?.code === "offline" || p?.code === "server") timer.current = setTimeout(() => void again.current(), 5000); }
          return false;
        }
      }
      setState("Saved"); refresh("automations.get", "automations.list"); return true;
    };
    return (going.current = Promise.resolve().then(work).finally(() => { going.current = null; }));
  }, [team, id]);
  useEffect(() => { again.current = () => void flush(); }, [flush]);
  const soon = useCallback((part: { graph?: true; name?: true }) => { dirty.current = { ...dirty.current, ...part }; if (stuck.current) return; setState("Saving…"); clearTimeout(timer.current); timer.current = setTimeout(() => void flush(), 700); }, [flush]);
  const put = useCallback((h: Past) => { if (h === now.current) return; now.current = h; setPast(h); soon({ graph: true }); }, [soon]);
  const edit = useCallback((f: (g: Graph) => Graph, tag: string | null = null) => put(push(now.current, f(now.current.now), tag)), [put]);
  const rename = (t: string) => { setName(t); title.current = t; if (t.trim()) soon({ name: true }); };
  /** The steps change only with the revision, so rules that aren't finished and the way back stay as they are. */
  const take = useCallback((a: Auto, steps: boolean) => {
    rev.current = a.rev; setProblems(a.problems); if (steps) { const h = begin(a.graph); now.current = h; setPast(h); } if (a.name !== title.current) { setName(a.name); title.current = a.name; }
  }, []);
  // Someone else's changes come in while nothing of one's own waits to be saved.
  useEffect(() => { if (!dirty.current && !going.current && !stuck.current && data.rev >= rev.current) take(data, data.rev > rev.current); }, [data, take]);
  useEffect(() => { const hide = () => { if (document.hidden) void flush(); }, on = () => void flush(); document.addEventListener("visibilitychange", hide); addEventListener("online", on); return () => { document.removeEventListener("visibilitychange", hide); removeEventListener("online", on); void flush(); }; }, [flush]);
  const settle = async (mine: boolean) => {
    const a = await call("automations.get", { team, id }); stuck.current = false; setClash(false); rev.current = a.rev;
    if (mine) { dirty.current = { graph: true, ...dirty.current }; await flush(); } else { dirty.current = null; take(a, true); setState("Saved"); refresh("automations.get", "automations.list"); }
  };
  return { past, now, rev, name, problems, state, trouble, clash, edit, put, rename, flush, settle };
}

function Builder({ data, mail }: { data: Auto; mail: string | null }) {
  const { team } = useApp(), router = useRouter(), c = useChoices(team), d = useDraft(data), { edit, put, now, flush } = d, g = d.past.now, narrow = useNarrow(900), { data: t } = useData("teams.get", data.state === "asked" ? { team } : null), you = t?.people.find((p) => p.you)?.id as string | undefined;
  const [selected, setSelected] = useState<string | null>(() => (data.graph.first === null ? START : null)), [testing, setTesting] = useState(false), [marks, setMarks] = useState<Record<string, Mark>>({}), [asking, setAsking] = useState(false), [back, setBack] = useState(false), { busy, error, act } = useAct(), manage = useManage(() => router.push("/app/automations"));
  const locked = data.state === "on" || data.state === "asked", names = useMemo(() => ({ ...data.names, ...c.names }), [data.names, c.names]), order = orderOf(g), inside = data.inside ?? 0, about = { id: data.id, name: d.name, inside };
  const words = useCallback((id: string) => { const s = stepOf(g, id); return s ? stepWords(s, names) : id === START ? triggerWords(g.trigger, names) : "A step that’s gone"; }, [g, names]);
  const wrong = useMemo(() => new Set(d.problems.map((p) => p.step ?? START)), [d.problems]), here = useMemo(() => (data.state === "draft" ? {} : Object.fromEntries(Object.entries(data.counts).map(([k, v]) => [k, v.here]))), [data.counts, data.state]);
  const select = useCallback((id: string | null) => { setSelected(id); if (id) setTesting(false); }, []);

  const add = (at: Slot, kind: Step["kind"]) => { const s = newStep(kind); edit((x) => insert(x, at, s)); select(s.id); };
  const drop = (id: string) => {
    const s = stepOf(g, id); if (!s) return; const was = now.current.now, r = remove(was, id); edit(() => r.graph); if (selected === id || !stepOf(r.graph, selected)) setSelected(null);
    // Undo puts it back only while nothing changed since. After that, undo goes one step at a time.
    undoable({ text: r.gone > 1 ? `Deleted ${r.gone} steps.` : `Deleted “${LOOK[s.kind].title}”.`, undo: async () => { if (now.current.now === r.graph) put(undo(now.current)); else throw new Error("Something changed since. Use Undo at the top."); } });
  };
  const shift = (id: string, by: -1 | 1) => edit((x) => nudge(x, id, by) ?? x);
  const moved = (id: string, to: Slot) => { if (canMove(g, id, to)) { edit((x) => move(x, id, to)); select(id); } };
  useEffect(() => {
    if (mail) return;
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || document.querySelector("[role=dialog],[role=alertdialog]") || (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches("input,textarea")))) return; const k = e.key.toLowerCase();
      if (k !== "z" && !(k === "y" && e.ctrlKey)) return; e.preventDefault(); e.stopImmediatePropagation(); if (!locked) put(k === "y" || e.shiftKey ? redo(now.current) : undo(now.current));
    };
    addEventListener("keydown", key, true); return () => removeEventListener("keydown", key, true);
  }, [mail, locked, put, now]);
  // Escape lets go of the step first, and leaves the page after that.
  useEffect(() => { if (!selected && !testing) return; const key = (e: KeyboardEvent) => { if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("[role=dialog],[role=alertdialog],[role=listbox],[role=menu]") || (e.target instanceof HTMLElement && e.target.matches("input,textarea"))) return; e.preventDefault(); setSelected(null); setTesting(false); }; addEventListener("keydown", key, true); return () => removeEventListener("keydown", key, true); }, [selected, testing]);

  const ready = () => void act(async () => { if (!(await flush())) return; const fresh = await call("automations.get", { team, id: data.id }); if (fresh.problems.length) { const n = fresh.problems.length; select(fresh.problems[0]!.step ?? START); toast({ text: n === 1 ? "One thing needs fixing first." : `${n} things need fixing first.` }); } else setAsking(true); });
  const link = "shrink-0 rounded-tiny font-medium underline underline-offset-2", unsaved = [
    d.clash && <Notice key="clash" tone="amber" text="Someone else changed this automation while you did. Whose version stays?"><span className="flex shrink-0 gap-3"><button type="button" disabled={busy} className={link} onClick={() => void act(() => d.settle(false))}>Show theirs</button><button type="button" disabled={busy} className={link} onClick={() => void act(() => d.settle(true))}>Keep mine</button></span></Notice>,
    d.trouble && <Notice key="trouble" text={`Not saved yet. ${d.trouble}`}><button type="button" className={link} onClick={() => void flush()}>Try again</button></Notice>, (error ?? manage.error) && <Notice key="error" text={(error ?? manage.error)!} />,
  ].filter(Boolean);
  const step = stepOf(g, selected), mailStep = mail ? stepOf(g, mail) : undefined, home = `/app/automations/${data.id}`;
  if (mailStep?.kind === "email") return <EmailScreen step={mailStep} name={d.name} back={home} state={d.state} notice={unsaved.length ? <div className="flex flex-col gap-2">{unsaved}</div> : undefined} readOnly={locked ? (data.state === "on" ? "This automation is on. Pause it to change it." : "It waits for approval. Take it back to change it.") : undefined} onChange={(p) => edit((x) => { const s = stepOf(x, mailStep.id); return s?.kind === "email" ? change(x, { ...s, ...p }) : x; }, `${mailStep.id} doc`)} />;

  const fixes = d.problems.filter((p) => (p.step ?? START) === selected), settings = (step || selected === START) && (
    <div className="flex flex-col gap-4 p-4" key={selected}>
      <div className="flex items-center gap-2"><h2 className="min-w-0 flex-1 text-section-title">{step ? LOOK[step.kind].title : "When"}</h2>
        {step && !locked && <Menu trigger={<IconButton name="ellipsis" title="More for this step" kind="ghost" />} items={[{ title: "Move up", icon: "arrow-up", disabled: !nudge(g, step.id, -1), onClick: () => shift(step.id, -1) }, { title: "Move down", icon: "arrow-down", disabled: !nudge(g, step.id, 1), onClick: () => shift(step.id, 1) }, ...(step.kind === "stop" ? [] : [{ title: "Duplicate", icon: "clone" as const, onClick: () => { const as = newId(); edit((x) => twin(x, step.id, as)); select(as); } }]), null, { title: "Delete", icon: "trash", danger: true, onClick: () => drop(step.id) }]} />}
        {!narrow && <IconButton name="xmark" title="Close" kind="ghost" onClick={() => setSelected(null)} />}</div>
      <Fixes list={fixes} />
      <div inert={locked} className={locked ? "flex flex-col gap-4 opacity-60" : "flex flex-col gap-4"}>{step ? <StepSettings key={step.id} graph={g} step={step} data={data} choices={c} onChange={(s, tag) => edit((x) => change(x, s), tag ?? null)} /> : <StartSettings graph={g} data={data} choices={c} onChange={(trigger, tag) => edit((x) => ({ ...x, trigger }), tag ?? null)} />}</div>
      <Keys kind={step ? step.kind : g.trigger.kind} data={data} />
    </div>), test = testing && <TestRun id={data.id} graph={g} flush={flush} onMarks={setMarks} onFix={(id) => { setTesting(false); setSelected(id); }} />;

  const list = <><StepList graph={g} words={words} selected={selected} onSelect={select} wrong={wrong} marks={testing ? marks : {}} here={here} locked={locked} onAdd={add} onNudge={shift} onRemove={drop} /><Rules graph={g} choices={c} locked={locked} onChange={(part, tag) => edit((x) => ({ ...x, ...part }), tag ?? null)} /></>;
  const n = d.problems.length, mine = data.state === "asked" && Boolean(you) && (data.ask?.by as { id?: string } | null)?.id === you;
  const notices = [
    ...unsaved,
    data.state === "on" && <Notice key="on" tone="sage" text="This automation is on. Pause it to change it." />,
    data.state === "asked" && data.ask && <Notice key="asked" tone="amber" text={`${mine ? "You asked" : `${data.ask.by?.name ?? "Someone"} asked`} to turn this on${data.ask.note ? `: “${data.ask.note}”` : "."}`}>{data.can.approve ? <span className="flex shrink-0 gap-3"><button type="button" className={link} onClick={() => setAsking(true)}>Review</button><button type="button" className={link} onClick={() => setBack(true)}>Send it back</button></span> : <button type="button" disabled={busy} className={link} onClick={() => void act(async () => { await call("automations.withdraw", { team, id: data.id }); changed(); })}>Take it back</button>}</Notice>,
    data.back && !locked && <Notice key="back" tone="amber" text={`${data.back.by?.name ?? "An admin"} sent it back: “${data.back.why}”`} />, data.state === "paused" && data.problem && <Notice key="paused" tone="amber" text={`climbOS paused it: ${data.problem}`} />,
    data.state === "paused" && data.changed && data.version !== null && inside > 0 && <Notice key="changed" tone="amber" text="You changed it since it was last on. Turn it on again to use the new steps." />,
  ].filter(Boolean);
  const TAG = { draft: <Tag text="Draft" />, asked: <Tag tone="amber" text="Waiting for approval" />, on: <Tag tone="green" text="On" />, paused: <Tag text="Paused" /> }[data.state];
  return (
    <>
      <Workspace back="/app/automations" state={data.state === "on" || data.state === "asked" ? undefined : d.clash ? "Not saved" : d.state} title={<span className="flex items-center gap-2"><Title value={d.name} onChange={d.rename} />{!narrow && TAG}</span>}
        left={narrow ? undefined : list} right={narrow ? undefined : test || settings || undefined}
        actions={<>
          {!narrow && !locked && <><IconButton name="rotate-left" title="Undo" kind="ghost" disabled={!d.past.back.length} onClick={() => put(undo(now.current))} /><IconButton name="rotate-left" title="Redo" kind="ghost" className="-scale-x-100" disabled={!d.past.forth.length} onClick={() => put(redo(now.current))} /></>}
          {n > 0 && !locked && <Tip text="Show the next one"><button type="button" onClick={() => { const l = [START, ...order].filter((x) => wrong.has(x)), at = l.indexOf(selected ?? ""); select(l[(at + 1) % l.length] ?? START); }} className="flex h-8 items-center gap-1.5 rounded-control px-2 text-amber hover:bg-hover"><Icon name="triangle-exclamation" size={12} />{narrow ? n : n === 1 ? "1 thing to fix" : `${n} things to fix`}</button></Tip>}
          {!narrow && <Button onClick={() => void flush().then(() => router.push(`${home}?tab=runs`))}>Runs</Button>}
          <Button icon="flask" disabled={n > 0 && g.first === null} onClick={() => { setSelected(null); setMarks({}); setTesting(!testing); }}>{narrow ? "Test" : "Test run"}</Button>
          {data.state === "on" ? <Button icon="pause" disabled={manage.busy} onClick={() => manage.pause(about)}>{manage.busy ? "Pausing…" : "Pause"}</Button> : data.state === "asked" ? data.can.approve && <Button kind="primary" onClick={() => setAsking(true)}>Review</Button> : data.can.resume && !data.changed && d.state === "Saved" ? <Button kind="primary" icon="play" onClick={() => manage.ask("resume", about)}>Resume</Button> : <Button kind="primary" disabled={busy || d.clash} onClick={ready}>{busy ? "Checking…" : data.can.approve ? "Turn on" : "Ask to turn on"}</Button>}
          <Menu trigger={<IconButton name="ellipsis" title="More" />} items={[...(narrow ? [{ title: "Runs", icon: "rectangle-list" as const, onClick: () => router.push(`${home}?tab=runs`) }, ...(locked ? [] : [{ title: "Undo", icon: "rotate-left" as const, disabled: !d.past.back.length, onClick: () => put(undo(now.current)) }, { title: "Redo", disabled: !d.past.forth.length, onClick: () => put(redo(now.current)) }])] : []), { title: "Duplicate", icon: "clone", onClick: () => void flush().then((ok) => { if (ok) manage.copy(about); }) }, null, { title: "Delete", icon: "trash", danger: true, onClick: () => manage.ask("delete", about) }]} />
        </>}>
        <div className="flex h-full flex-col">{notices.length > 0 && <div className="flex shrink-0 flex-col gap-2 p-3">{notices}</div>}
          {narrow ? <div className="min-h-0 flex-1 bg-surface">{list}</div> : <div className="min-h-0 flex-1"><Canvas graph={g} words={words} selected={selected} onSelect={select} wrong={wrong} marks={testing ? marks : {}} here={here} locked={locked} onAdd={add} onMove={moved} /></div>}</div>
      </Workspace>
      {narrow && <Sheet open={Boolean(test || settings)} title={testing ? "Test run" : step ? words(step.id) : "When"} onClose={() => { setSelected(null); setTesting(false); }} footer={<Button kind="primary" onClick={() => { setSelected(null); setTesting(false); }}>Done</Button>}><div className="-mx-4">{test || settings}</div></Sheet>}
      <TurnOn data={{ ...data, name: d.name, rev: d.rev.current, problems: d.problems }} graph={g} names={names} open={asking} onClose={() => setAsking(false)} onTest={() => { setSelected(null); setMarks({}); setTesting(true); }} />
      <SendBack id={data.id} name={d.name} open={back} onClose={() => setBack(false)} />{manage.shown}
    </>
  );
}
function Title({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <input aria-label="Name of the automation" value={value} maxLength={100} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); e.currentTarget.blur(); } }} className="min-w-0 max-w-80 rounded-chip bg-transparent px-1.5 py-1 font-medium outline-none field-sizing-content hover:bg-hover focus:bg-hover" />;
}
