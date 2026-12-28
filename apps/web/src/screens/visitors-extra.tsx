"use client";
// The Visitors tab: filters, and five ways to look at the visitors who match them: replays, a reel of the hardest
// moments, a wall of quotes, one question to everyone, and printable cards.
import { useMemo, useState, type ReactNode } from "react";
import { byParts, hardest, isComplete, leaveTitle, quotesOf, title, type Leave, type Mood, type Need, type QuoteKind, type Run, type TaskOutcome, type Visit } from "@climbos/engine";
import { call, refresh, useAct, useData } from "@/lib/call";
import { fileSafe, headed } from "@/lib/called";
import { useWords } from "@/lib/test-types";
import { about, plural, when } from "@/lib/format";
import { useMac } from "@/lib/mac";
import { askedOf, cardOf, cardsHtml, type Asked } from "@/lib/visitor-cards";
import { Button, Copy, cx, Empty, Field, FRAME, Icon, Notice, Scroll, Select, Waiting } from "@/ui/kit";
import { ChatJob, queueChat, useChatChoice } from "./chat-app";
import { spends, useApp, VIEWER_NOTE } from "./app";
import { Replay, type Entry, type Go } from "./report";
import { Player, type Frame } from "./visitor-player";
import { Badge } from "./visitors";

type Mode = "all" | "groups" | "replays" | "reel" | "quotes" | "ask" | "cards";
type Filters = { device: string; leave: string; mood: string; need: string; task: string };
const NONE: Filters = { device: "", leave: "", mood: "", need: "", task: "" };

/** Does this visit match every filter that is set? */
export function matches(v: Visit, f: Filters) {
  return (!f.device || v.device === f.device) && (!f.leave || (isComplete(v) && v.leaveReason === f.leave)) && (!f.mood || v.steps.some((s) => s.act.mood === f.mood))
    && (!f.need || v.persona.need === f.need) && (!f.task || v.interview?.task_outcome === f.task);
}
const who = (v: Visit) => `${v.persona.name}, ${v.persona.age}`;

/** `run` and `id` for one report; `entries` for the combined report of several audiences. */
export function VisitorsTab({ run, id, entries: given, visitor, step, go, everyone, groups, show }: { run?: Run; id?: string; entries?: Entry[]; /** Everyone at once, drawn by the report, with a way to open one step of a visit. */ everyone?: (open: (key: string, step: number) => void) => ReactNode; groups?: ReactNode; /** What the address asks for. */ show?: "groups" | null; visitor: string | null; step: number; go: Go }) {
  const all = useMemo<Entry[]>(() => given ?? run!.visits.map((v) => ({ key: v.id, uuid: id!, visit: v })), [given, run, id]);
  const [mode, setMode] = useState<Mode>(visitor ? "replays" : show === "groups" && groups ? "groups" : everyone ? "all" : "replays"), [f, setF] = useState<Filters>(NONE), shown = useMemo(() => all.filter((e) => matches(e.visit, f)), [all, f]), on = Object.values(f).filter(Boolean).length;
  const options = useMemo(() => {
    const vs = all.map((e) => e.visit), uniq = <T,>(xs: T[]) => [...new Set(xs)];
    return {
      device: uniq(vs.map((v) => v.device)), leave: uniq(vs.filter(isComplete).map((v) => v.leaveReason)), mood: uniq(vs.flatMap((v) => v.steps.map((s) => s.act.mood))),
      need: uniq(vs.map((v) => v.persona.need)), task: uniq(vs.flatMap((v) => (v.interview && v.interview.task_outcome !== "not_applicable" ? [v.interview.task_outcome] : []))),
    };
  }, [all]);
  const setup = (run ?? all.find((e) => e.run)?.run)?.setup, parts = setup !== undefined && byParts({ setup }), pictures = !parts || all.some((e) => e.visit.steps.some((s) => s.part && s.screenshot));
  const pick = <K extends keyof Filters>(k: K, values: string[], name: (x: string) => string, any: string) => values.length > 1 && <Select label={any} value={f[k]} options={["", ...values]} title={(x) => (x ? name(x) : any)} onChange={(x) => setF({ ...f, [k]: x })} className="w-52" />;
  const MODES: [Mode, string][] = [...(everyone ? [["all", "Everyone"] as [Mode, string]] : []), ["replays", parts ? "One by one" : "Replays"], ...(pictures ? [["reel", "Hardest moments"] as [Mode, string]] : []), ["quotes", "Quotes"], ...(run && id ? [["ask", "Ask everyone"] as [Mode, string]] : []), ["cards", "Cards"], ...(groups ? [["groups", "Groups"] as [Mode, string]] : [])];
  const openReplay = (key: string, at: number) => { setMode("replays"); go("visitors", key, at); };
  return (
    <div className="flex min-h-0 flex-1 flex-col [@media(max-height:600px)]:overflow-y-auto">
      <div className="shrink-0 border-b border-line-2 px-gutter py-2"><div className={cx("mx-auto flex flex-wrap items-center gap-2", FRAME)}>
        <div role="radiogroup" aria-label="Show" className="-ml-2.5 mr-2 flex gap-1 overflow-x-auto">
          {MODES.map(([m, name]) => <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cx("h-7 shrink-0 rounded-control px-2.5", mode === m ? "bg-press font-medium" : "text-fg-2 hover:bg-hover hover:text-fg")}>{name}</button>)}
        </div>
        {mode !== "all" && mode !== "groups" && <div className="flex flex-wrap items-center gap-2 @max-[768px]/page:-mx-gutter @max-[768px]/page:w-[calc(100%+2*var(--page-gutter))] @max-[768px]/page:flex-nowrap @max-[768px]/page:overflow-x-auto @max-[768px]/page:px-gutter @max-[768px]/page:py-0.5 @max-[768px]/page:[scrollbar-width:none] @max-[768px]/page:*:shrink-0">
          {!parts && pick("device", options.device, (x) => title("device", x as Visit["device"]), "Any device")}
          {pick("leave", options.leave, (x) => (setup ? leaveTitle(setup, x as Leave) : title("leave", x as Leave)), "Any reason to leave")}
          {pick("mood", options.mood, (x) => `Felt ${title("mood", x as Mood).toLowerCase()}`, "Any feeling")}
          {pick("need", options.need, (x) => title("need", x as Need), "Any access need")}
          {pick("task", options.task, (x) => title("task", x as TaskOutcome), "Any task result")}
          {on > 0 && <><span className="text-meta tabular-nums text-fg-2">{shown.length} of {all.length}</span><Button size="small" kind="ghost" onClick={() => setF(NONE)}>Clear</Button></>}
        </div>}</div>
      </div>
      {mode === "all" ? <Scroll key="all"><div data-selectable>{everyone!(openReplay)}</div></Scroll> : mode === "groups" ? <Scroll key="groups"><div data-selectable>{groups}</div></Scroll> : mode === "replays" ? <Replay run={given ? undefined : run} id={given ? undefined : id} entries={given} only={on ? (e) => matches(e.visit, f) : undefined} visitor={visitor} step={step} go={go} />
        : <Scroll key={mode}>
          {!shown.length ? <Empty icon="users" title="Nobody matches" text="Change or clear the filters." />
            : mode === "reel" ? <Reel entries={shown} open={openReplay} />
            : mode === "quotes" ? <Quotes entries={shown} open={openReplay} />
            : mode === "ask" ? <AskEveryone uuid={id!} entries={shown} filtered={on > 0} />
            : <Cards entries={shown} site={(run?.setup.subject && headed(run.setup.subject)) ?? run?.site?.name ?? (run ? new URL(run.setup.url).hostname : "Visitors")} asked={askedOf(run ?? shown[0]?.run)} />}
        </Scroll>}
    </div>
  );
}

/** The hardest moments across the visitors shown, played one after another. */
function Reel({ entries, open }: { entries: Entry[]; open: (key: string, step: number) => void }) {
  const w = useWords();
  const moments = useMemo(() => hardest(entries, 15), [entries]), frames = useMemo<Frame[]>(() => moments.map((m) => ({ uuid: m.item.uuid, visit: m.item.visit, step: m.step, who: who(m.item.visit) })), [moments]), [at, setAt] = useState(0);
  if (!moments.length) return <Empty icon="circle-check" title="No hard moments" text="Nobody shown here was confused, frustrated or stuck." />;
  return (
    <div className="flex flex-col gap-5">
      <div><h2 className="text-section-title">The hardest moments</h2><p className="text-meta text-fg-2">{plural(moments.length, "moment")} where {w.many} were confused, frustrated or stuck, at most two each. Hardest first.</p></div>
      <Player frames={frames} autoPlay name="Hardest moments" onFrame={setAt} />
      <ol className="flex flex-col gap-1">
        {moments.map((m, n) => (
          <li key={`${m.item.key}-${m.step.index}`}><button type="button" onClick={() => open(m.item.key, m.step.index)} className={cx("flex w-full items-start gap-2.5 rounded-control p-2 text-left hover:bg-hover", n === at && "bg-surface-2")}>
            <span className="w-5 shrink-0 pt-0.5 text-right text-meta tabular-nums text-fg-2">{n + 1}</span><Badge person={m.item.visit.persona} size={26} />
            <span className="min-w-0 flex-1"><span className="block">“{m.step.act.comment}”</span><span className="block text-meta text-fg-2">{who(m.item.visit)} · step {m.step.index + 1} · felt {title("mood", m.step.act.mood).toLowerCase()}{m.step.act.issue ? ` · ${m.step.act.issue}` : ""}</span></span>
          </button></li>
        ))}
      </ol>
    </div>
  );
}

const KINDS: Record<QuoteKind, string> = { complaint: "Complaints", praise: "Praise", suggestion: "Suggestions", thought: "On trust" };
const KIND: Record<QuoteKind, string> = { complaint: "Complaint", praise: "Praise", suggestion: "Suggestion", thought: "On trust" };
/** Every strong quote, to read or copy into slides. */
function Quotes({ entries, open }: { entries: Entry[]; open: (key: string, step: number) => void }) {
  const w = useWords();
  const [kind, setKind] = useState<QuoteKind | "">(""), [words, setWords] = useState("");
  const all = useMemo(() => entries.flatMap((e) => quotesOf(e.visit).map((q) => ({ ...q, e }))), [entries]);
  const shown = all.filter((q) => (!kind || q.kind === kind) && (!words.trim() || q.text.toLowerCase().includes(words.trim().toLowerCase())));
  const text = shown.map((q) => `“${q.text}” (${who(q.e.visit)}, simulated ${w.one})`).join("\n\n");
  return (
    <div className="flex flex-col gap-4">
      <div><h2 className="text-section-title">Quotes</h2><p className="text-meta text-fg-2">What {w.many} said when something stood out, and their answers afterwards.</p></div>
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="min-w-48 flex-1"><Field label="Words in the quote" placeholder="Find words in the quotes" value={words} onChange={setWords} /></div>
        <Select label="Kind" value={kind} options={["", ...(Object.keys(KINDS) as QuoteKind[])]} title={(k) => (k ? KINDS[k] : "Every kind")} onChange={setKind} className="w-44" />
        <Copy text={text} label={shown.length === 1 ? "Copy it" : `Copy all ${shown.length}`} />
      </div>
      {!shown.length ? <p className="text-fg-2">No quotes match.</p> : (
        <ul className="columns-1 gap-3 sm:columns-2 lg:columns-3">
          {shown.map((q, n) => (
            <li key={n} className="mb-3 flex break-inside-avoid flex-col gap-2.5 rounded-card border border-line-2 p-3.5">
              <p className="flex gap-2"><Icon name="quote-left" size={12} className="mt-1 shrink-0 text-fg-3" /><span>{q.text}</span></p>
              <div className="flex items-center gap-2">
                <Badge person={q.e.visit.persona} size={28} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-meta">{who(q.e.visit)}</span>
                  {q.step !== undefined ? <button type="button" onClick={() => open(q.e.key, q.step!)} className="w-fit truncate text-left text-caption text-fg-2 hover:text-fg hover:underline">{KIND[q.kind]} · step {q.step + 1}</button> : <span className="truncate text-caption text-fg-2">{KIND[q.kind]} · afterwards</span>}
                </div>
                <Copy text={`“${q.text}” (${who(q.e.visit)}, simulated ${w.one})`} label="Copy" />
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="text-meta text-fg-2">These {w.many} are simulated. Quote them as what a simulated {w.one} said, not as customers.</p>
    </div>
  );
}

/** One question to everyone who finished, charged as one line of Spending, and the answers together. */
function AskEveryone({ uuid, entries, filtered }: { uuid: string; entries: Entry[]; filtered: boolean }) {
  const w = useWords();
  const { team, role } = useApp(), { data: asked, error: lost } = useData("afterwards.questions", { team, uuid }), { data: quote } = useData("visitor.askAll", { team, uuid, question: "", go: false });
  const [text, setText] = useState(""), [pending, setPending] = useState(""), [note, setNote] = useState(""), { busy, error, setError, act } = useAct(), { chat, picker } = useChatChoice(), [job, setJob] = useState<string | null>(null);
  const byVisit = useMemo(() => new Map(entries.map((e) => [e.visit.id, e])), [entries]), rounds = useMemo(() => {
    const groups = Map.groupBy((asked ?? []).filter((q) => q.batch), (q) => q.batch!);
    return [...groups.values()].map((qs) => ({ question: qs[0]!.question, at: qs[0]!.at, answers: qs.filter((q) => byVisit.has(q.visit)) })).sort((a, b) => b.at - a.at);
  }, [asked, byVisit]);
  const ask = () => { const q = text.trim(); if (!q || busy || job) return; setPending(q); setNote(""); void act(async () => {
    if (chat) { setJob(await queueChat(team, chat, { kind: "askAll", uuid, question: q })); setText(""); return; } const r = await call("visitor.askAll", { team, uuid, question: q, go: true }); setText(""); if (r.failed) setNote(`${plural(r.failed, w.one)} couldn’t answer. Nothing was charged for them.`); refresh("afterwards.questions", "credits.balance"); }); };
  return (
    <div className="flex flex-col gap-5">
      <div><h2 className="text-section-title">Ask everyone</h2><p className="text-meta text-fg-2">One question to every {w.one} who finished. Each answers from their own visit.</p></div>
      {!spends(role) ? <p className="text-meta text-fg-2">{VIEWER_NOTE} Ask a member to put your question.</p> : (
        <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); ask(); }}>
          <div className="flex gap-2"><Field label="Question for everyone" placeholder="What almost made you leave?" maxLength={500} value={text} onChange={setText} disabled={busy} /><Button kind="primary" type="submit" disabled={busy || !text.trim() || !quote?.count}>Ask everyone</Button></div>
          <p className="text-meta text-fg-2">{!quote ? "Working out the cost…" : !quote.count ? "Nobody finished this test, so there is nobody to ask." : `Asks all ${plural(quote.count, w.one)} who finished${filtered ? ", not only those shown" : ""}. ${chat ? `${chat} answers for each of them, with no credits.` : `It takes ${about(quote.cost)}, shown as one line in Spending.`}`}</p>
          {picker && <div className="flex items-center gap-3"><span className="text-meta text-fg-2">Done by</span>{picker}</div>}
        </form>
      )}
      {busy && <div className="flex flex-col gap-2"><p className="font-semibold">{pending}</p><Waiting now text={`Asking ${quote ? plural(quote.count, w.one) : "everyone"}. A few answer at a time, so this takes up to a minute.`} /></div>}
      {job && <div className="flex flex-col gap-2"><p className="font-semibold">{pending}</p><ChatJob uuid={job} done={(j) => { setJob(null); if (j.status === "done") return refresh("afterwards.questions"); setText((now) => now || pending); setError(j.status === "cancelled" ? "Cancelled." : j.error ?? "The chat app couldn’t answer."); }} /></div>}
      {error && <Notice text={error} />}
      {note && <Notice tone="amber" text={note} />}
      {!asked ? (lost ? <Notice text={lost.message} /> : <Waiting text="Loading earlier answers" />) : !rounds.length ? (!busy && <p className="text-fg-2">Nothing asked of everyone yet. Try “What would have made you stay?” or “What did you expect to find first?”</p>) : rounds.map((r) => (
        <section key={`${r.at}-${r.question}`} className="flex flex-col gap-3 rounded-card border border-line-2 p-4">
          <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="font-semibold">{r.question}</p><p className="text-meta text-fg-2">{when(r.at)} · {plural(r.answers.length, "answer")}{filtered ? ` from ${w.many} shown` : ""}</p></div><Copy text={r.answers.map((a) => `${who(byVisit.get(a.visit)!.visit)}: ${a.answer}`).join("\n\n")} label="Copy answers" /></div>
          <ul className="flex flex-col gap-3">{r.answers.map((a) => { const e = byVisit.get(a.visit)!; return <li key={a.id} className="flex items-start gap-2.5"><Badge person={e.visit.persona} size={26} /><div className="min-w-0"><p className="text-meta font-medium">{who(e.visit)}</p><p className="whitespace-pre-wrap">{a.answer}</p></div></li>; })}</ul>
        </section>
      ))}
    </div>
  );
}

/** A card per visitor, to print or keep. */
function Cards({ entries, site, asked }: { entries: Entry[]; site: string; asked: Asked }) {
  const w = useWords();
  const mac = useMac(), visits = entries.map((e) => e.visit);
  const file = () => { const url = URL.createObjectURL(new Blob([cardsHtml(visits, site, asked)], { type: "text/html" })), a = document.createElement("a"); a.href = url; a.download = `${fileSafe(site)} ${w.many}.html`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  const print = () => {
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
    frame.srcdoc = cardsHtml(visits, site, asked);
    frame.onload = () => { frame.contentWindow?.print(); setTimeout(() => frame.remove(), 60_000); };
    document.body.append(frame);
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2.5"><div className="mr-auto"><h2 className="text-section-title">{w.One} cards</h2><p className="text-meta text-fg-2">Who each {w.one} is, what they did and what they said.</p></div>{!mac && <Button onClick={print}>Print</Button>}<Button icon="arrow-up-from-bracket" onClick={file}>Download</Button></div>
      <div className="grid gap-3 sm:grid-cols-2">
        {visits.map((v) => { const c = cardOf(v, asked); return (
          <article key={v.id} className="flex flex-col gap-3 rounded-card border border-line-2 p-4">
            <div className="flex items-center gap-3"><Badge person={v.persona} size={56} /><div className="min-w-0"><h3 className="font-semibold">{c.name}</h3><p className="text-meta text-fg-2">{c.about}</p><p className="text-meta text-fg-2">{[c.device, c.need].filter(Boolean).join(" · ")}</p></div></div>
            {c.situation && <p className="text-meta">{c.situation}</p>}
            <ul className="grid gap-1 text-caption">{c.traits.map((t) => <li key={t.name} className="grid grid-cols-[9.5rem_1fr_2rem] items-center gap-2"><span className="text-fg-2">{t.name}</span><span className="h-1.5 overflow-hidden rounded-full bg-press"><span className="block h-full rounded-full bg-leaf" style={{ width: `${t.value}%` }} /></span><span className="text-right tabular-nums">{t.value}</span></li>)}</ul>
            <div><p className="text-meta font-medium">What they did</p><p className="text-meta">{c.did}{c.task && ` Task: ${c.task.toLowerCase()}.`}</p>{c.ratings && <p className="text-meta text-fg-2">{c.ratings}</p>}</div>
            {c.said.length > 0 && <dl className="flex flex-col gap-1 text-meta">{c.said.map(([k, x]) => <div key={k}><dt className="text-fg-2">{k}</dt><dd>{x}</dd></div>)}</dl>}
          </article>
        ); })}
      </div>
      <p className="text-meta text-fg-2">These {w.many} and their pictures are made by AI. What they did doesn’t predict what real people will do or buy.</p>
    </div>
  );
}
