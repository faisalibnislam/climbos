"use client";
// The assistant in the corner of every page, and what it does by itself.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { Message } from "@climbos/engine";
import { call, Problem, refresh, useAct, useData, type Answer } from "@/lib/call";
import { DOLLAR, money, when } from "@/lib/format";
import { readSheet, type Sheet as Dropped } from "@/lib/sheet";
import { Button, Card, Confirm, cx, Empty, Icon, IconButton, Notice, NumberField, Pad, PageHeader, Scroll, Select, Sheet, Switch, Tag, TextArea, Waiting } from "@/ui/kit";
import { useApp } from "./app";

type Step = Answer<"assistant.step">;
type Part = { type: string; id?: string; text?: string; name?: string; content?: unknown; is_error?: boolean };
const partsOf = (m?: Message): Part[] => (Array.isArray(m?.content) ? (m.content as Part[]) : []);
/** What the assistant asked for last and hasn't heard back about. */
const pending = (list: Message[]) => (list.at(-1)?.role === "assistant" ? partsOf(list.at(-1)).find((p) => p.type === "tool_use") : undefined);
const named = (tool: string) => { const s = tool.replaceAll("_", " "); return s.charAt(0).toUpperCase() + s.slice(1); };
const IDEAS = ["What should I fix first on my website?", "How did my last test go?", "Every Monday, look at my newest test and suggest the next fix"];

/** Addresses on climbOS become links. Others stay words, because they can come from a website. */
function Words({ text }: { text: string }) {
  const own = new RegExp(`(?:${location.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|(?<![\\w/.]))(/app(?:/[\\w-]+)*)`, "g"), out: ReactNode[] = [];
  let from = 0;
  for (const m of text.matchAll(own)) {
    out.push(text.slice(from, m.index), <Link key={m.index} href={m[1]!} className="text-sage underline underline-offset-2">{m[1]!.startsWith("/app/tests/") ? "Open the test" : "Open the page"}</Link>);
    from = m.index + m[0].length;
  }
  return <p className="whitespace-pre-wrap break-words">{out.map((x, n) => <Fragment key={n}>{x}</Fragment>)}{text.slice(from)}</p>;
}
function Line({ m, waits }: { m: Message; /** Its last request is still open, and shown below. */ waits: boolean }) {
  if (typeof m.content === "string") return <div className="max-w-[85%] self-end rounded-control bg-press px-3 py-2"><p className="whitespace-pre-wrap break-words">{m.content}</p></div>;
  return <>{partsOf(m).map((p, n) => p.type === "text" && p.text?.trim() ? <Words key={n} text={p.text.trim()} />
    : p.type === "tool_use" && !waits ? <p key={n} className="flex items-center gap-2 text-meta text-fg-2"><Icon name="check" size={11} />{named(p.name!)}</p>
    : p.type === "tool_result" && p.is_error && typeof p.content === "string" ? <p key={n} className="flex gap-2 text-meta text-amber"><Icon name="circle-exclamation" size={11} className="mt-1 shrink-0" />{p.content}</p> : null)}</>;
}

export function Assistant() {
  const { team } = useApp(), path = usePathname(), router = useRouter(), key = `climbos.assistant.${team}`;
  const [open, setOpen] = useState(false), [messages, setMessages] = useState<Message[]>([]), [card, setCard] = useState<Extract<Step, { state: "ask" }>["card"] | null>(null), [files, setFiles] = useState<Dropped[]>([]), [fresh, setFresh] = useState<string[]>([]);
  const [text, setText] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [over, setOver] = useState(false);
  const stop = useRef<AbortController | null>(null), end = useRef<HTMLDivElement>(null), pick = useRef<HTMLInputElement>(null), box = useRef<HTMLElement>(null), here = useRef(path);
  useEffect(() => { here.current = path; }, [path]);
  useEffect(() => { try { setMessages(JSON.parse(sessionStorage.getItem(key) ?? "[]") as Message[]); } catch { /* storage is off */ } return () => stop.current?.abort(); }, [key]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [messages, card, busy, open, error]);
  // The button is in the sidebar, and ⌘J works everywhere.
  useEffect(() => {
    const ask = (e: Event) => { const said = (e as CustomEvent<{ text?: string } | null>).detail?.text; if (said) setText(said); setOpen(true); }, key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "j") { e.preventDefault(); setOpen((o) => !o); } };
    addEventListener("climbos:ask", ask); addEventListener("keydown", key);
    return () => { removeEventListener("climbos:ask", ask); removeEventListener("keydown", key); };
  }, []);
  useEffect(() => { if (open) box.current?.querySelector("textarea")?.focus(); }, [open]);
  const keep = (list: Message[]) => { setMessages(list); try { sessionStorage.setItem(key, JSON.stringify(list)); } catch { /* full or off */ } };
  const halt = () => { stop.current?.abort(); stop.current = null; setBusy(false); };

  /** Goes on until the assistant has answered or needs a yes. */
  const go = async (from: Message[], sheets: Dropped[], yes?: boolean) => {
    const now = new AbortController(); let list = from, held = sheets, said = yes;
    stop.current = now; setBusy(true); setError(null); setCard(null);
    try {
      for (;;) {
        const r: Step = await call("assistant.step", { team, page: here.current, zone: Intl.DateTimeFormat().resolvedOptions().timeZone, messages: list, sheets: held, yes: said }, now.signal);
        said = undefined;
        if (now.signal.aborted) return;
        if (r.add.length) keep(list = [...list, ...r.add]);
        if (r.state === "ask") { setCard(r.card); return; }
        if (r.state === "done") { refresh("credits.balance"); return; }
        if (r.sheets) setFiles(held = [...held, ...r.sheets].slice(-5));
        if (r.did) refresh("runs.list", "problems.list", "growth.list", "folders.list", "schedules.list", "standing.list", "teams.get", "emails.lists");
        if (r.open) router.push(r.open);
      }
    } catch (e) { if (!now.signal.aborted) setError(e instanceof Problem ? e.message : "Something went wrong. Try again."); } finally { if (stop.current === now) { stop.current = null; setBusy(false); } }
  };
  const send = (typed: string) => {
    if (busy || (!typed.trim() && !fresh.length)) return;
    const added = files.filter((f) => fresh.includes(f.name)).map((f) => `(I dropped in the file “${f.name}” with ${f.rows.length - 1} rows.)`), next: Message = { role: "user", content: [typed.trim(), ...added].filter(Boolean).join("\n\n") };
    // A card nobody clicked, or a message nobody answered, is closed first.
    const open = pending(messages), say = (t: string): Message => ({ role: "assistant", content: [{ type: "text", text: t }] });
    const before = open ? [...messages, { role: "user" as const, content: [{ type: "tool_result", tool_use_id: open.id!, content: "The person moved on without confirming." }] }, say("I left that.")] : messages.at(-1)?.role === "user" ? [...messages, say("I stopped before answering that.")] : messages;
    const list = [...before, next];
    setText(""); setFresh([]); keep(list); void go(list, files);
  };
  const take = async (list: File[]) => {
    setError(null);
    for (const f of list) try {
      const s = await readSheet(f);
      if ("link" in s) setText((t) => `${t} ${s.link}`.trim());
      else { setFiles((all) => [...all.filter((x) => x.name !== s.name), s].slice(-5)); setFresh((all) => [...all.filter((n) => n !== s.name), s.name]); }
    } catch (e) { setError(e instanceof Error && !(e instanceof SyntaxError) ? e.message : "That file can’t be read."); }
  };
  const asks = pending(messages);

  if (!open) return null;
  return (
    <section ref={box} role="dialog" aria-label="Assistant" className={cx("fixed inset-0 z-20 flex flex-col bg-surface shadow-lg sm:inset-auto sm:bottom-5 sm:right-5 sm:h-[min(680px,calc(100dvh-40px))] sm:w-[420px] sm:rounded-panel sm:border sm:border-line-2 print:hidden", over && "outline-2 outline-sage")}
      onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) void take([...e.dataTransfer.files]); else { const l = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain"); if (l) setText((t) => `${t} ${l.trim()}`.trim()); } }}>
      <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <h2 className="flex-1 text-section-title">Assistant</h2>
        {messages.length > 0 && <Button size="small" onClick={() => { halt(); keep([]); setCard(null); setError(null); setFiles([]); setFresh([]); }}>New chat</Button>}
        <IconButton name="xmark" title="Close" kind="ghost" onClick={() => setOpen(false)} />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4"><div className="flex flex-col gap-3" aria-live="polite">
        {!messages.length && <>
          <p>Tell me what you want done in climbOS. I ask before I spend credit on a task, share, send or delete anything.</p>
          <p className="text-meta text-fg-2">Each message uses a little of your team’s credit. You can also drop in a spreadsheet.</p>
          <div className="flex flex-col items-start gap-2 pt-1">{IDEAS.map((i) => <button key={i} type="button" onClick={() => send(i)} className="rounded-control border border-line-2 px-3 py-2 text-left hover:bg-hover">{i}</button>)}</div>
        </>}
        {messages.map((m, n) => <Line key={n} m={m} waits={n === messages.length - 1 && asks !== undefined} />)}
        {card && <div role="group" aria-label={card.title} className="flex flex-col gap-2 rounded-control border border-line-2 p-3">
          <p className="break-words font-semibold">{card.title}</p>{card.lines.map((l) => <p key={l} className="break-words text-fg-2">{l}</p>)}
          <div className="flex justify-end gap-2 pt-1"><Button onClick={() => void go(messages, files, false)}>Cancel</Button><Button kind={card.danger ? "destructive" : "primary"} onClick={() => void go(messages, files, true)}>{card.button}</Button></div>
        </div>}
        {busy && <Waiting now text={asks ? named(asks.name!) : "Thinking"} />}
        {error && <Notice text={error}>{(asks || messages.at(-1)?.role === "user") && <Button size="small" onClick={() => void go(messages, files)}>Try again</Button>}</Notice>}
        {!busy && !card && !error && asks && <div className="flex items-center gap-3"><p className="flex-1 text-fg-2">This is still waiting.</p><Button size="small" onClick={() => void go(messages, files)}>Continue</Button></div>}
        <div ref={end} />
      </div></div>
      <form className="flex flex-col gap-2 border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        {fresh.length > 0 && <div className="flex flex-wrap gap-2">{fresh.map((n) => <span key={n} className="flex items-center gap-1.5 rounded-chip bg-hover px-2 py-1 text-meta">{n}<button type="button" aria-label={`Remove ${n}`} onClick={() => { setFresh((l) => l.filter((x) => x !== n)); setFiles((l) => l.filter((x) => x.name !== n)); }}><Icon name="xmark" size={10} /></button></span>)}</div>}
        <TextArea label="Message" placeholder={over ? "Drop it here" : "What should I do?"} rows={2} maxLength={4000} value={text} onChange={setText} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); } }} />
        <div className="flex items-center justify-between">
          <input ref={pick} type="file" hidden multiple accept=".csv,.tsv,.txt,.xlsx,.gsheet" onChange={(e) => { void take([...(e.target.files ?? [])]); e.target.value = ""; }} /><Button size="small" icon="plus" onClick={() => pick.current?.click()}>Add a spreadsheet</Button>
          {busy ? <Button size="small" onClick={halt}>Stop</Button> : <Button size="small" kind="primary" type="submit" disabled={!text.trim() && !fresh.length}>Send</Button>}
        </div>
      </form>
    </section>
  );
}

// Standing instructions

type Order = Answer<"standing.list">[number];
const EVERY = { day: "Every day", week: "Every week", month: "Every month" } as const;
const STATE = { working: "Working on it", waiting: "Waiting for a test", finished: "Finished", failed: "Didn’t finish" } as const;

function New({ onClose }: { onClose: () => void }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [text, setText] = useState(""), [every, setEvery] = useState<keyof typeof EVERY>("week"), [limit, setLimit] = useState(1);
  const start = () => act(async () => { await call("standing.create", { team, text, every, firstAt: Date.now(), limit: limit * DOLLAR }); refresh("standing.list"); onClose(); });
  return (
    <Sheet open title="New standing instruction" onClose={onClose} onSubmit={() => void start()} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={busy || !text.trim()}>{busy ? "Saving…" : "Start"}</Button></>}>
      <div className="flex flex-col gap-4">
        <TextArea label="What should it do?" rows={4} maxLength={2000} placeholder="Look at the newest test of my website and suggest the next fix" value={text} onChange={setText} />
        <div className="flex items-center justify-between gap-4">How often<Select label="How often" value={every} options={["day", "week", "month"] as const} title={(e) => EVERY[e]} onChange={setEvery} /></div>
        <div className="flex items-center justify-between gap-4">Most it may spend each time<NumberField label="Dollars each time" prefix="$" min={1} max={100} value={limit} onChange={setLimit} /></div>
        <p className="text-fg-2">It starts within a few minutes and repeats at this hour. You get the result by email. It never shares, deletes or changes the team without you.</p>
        <p className="text-fg-2">Reading and advice cost cents. Give it more if it should run tests.</p>
        {error && <Notice text={error} />}
      </div>
    </Sheet>
  );
}
function One({ o }: { o: Order }) {
  const { team } = useApp(), { busy, error, act } = useAct(), [deletes, setDeletes] = useState(false), [all, setAll] = useState(false), last = o.goes[0], going = last?.status === "working" || last?.status === "waiting";
  const change = (part: { on?: boolean; limit?: number; now?: boolean }) => act(async () => { await call("standing.change", { team, id: o.id, ...part }); refresh("standing.list"); });
  return (
    <Card title={EVERY[o.every]} action={<span className="flex items-center gap-2.5 text-fg-2">{o.on ? "On" : "Off"}<Switch label="Standing instruction" on={o.on} disabled={busy} onChange={(on) => void change({ on })} /></span>}>
      <Pad className="flex flex-col gap-1"><p className="whitespace-pre-wrap break-words font-medium">{o.text}</p><p className="text-meta text-fg-2">By {o.by}. {o.on ? `Next on ${when(o.nextAt)}.` : "It does nothing while it is off."}</p></Pad>
      <Pad className="flex items-center justify-between gap-4">Most it may spend each time<NumberField label="Dollars each time" prefix="$" min={1} max={100} value={Math.max(1, Math.round(o.limit / DOLLAR))} onChange={(n) => void change({ limit: n * DOLLAR })} /></Pad>
      {(all ? o.goes : o.goes.slice(0, 1)).map((g) => <Pad key={g.id} className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2"><Tag text={STATE[g.status]} icon={g.status === "failed" ? "circle-exclamation" : g.status === "finished" ? "circle-check" : "clock"} tone={g.status === "failed" ? "amber" : g.status === "finished" ? "green" : "gray"} /><span className="text-meta text-fg-2">{when(g.at)}{g.spent ? `, ${money(g.spent)} used or set aside` : ""}</span></div>
        {g.answer && <Words text={g.answer} />}{g.status === "waiting" && g.waits && <Link href={`/app/tests/${g.waits}`} className="self-start text-sage hover:underline">See the test</Link>}
      </Pad>)}
      {error && <Pad><Notice text={error} /></Pad>}
      <Pad className="flex flex-wrap justify-end gap-2">{o.goes.length > 1 && <Button onClick={() => setAll(!all)}>{all ? "Only the latest" : "Earlier answers"}</Button>}<Button disabled={busy} onClick={() => setDeletes(true)}>Delete…</Button><Button icon="play" disabled={busy || going} onClick={() => void change({ now: true })}>{going ? "Working…" : "Do it now"}</Button></Pad>
      <Confirm open={deletes} title="Delete this instruction?" text="It stops, and its earlier answers go too." actions={[{ title: "Delete", danger: true, onClick: () => void act(async () => { await call("standing.remove", { team, id: o.id }); refresh("standing.list"); }) }]} onClose={() => setDeletes(false)} />
    </Card>
  );
}
export function Standing() {
  const { team } = useApp(), { data, error } = useData("standing.list", { team }, 5000), [makes, setMakes] = useState(false), make = <Button kind="primary" icon="plus" onClick={() => setMakes(true)}>New instruction</Button>;
  return (
    <>
      <PageHeader title="Standing instructions" subtitle="What the assistant does by itself, with the result in your email">{data && data.length > 0 && make}</PageHeader>
      <Scroll>{error ? <Notice text={error.message} /> : !data ? <Waiting text="Loading instructions" /> : !data.length ? <Empty icon="sparkles" title="Nothing yet" text="Have the assistant look at your website every week and tell you what to fix next.">{make}</Empty> : <div className="flex flex-col gap-6">{data.map((o) => <One key={o.id} o={o} />)}</div>}</Scroll>
      {makes && <New onClose={() => setMakes(false)} />}
    </>
  );
}
