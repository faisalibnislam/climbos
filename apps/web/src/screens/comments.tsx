"use client";
// Comments on a report: threads on problems, visitors' steps, highlighted text and the report itself, or on the points of a review by the marketing critics or the Design council, a panel that lists them,
// and the bell for replies, mentions and assignments. Only people in the team see any of it; shared links never do.
import { cut } from "@climbos/cloud/cut";
import { Popover } from "@base-ui/react/popover";
import { useRouter, useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { calm } from "@/lib/calm";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { plural, when } from "@/lib/format";
import { Avatar } from "@/ui/avatar";
import { Button, Check, Confirm, cx, Empty, Icon, IconButton, type IconName, Menu, Notice, Select, Tabs, Tip, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { called } from "@/lib/called";

type Data = Answer<"comments.of">;
export type Thread = Data["threads"][number];
export type Anchor = Thread["anchor"];
type Person = Data["people"][number];
/** Where a thread is: each problem, step and the report have one thread; every highlight has its own. */
export const spotOf = (a: Anchor) => (a.kind === "finding" ? `finding:${a.key}` : a.kind === "step" ? `step:${a.visit}:${a.step}` : a.kind === "point" ? `point:${a.key}` : a.kind === "report" ? "report" : null);
const LONGEST = 4000;
const EVERY = 15_000;

type Target = { thread: string } | { anchor: Anchor };
type Comments = {
  data: Data | undefined; error: string | null; uuid: string; /** The combined report of an audience test, when the comments are on that. */ study?: string; /** The comments are on a review by the marketing critics or the Design council. */ review?: true; open: boolean; target: Target | null;
  show: (target?: Target) => void; hide: () => void;
  /** Words for where a thread is, such as a problem's title. */
  label: (a: Anchor) => string;
  /** Opens the part of the report a thread is about. */
  jump: (a: Anchor) => void;
};
const Context = createContext<Comments | null>(null);
export const useComments = () => useContext(Context);

/** Loads a report's comments and keeps them fresh. A link with ?thread= opens that thread. */
export function CommentsProvider({ uuid, study, review, label, jump, children }: { uuid: string; study?: string; review?: true; label: Comments["label"]; jump: Comments["jump"]; children: ReactNode }) {
  const { team } = useApp(), { data, error } = useData("comments.of", { team, uuid, ...(study ? { study } : {}), ...(review ? { review } : {}) }, EVERY), q = useSearchParams(), linked = q.get("thread");
  const [open, setOpen] = useState(false), [target, setTarget] = useState<Target | null>(null), jumped = useRef<string | null>(null);
  const show = useCallback((t?: Target) => { setOpen(true); setTarget(t ?? null); if (t && "thread" in t) void call("comments.read", { team, thread: t.thread }).then(() => refresh("comments.inbox")).catch(() => {}); }, [team]);
  const hide = useCallback(() => { setOpen(false); setTarget(null); }, []);
  // A link from the bell or an email: open the thread, and the part of the report it's about.
  useEffect(() => {
    if (!linked || !data || jumped.current === linked) return;
    jumped.current = linked;
    const t = data.threads.find((x) => x.id === linked);
    show({ thread: linked });
    if (t) jump(t.anchor);
  }, [linked, data, jump, show]);
  const message = error?.message ?? null, value = useMemo(() => ({ data, error: message, uuid, study, review, open, target, show, hide, label, jump }), [data, message, uuid, study, review, open, target, show, hide, label, jump]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

const openOnes = (threads: Thread[]) => threads.filter((t) => !t.resolvedAt);
/** The header button: opens the panel, with the number of open threads. */
export function CommentsToggle() {
  const c = useComments();
  if (!c) return null;
  const n = c.data ? openOnes(c.data.threads).length : 0;
  return <Button icon="message" aria-pressed={c.open} className={cx(c.open && "bg-press")} onClick={() => (c.open ? c.hide() : c.show())}>Comments{n > 0 && <span className="tabular-nums text-fg-2">{n}</span>}</Button>;
}

/** Next to a problem or a step: how many comments it has, and a way to add one. */
export function CommentButton({ anchor, label = "Comment", className }: { anchor: Anchor; label?: string; className?: string }) {
  const c = useComments();
  if (!c) return null;
  const spot = spotOf(anchor), t = c.data?.threads.find((x) => spotOf(x.anchor) === spot), n = t ? t.comments.filter((x) => !x.deleted).length : 0;
  return (
    <Button kind="ghost" size="small" icon="message" className={cx(n > 0 && !t?.resolvedAt && "!text-sage", className)} onClick={() => c.show(t ? { thread: t.id } : { anchor })}>
      {n > 0 ? <span className="tabular-nums">{n}<span className="sr-only"> {n === 1 ? "comment" : "comments"}</span></span> : label}
    </Button>
  );
}

/** Threads on a visitor's steps: the step indexes with open threads, for marks on the replay. */
export function useStepThreads(visit: string | undefined) {
  const c = useComments();
  return useMemo(() => (c?.data?.threads ?? []).filter((t) => t.anchor.kind === "step" && t.anchor.visit === visit), [c?.data, visit]);
}
/** How many open threads each visitor's steps have. */
export function useVisitorCounts() {
  const c = useComments();
  return useMemo(() => {
    const n = new Map<string, number>();
    for (const t of openOnes(c?.data?.threads ?? [])) if (t.anchor.kind === "step" && t.anchor.visit) n.set(t.anchor.visit, (n.get(t.anchor.visit) ?? 0) + 1);
    return n;
  }, [c?.data]);
}

// Highlighted text

/** A text's characters without spaces, and where each one is, so a quote is found however the page breaks its lines. */
function findQuote(root: HTMLElement, quote: string): Range | null {
  const want = quote.replace(/\s+/g, ""), at: [Text, number][] = [];
  if (want.length < 2) return null;
  let text = "";
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
    if (node.parentElement?.closest("[data-no-quote], style, script")) continue;
    const s = node.data;
    for (let n = 0; n < s.length; n++) if (!/\s/.test(s[n]!)) { text += s[n]; at.push([node, n]); }
    if (text.length > 400_000) break;
  }
  const start = text.indexOf(want);
  if (start < 0) return null;
  const [a, ao] = at[start]!, [b, bo] = at[start + want.length - 1]!, range = document.createRange();
  range.setStart(a, ao); range.setEnd(b, bo + 1);
  return range;
}
type Highlights = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
const highlights = () => (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights;
const HighlightClass = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

/**
 * Marks the quotes of open text threads on this tab, and offers a Comment button when someone highlights text.
 * Uses the browser's highlight layer, so the report's own markup is never changed.
 */
export function useTextComments(root: RefObject<HTMLElement | null>, tab: string, /** The tab a highlight stands in now, when that can differ from the one it was made in. */ of: (a: Anchor) => string = (a) => a.tab ?? "overview") {
  const c = useComments(), [chosen, setChosen] = useState<{ quote: string; x: number; y: number } | null>(null);
  const quotes = useMemo(() => openOnes(c?.data?.threads ?? []).flatMap((t) => (t.anchor.kind === "text" && of(t.anchor) === tab && t.anchor.quote ? [t.anchor.quote] : [])), [c?.data, tab, of]);
  useEffect(() => {
    const h = highlights(), el = root.current;
    if (!h || !HighlightClass || !el) return;
    // The report draws after its data arrives; a moment later the text is there to find.
    const timer = setTimeout(() => { const ranges = quotes.map((q) => findQuote(el, q)).filter((r) => r !== null); if (ranges.length) h.set("climbos-comments", new HighlightClass(...ranges)); else h.delete("climbos-comments"); }, 300);
    return () => { clearTimeout(timer); h.delete("climbos-comments"); };
  }, [root, quotes]);
  useEffect(() => {
    if (!c) return;
    const look = () => {
      const s = getSelection(), el = root.current;
      if (!s || s.isCollapsed || !s.rangeCount || !el) return setChosen(null);
      const range = s.getRangeAt(0), quote = s.toString().replace(/\s+/g, " ").trim();
      if (!el.contains(range.commonAncestorContainer) || quote.length < 2 || (range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement)?.closest("input, textarea, [data-no-quote]")) return setChosen(null);
      const box = range.getBoundingClientRect();
      setChosen({ quote: cut(quote, 500), x: Math.min(innerWidth - 120, Math.max(8, box.left + box.width / 2 - 48)), y: box.top > 48 ? box.top - 40 : box.bottom + 8 });
    };
    const up = () => setTimeout(look, 0), gone = () => { if (getSelection()?.isCollapsed) setChosen(null); };
    document.addEventListener("mouseup", up); document.addEventListener("keyup", up); document.addEventListener("selectionchange", gone);
    const scroller = root.current, hideIt = () => setChosen(null);
    scroller?.addEventListener("scroll", hideIt, true);
    return () => { document.removeEventListener("mouseup", up); document.removeEventListener("keyup", up); document.removeEventListener("selectionchange", gone); scroller?.removeEventListener("scroll", hideIt, true); };
  }, [c, root]);
  const button = chosen && c ? (
    <div className="fixed z-30" style={{ left: chosen.x, top: chosen.y }} data-no-quote>
      <Button kind="primary" size="small" icon="message" onMouseDown={(e) => e.preventDefault()} onClick={() => { c.show({ anchor: { kind: "text", quote: chosen.quote, tab } }); setChosen(null); getSelection()?.removeAllRanges(); }}>Comment</Button>
    </div>
  ) : null;
  return { button, style: <style>{"::highlight(climbos-comments){background-color:color-mix(in srgb,var(--amber) 30%,transparent)}"}</style> };
}
/** Scrolls to a quote on the page and selects it, if it's there. */
export function showQuote(root: HTMLElement | null, quote: string) {
  const range = root && findQuote(root, quote);
  if (!range) return false;
  (range.startContainer.parentElement)?.scrollIntoView({ block: "center", behavior: calm() ? "auto" : "smooth" });
  return true;
}

// The panel

type Kind = "all" | Anchor["kind"];
type State = "open" | "resolved" | "all";
const KINDS: Kind[] = ["all", "finding", "step", "text", "report"];
const KIND_TITLE: Record<Kind, string> = { all: "Everything", finding: "Problems", step: "Steps", text: "Highlights", report: "Whole report", point: "Points" };
const KIND_ICON: Record<Anchor["kind"], IconName> = { finding: "circle-exclamation", step: "user", text: "quote-left", report: "message", point: "pen" };

/** The right-hand panel with every thread on the report. */
export function CommentsPanel() {
  const c = useComments(), [kind, setKind] = useState<Kind>("all"), [state, setState] = useState<State>("open");
  if (!c?.open) return null;
  const all = c.data?.threads ?? [], focused = c.target && "thread" in c.target ? c.target.thread : null;
  const fresh = c.target && "anchor" in c.target ? c.target.anchor : null;
  const shown = all.filter((t) => (kind === "all" || t.anchor.kind === kind) && (state === "all" || (state === "open") === !t.resolvedAt || t.id === focused));
  const count = (s: State) => all.filter((t) => (kind === "all" || t.anchor.kind === kind) && (s === "all" || (s === "open") === !t.resolvedAt)).length;
  const general = all.find((t) => t.anchor.kind === "report");
  return (
    <aside aria-label="Comments" data-no-quote className="flex w-[360px] shrink-0 flex-col border-l border-line-2 bg-surface max-md:fixed max-md:inset-y-0 max-md:right-0 max-md:z-30 max-md:w-full max-md:max-w-[400px] max-md:shadow-lg">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line-2 pl-4 pr-2">
        <h2 className="flex-1 font-semibold">Comments</h2>
        {!c.review && <Select label="Show" value={kind} options={KINDS} title={(k) => KIND_TITLE[k]} onChange={setKind} />}
        <IconButton name="xmark" kind="ghost" title="Close comments" onClick={c.hide} />
      </div>
      <div className="shrink-0 border-b border-line-2 px-4 py-2"><Tabs value={state} onChange={setState} tabs={(["open", "resolved", "all"] as const).map((s) => ({ id: s, title: `${s === "open" ? "Open" : s === "resolved" ? "Resolved" : "All"} ${count(s)}` }))} /></div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {!c.data ? (c.error ? <Notice text={c.error} /> : <Waiting text="Loading comments" />) : <>
          {fresh && <NewThread key={JSON.stringify(fresh)} anchor={fresh} people={c.data.people} />}
          {!fresh && !general && <NewThread key="report" anchor={{ kind: "report" }} people={c.data.people} quiet />}
          {shown.map((t) => <ThreadCard key={t.id} thread={t} data={c.data!} focused={t.id === focused} />)}
          {!shown.length && !fresh && <Empty icon="message" title={state === "resolved" ? "Nothing resolved yet" : "No comments yet"} text={c.review ? "Use Comment below a point to write to your team about it." : "Highlight any text, or use Comment next to a problem or a step."} />}
        </>}
      </div>
    </aside>
  );
}

function Where({ anchor }: { anchor: Anchor }) {
  const c = useComments()!;
  return (
    <button type="button" onClick={() => c.jump(anchor)} className="flex min-w-0 max-w-full items-center gap-1.5 rounded-tiny text-left text-meta text-fg-2 hover:text-fg">
      <Icon name={KIND_ICON[anchor.kind]} size={11} className="shrink-0" /><span className="truncate">{c.label(anchor)}</span>
    </button>
  );
}
function Quote({ text }: { text: string }) {
  return <blockquote className="line-clamp-4 border-l-2 border-amber pl-2.5 text-fg-2">{text}</blockquote>;
}

function NewThread({ anchor, people, quiet }: { anchor: Anchor; people: Person[]; quiet?: boolean }) {
  const c = useComments()!, { team } = useApp();
  return (
    <div className={cx("flex flex-col gap-2 rounded-card p-3", quiet ? "border border-dashed border-line-2" : "border border-sage/40 bg-lime-soft/40")}>
      {quiet ? <p className="text-meta text-fg-2">About the whole {c.review ? "review" : "report"}</p> : <><Where anchor={anchor} />{anchor.kind === "text" && anchor.quote && <Quote text={anchor.quote} />}</>}
      <Composer people={people} focus={!quiet} placeholder={quiet ? "Write a comment" : "Write a comment. Type @ to mention someone"} send={async (body, mentions) => {
        const id = await call("comments.start", { team, uuid: c.uuid, anchor, body, mentions, ...(c.study ? { study: c.study } : {}), ...(c.review ? { review: true } : {}) });
        refresh("comments.of");
        if (!quiet) c.show({ thread: id });
      }} onCancel={quiet ? undefined : () => c.show()} />
    </div>
  );
}

function ThreadCard({ thread: t, data, focused }: { thread: Thread; data: Data; focused: boolean }) {
  const c = useComments()!, { team } = useApp(), ref = useRef<HTMLElement>(null), { busy, error, act } = useAct(), [unfolded, setUnfolded] = useState(false);
  const person = (id: string | null) => data.people.find((p) => p.id === id), live = t.comments.filter((x) => !x.deleted), folded = Boolean(t.resolvedAt) && !focused && !unfolded;
  useEffect(() => { if (focused) ref.current?.scrollIntoView({ block: "nearest", behavior: calm() ? "auto" : "smooth" }); }, [focused]);
  const change = (work: () => Promise<unknown>) => void act(async () => { await work(); refresh("comments.of"); });
  const assignee = person(t.assignee);
  return (
    <article ref={ref} className={cx("flex flex-col gap-2.5 rounded-card border p-3", focused ? "border-sage" : "border-line-2", t.resolvedAt !== null && "bg-surface-2")}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1"><Where anchor={t.anchor} /></div>
        <Tip text={t.resolvedAt ? "Open again" : "Resolve"}><IconButton name={t.resolvedAt ? "rotate-left" : "check"} kind="ghost" title={t.resolvedAt ? "Open again" : "Resolve"} disabled={busy} onClick={() => change(() => call("comments.resolve", { team, thread: t.id, resolved: !t.resolvedAt }))} /></Tip>
        <Menu trigger={<IconButton name="user-plus" kind="ghost" title="Assign" disabled={busy} />} items={[
          ...data.people.map((p) => ({ title: p.id === data.me ? `${p.name} (you)` : p.name, on: p.id === t.assignee, onClick: () => change(() => call("comments.assign", { team, thread: t.id, assignee: p.id })) })),
          ...(t.assignee ? [null, { title: "Nobody", onClick: () => change(() => call("comments.assign", { team, thread: t.id, assignee: null })) }] : []),
        ]} />
      </div>
      {t.anchor.kind === "text" && t.anchor.quote && <Quote text={t.anchor.quote} />}
      {assignee && (
        <div className="flex items-center gap-2 rounded-control bg-surface-2 px-2 py-1.5">
          <Avatar name={assignee.name} picture={assignee.picture} size="xs" />
          <span className="min-w-0 flex-1 truncate text-meta">{assignee.id === data.me ? "Assigned to you" : `Assigned to ${assignee.name}`}</span>
          <Check label="Done" on={t.done} onChange={(done) => change(() => call("comments.assign", { team, thread: t.id, done }))} />
        </div>
      )}
      {folded ? (
        <button type="button" onClick={() => setUnfolded(true)} className="flex items-center gap-1.5 rounded-tiny text-left text-meta text-fg-2 hover:text-fg">
          <Icon name="circle-check" size={11} className="text-sage" />Resolved{person(t.resolvedBy) ? ` by ${person(t.resolvedBy)!.name}` : ""} · {plural(live.length, "comment")}<Icon name="chevron-down" size={9} />
        </button>
      ) : <>
        {t.resolvedAt && <p className="flex items-center gap-1.5 text-meta text-fg-2"><Icon name="circle-check" size={11} className="text-sage" />Resolved{person(t.resolvedBy) ? ` by ${person(t.resolvedBy)!.name}` : ""}, {when(t.resolvedAt)}</p>}
        <ol className="flex flex-col gap-3">{t.comments.map((x) => <CommentRow key={x.id} comment={x} data={data} />)}</ol>
        <Composer people={data.people} placeholder="Reply" small send={async (body, mentions) => { await call("comments.reply", { team, thread: t.id, body, mentions }); refresh("comments.of"); }} />
      </>}
      {error && <Notice text={error} />}
    </article>
  );
}

function CommentRow({ comment: x, data }: { comment: Thread["comments"][number]; data: Data }) {
  const { team } = useApp(), by = data.people.find((p) => p.id === x.by), [editing, setEditing] = useState(false), [deletes, setDeletes] = useState(false), { busy, error, act } = useAct();
  if (x.deleted) return <li className="pl-8 text-meta italic text-fg-2">Comment deleted</li>;
  const mine = x.by === data.me, name = by?.name ?? "Someone who left";
  return (
    <li className="flex gap-2">
      <Avatar name={name} picture={by?.picture} size="sm" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-baseline gap-1.5">
          <span className="truncate font-medium">{name}</span>
          <span className="shrink-0 text-caption text-fg-2">{when(x.createdAt)}{x.editedAt ? " · edited" : ""}</span>
          {(mine || data.manages) && !editing && <span className="ml-auto"><Menu trigger={<IconButton name="ellipsis" kind="ghost" title="More" className="!size-6" disabled={busy} />} items={[
            ...(mine ? [{ title: "Edit", icon: "pen" as IconName, onClick: () => setEditing(true) }] : []),
            { title: "Delete…", icon: "trash" as IconName, danger: true, onClick: () => setDeletes(true) },
          ]} /></span>}
          <Confirm open={deletes} title="Delete this comment?" text="It goes away for the whole team. It can’t be brought back." actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("comments.remove", { team, comment: x.id }); refresh("comments.of"); }) }]} onClose={() => setDeletes(false)} />
        </div>
        {editing ? <Composer people={data.people} small initial={{ body: x.body, mentions: x.mentions }} focus placeholder="Edit the comment" label="Save" onCancel={() => setEditing(false)} send={async (body, mentions) => { await call("comments.edit", { team, comment: x.id, body, mentions }); refresh("comments.of"); setEditing(false); }} /> : <Body text={x.body} mentions={x.mentions} people={data.people} />}
        {error && <Notice text={error} />}
      </div>
    </li>
  );
}

/** The comment as plain text, with mentions of teammates marked. Nothing in it is ever read as markup. */
export function Body({ text, mentions, people }: { text: string; mentions: string[]; people: Person[] }) {
  const names = people.filter((p) => mentions.includes(p.id)).map((p) => p.name).sort((a, b) => b.length - a.length);
  const parts = names.length ? text.split(new RegExp(`(@(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}))`, "g")) : [text];
  return <p className="whitespace-pre-wrap break-words">{parts.map((p, n) => (n % 2 ? <span key={n} className="rounded-tiny bg-lime-soft px-0.5 font-medium text-sage">{p}</span> : p))}</p>;
}

/** A box to write in. Typing @ lists teammates; the ones picked are kept as mentions while their name stays in the text. */
function Composer({ people, send, placeholder, small, focus, initial, label = "Send", onCancel }: {
  people: Person[]; send: (body: string, mentions: string[]) => Promise<void>; placeholder: string; small?: boolean; focus?: boolean; initial?: { body: string; mentions: string[] }; label?: string; onCancel?: () => void;
}) {
  const [body, setBody] = useState(initial?.body ?? ""), [picked, setPicked] = useState<string[]>(initial?.mentions ?? []), [query, setQuery] = useState<{ text: string; from: number } | null>(null), [lit, setLit] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null), { busy, error, act } = useAct();
  useEffect(() => { if (focus) box.current?.focus(); }, [focus]);
  const matches = query ? people.filter((p) => p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(query.text.toLowerCase())) || p.name.toLowerCase().startsWith(query.text.toLowerCase())).slice(0, 6) : [];
  const typed = (value: string, caret: number) => {
    setBody(value);
    const m = /(^|\s)@([\p{L}\p{N}._'-]{0,30})$/u.exec(value.slice(0, caret));
    setQuery(m ? { text: m[2]!, from: caret - m[2]!.length - 1 } : null); setLit(0);
  };
  const choose = (p: Person) => {
    if (!query) return;
    const caret = box.current?.selectionStart ?? body.length, next = `${body.slice(0, query.from)}@${p.name} ${body.slice(caret)}`;
    setBody(next); setPicked((x) => [...new Set([...x, p.id])]); setQuery(null);
    const at = query.from + p.name.length + 2;
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(at, at); });
  };
  const submit = () => {
    const text = body.trim();
    if (!text || busy) return;
    const mentions = picked.filter((id) => { const p = people.find((x) => x.id === id); return p && text.includes(`@${p.name}`); });
    void act(async () => { await send(text, mentions); setBody(""); setPicked([]); });
  };
  return (
    <div className="relative flex flex-col gap-2">
      <textarea ref={box} aria-label={placeholder} placeholder={placeholder} value={body} rows={small ? 1 : 3} maxLength={LONGEST}
        className={cx("block w-full resize-none rounded-control border border-line-3 bg-surface px-3 py-1.5 text-ui text-fg outline-none placeholder:text-fg-3 focus:border-sage focus:ring-3 focus:ring-sage/20", small && "field-sizing-content max-h-40 min-h-8")}
        onChange={(e) => typed(e.target.value, e.target.selectionStart)}
        onKeyDown={(e) => {
          if (matches.length && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) {
            e.preventDefault();
            if (e.key === "ArrowDown") setLit((n) => (n + 1) % matches.length); else if (e.key === "ArrowUp") setLit((n) => (n - 1 + matches.length) % matches.length); else if (e.key === "Escape") setQuery(null); else choose(matches[lit]!);
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } else if (e.key === "Escape" && onCancel) onCancel();
        }} />
      {matches.length > 0 && (
        <ul role="listbox" aria-label="Teammates" className="absolute left-0 top-full z-20 mt-1 w-64 rounded-card bg-surface p-1 shadow-md">
          {matches.map((p, n) => <li key={p.id} role="option" aria-selected={n === lit} onMouseDown={(e) => { e.preventDefault(); choose(p); }} onMouseEnter={() => setLit(n)} className={cx("flex h-8 items-center gap-2 rounded-chip px-2", n === lit && "bg-hover")}><Avatar name={p.name} picture={p.picture} size="xs" /><span className="truncate">{p.name}</span></li>)}
        </ul>
      )}
      {(body.trim() || onCancel) && (
        <div className="flex items-center justify-end gap-2">
          {body.length > LONGEST - 500 && <span className="mr-auto text-caption tabular-nums text-fg-2">{body.length} of {LONGEST}</span>}
          {onCancel && <Button size="small" kind="ghost" onClick={onCancel}>Cancel</Button>}
          <Button size="small" kind="primary" disabled={!body.trim() || busy} onClick={submit}>{busy ? "Sending…" : label}</Button>
        </div>
      )}
      {error && <Notice text={error} />}
    </div>
  );
}

// The bell

const NEWS: Record<"mention" | "reply" | "assigned" | "search" | "problem" | "reviewed" | "point", string> = { mention: "mentioned you", reply: "replied", assigned: "gave you a thread", search: "", problem: "gave you a problem to fix", reviewed: "", point: "gave you a point to change" };
/** In the sidebar: replies, mentions and assignments, with the number not read yet. */
export function Bell() {
  const { team } = useApp(), router = useRouter(), { data, error } = useData("comments.inbox", { team }, 30_000), [open, setOpen] = useState(false), { busy, act } = useAct();
  const read = (args: { ids?: string[] }) => act(async () => { await call("comments.read", { team, ...args }); refresh("comments.inbox"); });
  const unread = data?.unread ?? 0;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger render={<button type="button" className="flex h-9 w-full items-center gap-2.5 rounded-control px-2.5 text-left text-fg-2 hover:bg-hover hover:text-fg" />}>
        <Icon name="bell" size={14} /><span className="flex-1">Notifications</span>
        {unread > 0 && <span className="grid h-4.5 min-w-4.5 place-items-center rounded-full bg-lime px-1 text-caption font-semibold tabular-nums text-lime-ink">{unread > 99 ? "99+" : unread}<span className="sr-only"> unread</span></span>}
      </Popover.Trigger>
      <Popover.Portal><Popover.Positioner side="right" align="end" sideOffset={8} className="z-50"><Popover.Popup className="pop flex max-h-[min(520px,var(--available-height))] w-[340px] flex-col rounded-card bg-surface text-ui shadow-md outline-none">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line-2 pl-3.5 pr-2"><Popover.Title className="flex-1 font-semibold">Notifications</Popover.Title><Button size="small" kind="ghost" disabled={busy || !unread} onClick={() => void read({})}>Mark all read</Button></div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1">
          {!data ? (error ? <p className="p-3 text-fg-2">{error.message}</p> : <Waiting text="Loading" className="p-3" />) : !data.items.length ? <p className="p-3 text-fg-2">Replies, mentions, threads and problems given to you, and news from kept searches show here.</p> : data.items.map((n) => (
            <button key={n.id} type="button" onClick={() => { setOpen(false); if (!n.read) void read({ ids: [n.id] }); router.push(n.kind === "point" && n.anchor.key && n.href.startsWith("/app/council/") ? `${n.href}?point=${n.anchor.key.replace(" ", "-")}` : n.href); }} className="flex w-full items-start gap-2.5 rounded-control p-2.5 text-left hover:bg-hover">
              {n.kind === "search" ? <span className="grid size-6 shrink-0 place-items-center rounded-control bg-surface-2 text-fg-2"><Icon name="magnifying-glass" size={11} /></span> : <Avatar name={n.by.name} picture={n.by.picture} size="sm" />}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate">{n.kind === "search" ? <><span className="font-medium">{n.count === 1 ? "A new match" : `${n.count} new matches`}</span> for a kept search</> : n.kind === "reviewed" ? <span className="font-medium">Your design review {"stopped" in n && n.stopped ? "stopped" : "is through"}</span> : <><span className="font-medium">{n.by.name}</span> {NEWS[n.kind]}</>}</span>
                {n.text && <span className="line-clamp-2 text-meta text-fg-2">{n.text}</span>}
                <span className="truncate text-caption text-fg-2">{n.review ?? called(n)} · {when(n.at)}</span>
              </span>
              {!n.read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-sage"><span className="sr-only">Unread</span></span>}
            </button>
          ))}
        </div>
      </Popover.Popup></Popover.Positioner></Popover.Portal>
    </Popover.Root>
  );
}
