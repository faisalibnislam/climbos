// What an exported report brings along: the earlier report it is compared with, found by website, and where a landing page's visitors came from.
import { beforeEach, expect, test, vi } from "vitest";
import { FROM_AD, type Run } from "@climbos/engine";

const at = vi.hoisted(() => ({ runs: {} as Record<string, object>, asked: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("./cloud", async (orig) => ({ ...(await orig<typeof import("./cloud")>()), cloud: async (fn: string, args: { uuid?: string }) => {
  at.asked.push(fn);
  if (fn === "runs.get") return at.runs[args.uuid!];
  if (fn === "runs.previous") return args.uuid === "new" ? "old" : null;
  if (fn === "shares.brand" || fn === "afterwards.text") return null;
  throw new Error(`Not reached in tests: ${fn}`);
} }));
const { exportHtml, exportSlides, textsOf } = await import("./report");
const example = (await import("@climbos/engine/shared/examples.json", { with: { type: "json" } })).default as unknown as { run: Run };
const who = { token: "t", team: null };
const stored = (uuid: string, o: object = {}, run: Run = example.run) => ({ uuid, status: "finished", host: "shop.example", date: 2, relation: null, subject: null, body: JSON.stringify({ ...run, id: uuid }), visits: run.visits.map((v) => ({ visit: v.id, body: JSON.stringify(v) })), ...o });
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
  at.asked.length = 0; at.runs = { new: stored("new"), old: stored("old", { date: 1 }), page: stored("page", { relation: "adToPage", side: 1 }) };
});

test("the export and its translation compare with the earlier report of the website, without reading the team's latest tests", async () => {
  const { html } = await exportHtml(who, "new", { pdf: false });
  expect(html).toContain("Since the last test");
  expect((await textsOf(who, "new", "de")).missing).toContain("Since the last test");
  expect((await exportHtml(who, "old", { pdf: false })).html).not.toContain("Since the last test");
  expect(at.asked).not.toContain("runs.list");
});

test("the deck of an ad's landing page says its visitors came from the ad, as its report does", async () => {
  expect((await exportSlides(who, "page", {})).html).toContain(FROM_AD);
  expect((await exportHtml(who, "page", { pdf: false })).html).toContain(FROM_AD);
  expect((await exportSlides(who, "new", {})).html).not.toContain("came from an ad");
});

test("each file of a project that is only a name is called after its own test", async () => {
  const work = (title: string) => ({ ...example.run, setup: { ...example.run.setup, subject: { type: "newsletter", title, text: "Hello", files: [], fields: {} } } }) as unknown as Run, mine = { host: "~k3f9a2m7q1xz", project: "My tests", subject: "newsletter" };
  Object.assign(at.runs, { one: stored("one", mine, work("Spring news")), two: stored("two", mine, work("Summer news")) });
  expect([(await exportHtml(who, "one", { pdf: true })).host, (await exportSlides(who, "two", {})).host, (await exportHtml(who, "new", { pdf: false })).host]).toEqual(["Spring news", "Summer news", "shop.example"]);
});
