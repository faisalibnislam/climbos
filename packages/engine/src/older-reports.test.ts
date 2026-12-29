// Whatever is added for works read part by part, the report of every kind that was there before stays as it was: the web page, the PDF, the app's overview, the slides,
// the comparison, a fix to copy, and what the report's writer is asked. When one of these changes on purpose, its line here changes in the same commit.
import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import raw from "../shared/examples.json" with { type: "json" };
import * as E from "./index.ts";
import type { Request } from "./claude.ts";
import { KINDS } from "./kinds/index.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const base = (raw as any).run as E.Run, signal = new AbortController().signal;
const FIELDS: Record<string, string> = { headlines: "Pots for small homes\nMade by hand\nFree returns", descriptions: "Clay pots for small rooms.\nSent within two days.", finalUrl: "https://tidypots.example/", seed: "s", brand: "Tidy Pots", category: "clay pots", name: "Tidy Pots", headline: "Pots for small homes", button: "Shop now", wanted: "a potter", points: "It costs $20" };
/** The example test as one of `type`, on that kind's own scene, by the engine of `version`. */
function tested(type: E.SubjectType, version: number, title = "Spring pots"): E.Run {
  const subject = type === "website" ? undefined : { type, title, text: "Pots for small homes.\n\nThey cost $20 and come in two days.", files: [], fields: { ...FIELDS } } as E.Subject;
  const at = (url: string) => (subject ? url.replace(/^https?:\/\/[^/]+/, "https://scene.climbos.invalid") : url);
  return { ...structuredClone(base), engine: { version, prompts: "p", models: {} }, setup: { ...base.setup, url: at(base.setup.url), ...(subject ? { subject } : {}) }, visits: structuredClone(base.visits).map((v) => ({ ...v, steps: v.steps.map((s) => ({ ...s, url: at(s.url) })) })) };
}
class Listens implements E.Brain {
  asked: string[] = [];
  async send(r: Request): Promise<never> { this.asked.push(JSON.stringify([r.system, r.messages, r.schema])); throw new Error("enough"); }
}
async function everything(type: E.SubjectType, version: number): Promise<string> {
  const run = tested(type, version), other = tested(type, version, "Summer pots"), third = tested(type, version, "Winter pots"), face = (id: string) => `f/${id}`, picture = (name: string) => (name ? `p/${name}` : ""), f = run.analysis!.findings[0]!, brain = new Listens(), analyst = new E.Analyst(brain, "m", signal);
  await analyst.analyse(run, run.site!, run.audit!).catch(() => {});
  await analyst.secondLook(run, run.analysis!, async () => new Uint8Array([1])).catch(() => {});
  expect(brain.asked.length).toBe(2);
  return [E.reportHtml(run, { face, picture }), E.reportHtml(run, { pdf: true, face, picture, previous: other }), E.reportHtml(run, { brand: { company: "Acme", color: "#224466", website: "acme.example", footer: "" } }), E.reportHtml({ ...run, setup: { ...run.setup, quick: true } }),
    E.overview(run, face, picture), E.overviewPage(run, face, picture), E.slidesHtml(run, { face, picture }), E.versusHtml(run, other, "versions", { face }), E.versusHtml(run, other, "versions", { face, more: [third] }), E.fixTask(run, f, "link"), E.fixPrompt(run, f),
    JSON.stringify([E.scorecard(run), E.settle(run, run.analysis!), run.visits.map((v) => E.pageTold(run.setup, v)(v.steps[0]!)), E.executive(run)]), ...brain.asked].join("\n");
}
/** The first 16 letters of each kind's mark. */
const MARKS: Record<string, string> = {
  aiAnswer: "fd0f1bc925715da4", appListing: "3213cc46e9626917", banner: "e7754e746f67b4fe", brandVoice: "9cd64a16194e704f",
  coldEmail: "129d968203b83076", deck: "afd029f5c80058fd", jobPost: "f371636d08d1e3bc", newsletter: "5d248574ea0b1329",
  onePager: "af10bddf413f7622", page: "5289f2282afe83ea", pressRelease: "f6552f4f1f87c470", productEmail: "8597a70eefb5eb7a",
  profile: "ef7b91bf9737796a", proposal: "d8b6758bffd70d36", prototype: "a63fedbc7aa1c463", searchAd: "a90620857fd0fe06",
  sequence: "aeee45db26acc4db", socialAd: "cd942f1b82b82a87", socialPost: "77e10547007219fb", support: "51fb489aaf1ae0c9",
  website: "ef0b21ef85d9c9b7", youtube: "ab102c4d5fd6a6f6",
};
const OLDER = (Object.keys(KINDS) as E.SubjectType[]).filter((t) => !KINDS[t]!.reads && !E.isEverydayType(t));

test("there are 22 of them", () => expect(OLDER.length).toBe(22));
test.each(OLDER)("a report of the kind %s, byte for byte", async (type) => {
  const sha = createHash("sha256");
  // From before severity was measured, and as tests are played now.
  for (const version of [2, E.ENGINE_VERSION]) sha.update(await everything(type, version));
  expect(sha.digest("hex").slice(0, 16)).toBe(MARKS[type]);
});
