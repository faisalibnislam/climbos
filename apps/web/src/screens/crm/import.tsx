"use client";
// Bringing in a sheet of people or companies: read it, match its columns, see what is already here, then import. One address for each import, so it can be left and opened again.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { table, tableOf, type Table } from "@climbos/crm/sheet";
import { when } from "@/lib/format";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { readSheet } from "@/lib/sheet";
import { Button, ButtonLink, Card, Check, Confirm, cx, Empty, Field, Icon, Notice, Pad, PageHeader, Radios, Scroll, Segmented, Tabs, Tag, TextArea, textLink, Waiting } from "@/ui/kit";
import { Combobox } from "@/ui/combobox";
import { Job } from "@/ui/progress";
import { Failed } from "@/ui/states";
import { Stepper } from "@/ui/stepper";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { crmChanged, THINGS } from "./data";
import { Connected } from "./list";
import { ToSegment } from "./to-segment";

type Import = Answer<"imports.get">;
type Two = "person" | "company";
const STEPS = [{ id: "add", title: "Add" }, { id: "match", title: "Match columns" }, { id: "here", title: "Already here" }, { id: "check", title: "Check" }, { id: "run", title: "Import" }];
const count = (n: number, kind: Two) => `${n.toLocaleString()} ${n === 1 ? THINGS[kind].one : THINGS[kind].many}`;
const StepBar = ({ at, onGo }: { at: string; onGo?: (id: string) => void }) => <Stepper steps={STEPS} at={at} done={STEPS.slice(0, STEPS.findIndex((s) => s.id === at)).map((s) => s.id)} onGo={onGo} />;
/** Next at the right, with why it is off beside it. */
const Foot = ({ back, why, children }: { back?: () => void; why?: string | null; children: React.ReactNode }) => <div className="flex flex-wrap items-center justify-end gap-3">{why && <span className="mr-auto text-meta text-fg-2">{why}</span>}{back && <Button onClick={back}>Back</Button>}{children}</div>;

export const ImportPage = ({ earlier }: { earlier?: boolean }) => (
  <Connected>
    <PageHeader title="Import" subtitle="Bring a sheet of people or companies into climbOS" back={{ href: "/app/people", title: "People" }} tabs={<Tabs value={earlier ? "earlier" : "new"} tabs={[{ id: "new", title: "New import", href: "/app/import" }, { id: "earlier", title: "Earlier imports", href: "/app/import?earlier=1" }]} />} />
    <Scroll width="max-w-[760px]">{earlier ? <Earlier /> : <Add />}</Scroll>
  </Connected>
);

function Add() {
  const { team } = useApp(), router = useRouter(), { busy, error, setError, act } = useAct(), pick = useRef<HTMLInputElement>(null), [kind, setKind] = useState<Two>("person"), [over, setOver] = useState(false), [text, setText] = useState(""), [link, setLink] = useState(""), [cells, setCells] = useState<{ name: string; rows: string[][] } | null>(null), [headed, setHeaded] = useState(true), [doing, setDoing] = useState<{ text: string; done: number; total: number | null } | null>(null);
  const take = (name: string, t: Table, raw?: string[][]) => { if (t.problem) throw new Error(t.problem); const rows = raw ?? [...(t.headed ? [t.columns] : []), ...t.rows]; if (!rows.length) throw new Error("No rows in that sheet."); setCells({ name, rows }); setHeaded(t.headed); };
  const read = (what: string, go: () => Promise<void> | void) => void act(async () => { setDoing({ text: what, done: 0, total: null }); try { await go(); } catch (e) { setError(e instanceof Error ? e.message : "That sheet can’t be read."); } finally { setDoing(null); } });
  const fetchLink = async (l: string) => { const r = await call("imports.readSheet", { team, link: l }); take("Google Sheet", table(r.text)); };
  const file = (f: File) => read(`Reading ${f.name}`, async () => { const s = await readSheet(f); if ("link" in s) await fetchLink(s.link); else take(s.name, tableOf(s.rows), s.rows); });
  const t = cells && tableOf(cells.rows, headed);
  const go = () => act(async () => {
    if (!cells || !t) return; if (t.problem) { setError(t.problem); return; }
    setDoing({ text: `Sending ${cells.name}`, done: 0, total: t.rows.length });
    try {
      const id = await call("imports.create", { team, kind, name: cells.name, columns: t.columns, total: t.rows.length });
      for (let n = 0; n < t.rows.length; n += 500) { await call("imports.addRows", { team, import: id, from: n, rows: t.rows.slice(n, n + 500) }); setDoing({ text: `Sending ${cells.name}`, done: Math.min(n + 500, t.rows.length), total: t.rows.length }); }
      router.push(`/app/import/${id}`);
    } catch (e) { setDoing(null); throw e; }
  });
  return (
    <div className="flex flex-col gap-section">
      <StepBar at="add" />
      <div className="flex flex-wrap items-center gap-3"><span className="font-medium">What is in the sheet?</span><Segmented label="What is in the sheet?" value={kind} onChange={setKind} options={[{ id: "person", title: "People" }, { id: "company", title: "Companies" }]} /></div>
      {error && <Notice text={error} />}
      {doing ? <Card><Pad><Job text={doing.text} done={doing.done} total={doing.total} /></Pad></Card> : cells && t ? (
        <Card title={cells.name} note={t.problem ?? `${t.rows.length.toLocaleString()} rows, ${t.columns.length} columns`} action={<Button size="small" onClick={() => { setCells(null); setError(null); }}>Choose another</Button>}>
          <Pad className="flex flex-col gap-3">
            <Check label="The first row has column names" on={headed} onChange={setHeaded} />
            <div className="overflow-x-auto rounded-control border border-line-2"><table className="text-meta"><thead><tr>{t.columns.slice(0, 8).map((c, i) => <th key={i} className="whitespace-nowrap border-b border-line-2 bg-hover px-2.5 py-1.5 text-left font-medium">{c}</th>)}</tr></thead><tbody>{t.rows.slice(0, 3).map((r, n) => <tr key={n}>{t.columns.slice(0, 8).map((_, i) => <td key={i} className="max-w-48 truncate px-2.5 py-1.5 text-fg-2">{r[i]}</td>)}</tr>)}</tbody></table></div>
          </Pad>
        </Card>
      ) : (
        <Card>
          <div onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0], l = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain"); if (f) file(f); else if (l) { setLink(l.trim()); read("Reading the Google Sheet", () => fetchLink(l.trim())); } }}
            className={cx("m-4 flex flex-col items-center gap-2 rounded-card border border-dashed px-4 py-8 text-center", over ? "border-sage bg-hover" : "border-line-3")}>
            <Icon name="upload" size={20} className="text-fg-3" /><p className="font-medium">Drop a file here</p><p className="text-meta text-fg-2">CSV or Excel, up to 10 MB and 10,000 rows</p>
            <input ref={pick} type="file" hidden accept=".csv,.tsv,.txt,.xlsx,.gsheet" onChange={(e) => { const f = e.target.files?.[0]; if (f) file(f); e.target.value = ""; }} /><Button className="mt-1" onClick={() => pick.current?.click()}>Choose a file</Button>
          </div>
          <Pad className="flex flex-col gap-4 border-t border-line-2">
            <form className="flex flex-col gap-1" onSubmit={(e) => { e.preventDefault(); if (link.trim()) read("Reading the Google Sheet", () => fetchLink(link.trim())); }}><span className="font-medium">Or a link to a Google Sheet</span><div className="flex gap-2"><Field label="Link to a Google Sheet" inputMode="url" value={link} onChange={setLink} placeholder="https://docs.google.com/spreadsheets/d/…" className="flex-1" /><Button type="submit" disabled={!link.trim()}>Read it</Button></div><span className="text-meta text-fg-2">Anyone with the link has to be able to view it.</span></form>
            <div className="flex flex-col gap-1"><span className="font-medium">Or paste rows</span><TextArea label="Paste rows" rows={4} value={text} onChange={setText} placeholder={"Name\tEmail\tCompany"} /><Button className="self-end" disabled={!text.trim()} onClick={() => read("Reading your rows", () => take("Pasted rows", table(text)))}>Use these rows</Button></div>
          </Pad>
        </Card>
      )}
      <Foot why={cells ? null : "Add a sheet to go on."}><Button kind="primary" disabled={busy || !cells || Boolean(t?.problem)} onClick={() => void go()}>Continue</Button></Foot>
    </div>
  );
}

const STATE = { working: ["blue", "Importing"], paused: ["amber", "Stopped"], finished: ["green", "Done"], undone: ["gray", "Undone"], loading: ["gray", "Not finished"], ready: ["gray", "Not started"] } as const;
const tagOf = (m: Import) => m.status === "working" && m.doing === "check" ? (["gray", "Not started"] as const) : m.status === "working" && m.doing === "undo" ? (["blue", "Undoing"] as const) : STATE[m.status];
function Earlier() {
  const { team } = useApp(), router = useRouter(), { data, error } = useData("imports.list", { team }, 10_000), shown = data?.filter((m) => m.status !== "loading");
  if (error) return <Failed text={error.message} />;
  if (!shown) return <Waiting text="Loading earlier imports" />;
  if (!shown.length) return <Empty icon="upload" title="No imports yet" text="Each import is kept here for 30 days so it can be undone."><ButtonLink kind="primary" href="/app/import">New import</ButtonLink></Empty>;
  return <Card>{shown.map((m) => { const [tone, word] = tagOf(m); return <button key={m.id} type="button" onClick={() => router.push(`/app/import/${m.id}`)} className="flex w-full items-center gap-3 border-b border-line px-4 py-3 text-left last:border-0 hover:bg-hover"><div className="min-w-0 flex-1"><p className="truncate font-medium">{m.name}</p><p className="truncate text-meta text-fg-2">{count(m.total, m.kind)} · {m.by}, {when(m.createdAt)}</p></div><Tag tone={tone} text={word} /></button>; })}</Card>;
}

export const ImportOne = ({ id }: { id: string }) => <Connected><One id={id as Import["id"]} /></Connected>;
function One({ id }: { id: Import["id"] }) {
  const { team } = useApp(), [quick, setQuick] = useState(true), { data: m, error } = useData("imports.get", { team, import: id }, quick ? 1500 : 60_000), moving = m?.status === "working";
  useEffect(() => { setQuick(m === undefined || moving); }, [m, moving]);
  const was = useRef(false); useEffect(() => { if (was.current && !moving) crmChanged(); was.current = moving; }, [moving]);
  return (
    <>
      <PageHeader title={m?.name ?? "Import"} subtitle={m && `${count(m.total, m.kind)}, from ${m.by}, ${when(m.createdAt)}`} back={{ href: "/app/import?earlier=1", title: "Earlier imports" }} />
      {error ? <div className="p-gutter"><Failed text={error.message} /></div> : !m ? <Waiting text="Opening the import" /> : <Scroll width="max-w-[760px]">{m.status === "loading" ? <Empty icon="upload" title="This sheet didn’t arrive completely" text={`${m.loaded.toLocaleString()} of ${m.total.toLocaleString()} rows came in. Add the sheet again.`}><ButtonLink kind="primary" href="/app/import">Add it again</ButtonLink></Empty> : m.mode || m.doing === "undo" || m.status === "undone" ? <Result m={m} /> : <Prepare m={m} />}</Scroll>}
    </>
  );
}

function Prepare({ m }: { m: Import }) {
  const { team, role } = useApp(), { busy, error, act } = useAct(), { data: s, error: noGuess } = useData("imports.suggest", { team, import: m.id }), [step, setStep] = useState<"match" | "here" | "check">(m.matching && m.status === "ready" && m.counts.fresh + m.counts.known + m.counts.bad + m.counts.repeated > 0 ? "here" : "match"), [to, setTo] = useState<(string | null)[] | null>(m.matching), [touched, setTouched] = useState<Set<number>>(new Set()), [dayFirst, setDayFirst] = useState<boolean | null>(m.dayFirst), [mode, setMode] = useState<"fill" | "replace" | "skip">("fill"), [agreed, setAgreed] = useState<"no" | "yes">("no"), [how, setHow] = useState("");
  const map = to ?? s?.matching ?? null, checking = m.status === "working", c = m.counts, left = c.bad + c.repeated, known = m.kind === "person" ? ["name", "firstName", "lastName", "emails"] : ["name", "website"], named = map?.some((k) => k !== null && known.includes(k));
  const twice = map && s ? s.targets.find((t) => !t.many && map.filter((k) => k === t.key).length > 1) : undefined, dates = s && map ? map.some((k) => k !== null && s.targets.some((t) => t.key === k)) && s.dayFirst === null && s.sample.some((r) => r.some((x) => /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(x.trim()))) : false;
  const why = twice ? `Two columns go to ${twice.label}. Choose one.` : named === false ? (m.kind === "person" ? "Choose which column has the name or the email address." : "Choose which column has the name or the website.") : null;
  const next = () => act(async () => { await call("imports.match", { team, import: m.id, matching: map!, ...(dayFirst !== null ? { dayFirst } : s?.dayFirst != null ? { dayFirst: s.dayFirst } : {}) }); await refresh("imports.get"); setStep("here"); });
  const people = THINGS[m.kind].many, use = c.fresh + (mode === "skip" ? 0 : c.known);
  return (
    <div className="flex flex-col gap-section">
      <StepBar at={step} onGo={checking ? undefined : (id) => { if (id === "match" || id === "here") setStep(id); }} />
      {(error || m.problem) && <Notice text={(error ?? m.problem)!} />}
      {step === "match" ? (noGuess ? <Failed text={noGuess.message} /> : !s || !map ? <Waiting text="Matching the columns" /> : <>
        <Card title="Match columns" note={`${map.filter(Boolean).length} of ${map.length} matched`}>
          {m.columns.map((name, i) => { const key = map[i] ?? null, sure = key !== null && (touched.has(i) || s.matching[i] === key); return (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6rem] items-center gap-3 border-b border-line px-4 py-2.5 last:border-0 max-sm:grid-cols-1 max-sm:gap-2">
              <div className="min-w-0"><p className="truncate font-medium">{name}</p><p className="truncate text-meta text-fg-2">{s.sample.map((r) => r[i]?.trim()).filter(Boolean).slice(0, 3).join(", ") || "Empty"}</p></div>
              <Combobox label={`Where ${name} goes`} value={key} clearable placeholder="Don’t import" options={s.targets.map((t) => ({ id: t.key, title: t.label }))} onChange={(v) => { setTo(map.map((x, n) => (n === i ? v : x))); setTouched((o) => new Set(o).add(i)); }} className="w-full" />
              {key ? <span className={cx("flex items-center gap-1.5 text-meta", sure ? "text-sage" : "text-amber")}><Icon name="check" size={11} />Matched</span> : <span className="text-meta text-fg-3 max-sm:hidden">Left out</span>}
            </div>); })}
        </Card>
        {dates && <Card title="Dates" note="Some dates can be read two ways"><Pad><Radios label="How dates are written" value={dayFirst ? "day" : "month"} onChange={(v) => setDayFirst(v === "day")} options={[{ id: "month", title: "Month first", note: "3/4 is 4 March" }, { id: "day", title: "Day first", note: "3/4 is 3 April" }]} /></Pad></Card>}
        <Foot why={why}><Button kind="primary" disabled={busy || Boolean(why)} onClick={() => void next()}>Continue</Button></Foot>
      </>) : checking || (busy && step === "here") ? <Card><Pad><Job text={`Looking for ${people} who are already here`} done={m.done} total={m.total} slow="Each row is compared with your customer list." canLeave /></Pad></Card>
        : step === "here" ? <>
          <Card title={c.known ? `${count(c.known, m.kind)} already in climbOS` : "None of these are in climbOS yet"} note={c.known ? (m.kind === "person" ? "Found by their email address" : "Found by their website or name") : undefined}>
            {c.known > 0 && <Pad><Radios label="What should happen to them?" value={mode} onChange={setMode} options={[{ id: "fill", title: "Fill in what is empty", note: "What climbOS already knows stays." }, { id: "replace", title: "Replace with the sheet", note: "The sheet wins where it has a value." }, { id: "skip", title: "Skip them", note: "Only new ones come in." }]} /></Pad>}
          </Card>
          {m.kind === "person" && <Card title="Marketing email"><Pad className="flex flex-col gap-3">
            <Radios label="Have they agreed to email?" value={agreed} onChange={(v) => { if (v === "no" || role !== "member") setAgreed(v); }} options={[{ id: "no", title: "They haven’t agreed to email yet", note: "Campaigns leave them out." }, { id: "yes", title: "They agreed to get email from us", note: role === "member" ? "Only an admin can say so." : "Anyone who stopped your email stays stopped." }]} />
            {agreed === "yes" && <label className="flex flex-col gap-1"><span className="font-medium">How did they agree?</span><Field focus label="How did they agree?" value={how} onChange={setHow} maxLength={200} placeholder="Ticked the newsletter box at checkout" /></label>}
          </Pad></Card>}
          <Foot back={() => setStep("match")} why={agreed === "yes" && !how.trim() ? "Say how they agreed." : null}><Button kind="primary" disabled={agreed === "yes" && !how.trim()} onClick={() => setStep("check")}>Continue</Button></Foot>
        </> : <>
          <div className="grid grid-cols-3 gap-3">{([["New", c.fresh], [mode === "skip" ? "Already here, skipped" : "To update", c.known], ["Left out", left]] as const).map(([t, n]) => <div key={t} className="rounded-card border border-line-2 bg-surface p-4"><p className="text-meta text-fg-2">{t}</p><p className="text-figure tabular-nums">{n.toLocaleString()}</p></div>)}</div>
          {left > 0 && <LeftOut m={m} />}
          <Foot back={() => setStep("here")} why={use ? null : "There is nothing to import in this sheet."}><Button kind="primary" disabled={busy || !use} onClick={() => void act(async () => { await call("imports.start", { team, import: m.id, mode, ...(agreed === "yes" ? { agreed: how.trim() } : {}) }); await refresh("imports.get"); })}>{busy ? "Starting…" : `Import ${count(use, m.kind)}`}</Button></Foot>
        </>}
    </div>
  );
}

function LeftOut({ m }: { m: Import }) {
  const { team } = useApp(), { data } = useData("imports.rows", { team, import: m.id, state: "bad" }), { busy, error, act } = useAct(), c = m.counts;
  const save = () => act(async () => { let csv = "", from: number | undefined; do { const p: Answer<"imports.failed"> = await call("imports.failed", { team, import: m.id, from }); csv += p.csv; from = p.next ?? undefined; } while (from !== undefined); const a = document.createElement("a"), url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" })); a.href = url; a.download = "Left out.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000); });
  return (
    <Card title={`${(c.bad + c.repeated).toLocaleString()} rows left out`} note={c.repeated ? `${c.repeated.toLocaleString()} repeat another row in the sheet` : undefined} action={c.bad ? <Button size="small" icon="download" disabled={busy} onClick={() => void save()}>Download these rows</Button> : undefined}>
      {error && <Pad><Notice text={error} /></Pad>}
      {data?.rows.slice(0, 8).map((r) => <div key={r.n} className="flex gap-3 border-b border-line px-4 py-2 last:border-0"><span className="w-14 shrink-0 tabular-nums text-fg-3">Row {r.n + 1}</span><span className="min-w-0 flex-1 truncate">{r.cells.filter(Boolean).slice(0, 3).join(", ") || "Empty"}</span><span className="max-w-[50%] text-fg-2">{r.why}</span></div>)}
    </Card>
  );
}

function Result({ m }: { m: Import }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [sure, setSure] = useState(false), [adds, setAdds] = useState(false), c = m.counts, here = m.kind === "person" ? c.added + c.changed + c.same : 0, undoing = m.doing === "undo", going = m.status === "working", path = THINGS[m.kind].path;
  const send = (command: "pause" | "resume" | "undo") => act(async () => { await call("imports.control", { team, import: m.id, command }); await refresh("imports.get"); if (command === "undo") toast({ text: "Undoing the import." }); });
  const parts = [`${count(c.added, m.kind)} added`, c.changed ? `${c.changed.toLocaleString()} updated` : "", c.same + c.skipped ? `${(c.same + c.skipped).toLocaleString()} left as they were` : "", c.bad + c.repeated + c.failed ? `${(c.bad + c.repeated + c.failed).toLocaleString()} left out` : ""].filter(Boolean).join(", ");
  return (
    <div className="flex flex-col gap-section">
      {!undoing && m.status !== "undone" && <StepBar at="run" />}
      {(error || m.problem) && <Notice text={(error ?? m.problem)!} />}
      {going ? <Card><Pad><Job text={undoing ? "Undoing the import" : `Importing ${THINGS[m.kind].many}`} done={m.done} total={m.total} slow={undoing ? undefined : `Each one is compared with the ${THINGS[m.kind].many} already here.`} canLeave onStop={undoing || busy ? undefined : () => void send("pause")} /></Pad></Card> : (
        <Card><Pad className="flex flex-col items-start gap-3">
          <p className="flex items-center gap-2 font-medium"><Icon name={m.status === "finished" ? "circle-check" : m.status === "undone" ? "rotate-left" : "triangle-exclamation"} className={m.status === "finished" ? "text-sage" : "text-fg-3"} />{m.status === "undone" ? `Undone. ${c.undone.toLocaleString()} taken back${c.kept ? `, ${c.kept.toLocaleString()} kept because someone changed them since` : ""}.` : m.status === "paused" ? (undoing ? "Stopped while undoing." : `Stopped. ${parts}. Undo this import to take them out.`) : parts}</p>
          {m.agreed && <p className="text-meta text-fg-2">Agreed to email: {m.agreed}</p>}
          <div className="flex flex-wrap gap-2">
            {m.status === "paused" && <Button kind="primary" disabled={busy} onClick={() => void send("resume")}>{undoing ? "Keep undoing" : "Go on"}</Button>}
            {m.status !== "undone" && <ButtonLink kind={m.status === "finished" ? "primary" : "secondary"} href={path}>See {THINGS[m.kind].many}</ButtonLink>}
            {m.status === "finished" && here > 0 && <Button onClick={() => setAdds(true)}>Add them to a segment…</Button>}
            {m.undoUntil !== null && !undoing && <Button disabled={busy} onClick={() => setSure(true)}>Undo this import…</Button>}
            {m.status === "undone" && <ButtonLink kind="primary" href="/app/import">New import</ButtonLink>}
          </div>
          {m.undoUntil !== null && !undoing && <p className="text-meta text-fg-3">It can be undone until {new Date(m.undoUntil).toLocaleDateString(undefined, { day: "numeric", month: "long" })}.</p>}
        </Pad></Card>
      )}
      {!going && m.status !== "undone" && c.bad + c.repeated > 0 && <LeftOut m={m} />}
      {adds && <ToSegment count={here} ids={async () => { const all: { id: string }[] = []; let from: number | undefined; do { const p: Answer<"imports.records"> = await call("imports.records", { team, import: m.id, from }); all.push(...p.ids.map((id) => ({ id }))); from = p.next ?? undefined; } while (from !== undefined); return all; }} onClose={() => setAdds(false)} onDone={() => {}} />}
      <Confirm open={sure} onClose={() => setSure(false)} title="Undo this import?" text={`${count(c.added, m.kind)} ${c.added === 1 ? "goes" : "go"} to the bin and ${c.changed.toLocaleString()} get their old values back. Notes, tasks and deals made since then stay.`} actions={[{ title: "Undo import", danger: true, onClick: () => { setSure(false); void send("undo"); } }]} />
      <p className="text-meta text-fg-3"><a href="/app/import?earlier=1" className={textLink}>Earlier imports</a></p>
    </div>
  );
}
