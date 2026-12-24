"use client";
// The assistant: a button at the bottom right of every page that opens a chat. It asks before anything that costs, sends or deletes.
import { ownPage } from "@/lib/own-page";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { call, Problem, refresh, useData, type Answer } from "@/lib/call";
import { day } from "@/lib/format";
import { useMacInfo } from "@/lib/mac";
import { Button, cx, Icon, IconButton, Menu, Notice, Waiting } from "@/ui/kit";
import { ChatJob, useChatChoice } from "./chat-app";
import { spends, useApp } from "./app";
import { macSays } from "@/lib/mac-says";

type Said = Answer<"assistant.say">;
const KEPT = "climbos-chat";
const STARTERS = ["Test a website for me", "How did my last test go?", "What should I fix first?", "Create visitors for my audience"];

/** Viewers don't get it: answers use the team's credit. */
export function Assistant() {
  return spends(useApp().role) ? <Chat /> : null;
}
function Chat() {
  const { team } = useApp(), path = usePathname(), router = useRouter();
  const [open, setOpen] = useState(false), [chat, setChat] = useState<Said | null>(null), [text, setText] = useState(""), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState<string | null>(null);
  const { data: chats } = useData("chats.list", open ? { team } : null), end = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null);
  const keptKey = `${KEPT}:${team}`, { chat: byChat, picker } = useChatChoice(), macInfo = useMacInfo(), [job, setJob] = useState<{ uuid: string; chat: string } | null>(null);

  // The chat last open in this browser comes back with the panel.
  useEffect(() => {
    if (!open || chat) return;
    const id = localStorage.getItem(keptKey);
    if (id) void call("assistant.open", { team, id }).then(setChat, () => localStorage.removeItem(keptKey));
  }, [open, chat, team, keptKey]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [chat, busy]);
  useEffect(() => { if (open) box.current?.focus(); }, [open]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && open) setOpen(false); };
    addEventListener("keydown", key); return () => removeEventListener("keydown", key);
  }, [open]);

  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const after = (s: Said) => {
    if (!alive.current) return; // they changed team meanwhile
    setChat(s); localStorage.setItem(keptKey, s.id); refresh("chats.list", "runs.list", "runs.sets", "credits.balance", "teams.get");
    const to = ownPage(s.go); if (to && to !== path) router.push(to);
  };
  /** Whether it worked. What went wrong shows in the chat. */
  const doing = async (what: string, work: () => Promise<void>) => {
    setBusy(what); setError(null);
    try { await work(); return true; } catch (e) { if (!(e instanceof Problem && e.code === "cancelled")) setError(e instanceof Error ? e.message : "That didn’t work."); return false; }
    finally { setBusy(null); }
  };
  const run = (what: string, work: () => Promise<Said>) => doing(what, async () => after(await work()));
  /** With a chat app chosen, it takes Claude's turn: the chat waits for its job, then opens again with the answer. */
  const handOff = (what: string, app: string, a: { text?: string; yes?: boolean; asked?: string }) => doing(what, async () => {
    const r = await call("chat.assistant", { team, app, id: chat?.id ?? null, ...a, page: path, ...macSays(macInfo) }); if (r.said) after(r.said); else { localStorage.setItem(keptKey, r.id); setJob({ uuid: r.job!, chat: r.id }); void call("assistant.open", { team, id: r.id }).then(setChat, () => {}); }
  });
  const send = async (words: string) => {
    const t = words.trim(); if (!t || busy || job) return;
    setText("");
    const sent = await (byChat ? handOff("Handing it over", byChat, { text: t }) : run("Thinking", () => call("assistant.say", { team, id: chat?.id ?? null, text: t, page: path })));
    if (!sent) setText((now) => now || t); // so they needn't type it again
  };
  const decide = (yes: boolean) => chat?.pending && !job && void (byChat ? handOff(yes ? "Handing it over" : "Thinking", byChat, { yes, asked: chat.pending!.id }) : run(yes ? "Doing it" : "Thinking", () => call("assistant.decide", { team, id: chat.id, yes, asked: chat.pending!.id, page: path })));
  const fresh = () => { setChat(null); setError(null); localStorage.removeItem(keptKey); box.current?.focus(); };
  const drop = (id: Said["id"]) => void doing("Deleting the chat", async () => { await call("chats.remove", { team, id }); fresh(); refresh("chats.list"); });
  const pending = chat?.pending, typed = text.trim().length > 0, taken = Boolean(busy) || job !== null;

  return (
    <>
      {!open && <button type="button" aria-label="Open the assistant" onClick={() => setOpen(true)} className="fixed right-5 bottom-5 z-20 grid size-12 place-items-center rounded-full bg-fg text-surface shadow-lg outline-offset-2 hover:opacity-90"><Icon name="sparkles" size={18} /></button>}
      {open && (
        <section aria-label="Assistant" className="fixed right-5 bottom-5 z-20 flex h-[min(620px,calc(100dvh-40px))] w-[min(400px,calc(100vw-40px))] flex-col overflow-hidden rounded-panel border border-line bg-surface shadow-xl">
          <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line-2 pr-2 pl-4">
            <span className="flex min-w-0 flex-1 items-center gap-2 font-medium"><Icon name="sparkles" size={13} /><span className="truncate">{chat?.title || "Assistant"}</span></span>
            <Menu wide trigger={<IconButton name="clock" title="Past chats" kind="ghost" disabled={taken} />} items={[
              ...(chats ?? []).map((c) => ({ title: `${c.title} · ${day(c.updatedAt)}`, on: c.id === chat?.id, onClick: () => void run("Opening the chat", () => call("assistant.open", { team, id: c.id })) })),
              ...(chats?.length ? [] : [{ title: "No past chats yet", onClick: () => {} }]),
              ...(chat ? [{ title: "Delete this chat", danger: true, onClick: () => drop(chat.id) }] : []),
            ]} />
            <IconButton name="plus" title="New chat" kind="ghost" disabled={taken} onClick={fresh} />
            <IconButton name="xmark" title="Close" kind="ghost" onClick={() => setOpen(false)} />
          </header>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            {!chat?.view.length && !busy && (
              <div className="flex flex-1 flex-col justify-end gap-3">
                <p className="text-fg-2">Ask anything about climbOS or your tests, or tell me what to do. I’ll ask before anything that spends credit, sends, shares or deletes.</p>
                <div className="flex flex-wrap gap-2">{STARTERS.map((s) => <Button key={s} onClick={() => void send(s)}>{s}</Button>)}</div>
              </div>
            )}
            {chat?.view.map((m, i) => m.role === "user"
              ? <p key={i} className="max-w-[85%] self-end rounded-card bg-press px-3 py-2 whitespace-pre-wrap">{m.text}</p>
              : <div key={i} className="flex max-w-[95%] flex-col gap-1.5">
                  {m.did.length > 0 && <p className="flex flex-wrap gap-x-3 text-meta text-fg-2">{[...new Set(m.did)].map((d) => <span key={d} className="flex items-center gap-1"><Icon name="check" size={10} />{d}</span>)}</p>}
                  {m.text && <p className="whitespace-pre-wrap">{plain(m.text)}</p>}
                </div>)}
            {pending?.kind === "ask" && !busy && (
              <div className="flex flex-col gap-2 rounded-card border border-line-2 p-3">
                <p className="font-medium">{pending.question}</p>
                <div className="flex flex-wrap gap-2">{pending.options.map((o, k) => <Button key={o} kind={k === 0 ? "primary" : "secondary"} onClick={() => void send(o)}>{o}</Button>)}</div>
                <p className="text-meta text-fg-2">Or write your own answer below.</p>
              </div>
            )}
            {pending?.kind === "approve" && !busy && (
              <div className="flex flex-col gap-3 rounded-card border border-line p-3">
                <p className="flex items-center gap-2 text-meta font-medium text-fg-2"><Icon name="hand" size={11} />Needs your OK</p>
                <p>{pending.summary}</p>
                <div className="flex gap-2"><Button kind="primary" onClick={() => decide(true)}>Do it</Button><Button onClick={() => decide(false)}>Not now</Button></div>
              </div>
            )}
            {busy && <Waiting now text={`${busy}…`} />}
            {job && <ChatJob uuid={job.uuid} done={(j) => { const id = job.chat, go = (JSON.parse(j.result ?? "{}") as { go?: string }).go; setJob(null); void run("Opening the answer", () => call("assistant.open", { team, id })).then(() => { const to = ownPage(go); if (to && to !== path) router.push(to); }); }} />}
            {error && <Notice text={error} />}
            <div ref={end} />
          </div>
          {picker && <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line-2 px-3 pt-2.5 pb-0.5 text-meta text-fg-2">Done by{picker}</div>}
          <form className="flex shrink-0 items-end gap-2 border-t border-line-2 p-3" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
            <textarea ref={box} aria-label="Message" rows={1} maxLength={4000} value={text} placeholder={pending?.kind === "ask" ? "Your answer" : "Ask or tell climbOS what to do"} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(text); } }}
              className="max-h-32 min-h-8 flex-1 resize-none rounded-control border border-line bg-surface px-2.5 py-1.5 outline-offset-0 [field-sizing:content] placeholder:text-fg-3" />
            <IconButton name="arrow-right" title="Send" kind={typed ? "primary" : "secondary"} type="submit" disabled={!typed || taken} className={cx(!typed && "opacity-60")} />
          </form>
        </section>
      )}
    </>
  );
}
/** Claude sometimes marks words up; the chat shows plain text. */
const plain = (t: string) => t.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#+\s*/gm, "").replace(/`([^`]+)`/g, "$1");
