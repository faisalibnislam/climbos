// What the Mac app knows about chat apps on this Mac, and the plain words climbOS shows for it. Kept apart from React so it can be tested.

/** One chat app's latest call to climbOS since climbOS opened. `at` is in ms. */
export type ChatCall = {
  app: string; at: number; tool: string; version: string | null; /** A call is being answered right now, such as `next` waiting for the next question. */ busy: boolean;
  /** When this chat app last called check_connection. Missing from Mac apps before 1.7.1's review fixes. */ checked?: number | null;
};
/** A test that a chat app plays on this Mac, as the test helper sees it. */
export type ChatTestNow = { uuid: string; host: string; chat: boolean; question: number | null; since: number | null; researcher: boolean; visitor: number | null; visitors: number; paused: boolean; called: number | null };
export type MacChatStatus = { version: string; helper: string; apps: ChatCall[]; /** The chat apps on this Mac that have climbOS in their settings. Missing from older Mac apps. */ connected?: string[]; test: { test: ChatTestNow | null; back: boolean } | null };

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
  /** Show the line to paste and the button that opens the chat app. */
  needsChat: boolean;
  /** climbOS is waiting for the chat app, not working itself: the header says so instead of the engine's stage, without a moving bar. */
  waiting: boolean;
  /** Nothing has reached climbOS: also point to connecting the chat app. */
  notConnected: boolean;
};

/** The newest call from this chat app. Without `app`, the newest from any chat app; never another app's call in its place. */
export function lastCall(status: MacChatStatus | null, app?: string | null) {
  const apps = (status?.apps ?? []).filter((c) => !app || c.app === app);
  return [...apps].sort((a, b) => b.at - a.at)[0] ?? null;
}
/** The chat apps that can play a test here: those that called since climbOS opened, the latest first, then those that are set up for it. */
export const connectedIn = (status: MacChatStatus | null): string[] => [...new Set([...[...(status?.apps ?? [])].sort((a, b) => b.at - a.at).map((c) => c.app), ...(status?.connected ?? [])])];
const what = (t: ChatTestNow) => (t.researcher ? "the researcher’s question" : t.visitor ? `visitor ${t.visitor} of ${t.visitors}` : "the next step");
const link = (l: Omit<Link, "waiting" | "notConnected"> & Partial<Pick<Link, "waiting" | "notConnected">>): Link => ({ waiting: false, notConnected: false, ...l });

/**
 * What to say about a test a chat app plays, on the test's page in the Mac app.
 * `held` says the test is being played somewhere (its lease is live); `waitingSince` is when it last changed, for tests not playing here.
 */
export function describeChatTest(a: { app: string; uuid: string; status: MacChatStatus | null; now: number; waitingSince: number; held: boolean }): Link {
  const { app, status, now } = a, call = lastCall(status, app);
  if (!status) return link({ tone: "gray", title: `Played by ${app}`, detail: `Update climbOS for Mac to see whether ${app} is connected.`, needsChat: true });
  const t = status.test?.test?.uuid === a.uuid ? status.test.test : null;
  const heard = call ? `${app} last called ${ago(now - call.at)}${call.version ? `, helper ${call.version}` : ""}.` : `${app} hasn’t called climbOS since climbOS opened.`;
  if (!t) {
    if (a.held) return link({ tone: "gray", title: "Playing on another Mac", detail: "This test is being played on another Mac. Open it there to see the chat app.", needsChat: false });
    // Given back after the chat app went quiet, or not handed to this Mac yet: next_job picks it up.
    if (status.test?.back) return link({ tone: "amber", title: `${app} went quiet, so the test is waiting`, detail: `Nothing was answered for 10 minutes, often because the chat ended or reached its plan’s limit. Paste the line below to go on.`, needsChat: true, waiting: true });
    const quiet = !call || now - call.at > NOT_CONNECTED_AFTER;
    if (quiet && now - a.waitingSince > NOT_CONNECTED_AFTER) return link({ tone: "amber", title: `${app} hasn’t picked up this test`, detail: `${heard} Connect climbOS in ${app}, restart it, then paste the line below.`, needsChat: true, waiting: true, notConnected: !call });
    return link({ tone: "gray", title: `Waiting for ${app}`, detail: `Paste the line below into ${app}. ${heard}`, needsChat: true, waiting: true });
  }
  if (t.paused) return link({ tone: "gray", title: "Paused in climbOS", detail: heard, needsChat: false });
  if (t.question === null) {
    // climbOS is working (opening the browser, playing a step). Before the chat app has called at all, the line to paste is already shown.
    if (t.called === null) return link({ tone: "gray", title: `Getting the test ready for ${app}`, detail: `Paste the line below into ${app} now; it gets the first question as soon as it is ready.`, needsChat: true });
    const recent = call && (call.busy || now - call.at < STOPPED_AFTER);
    return link({ tone: recent ? "sage" : "gray", title: recent ? `${app} is connected` : "climbOS is working", detail: `climbOS is working on ${what(t)}. ${heard}`, needsChat: false });
  }
  const waited = now - (t.since ?? now);
  if (t.called === null) {
    if (waited < NOT_CONNECTED_AFTER) return link({ tone: "gray", title: `Waiting for ${app} to start`, detail: `Question ${t.question} is ready. Paste the line below into ${app}.`, needsChat: true, waiting: true });
    return link({ tone: "amber", title: `${app} hasn’t called climbOS (${lasting(waited)})`, detail: `Nothing has reached climbOS from a chat app for this test. ${heard} Check that climbOS is connected in ${app}, restart it, then paste the line below.`, needsChat: true, waiting: true, notConnected: true });
  }
  if (waited < STOPPED_AFTER) return link({ tone: "sage", title: `${call ? app : "The chat app"} is on question ${t.question}`, detail: `Answering ${what(t)}. ${heard}`, needsChat: false });
  return link({ tone: "amber", title: `${app} stopped answering (${lasting(waited)})`, detail: `Question ${t.question}, ${what(t)}, is still open. The chat may have ended or reached its plan’s limit. Paste the line below to go on.`, needsChat: true, waiting: true });
}

/** The connection line in Settings: which chat app called, when, and with which helper. */
export function describeConnection(status: MacChatStatus | null, now: number): { tone: Link["tone"]; title: string; detail: string } {
  if (!status) return { tone: "gray", title: "Unknown", detail: "Update climbOS for Mac to see which chat apps are connected." };
  const call = lastCall(status);
  if (!call) return { tone: "gray", title: "No chat app has called climbOS yet", detail: "Connect one below, restart it, then press Test connection." };
  return { tone: call.busy || now - call.at < STOPPED_AFTER ? "sage" : "gray", title: call.busy ? `${call.app} is connected and calling now` : `${call.app} called ${ago(now - call.at)}`, detail: `Last tool: ${call.tool}${call.version ? `. Helper ${call.version}` : ""}.` };
}
