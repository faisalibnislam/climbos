"use client";
// Local MCP in the Mac app: a chat app on this Mac (Claude Desktop, ChatGPT, Claude Code) does the AI work on the person's own plan.
// Only the Mac app shows any of it, and only to people staff switched it on for. In a browser every part here renders nothing.
import { useEffect, useState } from "react";
import { call, refresh, useAct, useData } from "@/lib/call";
import { connectedIn, describeConnection, type Link, type MacChatStatus } from "@/lib/chat-link";
import { about } from "@/lib/format";
import { askMac, useMac, type ChatCheck, type ChatTarget } from "@/lib/mac";
import { Button, ButtonLink, Card, Copy, cx, Icon, Menu, Meter, Notice, Row, Select, Tip, Waiting } from "@/ui/kit";
import { useApp } from "./app";

export const CHAT_APPS = ["Claude Desktop", "ChatGPT", "Claude Code"] as const;
/** What to paste into the chat app so it picks up the work waiting in climbOS. It names the local server: the climbos.app connector has no next_job. */
export const CHAT_PROMPT = "Use the climbos-local tools: call next_job and do the work waiting in climbOS until it says nothing is waiting.";
/** What to paste into the chat app to prove it reaches climbOS. Starts nothing. */
export const CHECK_PROMPT = "Call check_connection from the climbos-local tools and tell me what it says.";
/** What 1.7.0's Connect wrote: the helper as "climbos", in Claude Desktop's usual settings only. */
const OLD_PROMPT = "Use climbOS on this Mac: call next_job and do the work waiting there until it says nothing is waiting.";
const SETTINGS = "/app/settings/connections";
const KEY = "climbos.chatApp";

/** Whether local MCP shows here: in the Mac app, with the switch on for this person and team. Null while unknown or off. */
export function useLocalMcp() {
  return useLocalMcpKnown().mcp;
}
/** The same, and whether it is known yet: in a browser at once, in the Mac app once the backend answered. */
export function useLocalMcpKnown() {
  const mac = useMac(), { team } = useApp(), { data, error } = useData("localMcp.status", mac ? { team } : null, 30_000);
  return { mcp: mac && data?.on ? data : null, known: !mac || data !== undefined || error !== undefined, /** Whether this Mac may play the team’s tests. */ here: mac && data?.mac !== false };
}
/** The chat app the person last chose, kept on this Mac. */
export function useChatApp(): [string, (app: string) => void] {
  const [app, setApp] = useState<string>(CHAT_APPS[0]);
  useEffect(() => { const kept = localStorage.getItem(KEY); if (kept && (CHAT_APPS as readonly string[]).includes(kept)) setApp(kept); }, []);
  return [app, (a: string) => { setApp(a); localStorage.setItem(KEY, a); }];
}
/** "On climbOS credit" or "AI: Claude Desktop". `value` null means climbOS's own Claude. */
export function RunOn({ value, onChange, label = "Done by", also, apps = CHAT_APPS }: { value: string | null; onChange: (app: string | null) => void; label?: string; /** Another chat app to offer, such as the one that made a report. */ also?: string | null; /** The chat apps to offer. */ apps?: readonly string[] }) {
  const options = ["", ...new Set([...apps, ...(also ? [also] : [])])];
  return <Select label={label} value={value ?? ""} options={options} title={(o) => (o ? `AI: ${o}` : "climbOS")} note={(o) => (o ? "On your own plan, no credit" : "Uses the team’s credit")} onChange={(o) => onChange(o || null)} />;
}

/**
 * Whether this Mac app has 1.7.1's chat app tools (`chatStatus`, `chatTargets`, Connect as climbos-local). Asked once per page load.
 * Undefined until known, and always false in a browser.
 */
let knows: Promise<boolean> | null = null;
export function useNewMac() {
  const mac = useMac(), [is, setIs] = useState<boolean | undefined>(undefined);
  useEffect(() => { if (!mac) return; knows ??= askMac("chatStatus", {}).then(() => true, () => false); void knows.then(setIs); }, [mac]);
  return mac ? is : false;
}

/** The line to paste into the chat app, with a copy button. With an older Mac app, the line that fits what its Connect wrote. */
export function ChatPrompt({ app, text }: { app: string; text?: string }) {
  const fresh = useNewMac(), line = text ?? (fresh === false ? OLD_PROMPT : CHAT_PROMPT);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-control border border-line-2 bg-surface px-3 py-2">
      <Tip text={line}><code className="min-w-0 flex-1 truncate text-meta text-fg-2" tabIndex={0}>{line}</code></Tip>
      <Copy text={line} label={`Copy for ${app}`} />
    </div>
  );
}

/**
 * What the Mac app knows about chat apps, read every 1.5 s while `on`: undefined until the first answer, null when this Mac app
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

/** The chat apps that are connected to this Mac, the one to use first. Undefined while the Mac app is asked, and none in a browser. */
export function useConnected(on = true): string[] | undefined {
  const mac = useMac(), [apps, setApps] = useState<string[] | undefined>(undefined);
  useEffect(() => { if (mac && on) void askMac("chatStatus", {}).then((s) => setApps(connectedIn(s)), () => setApps([])); }, [mac, on]);
  return mac && on ? apps : NONE;
}
const NONE: string[] = [];

type Opener = { id: string; name: string; best: boolean };
/**
 * Opens the chat app. For Claude it opens the Claude that has climbOS: the launcher of that profile when there is one, and a
 * choice when several could be meant. Claude Code runs inside Claude, so it opens Claude too. The button names what it opens.
 */
export function OpenChat({ app, kind = "secondary" }: { app: string; kind?: "primary" | "secondary" }) {
  const { busy, error, act } = useAct(), [openers, setOpeners] = useState<Opener[] | null | undefined>(undefined), [opened, setOpened] = useState<string | null>(null);
  useEffect(() => { void askMac("chatOpeners", { app }).then(setOpeners, () => setOpeners(null)); }, [app]);
  const open = (o: Opener | null) => void act(async () => {
    const name = await askMac("openChat", o ? { app, opener: o.id } : { app });
    if (!name) throw new Error(`${o?.name ?? app} couldn’t be opened.`);
    setOpened(typeof name === "string" ? name : o?.name ?? app);
  });
  const best = openers?.filter((o) => o.best) ?? [], label = (name: string) => (opened === name ? `${name} is open` : `Open ${name}`);
  if (!openers) return null;  // unknown yet, or a 1.7.0 Mac app, which can't open chat apps
  if (!openers.length) return <Button kind={kind} disabled>{app === "ChatGPT" ? "ChatGPT" : "Claude"} isn’t installed</Button>;
  return (
    <>
      {error && <span className="text-meta text-red">{error}</span>}
      {best.length === 1 ? <Button kind={kind} icon="arrow-up-right-from-square" disabled={busy} onClick={() => open(best[0]!)}>{label(best[0]!.name)}</Button>
        : <Menu trigger={<Button kind={kind} icon="arrow-up-right-from-square" disabled={busy}>Open which Claude?</Button>} items={(best.length ? best : openers).map((o) => ({ title: label(o.name), onClick: () => open(o) }))} />}
    </>
  );
}

/** On a test a chat app plays, in the Mac app: whether the chat app reaches climbOS, what it is doing, and what to do when it doesn't. */
export function ChatLink({ app, link: l }: { app: string; link: Link }) {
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
      {l.needsChat && <p className="truncate text-meta text-fg-2">A chat app calls climbOS only when asked in a chat. climbOS never switches to the paid API.</p>}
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
/** Remembered in place of a chat app when climbOS itself was chosen. */
const CLIMBOS = "climbOS";
/**
 * The same for work that waits in climbOS for whoever does it: a desk tool's result, the draft of a brief. It is offered only with a chat app connected to this Mac, and then the first of them does it until the person chooses, as in New test.
 * With `keep` that choice is remembered on this Mac. For work that is tried again `was` is who had it, null for climbOS, and that stays so. Nothing that takes credits may start before `sure`.
 */
export function useChatOffer({ keep, was }: { keep?: string; was?: string | null }) {
  const { mcp, known } = useLocalMcpKnown(), may = Boolean(mcp?.canStart), connected = useConnected(may), [picked, setPicked] = useState<string | null | undefined>(undefined);
  useEffect(() => { const kept = keep && localStorage.getItem(`${KEY}.${keep}`); if (kept) setPicked((now) => now ?? (kept === CLIMBOS ? null : kept)); }, [keep]);
  const apps = may ? (connected ?? []) : [], first = apps[0] ?? null, wanted = picked !== undefined ? picked : was !== undefined ? was : first, chat = wanted === null || !first ? null : apps.includes(wanted) ? wanted : first;
  const choose = (app: string | null) => { setPicked(app); if (keep) localStorage.setItem(`${KEY}.${keep}`, app ?? CLIMBOS); };
  return { chat, sure: known && (!may || connected !== undefined), picker: first ? (label?: string) => <RunOn label={label} value={chat} apps={apps} onChange={choose} /> : null };
}
/**
 * Work that waits in climbOS while a chat app does it. Its own person sees in the Mac app what to paste and how far it is. Anybody else, and a browser, only sees that it isn't done, with a way to stop it for those who may.
 * `having` goes on from "Mia is having".
 */
export function HeldByChat({ job, app, having, stop, changed }: { job: { uuid: string; mine: boolean; by: string | null; mayStop: boolean }; app: string; having: string; stop: () => Promise<unknown>; changed: () => void }) {
  const mcp = useLocalMcp(), { busy, error, act } = useAct();
  if (mcp && job.mine) return (
    <div className="flex flex-col gap-3">
      <ChatJob key={job.uuid} uuid={job.uuid} done={changed} />
      <div className="flex flex-wrap items-center gap-3"><OpenChat app={app} /></div>
      <p className="text-pretty text-meta text-fg-2">You can leave this page. It waits until {app} calls, and never goes on for credits by itself.</p>
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      <Waiting now text={job.mine ? "You started this on another device, and it goes on there." : `${job.by ?? "Somebody in your team"} is having ${having}. It shows here once it is ready.`} />
      {job.mayStop && <div><Button disabled={busy} onClick={() => void act(async () => { await stop(); changed(); })}>{busy ? "Stopping…" : "Stop"}</Button></div>}
      {error && <Notice text={error} />}
    </div>
  );
}
/**
 * Another try of such work, by whoever had it (`was`, null for climbOS). `by` goes along with the try: what a chat app was doing never goes on for credits unless that is chosen here, or said with its price where there is no choice.
 * `pays` says that the price is to be asked for, and `choice` is drawn above the button.
 */
export function useAgainBy(was: string | null) {
  const { chat, sure, picker } = useChatOffer({ was }), pays = sure && !chat && (was !== null || picker !== null);
  const choice = (cost: number | undefined) => (
    <>
      {picker && <div className="flex items-center justify-between gap-4"><span className="font-medium">Done by</span>{picker()}</div>}
      {chat ? <p className="text-meta text-fg-2">{chat} does it on your own plan. No credits are used.</p> : pays && <p className="text-meta text-fg-2">{cost === undefined ? "Working out the cost" : `It takes ${about(cost)}.`}</p>}
    </>
  );
  return { by: chat ? { chat } : was ? { credit: true as const } : {}, sure, pays, choice };
}
/** Why such work stopped. A browser isn't told of chat apps. */
export const whyStopped = (error: string | null, chat: string | null, mac: boolean) => (error && (mac || !chat || !(error.includes(chat) || /chat app|Mac app|Local MCP/.test(error))) ? error : "This stopped before it was done.");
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
/** One line under each chat app. */
const HOW: Record<string, string> = {
  "Claude Desktop": "Quit that Claude before you connect, then open it again: it can rewrite this file while open.",
  "Claude Code": "Uses Claude Code’s own add command when it is installed. Start a new session after connecting.",
  ChatGPT: "Works in ChatGPT’s Codex chats, which read this file. Its ordinary chats only reach servers on the internet.",
};

/** Connect chat apps on this Mac in one click, see which one called and when, and test the whole connection without spending anything. */
export function ChatApps() {
  const mac = useMac(), mcp = useLocalMcp(), [targets, setTargets] = useState<ChatTarget[] | null | undefined>(undefined), [turn, setTurn] = useState(0), { busy, error, act } = useAct();
  const [done, setDone] = useState<Record<string, { backup: string | null; how: string; running: boolean }>>({}), [helper, setHelper] = useState("");
  const { status, now } = useChatStatus(Boolean(mac && mcp));
  useEffect(() => { if (mac && mcp) void askMac("chatTargets", {}).then(setTargets, () => setTargets(null)); }, [mac, mcp, turn]);
  // A running chat app can rewrite its settings after a connect: read them again every 10 s and whenever the window comes back.
  useEffect(() => {
    if (!mac || !mcp) return;
    const again = () => setTurn((n) => n + 1), t = setInterval(again, 10_000);
    addEventListener("focus", again);
    return () => { clearInterval(t); removeEventListener("focus", again); };
  }, [mac, mcp]);
  useEffect(() => { if (mac && mcp) void askMac("info", {}).then((i) => setHelper(i.chatHelper), () => {}); }, [mac, mcp]);
  if (!mac || !mcp) return null;
  const line = describeConnection(status ?? null, now), apps = [...new Set((targets ?? []).map((t) => t.app))];
  const connect = (t: ChatTarget) => void act(async () => {
    const r = await askMac("connectChat", { target: t.id });
    setDone((d) => ({ ...d, [t.id]: typeof r === "object" ? { backup: r.backup, how: r.how ?? "file", running: t.running ?? false } : { backup: null, how: "file", running: false } }));
    setTurn((n) => n + 1);
  });
  const after = (t: ChatTarget) => {
    const d = done[t.id];
    if (!d) return t.running ? "This Claude is open. Quit it first, connect, then open it again." : null;
    if (t.state !== "connected") return "The chat app changed the file back. Quit it, then connect again.";
    const how = d.how === "cli" ? "Added with Claude Code’s own command." : d.how === "unchanged" ? "Already connected." : "Added to the file.";
    return `${how}${d.backup ? ` Copied the old file first (${d.backup.split("/").at(-1)}).` : ""}${d.running || t.running ? " Quit and reopen this Claude; climbOS checks the file every 10 s." : ""}`;
  };
  return (
    <>
      <Card title="Chat apps on this Mac" note="They do climbOS’s AI work on your own plan, with no credit, when you ask them to in a chat.">
        {error && <div className="p-4"><Notice text={error} /></div>}
        <Row title={<span className="flex items-center gap-2"><Icon name={line.tone === "sage" ? "circle-check" : "plug"} size={14} className={line.tone === "sage" ? "text-sage" : "text-fg-2"} />{line.title}</span>} note={line.detail} />
        {status === undefined && <div className="px-4 py-3"><Waiting text="Asking climbOS which chat apps called…" /></div>}
      </Card>
      <TestConnection />
      {targets === undefined ? <Waiting text="Looking for chat apps on this Mac…" /> : targets === null ? (
        <Card title="Connect a chat app" note="Update climbOS for Mac to connect Claude Code, ChatGPT and Claude profiles.">
          <Row title="Claude Desktop" note="Adds climbOS to Claude Desktop’s usual settings as “climbos”. Quit and reopen Claude after."><Button kind="primary" disabled={busy} onClick={() => void act(async () => { await askMac("connectChat", { app: "claude" }); setDone({ claude: { backup: null, how: "file", running: false } }); })}>{done.claude ? "Connected" : "Connect to Claude Desktop"}</Button></Row>
          {helper && <Row title="Any other chat app" note="Add an MCP server that runs this command."><Copy text={helper} label="Copy command" /></Row>}
        </Card>
      ) : apps.map((app) => (
        <Card key={app} title={app} note={HOW[app]}>
          {targets.filter((t) => t.app === app).map((t) => {
            const st = STATE[t.state], note = after(t);
            return (
              <Row key={t.id} title={<span className="flex flex-wrap items-center gap-2">{t.label}<span className={cx("text-meta", st.tone === "sage" ? "text-sage" : st.tone === "amber" ? "text-amber" : "text-fg-2")}>{st.text}</span>{t.running && <span className="text-meta text-amber">Open now</span>}</span>}
                note={<><Tip text={t.path}><span className="block truncate font-mono" tabIndex={0}>{t.path}</span></Tip>{t.note && <span className="block">{t.note}</span>}{note && <span className="block">{note}</span>}</>}>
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
/** Proves each link in turn: the helper, this copy of climbOS listening, the account, then a real call from the chosen chat app. Spends nothing. */
function TestConnection() {
  const [app, setApp] = useChatApp(), [check, setCheck] = useState<ChatCheck | null | undefined>(undefined), [from, setFrom] = useState<number | null>(null), [account, setAccount] = useState<boolean | null>(null);
  const { busy, error, act } = useAct(), { team } = useApp(), { status, now } = useChatStatus(from !== null);
  // Only a check_connection from this very chat app counts: another app's call proves nothing about this one.
  const heard = from === null ? undefined : status?.apps.find((c) => c.app === app && (c.checked ?? (c.tool === "check_connection" ? c.at : 0)) >= from);
  const start = () => void act(async () => {
    setCheck(undefined); setAccount(null); setFrom(Date.now());
    setCheck(await askMac("checkChat", {}).catch(() => null));
    const s = await call("localMcp.status", { team }).catch(() => null);
    setAccount(Boolean(s?.on));
  });
  const steps: Step[] = from === null ? [] : [
    { title: "The helper chat apps start", ok: check === undefined ? null : Boolean(check?.helperOk), note: check === null ? "Update climbOS for Mac to test this part." : check?.helperOk ? `Answers with ${check.tools?.length ?? 0} tools, version ${check.helperVersion ?? "unknown"}.` : (check?.problem ?? "Checking…") },
    { title: "This climbOS listens for chat apps", ok: check === undefined ? null : Boolean(check?.listening && !check.otherApp), note: check?.otherApp ? `Another climbOS answers chat apps (${check.otherApp}). Quit it, then reopen this one.` : check?.listening ? "Yes." : check === undefined ? "Checking…" : "Nothing answers. Quit and reopen climbOS." },
    { title: "Your account may use chat apps", ok: account, note: account === null ? "Checking…" : account ? "Local MCP is on for you in this team." : "Local MCP isn’t on for you in this team. climbOS staff can turn it on in Admin." },
    { title: `${app} reaches climbOS`, ok: heard ? true : check === null ? false : null, note: heard ? `${app} called check_connection at ${new Date(heard.checked ?? heard.at).toLocaleTimeString()}.` : check === null ? "Update climbOS for Mac to test this part." : `Paste the line below into ${app}.${now - from! > 60_000 ? " Nothing yet: connect it below and restart it." : ""}` },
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
      {from !== null && !heard && check !== null && <div className="flex flex-col gap-2 px-4 py-3"><ChatPrompt app={app} text={CHECK_PROMPT} /><div className="flex flex-wrap items-center gap-2"><OpenChat app={app} /></div></div>}
    </Card>
  );
}
