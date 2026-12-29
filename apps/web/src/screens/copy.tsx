"use client";
// Copy desk, one result: changes to take or leave, lines to choose from for the top, and the whole text as it stands with what was taken. What somebody chose is kept.
import { changesSaid, copyChoices, copyFirst, copyForm, copyPieces, copyWith, droppedSaid, linesTitle, type CopyAsk, type CopyBody, type CopyChange, type CopyChoices, type CopyMaterial } from "@climbos/engine";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { blankCopy, copyDraft } from "@/lib/copy-draft";
import { COPY_TESTS, testOf } from "@/lib/copy-test";
import { call, refresh, useAct } from "@/lib/call";
import { plural } from "@/lib/format";
import { typeLook } from "@/lib/type-looks";
import { stopUploads } from "@/lib/upload-stop";
import { Button, Copy, cx, Menu, Notice, PANEL, Radios } from "@/ui/kit";
import { draft, spends, useApp, type DraftSubject } from "./app";
import { Caution, type Shown, WorkPage } from "./desk-page";
import { DoFirst, goTo, PART } from "./made-page";

type W = Shown<CopyAsk, CopyMaterial, CopyBody>;
/** What was chosen since this page was loaded, by result: what the backend last said can be older. */
const chosen = new Map<string, CopyChoices>();
const choicesOf = (w: W & { body: CopyBody }) => chosen.get(w.r.uuid) ?? copyChoices(w.choices, w.body);

export function CopyPage({ id }: { id: string }) {
  const { team } = useApp();
  return (
    <WorkPage<CopyAsk, CopyMaterial, CopyBody> tool="copy" id={id} kind={(w) => (w.ask.url ? "Web page" : copyForm(w.ask.form).title)} doing={(w) => (w.material ? "Looking for better words" : "Reading the page")} sees="They see each change with its reason, and what you took. The rest of your text, its cost and your team stay out of it."
      again={{ title: "Work on it again", fill: (w) => {
        const { ask, material: m, body: b } = w, text = m && !ask.url ? (b ? copyWith(m.text, b, choicesOf({ ...w, body: b })) : m.text) : "";
        copyDraft.team = team; copyDraft.now = { ...blankCopy(), from: ask.url ? "page" : "text", form: ask.form, url: ask.url ?? "", text, goal: ask.goal, tone: ask.tone ?? "", project: ask.url ? null : w.r.host };
      } }}>
      {(w) => <Result key={w.r.uuid} w={w} />}
    </WorkPage>
  );
}

/** What is taken and left, kept a moment after the last press, so that a row of presses is sent once. The last one always wins. */
function useChoices(w: W & { body: CopyBody }) {
  const { team, role } = useApp(), mine = spends(role), { uuid } = w.r, [c, setC] = useState(() => choicesOf(w)), { error, act } = useAct(), waits = useRef<CopyChoices | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined), line = useRef<Promise<unknown>>(Promise.resolve());
  const send = useCallback(() => {
    clearTimeout(timer.current);
    line.current = line.current.then(() => { const what = waits.current; if (!what) return; waits.current = null; return act(async () => { try { await call("desk.choose", { team, uuid, choices: JSON.stringify(what) }); refresh("desk.get"); } catch (e) { waits.current ??= what; throw e; } }); });
  }, [act, team, uuid]);
  // Whoever leaves the page before then still has it kept.
  useEffect(() => { const now = () => { if (waits.current) send(); }; addEventListener("pagehide", now); return () => { removeEventListener("pagehide", now); now(); }; }, [send]);
  const set = (next: CopyChoices) => { setC(next); if (!mine) return; chosen.set(uuid, next); waits.current = next; clearTimeout(timer.current); timer.current = setTimeout(send, 400); };
  return { c, set, mine, error, send };
}
function Result({ w }: { w: W & { body: CopyBody } }) {
  const { body: b, ask } = w, text = w.material?.text ?? "", { c, set, mine, error, send } = useChoices(w), first = copyFirst(b), n = b.changes.length, [seen, setSeen] = useState<{ at: number | "top" } | null>(null);
  const put = (n: number, to: "taken" | "left") => { const on = c[to].includes(n), without = { taken: c.taken.filter((x) => x !== n), left: c.left.filter((x) => x !== n) }; set({ ...c, ...without, ...(on ? {} : { [to]: [...without[to], n].sort((a, b) => a - b) }) }); setSeen({ at: n }); };
  const said = `${c.taken.length} of ${n} taken${c.left.length ? `, ${c.left.length} left as ${c.left.length === 1 ? "it was" : "they were"}` : ""}`, left = droppedSaid(b.dropped);
  return (
    <div className="flex flex-col gap-5">
      <DoFirst plain title={n ? "Change this first" : b.dropped ? "No suggestion held up" : "Little to change"} v={{ ...first, next: [] }}>{first.change !== null && <Button size="small" onClick={() => goTo(`change-${first.change}`)}>Go to this change</Button>}</DoFirst>
      {n > 0 && b.verdict && <p className="max-w-[76ch] text-pretty text-[15px] leading-[22px]">{b.verdict}</p>}
      {error && <Notice text={`Your choices aren’t kept yet. ${error}`}><Button size="small" onClick={send}>Try again</Button></Notice>}
      <div className="grid items-start gap-5 @min-[960px]/page:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-5">
          {n > 0 && <section className={PANEL} aria-labelledby="changes">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"><div><h2 id="changes" className={PART}>{plural(n, "change")}</h2><p role="status" className="text-fg-2">{said}</p></div>
              <div className="flex flex-wrap gap-2"><Button size="small" className="@min-[960px]/page:hidden" onClick={() => { const e = document.getElementById("whole-text"); e?.scrollIntoView({ block: "start" }); e?.focus({ preventScroll: true }); }}>See the text</Button>{c.taken.length < n ? <Button size="small" onClick={() => set({ ...c, taken: b.changes.map((_, i) => i), left: [] })}>Take all</Button> : <Button size="small" onClick={() => set({ ...c, taken: [], left: [] })}>Take none</Button>}</div></div>
            {!mine && <p className="mt-2 text-pretty text-meta text-fg-2">Try them as you like. A viewer’s choices aren’t kept.</p>}
            <ol className="mt-3 flex flex-col gap-3">{b.changes.map((x, i) => <li key={i}><Change n={i} x={x} fate={c.taken.includes(i) ? "taken" : c.left.includes(i) ? "left" : null} put={put} /></li>)}</ol>
            {left && <p className="mt-3 text-pretty text-meta text-fg-2">{left}</p>}
          </section>}
          {b.opening && <section className={PANEL}><h2 className={PART}>{linesTitle(ask.form)}</h2><p className="mb-1.5 text-fg-2">{b.opening.at === null ? "Your text has none yet. Choose one to use with it." : "Choose the one that sounds most like you."}</p>
            <Radios label={linesTitle(ask.form)} value={c.opening === null ? "now" : String(c.opening)} options={[{ id: "now", title: b.opening.now || "None", note: b.opening.now ? "As it is now" : "The text stays without one" }, ...b.opening.options.map((o, i) => ({ id: String(i), title: o.line, note: o.why }))]} onChange={(id) => { set({ ...c, opening: id === "now" ? null : Number(id) }); setSeen({ at: "top" }); }} /></section>}
          {b.keep.length > 0 && <section className={PANEL}><h2 className={PART}>Worth keeping</h2><ul className="mt-2.5 flex flex-col gap-3">{b.keep.map((k) => <li key={k.quote} className="border-l-2 border-line-3 pl-3"><p dir="auto" className="text-pretty text-start" data-selectable>“{k.quote}”</p><p className="text-pretty text-meta text-fg-2">{k.why}</p></li>)}</ul></section>}
        </div>
        <WholeText w={w} text={text} c={c} seen={seen} />
      </div>
      <Caution tool="copy" />
    </div>
  );
}
/** One change: the words now, the new ones, why, and whether it is taken. Both buttons take themselves back. */
function Change({ n, x, fate, put }: { n: number; x: CopyChange; fate: "taken" | "left" | null; put: (n: number, to: "taken" | "left") => void }) {
  const words = "mt-0.5 block whitespace-pre-line break-words text-start";
  return (
    <div id={`change-${n}`} tabIndex={-1} role="group" aria-label={`Change ${n + 1}: ${x.title}`} className={cx("flex flex-col gap-3 rounded-control border bg-surface p-3.5", fate === "taken" ? "border-leaf" : "border-line-2")}>
      <div><h3 className="text-title"><span className="tabular-nums text-fg-2">{n + 1}.</span> {x.title}</h3><p className="text-pretty text-fg-2">{x.why}</p></div>
      <div className="flex flex-col gap-2" data-selectable>
        <div className="rounded-chip border border-line-2 px-3 py-2"><span className="block text-meta text-fg-2">Now</span><span dir="auto" className={cx(words, fate === "taken" && "text-fg-2 line-through decoration-line-3")}>{x.now}</span></div>
        <div className="rounded-chip bg-lime-soft px-3 py-2"><span className="block text-meta text-fg-2">New</span>{x.new ? <span dir="auto" className={words}>{x.new}</span> : <span className={cx(words, "text-fg-2")}>These words go</span>}</div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="small" kind={fate === "taken" ? "primary" : "secondary"} icon={fate === "taken" ? "check" : undefined} aria-pressed={fate === "taken"} onClick={() => put(n, "taken")}>Take</Button>
        <Button size="small" icon={fate === "left" ? "xmark" : undefined} className={cx(fate === "left" && "!bg-press")} aria-pressed={fate === "left"} onClick={() => put(n, "left")}>Leave</Button>
      </div>
    </div>
  );
}
/** The whole text with what was taken. Each place that a change is for leads to that change. */
function WholeText({ w, text, c, seen }: { w: W & { body: CopyBody }; text: string; c: CopyChoices; /** What was pressed last: it is brought into view here. */ seen: { at: number | "top" } | null }) {
  const { body: b, ask } = w, { role } = useApp(), router = useRouter(), box = useRef<HTMLDivElement>(null), pieces = useMemo(() => copyPieces(text, b, c), [text, b, c]), whole = pieces.map((p) => p.text).join(""), line = b.opening?.at === null && c.opening !== null ? b.opening.options[c.opening]!.line : null, types = COPY_TESTS[ask.form];
  useEffect(() => { const e = box.current, at = seen && e?.querySelector<HTMLElement>(`[data-at="${seen.at}"]`); if (e && at && e.scrollHeight > e.clientHeight) e.scrollTop = at.offsetTop - e.clientHeight / 3; }, [seen]);
  /** For whoever edits the page: what was taken, the line on top with it, or every change while nothing is. */
  const picked = c.taken.length > 0 || c.opening !== null, handed = changesSaid(b, picked ? c.taken : b.changes.map((_, i) => i), c.opening);
  /** Only the text goes there. */
  const test = (type: DraftSubject["type"]) => { stopUploads(); draft.now = testOf(type, ask.form, whole, line); router.push("/app/new"); };
  const button = <Button icon="users">Test it with visitors</Button>;
  return (
    <section id="whole-text" tabIndex={-1} aria-labelledby="whole" className={cx(PANEL, "flex min-w-0 flex-col gap-3 @min-[960px]/page:sticky @min-[960px]/page:top-0 @min-[960px]/page:max-h-[calc(100dvh-150px)]")}>
      <div className="flex flex-col gap-3"><div><h2 id="whole" className={PART}>{ask.url ? "The words of the page" : "Your text"}</h2><p className="text-pretty text-fg-2">{c.taken.length || c.opening !== null ? "With what you took" : b.changes.length ? "As it is now. Take a change to see it here" : "As it is now"}</p></div>
        <div className="flex flex-wrap gap-2">{ask.url && handed && <Copy kind="primary" text={handed} label={picked ? "Copy the changes" : "Copy all changes"} />}<Copy kind={ask.url && handed ? undefined : "primary"} text={whole} label="Copy the text" />
          {spends(role) && (types.length > 1 ? <Menu trigger={button} align="start" items={types.map((t) => ({ title: typeLook(t).title, icon: typeLook(t).icon, onClick: () => test(t) }))} /> : <Button icon="users" onClick={() => test(types[0]!)}>Test it with visitors</Button>)}</div></div>
      {line !== null && <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line-2 bg-surface px-3.5 py-2.5"><p className="min-w-0 break-words"><span className="text-fg-2">Subject line: </span><bdi className="font-medium">{line}</bdi></p><Copy text={line} label="Copy the subject line" /></div>}
      <div ref={box} role="region" aria-label={ask.url ? "The words of the page" : "Your text"} tabIndex={0} data-text data-selectable className="relative max-h-[70vh] min-h-0 overflow-y-auto whitespace-pre-wrap break-words rounded-control border border-line-2 bg-surface px-4 py-3.5 text-[15px] leading-[23px] [unicode-bidi:plaintext] @min-[960px]/page:max-h-none">
        {pieces.map((p, i) => (p.change !== undefined ? <a key={i} data-at={p.change} href={`#change-${p.change}`} title={`Change ${p.change + 1}${p.taken ? ", taken" : ""}`} onClick={(e) => { e.preventDefault(); goTo(`change-${p.change}`); }} className={cx("rounded-tiny decoration-1 underline-offset-4 hover:bg-hover", p.taken ? "bg-lime-soft underline decoration-leaf" : "underline decoration-line-3 decoration-dashed")}>{p.text}</a>
          : p.opening ? <span key={i} data-at="top" className={cx("rounded-tiny", p.taken && "bg-lime-soft underline decoration-leaf decoration-1 underline-offset-4")}>{p.text}</span> : p.text))}
      </div>
      {w.material?.cut && <p className="text-pretty text-meta text-fg-2">The page is longer than this. Only its first {text.length.toLocaleString("en-US")} characters were read.</p>}
    </section>
  );
}
