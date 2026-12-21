import { describe, expect, test } from "vitest";
import { ago, describeChatTest, describeConnection, type ChatTestNow, type MacChatStatus } from "./chat-link";

const NOW = 1_800_000_000_000, uuid = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";
const playing = (t: Partial<ChatTestNow>): MacChatStatus => ({
  version: "1.7.1", helper: "/Applications/climbOS.app/Contents/Helpers/climbos-mcp", apps: [],
  test: { back: false, test: { uuid, host: "shop.com", chat: true, question: 1, since: NOW - 1000, researcher: true, visitor: null, visitors: 5, paused: false, called: null, ...t } },
});

describe("what the test page says about the chat app", () => {
  test("the owner's report: the test sits on its first question and no chat app ever called", () => {
    const l = describeChatTest({ app: "Claude Code", uuid, status: playing({ since: NOW - 5 * 60_000 }), now: NOW, waitingSince: NOW - 5 * 60_000 });
    expect(l).toMatchObject({ tone: "amber", title: "Claude Code hasn’t called climbOS (5 min)", needsChat: true, notConnected: true });
    expect(l.detail).toContain("No chat app has called climbOS since it opened");
  });
  test("just started: wait quietly and show the line to paste", () => {
    expect(describeChatTest({ app: "Claude Desktop", uuid, status: playing({}), now: NOW, waitingSince: NOW })).toMatchObject({ tone: "gray", title: "Waiting for Claude Desktop to start", needsChat: true, notConnected: false });
  });
  test("the chat app answers: say so, with the visitor and when it last called", () => {
    const s = { ...playing({ called: NOW - 3000, researcher: false, visitor: 2, question: 7, since: NOW - 4000 }), apps: [{ app: "Claude Code", at: NOW - 3000, tool: "act", version: "1.7.1", busy: false }] };
    const l = describeChatTest({ app: "Claude Code", uuid, status: s, now: NOW, waitingSince: NOW });
    expect(l).toMatchObject({ tone: "sage", title: "Claude Code is on question 7", needsChat: false });
    expect(l.detail).toBe("Claude Code is answering visitor 2 of 5. Claude Code last called just now, helper 1.7.1.");
  });
  test("a chat app that stops answering is named, with the open question", () => {
    const s = { ...playing({ called: NOW - 10 * 60_000, question: 4, since: NOW - 10 * 60_000 }), apps: [{ app: "ChatGPT", at: NOW - 10 * 60_000, tool: "answer", version: null, busy: false }] };
    expect(describeChatTest({ app: "ChatGPT", uuid, status: s, now: NOW, waitingSince: NOW })).toMatchObject({ tone: "amber", title: "ChatGPT stopped answering (10 min)", needsChat: true, notConnected: false });
  });
  test("climbOS's own work while the chat app waits on next", () => {
    const s = { ...playing({ called: NOW - 2000, question: null, since: null, researcher: false, visitor: 1 }), apps: [{ app: "Claude Code", at: NOW - 2000, tool: "next", version: "1.7.1", busy: true }] };
    expect(describeChatTest({ app: "Claude Code", uuid, status: s, now: NOW, waitingSince: NOW })).toMatchObject({ tone: "sage", title: "Claude Code is connected", needsChat: false });
  });
  test("a test that isn't playing on this Mac waits for next_job, and says so once nobody comes", () => {
    const none: MacChatStatus = { ...playing({}), test: { test: null, back: true } };
    expect(describeChatTest({ app: "Claude Code", uuid, status: none, now: NOW, waitingSince: NOW - 5000 })).toMatchObject({ tone: "gray", title: "Waiting for Claude Code" });
    expect(describeChatTest({ app: "Claude Code", uuid, status: none, now: NOW, waitingSince: NOW - 120_000 })).toMatchObject({ tone: "amber", title: "Claude Code hasn’t picked up this test", notConnected: true });
  });
  test("an older Mac app can't say, and the page says to update", () => {
    expect(describeChatTest({ app: "Claude Code", uuid, status: null, now: NOW, waitingSince: NOW }).detail).toContain("Update climbOS for Mac");
  });
});

test("Settings names the chat app that called last", () => {
  expect(describeConnection({ ...playing({}), apps: [] }, NOW).title).toBe("No chat app has called climbOS yet");
  expect(describeConnection({ ...playing({}), apps: [{ app: "Claude Desktop", at: NOW - 90_000, tool: "check_connection", version: "1.7.1", busy: false }] }, NOW)).toEqual({ tone: "sage", title: "Claude Desktop called 2 min ago", detail: "Last tool: check_connection. Helper 1.7.1." });
  expect([ago(2000), ago(42_000), ago(3 * 3_600_000)]).toEqual(["just now", "42 s ago", "3 h ago"]);
});
