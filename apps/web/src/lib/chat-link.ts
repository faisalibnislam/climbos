// What the Mac app knows about chat apps on this Mac, and the plain words climbOS shows for it. Kept apart from React so it can be tested.

/** One chat app's latest call to climbOS since climbOS opened. `at` is in ms. */
export type ChatCall = { app: string; at: number; tool: string; version: string | null; /** A call is being answered right now, such as `next` waiting for the next question. */ busy: boolean };
/** A test that a chat app plays on this Mac, as the test helper sees it. */
export type ChatTestNow = { uuid: string; host: string; chat: boolean; question: number | null; since: number | null; researcher: boolean; visitor: number | null; visitors: number; paused: boolean; called: number | null };
export type MacChatStatus = { version: string; helper: string; apps: ChatCall[]; test: { test: ChatTestNow | null; back: boolean } | null };

/** A chat app that hasn't called this long after climbOS started waiting for it is probably not connected. */
export const NOT_CONNECTED_AFTER = 45_000;
/** A chat app that leaves a question open this long has probably stopped, often at its plan's limit or because the chat ended. */
export const STOPPED_AFTER = 3 * 60_000;

/** "12 s ago", "4 min ago". */
export function ago(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}
const lasting = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`; };

export type Link = {
  tone: "sage" | "amber" | "gray";
  /** One short line. */
  title: string;
  detail: string;
  /** climbOS waits for the chat app: show the line to paste and the button that opens it. */
  needsChat: boolean;
  /** Nothing has reached climbOS: also point to connecting the chat app. */
  notConnected: boolean;
};

/** The newest call from any chat app, the chosen one first. */
export function lastCall(status: MacChatStatus | null, app?: string | null) {
  const apps = status?.apps ?? [];
  return apps.filter((c) => c.app === app).sort((a, b) => b.at - a.at)[0] ?? [...apps].sort((a, b) => b.at - a.at)[0] ?? null;
}
const what = (t: ChatTestNow) => (t.researcher ? "the researcher’s question" : t.visitor ? `visitor ${t.visitor} of ${t.visitors}` : "the next step");

/**
 * What to say about a test a chat app plays, on the test's page in the Mac app.
 * `waitingSince` is when climbOS started waiting for the chat app as far as this page knows (the test's last change), for tests not playing here.
 */
export function describeChatTest(a: { app: string; uuid: string; status: MacChatStatus | null; now: number; waitingSince: number }): Link {
  const { app, status, now } = a, call = lastCall(status, app);
  if (!status) return { tone: "gray", title: `Played by ${app}`, detail: `Update climbOS for Mac to see whether ${app} is connected.`, needsChat: true, notConnected: false };
  const t = status.test?.test?.uuid === a.uuid ? status.test.test : null;
  const heard = call ? `${call.app} last called ${ago(now - call.at)}${call.version ? `, helper ${call.version}` : ""}.` : `No chat app has called climbOS since it opened.`;
  if (!t) {
    // Not playing on this Mac yet, or given back after the chat app went quiet: next_job picks it up.
    const waited = now - a.waitingSince, quiet = !call || now - call.at > NOT_CONNECTED_AFTER;
    if (quiet && waited > NOT_CONNECTED_AFTER) return { tone: "amber", title: `${app} hasn’t picked up this test`, detail: `${heard} Connect climbOS in ${app}, restart it, then paste the line below.`, needsChat: true, notConnected: !call };
    return { tone: "gray", title: `Waiting for ${app}`, detail: `Paste the line below into ${app}. ${heard}`, needsChat: true, notConnected: false };
  }
  if (t.paused) return { tone: "gray", title: "Paused in climbOS", detail: heard, needsChat: false, notConnected: false };
  if (call?.busy && t.question === null) return { tone: "sage", title: `${call.app} is connected`, detail: `climbOS is working on ${what(t)}; ${call.app} waits for it.`, needsChat: false, notConnected: false };
  if (t.question === null) {
    const recent = call && now - call.at < STOPPED_AFTER;
    return { tone: recent ? "sage" : "gray", title: recent ? `${call.app} is connected` : "climbOS is working", detail: `climbOS is working on ${what(t)}. ${heard}`, needsChat: false, notConnected: false };
  }
  const waited = now - (t.since ?? now);
  if (t.called === null) {
    if (waited < NOT_CONNECTED_AFTER) return { tone: "gray", title: `Waiting for ${app} to start`, detail: `Question ${t.question} is ready. Paste the line below into ${app}.`, needsChat: true, notConnected: false };
    return { tone: "amber", title: `${app} hasn’t called climbOS (${lasting(waited)})`, detail: `Nothing has reached climbOS from ${app} for this test. ${heard} Check that climbOS is connected in ${app}, restart it, then paste the line below.`, needsChat: true, notConnected: true };
  }
  if (waited < STOPPED_AFTER) return { tone: "sage", title: `${app} is on question ${t.question}`, detail: `${app} is answering ${what(t)}. ${heard}`, needsChat: false, notConnected: false };
  return { tone: "amber", title: `${app} stopped answering (${lasting(waited)})`, detail: `Question ${t.question}, ${what(t)}, is still open. The chat may have ended or reached its plan’s limit. Paste the line below to go on.`, needsChat: true, notConnected: false };
}

/** The connection line in Settings: which chat app called, when, and with which helper. */
export function describeConnection(status: MacChatStatus | null, now: number): { tone: Link["tone"]; title: string; detail: string } {
  if (!status) return { tone: "gray", title: "Unknown", detail: "Update climbOS for Mac to see which chat apps are connected." };
  const call = lastCall(status);
  if (!call) return { tone: "gray", title: "No chat app has called climbOS yet", detail: "Connect one below, restart it, then press Test connection." };
  return { tone: call.busy || now - call.at < STOPPED_AFTER ? "sage" : "gray", title: call.busy ? `${call.app} is connected and calling now` : `${call.app} called ${ago(now - call.at)}`, detail: `Last tool: ${call.tool}${call.version ? `. Helper ${call.version}` : ""}.` };
}
