// Suggested audiences on the server: what is asked, when it is paid for, and what is remembered. Nothing here reaches Claude, the cloud or the internet.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { builtIn, type Brain, type Request } from "@climbos/engine";

vi.mock("server-only", () => ({}));
vi.mock("./cloud", () => ({ CloudError: class CloudError extends Error { constructor(public code: string, message: string) { super(message); } }, cloud: vi.fn(), env: () => "https://runner.test" }));
const at = vi.hoisted(() => ({ asked: [] as unknown[], page: { landing: "ok", landingTitle: "Evil Eye Remedy", landingText: "A Greek prayer." } as Record<string, string> }));
const said = { offers: "Offers a prayer", picks: [{ group: "G1", why: "They fit" }], new_group: { name: "Greek families", who: "Families who grew up with it.", why: "Closest" } };
vi.mock("./people", async (original) => ({ ...(await original<object>()), gateway: (): Brain => ({ send: async (r: Request) => { at.asked.push(r); return { content: [{ type: "text", text: JSON.stringify(said) }] as never, stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model }; } }) }));
vi.mock("./ad-start", async (original) => ({ ...(await original<object>()), landingFields: async () => at.page }));
const { suggest, suggestedMade } = await import("./suggest"), { cloud } = await import("./cloud");

const own = { id: "own", name: "Regulars", about: "They come often.", people: JSON.stringify(builtIn[0]!.people.slice(0, 5)), count: 5, updatedAt: 1, hidden: false, basedOn: "", traffic: "" };
let role = "member", hint: { about: string; body: string | null; mark: string | null; tested: Record<string, { times: number; last: number }> }, sets: object[];
beforeEach(() => {
  role = "member"; hint = { about: "", body: null, mark: null, tested: {} }; sets = [own]; at.asked = []; at.page = { landing: "ok", landingTitle: "Evil Eye Remedy", landingText: "A Greek prayer." };
  vi.mocked(cloud).mockReset().mockImplementation((async (name: string, a: Record<string, unknown>) => {
    if (name === "teams.get") return { role, use: { prepare: "claude-sonnet-5-6" } };
    if (name === "runs.sets") return sets;
    if (name === "hints.get") return hint;
    if (name === "hints.keep") { for (const k of ["about", "body", "mark"] as const) if (a[k] !== undefined) hint = { ...hint, [k]: a[k] }; return null; }
  }) as never);
});
const who = () => ({ token: "t", team: "team1" as never, signal: new AbortController().signal }), site = { host: "evileyeremedy.com", type: "website" as const, url: "https://evileyeremedy.com/" };
const words = () => JSON.stringify((at.asked.at(-1) as Request).messages);
const first = async (more: object = {}) => { const s = await suggest(who(), { ...site, ...more }); if ("unread" in s) throw new Error("unread"); return s; };

describe("suggest", () => {
  test("reads the page once, and remembers the answer", async () => {
    const s = await first();
    expect(s).toMatchObject({ offers: "Offers a prayer", picks: [{ id: builtIn[0]!.id, why: "They fit" }], fresh: { name: "Greek families" }, about: "", traffic: false });
    expect(words()).toContain("A Greek prayer.");
    await first(); expect(at.asked).toHaveLength(1);
    await first({ again: true }); expect(at.asked).toHaveLength(2);
  });
  test("a line about the customers is kept, asks again, and counts from then on", async () => {
    await first(); await first({ about: "  Greek   grandmothers " });
    expect([at.asked.length, hint.about]).toEqual([2, "Greek grandmothers"]);
    expect(words()).toContain("The team says about its customers: Greek grandmothers");
    expect((await first()).about).toBe("Greek grandmothers"); expect(at.asked).toHaveLength(2);
    await first({ about: "" }); expect(hint.about).toBe(""); expect(at.asked).toHaveLength(3);
  });
  test("groups that never tested it are listed first, and the others say how often they did", async () => {
    hint.tested = { [builtIn[0]!.id]: { times: 2, last: Date.UTC(2026, 11, 26) } };
    const s = await first();
    expect(words()).toMatch(new RegExp(`Tested it 2 times, last on 2026-12-26`)); expect(words()).toContain(`G1: ${builtIn[1]!.name}`); expect(words()).not.toContain(`G1: ${builtIn[0]!.name}. `);
    expect(s.tested).toEqual({ [builtIn[0]!.id]: 2 });
  });
  test("real visitor numbers are used only when their group tested this website", async () => {
    sets = [{ ...own, traffic: '{"US":80}' }]; expect((await first()).traffic).toBe(false); expect(words()).not.toContain("real visitors, as shares");
    hint.tested = { own: { times: 1, last: 5 } }; expect((await first({ again: true })).traffic).toBe(true); expect(words()).toContain("Its real visitors, as shares");
  });
  test("a page that can't be read costs nothing, unless the team says who its customers are", async () => {
    at.page = { landing: "failed" };
    expect(await suggest(who(), site)).toEqual({ unread: true, about: "" }); expect(at.asked).toHaveLength(0);
    expect((await first({ about: "Bakers" })).offers).toBe("Offers a prayer");
  });
  test("an email is judged by its words, and new words ask again", async () => {
    const mail = { host: "~abc", type: "coldEmail" as const, words: "Dear owner" };
    await suggest(who(), mail); expect(words()).toContain("Dear owner"); await suggest(who(), mail); expect(at.asked).toHaveLength(1);
    await suggest(who(), { ...mail, words: "Dear mayor" }); expect(at.asked).toHaveLength(2);
  });
  test("a group that is deleted is no longer offered, and the new one is offered as written only while it exists", async () => {
    await first(); await suggestedMade({ token: "t", team: "team1" as never }, { host: site.host, type: "website", id: "own" });
    expect((await first()).fresh.made).toBe("own"); sets = []; expect((await first()).fresh.made).toBeUndefined(); expect(at.asked).toHaveLength(1);
  });
  test("a viewer can't spend on it", async () => { role = "viewer"; await expect(suggest(who(), site)).rejects.toThrow("Viewers can’t start tests"); });
});
