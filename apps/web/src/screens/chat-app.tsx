"use client";
// Local MCP in the Mac app: a chat app on this Mac (Claude Desktop, ChatGPT, Claude Code) does the AI work on the person's own plan.
// Only the Mac app shows any of it, and only to people staff switched it on for. In a browser every part here renders nothing.
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { useMac } from "@/lib/mac";
import { Button, Copy, Meter, Notice, Select, Waiting } from "@/ui/kit";
import { useApp } from "./app";

export const CHAT_APPS = ["Claude Desktop", "ChatGPT", "Claude Code"] as const;
/** What to paste into the chat app so it picks up the work waiting in climbOS. */
export const CHAT_PROMPT = "Use climbOS: call next_job and do the work waiting there until it says nothing is waiting.";
const KEY = "climbos.chatApp";

/** Whether local MCP shows here: in the Mac app, with the switch on for this person and team. Null while unknown or off. */
export function useLocalMcp() {
  return useLocalMcpKnown().mcp;
}
/** The same, and whether it is known yet: in a browser at once, in the Mac app once the backend answered. */
function useLocalMcpKnown() {
  const mac = useMac(), { team } = useApp(), { data, error } = useData("localMcp.status", mac ? { team } : null, 30_000);
  return { mcp: mac && data?.on ? data : null, known: !mac || data !== undefined || error !== undefined };
}
/** The chat app the person last chose, kept on this Mac. */
export function useChatApp(): [string, (app: string) => void] {
  const [app, setApp] = useState<string>(CHAT_APPS[0]);
  useEffect(() => { const kept = localStorage.getItem(KEY); if (kept && (CHAT_APPS as readonly string[]).includes(kept)) setApp(kept); }, []);
  return [app, (a: string) => { setApp(a); localStorage.setItem(KEY, a); }];
}
/** "On climbOS credit" or "AI: Claude Desktop". `value` null means climbOS's own Claude. */
export function RunOn({ value, onChange, label = "Done by", also }: { value: string | null; onChange: (app: string | null) => void; label?: string; /** Another chat app to offer, such as the one that made a report. */ also?: string | null }) {
  const options = ["", ...new Set([...CHAT_APPS, ...(also ? [also] : [])])];
  return <Select label={label} value={value ?? ""} options={options} title={(o) => (o ? `AI: ${o}` : "climbOS")} note={(o) => (o ? "On your own plan, no credit" : "Uses the team’s credit")} onChange={(o) => onChange(o || null)} />;
}

/** The line to paste into the chat app, with a copy button. */
export function ChatPrompt({ app }: { app: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-control border border-line-2 bg-surface px-3 py-2">
      <code className="min-w-0 flex-1 truncate text-meta text-fg-2" title={CHAT_PROMPT}>{CHAT_PROMPT}</code>
      <Copy text={CHAT_PROMPT} label={`Copy for ${app}`} />
    </div>
  );
}

type Job = Awaited<ReturnType<typeof call<"chat.job">>>;
/** A job handed to the chat app: progress, the prompt to paste, and Cancel. Calls `done` once with the result. */
export function ChatJob({ uuid, done }: { uuid: string; done: (job: Job) => void }) {
  const { team } = useApp(), { data: job } = useData("chat.job", { team, uuid }, 2000), { busy, error, act } = useAct(), [told, setTold] = useState(false);
  useEffect(() => { if (job && !told && ["done", "failed", "cancelled"].includes(job.status)) { setTold(true); refresh("spending.list", "localMcp.status"); done(job); } }, [job, told, done]);
  if (!job) return <Waiting text="Handing it to the chat app…" />;
  if (job.status === "failed") return <Notice text={job.error ?? "The chat app couldn’t do it."} />;
  if (job.status === "cancelled") return <Notice tone="amber" text="Cancelled." />;
  if (job.status === "done") return <Notice tone="sage" text={`Done by ${job.app}.`} />;
  const going = job.status === "working";
  return (
    <div className="flex flex-col gap-2">
      {error && <Notice text={error} />}
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">{going && job.steps > 1 ? <Meter value={job.step} total={job.steps} label="Progress" /> : <Waiting text="" now />}</div>
        <Button size="small" disabled={busy} onClick={() => void act(async () => { await call("localMcp.cancel", { team, uuid }); refresh("chat.job"); })}>Cancel</Button>
      </div>
      <p className="text-meta text-fg-2">{going ? `${job.app} is on question ${job.step + 1}${job.steps > 1 ? ` of about ${job.steps}` : ""}.` : `Waiting for ${job.app}. Paste this into it:`}</p>
      {!going && <ChatPrompt app={job.app} />}
    </div>
  );
}

/** For a test a chat app plays: what it waits for, and the prompt that makes the chat app go on. */
export function ChatTestWaiting({ app, held }: { app: string; held: boolean }) {
  if (held) return null;
  return (
    <div className="flex flex-col gap-2 rounded-card border border-line-2 bg-surface p-4">
      <p className="font-medium">Waiting for {app}</p>
      <p className="text-meta text-fg-2">Paste this into {app} to start or go on. climbOS never switches to the paid API by itself.</p>
      <ChatPrompt app={app} />
    </div>
  );
}

/**
 * The "Done by" choice for one kind of work, shown only to people with local MCP who may start work. `chat` is null for climbOS's own Claude.
 * With `keep`, the choice is remembered on this Mac for that kind of work, and `known` says when it can be trusted (work that starts by itself waits for it).
 */
export function useChatChoice(keep?: string) {
  const { mcp, known: status } = useLocalMcpKnown(), [app, setApp] = useChatApp(), [on, setOn] = useState(false), [read, setRead] = useState(!keep), chat = mcp?.canStart && on ? app : null;
  useEffect(() => { if (keep) { setOn(localStorage.getItem(`${KEY}.${keep}`) === "on"); setRead(true); } }, [keep]);
  const picker = mcp?.canStart ? <RunOn value={chat} onChange={(a) => { setOn(a !== null); if (a) setApp(a); if (keep) localStorage.setItem(`${KEY}.${keep}`, a ? "on" : "off"); }} /> : null;
  return { chat, picker, known: status && read };
}
/** Queues work for the chat app. Returns the job's id, for `ChatJob`. */
export async function queueChat(team: Parameters<typeof call<"chat.queue">>[1]["team"], app: string, job: Record<string, unknown>) {
  const j = await call("chat.queue", { team, app, job });
  refresh("localMcp.status");
  return j.uuid;
}
