// @vitest-environment happy-dom
// With a chat app chosen in the Mac app, it says who fits a test, translates a report and does "Fix and test again". Nothing paid is asked for, and without a chat app everything is as before.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Finding } from "@climbos/engine";
import { clear, click, draw, said } from "./dom.fixture";

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const at = vi.hoisted(() => ({ mac: true, local: { on: true, canStart: true, seen: null, waiting: 0 } as unknown, connected: ["Claude Desktop"], calls: [] as { fn: string; args: Record<string, unknown> }[], answers: {} as Record<string, unknown>, job: null as Record<string, unknown> | null, played: [] as string[], went: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (to: string) => { at.went.push(to); } }) }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => (at.mac ? { version: "9", emails: true } : null), playHere: async (_: string, uuid: string) => { at.played.push(uuid); }, askMac: async () => ({ version: "9", helper: "", apps: [], connected: at.connected, test: null }) }));
vi.mock("@/lib/call", async (original) => {
  const { useSyncExternalStore } = await import("react"); let n = 0; const heard = new Set<() => void>();
  return { ...(await original<object>()), refresh: () => { n++; heard.forEach((l) => l()); }, call: async (fn: string, args: Record<string, unknown>) => { at.calls.push({ fn, args }); if (fn === "chat.queue") { const uuid = `job-${at.calls.length}`; at.job = { uuid, app: args.app, status: "waiting", step: 0, steps: 1, result: null, error: null }; return at.job; } return structuredClone(at.answers[fn] ?? null); },
    useData: (fn: string, args: unknown) => { useSyncExternalStore((l) => { heard.add(l); return () => heard.delete(l); }, () => n); return { data: args ? (({ "localMcp.status": at.local, "chat.job": at.job, "report.translate": at.answers.translated, "afterwards.languages": [] }) as Any)[fn] : undefined, error: undefined }; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { staff: false } }) }));
const { refresh } = await import("@/lib/call"), { SuggestedAudiences, useSuggestion } = await import("./new-test-suggest"), { FixAgain, written } = await import("./fix-again"), { Translate } = await import("./after");

const paused = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); }), asked = (fn: string) => at.calls.filter((c) => c.fn === fn).map((c) => c.args);
/** The chat app is done with the job that waits. */
const answers = async (result: unknown) => { at.job = { ...at.job, status: "done", result: JSON.stringify(result) }; await act(async () => refresh("chat.job")); await paused(); };
beforeEach(() => { Object.assign(at, { mac: true, local: { on: true, canStart: true, seen: null, waiting: 0 }, connected: ["Claude Desktop"], answers: {}, job: null }); at.calls.length = at.played.length = at.went.length = 0; localStorage.clear(); written.drop("t1", "r1", "F1"); });
afterEach(clear);

describe("who fits a test", () => {
  const got = { offers: "Jackets", picks: [{ id: "g1", why: "They walk" }], fresh: { name: "Walkers", who: "People who walk", why: "Closest" }, about: "", tested: {}, traffic: false };
  const made: string[] = [];
  function Card({ host, chat }: { host: string; chat: string | null }) {
    const of = { host, type: "website" as const, url: `https://${host}` }, { got, ask, done } = useSuggestion("t1" as never, of, true, chat);
    return <SuggestedAudiences team={"t1" as never} of={of} got={got} ask={ask} sets={[{ id: "g1", name: "Regulars", people: [1] }]} chosen={[]} onChoose={() => {}} onMade={(id) => { made.push(id); }} cost={() => 1} many="visitors" chat={chat} done={done} />;
  }
  test("is asked of the chat app when the person says so, and never paid for", async () => {
    await draw(<Card host="a.example" chat="Claude Desktop" />); await paused();
    expect(asked("people.suggestion")).toHaveLength(1); expect(asked("chat.queue")).toEqual([]);
    await click("button", "Ask Claude Desktop"); await paused();
    expect(asked("chat.queue")[0]).toMatchObject({ app: "Claude Desktop", job: { kind: "suggest", host: "a.example" } }); expect(said()).toContain("Waiting for Claude Desktop.");
    await answers(got); expect(said()).toContain("They walk"); expect(said()).toContain("Claude Desktop writes them on your own plan.");
    // It writes the new group as well.
    await click("button", "Write 25 people"); await paused();
    expect(asked("chat.queue")[1]).toMatchObject({ job: { kind: "visitors", audience: "People who walk", count: 25, name: "Walkers", about: "People who walk" } });
    await answers({ set: "g9" }); expect(made).toEqual(["g9"]); expect(asked("people.suggested")[0]).toMatchObject({ id: "g9" });
    expect([asked("people.suggest"), asked("people.write")]).toEqual([[], []]);
  });
  test("comes at once when it was kept, and is asked for by itself without a chat app", async () => {
    at.answers["people.suggestion"] = got; await draw(<Card host="b.example" chat="Claude Desktop" />); await paused(); expect(said()).toContain("They walk");
    await clear(); at.answers["people.suggest"] = got; await draw(<Card host="c.example" chat={null} />); await paused(); expect(asked("people.suggest")).toHaveLength(1);
  });
});

test("a report is translated by the chat app, without credits", async () => {
  at.answers.translated = { ready: false, cost: 0.5 }; localStorage.setItem("climbos.chatApp", "Claude Desktop");
  await draw(<Translate uuid="r1" host="shop.example" onClose={() => {}} />); await paused(); expect(said()).toContain("It takes about 50 credits.");
  await click("combobox", "Done by"); await act(async () => { await new Promise((r) => setTimeout(r, 40)); }); await click("option", /Claude Desktop/); await paused();
  expect(said()).toContain("Claude Desktop does it on your own plan. No credits are used."); await click("button", "Translate to Spanish"); await paused();
  expect(asked("chat.queue")[0]).toMatchObject({ job: { kind: "translate", uuid: "r1", language: "es" } }); expect(asked("report.translate")).toEqual([]);
});

describe("Fix and test again", () => {
  const options = { original: { subject: "Newsletter #12", preview: "Hello" }, options: [{ subject: "Spring jackets", preview: "Three new", why: "Says what is inside." }], set: "s1", kept: true, more: 0, people: 5, limit: { each: 0.5, total: 1, low: true }, estimate: 2 };
  const open = async (chat: string | null = null) => { await draw(<FixAgain uuid="r1" finding={{ id: "F1", part: "subject" } as Finding} chat={chat} onClose={() => {}} />); await paused(); };
  test("is written and played by the connected chat app, whatever the credits", async () => {
    Object.assign(at.answers, { "tests.subjectOptions": options, "tests.compareSubjects": { uuid: "v1", pair: "v1" } }); await open();
    expect(asked("chat.queue")[0]).toMatchObject({ job: { kind: "rewrite", what: "subject", uuid: "r1", finding: "F1" } }); expect(asked("tests.subjectOptions")).toEqual([]);
    const job = at.job!.uuid; await answers({ options: options.options });
    expect(asked("tests.subjectOptions")).toEqual([{ team: "t1", uuid: "r1", finding: "F1", job }]);
    expect(said()).toContain("Claude Desktop plays them on this Mac, one after another."); expect(said()).toContain("Takes no credits and replaces this one."); expect(said()).not.toContain("is too low");
    await click("button", "Start"); await paused();
    expect(asked("tests.compareSubjects")[0]).toMatchObject({ chat: "Claude Desktop", macEmails: true }); expect(asked("tests.compareSubjects")[0]).not.toHaveProperty("credit");
    expect([at.played, at.went]).toEqual([["v1"], ["/app/compare/v1"]]);
  });
  test("is climbOS's work at once where no chat app is connected, and in a browser", async () => {
    at.answers["tests.subjectOptions"] = options; at.connected = []; await open(); expect([asked("chat.queue"), asked("tests.subjectOptions").length]).toEqual([[], 1]);
    await clear(); written.drop("t1", "r1", "F1"); at.calls.length = 0; at.mac = false; at.local = undefined; await open("ChatGPT");
    expect([asked("chat.queue"), asked("tests.subjectOptions").length]).toEqual([[], 1]); expect(said()).toContain("ChatGPT made this report, so these take the team’s credits.");
  });
});
