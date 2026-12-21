"use client";
// Local MCP in the Mac app: a chat app on this Mac (Claude Desktop, ChatGPT, Claude Code) does the AI work on the person's own plan.
// Only the Mac app shows any of it, and only to people staff switched it on for. In a browser every part here renders nothing.
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { describeChatTest, describeConnection, type MacChatStatus } from "@/lib/chat-link";
import { askMac, useMac, type ChatCheck, type ChatTarget } from "@/lib/mac";
import { Button, ButtonLink, Card, Copy, cx, Icon, Meter, Notice, Row, Select, Waiting } from "@/ui/kit";
import { useApp } from "./app";

export const CHAT_APPS = ["Claude Desktop", "ChatGPT", "Claude Code"] as const;
/** What to paste into the chat app so it picks up the work waiting in climbOS. It names the local server: the climbos.app connector has no next_job. */
export const CHAT_PROMPT = "Use the climbos-local tools: call next_job and do the work waiting in climbOS until it says nothing is waiting.";
/** What to paste into the chat app to prove it reaches climbOS. Starts nothing. */
export const CHECK_PROMPT = "Call check_connection from the climbos-local tools and tell me what it says.";
const SETTINGS = "/app/settings/connections";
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
export function ChatPrompt({ app, text = CHAT_PROMPT }: { app: string; text?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-control border border-line-2 bg-surface px-3 py-2">
      <code className="min-w-0 flex-1 truncate text-meta text-fg-2" title={text}>{text}</code>
      <Copy text={text} label={`Copy for ${app}`} />
    </div>
  );
}

/**
 * What the Mac app knows about chat apps, read every 1.5 s while shown: undefined until the first answer, null when this Mac app
 * is too old to say (it is then not asked again).
 */
export function useChatStatus(on = true) {
  const mac = useMac(), [status, setStatus] = useState<MacChatStatus | null | undefined>(undefined), [now, setNow] = useState(0);
  useEffect(() => {
    if (!mac || !on) return;
    let live = true, t: ReturnType<typeof setInterval> | undefined;
    const read = () => askMac("chatStatus", {}).then((s) => { if (live) { setStatus(s); setNow(Date.now()); } }, () => { if (live) { setStatus(null); setNow(Date.now()); clearInterval(t); } });
    void read();
    t = setInterval(read, 1500);
    return () => { live = false; clearInterval(t); };
  }, [mac, on]);
  return { status, now };
}

/** Opens the chat app. Claude Code runs inside Claude Desktop, so it opens that. */
export function OpenChat({ app, kind = "secondary" }: { app: string; kind?: "primary" | "secondary" }) {
  const { busy, act } = useAct(), [missing, setMissing] = useState(false);
  const open = () => void act(async () => { const ok = await askMac("openChat", { app }).catch(() => false); setMissing(!ok); });
  return <Button kind={kind} icon="arrow-up-right-from-square" disabled={busy || missing} onClick={open}>{missing ? `${app === "Claude Code" ? "Claude" : app} isn’t installed` : app === "Claude Code" ? "Open Claude" : `Open ${app}`}</Button>;
}

/** On a test a chat app plays, in the Mac app: whether the chat app reaches climbOS, what it is doing, and what to do when it doesn't. */
export function ChatLink({ app, uuid, waitingSince }: { app: string; uuid: string; /** When the test last changed, for tests not playing on this Mac. */ waitingSince: number }) {
  const { status, now } = useChatStatus();
  if (status === undefined) return <Waiting text={`Checking whether ${app} is connected…`} />;
  const l = describeChatTest({ app, uuid, status, now, waitingSince });
  return (
    <section aria-label={`${app} connection`} className={cx("flex flex-col gap-3 rounded-card border p-4", l.tone === "amber" ? "border-amber bg-amber-soft" : "border-line-2 bg-surface")}>
      <div className="flex flex-wrap items-center gap-3">
        <Icon name={l.tone === "sage" ? "circle-check" : l.tone === "amber" ? "triangle-exclamation" : "plug"} size={18} className={l.tone === "sage" ? "text-sage" : l.tone === "amber" ? "text-amber" : "text-fg-2"} />
        <div className="min-w-0 flex-1 basis-60">
          <p className="truncate font-medium">{l.title}</p>
          <p className="text-meta text-fg-2">{l.detail}</p>
        </div>
        {l.notConnected && <ButtonLink href={SETTINGS} icon="plug">Connect {app}</ButtonLink>}
        {l.needsChat && <OpenChat app={app} kind={l.notConnected ? "secondary" : "primary"} />}
      </div>
      {l.needsChat && <ChatPrompt app={app} />}
      {l.needsChat && <p className="text-meta text-fg-2">A chat app only calls climbOS when you ask it to in a chat. climbOS never switches to the paid API by itself.</p>}
    </section>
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

// Settings > API and apps, in the Mac app

const STATE: Record<ChatTarget["state"], { text: string; tone: "sage" | "amber" | "gray" }> = {
  connected: { text: "Connected", tone: "sage" }, outdated: { text: "Points to another copy of climbOS", tone: "amber" },
  missing: { text: "Not connected", tone: "gray" }, unreadable: { text: "Settings file can’t be read", tone: "amber" },
};
const HOW: Record<string, string> = {
  "Claude Desktop": "Quit and reopen Claude Desktop after connecting. climbOS shows under the tools button in a new chat.",
  "Claude Code": "Start a new Claude Code session after connecting. Its tools are named climbos-local.",
  ChatGPT: "ChatGPT’s desktop app reaches tools on this Mac through Codex, which reads ~/.codex/config.toml. Restart ChatGPT, then ask in a Codex chat. ChatGPT’s ordinary chats only reach servers on the internet.",
};

/** Connect chat apps on this Mac in one click, see which one called and when, and test the whole connection without spending anything. */
export function ChatApps() {
  const mac = useMac(), mcp = useLocalMcp(), [targets, setTargets] = useState<ChatTarget[] | null | undefined>(undefined), [turn, setTurn] = useState(0), { busy, error, act } = useAct();
  const [done, setDone] = useState<Record<string, string | null>>({}), [helper, setHelper] = useState("");
  const { status, now } = useChatStatus(Boolean(mac && mcp));
  useEffect(() => { if (mac && mcp) void askMac("chatTargets", {}).then(setTargets, () => setTargets(null)); }, [mac, mcp, turn]);
  useEffect(() => { if (mac && mcp) void askMac("info", {}).then((i) => setHelper(i.chatHelper), () => {}); }, [mac, mcp]);
  if (!mac || !mcp) return null;
  const line = describeConnection(status ?? null, now), apps = [...new Set((targets ?? []).map((t) => t.app))];
  const connect = (t: ChatTarget) => void act(async () => {
    const r = await askMac("connectChat", { target: t.id });
    setDone((d) => ({ ...d, [t.id]: typeof r === "object" ? r.backup : null }));
    setTurn((n) => n + 1);
  });
  return (
    <>
      <Card title="Chat apps on this Mac" note="A chat app does climbOS’s AI work on its own plan: tests, visitors, questions and the assistant. It uses no credit, and calls climbOS only when you ask it to in a chat.">
        {error && <div className="p-4"><Notice text={error} /></div>}
        <Row title={<span className="flex items-center gap-2"><Icon name={line.tone === "sage" ? "circle-check" : "plug"} size={14} className={line.tone === "sage" ? "text-sage" : "text-fg-2"} />{line.title}</span>} note={line.detail} />
        {status === undefined && <div className="px-4 py-3"><Waiting text="Asking climbOS which chat apps called…" /></div>}
      </Card>
      <TestConnection />
      {targets === undefined ? <Waiting text="Looking for chat apps on this Mac…" /> : targets === null ? (
        <Card title="Connect a chat app" note="Update climbOS for Mac to connect Claude Code, ChatGPT and Claude profiles in one click.">
          <Row title="Claude Desktop" note="Quit and reopen Claude Desktop after connecting."><Button kind="primary" disabled={busy} onClick={() => void act(async () => { await askMac("connectChat", { app: "claude" }); setDone({ claude: null }); })}>{done.claude !== undefined ? "Connected" : "Connect to Claude Desktop"}</Button></Row>
          {helper && <Row title="Any other chat app" note={`Add an MCP server named climbos-local that runs ${helper}`}><Copy text={helper} label="Copy command" /></Row>}
        </Card>
      ) : apps.map((app) => (
        <Card key={app} title={app} note={HOW[app]}>
          {targets.filter((t) => t.app === app).map((t) => {
            const st = STATE[t.state], backup = done[t.id];
            return (
              <Row key={t.id} title={<span className="flex flex-wrap items-center gap-2">{t.label}<span className={cx("text-meta", st.tone === "sage" ? "text-sage" : st.tone === "amber" ? "text-amber" : "text-fg-2")}>{st.text}</span></span>}
                note={<><span className="block truncate font-mono" title={t.path}>{t.path}</span>{t.note && <span className="block">{t.note}</span>}{backup && <span className="block">Copied the old file to {backup.split("/").at(-1)}.</span>}</>}>
                <Button kind={t.state === "connected" ? "secondary" : "primary"} disabled={busy || t.state === "unreadable"} onClick={() => connect(t)}>{t.state === "connected" ? "Connect again" : "Connect"}</Button>
                <Copy text={t.snippet} label="Copy settings" />
              </Row>
            );
          })}
        </Card>
      ))}
    </>
  );
}

type Step = { title: string; ok: boolean | null; note: string };
/** Proves each link in turn: the helper, this copy of climbOS listening, the account, then a real call from the chat app. Spends nothing. */
function TestConnection() {
  const [app, setApp] = useChatApp(), [check, setCheck] = useState<ChatCheck | null | undefined>(undefined), [from, setFrom] = useState<number | null>(null), [account, setAccount] = useState<boolean | null>(null);
  const { busy, error, act } = useAct(), { team } = useApp(), { status, now } = useChatStatus(from !== null);
  const heard = status?.apps.find((c) => c.at >= (from ?? Infinity) && c.tool === "check_connection") ?? status?.apps.find((c) => c.at >= (from ?? Infinity));
  const start = () => void act(async () => {
    setCheck(undefined); setAccount(null); setFrom(Date.now());
    setCheck(await askMac("checkChat", {}).catch(() => null));
    const s = await call("localMcp.status", { team }).catch(() => null);
    setAccount(Boolean(s?.on));
  });
  const steps: Step[] = from === null ? [] : [
    { title: "The helper chat apps start", ok: check === undefined ? null : Boolean(check?.helperOk), note: check === null ? "Update climbOS for Mac to test this part." : check?.helperOk ? `Answers with ${check.tools?.length ?? 0} tools, version ${check.helperVersion ?? "unknown"}.` : (check?.problem ?? "Checking…") },
    { title: "This climbOS listens for chat apps", ok: check === undefined ? null : Boolean(check?.listening && !check.otherApp), note: check?.otherApp ? `Another copy of climbOS answers chat apps: ${check.otherApp}. Quit it, then reopen this one.` : check?.listening ? "Yes." : check === undefined ? "Checking…" : "Nothing answers. Quit and reopen climbOS." },
    { title: "Your account may use chat apps", ok: account, note: account === null ? "Checking…" : account ? "Local MCP is on for you in this team." : "Local MCP isn’t on for you in this team. climbOS staff can turn it on in Admin." },
    { title: `${app} reaches climbOS`, ok: heard ? true : null, note: heard ? `${heard.app} called ${heard.tool} at ${new Date(heard.at).toLocaleTimeString()}.` : `Paste the line below into ${app}. This turns green when it calls${from !== null && now - from > 60_000 ? ". Nothing yet: check that climbOS is connected above and restart the chat app" : ""}.` },
  ];
  return (
    <Card title="Test connection" note="Checks every link from the chat app to climbOS. Starts no test and uses no credit.">
      {error && <div className="p-4"><Notice text={error} /></div>}
      <Row title="Chat app" note="The one you’ll paste the check into.">
        <Select label="Chat app" value={app} options={CHAT_APPS} title={(o) => o} onChange={setApp} />
        <Button kind="primary" disabled={busy} onClick={start}>{from === null ? "Test connection" : "Test again"}</Button>
      </Row>
      {steps.map((s) => (
        <Row key={s.title} title={<span className="flex items-center gap-2">{s.ok === null ? <span className="size-3.5 animate-pulse rounded-full bg-press" aria-label="Waiting" /> : <Icon name={s.ok ? "circle-check" : "circle-xmark"} size={14} className={s.ok ? "text-sage" : "text-red"} label={s.ok ? "Works" : "Doesn’t work"} />}{s.title}</span>} note={s.note} />
      ))}
      {from !== null && !heard && <div className="flex flex-col gap-2 px-4 py-3"><ChatPrompt app={app} text={CHECK_PROMPT} /><div><OpenChat app={app} /></div></div>}
    </Card>
  );
}
