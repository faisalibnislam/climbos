// The accessibility report as a file: one test's or a whole study's, with the team's own name and logo.
import { beforeEach, expect, test, vi } from "vitest";
import { completed, type Run } from "@climbos/engine";

const at = vi.hoisted(() => ({ runs: {} as Record<string, object>, brand: null as object | null, study: null as object | null }));
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async (orig) => ({ ...(await orig<typeof import("./cloud")>()), cloud: async (fn: string, args: { uuid?: string }) => {
  if (fn === "runs.get") return at.runs[args.uuid!];
  if (fn === "shares.brand") return at.brand;
  if (fn === "studies.get") return at.study;
  throw new Error(`Not reached in tests: ${fn}`);
} }));
const { exportAccess } = await import("./report");
const { run } = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const who = { token: "t", team: null };
const stored = (uuid: string, r: Run = run, o: object = {}) => ({ uuid, status: "finished", host: "shop.example", date: 2, relation: null, subject: null, body: JSON.stringify({ ...r, id: uuid }), visits: r.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })), ...o });
const heard = structuredClone(run);
{ const v = heard.visits.find((x) => x.id === completed(heard)[0]!.id)!; v.persona.need = "screenReader"; }
const sighted = structuredClone(run);
for (const v of sighted.visits) v.persona.need = "none";
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))));
  at.brand = null;
  at.runs = { one: stored("one", sighted), two: stored("two", heard), going: stored("going", run, { status: "running" }), deck: stored("deck", { ...run, setup: { ...run.setup, subject: { type: "deck", title: "D", files: [], fields: {} } } }) };
  at.study = { host: "shop.example", weight: "equal", matching: null, createdAt: 1, audiences: ["one", "two"].map((r, n) => ({ name: n ? "Parents" : "Students", set: r, run: r, test: { status: "finished" } })) };
});

test("a branded file carries the name and the logo inside it, and never climbOS", async () => {
  at.brand = { company: "Lark Studio", color: "#123456", website: "lark.example", footer: "", logo: "https://files.example/logo" };
  const { html, host } = await exportAccess(who, "one");
  expect(html).toContain('<img alt="Lark Studio" src="data:image/png;base64,AQID">');
  expect(html).not.toMatch(/climbos/i);
  expect(host).toBe("shop.example");
});
test("without branding it is climbOS's", async () => { expect((await exportAccess(who, "one")).html).toContain("Made with climbOS"); });
test("a study's file covers all its audiences", async () => {
  const { html } = await exportAccess(who, "study", true);
  expect(html).toContain("Audiences: Students, Parents");
  expect(html).not.toContain("Nobody in this test used a screen reader");
  expect((await exportAccess(who, "one")).html).toContain("Nobody in this test used a screen reader");
});
test("there is none before the test is finished, or for a deck", async () => {
  await expect(exportAccess(who, "going")).rejects.toThrow(/finished/);
  await expect(exportAccess(who, "deck")).rejects.toThrow(/website/);
});
