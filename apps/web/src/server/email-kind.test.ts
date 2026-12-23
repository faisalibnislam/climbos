// People written or described for an email test are told it is about email; a website's requests stay as they were.
// The assistant starts email tests with a chat app only when the Mac app said it plays them. Nothing here reaches the cloud or Claude.
import { afterEach, describe, expect, test, vi } from "vitest";
import { Analyst, builtIn, KINDS } from "@climbos/engine";

vi.mock("server-only", () => ({}));
const saved = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("./cloud", () => ({
  CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } },
  env: () => "http://runner.invalid",
  cloud: vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "teams.get") return { use: { people: "claude-haiku-5-5" } };
    if (name === "runs.sets") return [{ id: "s1", name: "Shoppers", people: JSON.stringify(builtIn[0]!.people.slice(0, 2)) }];
    if (name === "localMcp.create") return "job1";
    if (name === "localMcp.save") { saved.push(args); return { uuid: "job1" }; }
    throw new Error(`Not reached in tests: ${name}`);
  }),
}));
const { readInput, queue } = await import("./chat-jobs");
const { describePeople, writePeople } = await import("./people");
const { startWho } = await import("./assistant");

afterEach(() => { saved.length = 0; vi.restoreAllMocks(); });
const who = { token: "t", team: "team1" as never };
/** The first question a queued job asks the chat app, as sent. */
const asked = () => String(saved.at(-1)?.question);

describe("people for an email test", () => {
  test("a chat app's job keeps the type of test, and only a type climbOS knows", () => {
    expect(readInput({ kind: "visitors", audience: "Shoppers", count: 3, type: "newsletter" })).toMatchObject({ type: "newsletter" });
    expect(readInput({ kind: "describe", set: "s1", type: "coldEmail" })).toMatchObject({ type: "coldEmail" });
    for (const type of ["website", "nonsense", 3, undefined]) {
      expect(readInput({ kind: "visitors", audience: "Shoppers", count: 3, type })).not.toHaveProperty("type");
      expect(readInput({ kind: "describe", set: "s1", type })).not.toHaveProperty("type");
    }
  });

  test("a chat app writes and describes them in an email's words; a website's job asks as before", async () => {
    await queue(who, { kind: "visitors", audience: "Shoppers", count: 2, type: "newsletter" }, "Claude Desktop");
    expect(asked()).toContain("deal with email");
    expect(asked()).not.toContain("use websites");
    await queue(who, { kind: "visitors", audience: "Shoppers", count: 2 }, "Claude Desktop");
    expect(asked()).toContain("use websites");
    await queue(who, { kind: "describe", set: "s1", type: "coldEmail" }, "Claude Desktop");
    expect(asked()).toContain("deal with email");
    await queue(who, { kind: "describe", set: "s1" }, "Claude Desktop");
    expect(asked()).toContain("use websites");
  });

  test("climbOS's own Claude gets the email kind, and a website's call has no kind at all", async () => {
    const write = vi.spyOn(Analyst.prototype, "people").mockResolvedValue([]), describe = vi.spyOn(Analyst.prototype, "describe").mockResolvedValue("About them");
    const signal = new AbortController().signal, people = builtIn[0]!.people.slice(0, 2);
    await writePeople("t", "team1", "Shoppers", 2, "m", signal, undefined, "newsletter");
    expect(write.mock.calls.at(-1)?.[4]).toBe(KINDS.newsletter);
    await writePeople("t", "team1", "Shoppers", 2, "m", signal);
    expect(write.mock.calls.at(-1)?.slice(4)).toEqual([undefined, undefined]);
    await describePeople("t", "team1", people, "m", signal, "coldEmail");
    expect(describe.mock.calls.at(-1)?.[1]).toBe(KINDS.coldEmail);
    await describePeople("t", "team1", people, "m", signal);
    expect(describe.mock.calls.at(-1)).toHaveLength(1);
  });
});

describe("the assistant on a chat app", () => {
  test("starts an email test only with the Mac app's word that it plays emails", () => {
    const w = { token: "t", team: "team1" as never, signal: new AbortController().signal, chat: "Claude Desktop" };
    expect(startWho({ ...w, macEmails: true })).toMatchObject({ place: "mac", macEmails: true });
    expect(startWho(w)).toMatchObject({ macEmails: false });
    expect(readInput({ kind: "assistant", chat: "c1", page: "/app", macEmails: true })).toMatchObject({ macEmails: true });
    expect(readInput({ kind: "assistant", chat: "c1", page: "/app" })).not.toHaveProperty("macEmails");
  });
});
