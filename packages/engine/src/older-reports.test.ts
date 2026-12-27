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
  aiAnswer: "57bce75190fce781", appListing: "a01c291c817195bd", banner: "a9219a2030e41d6c", brandVoice: "8fd30195a566f49d",
  coldEmail: "670e4c2b20356553", deck: "3eea5458eddb34ce", jobPost: "82842b4eeed6e90f", newsletter: "0ec05d409d795504",
  onePager: "16ec60af8ebf8755", page: "805ea105c5aebf0a", pressRelease: "9f6b4f2790166f19", productEmail: "dae9c64eb025c862",
  profile: "b5406d5578e50ddb", proposal: "171533f428b1ff4f", prototype: "bc91922dd4b72c71", searchAd: "2241510d88d7b9df",
  sequence: "23ef4ad550d2c8c9", socialAd: "214fddb79d794a97", socialPost: "dca601a05e0d023a", support: "2e1a7d21d8e7551f",
  website: "d7143ad539b22300", youtube: "d59fa5e4045cac82",
};
const OLDER = (Object.keys(KINDS) as E.SubjectType[]).filter((t) => !KINDS[t]!.reads);

test("there are 22 of them", () => expect(OLDER.length).toBe(22));
test.each(OLDER)("a report of the kind %s, byte for byte", async (type) => {
  const sha = createHash("sha256");
  // From before severity was measured, and as tests are played now.
  for (const version of [2, E.ENGINE_VERSION]) sha.update(await everything(type, version));
  expect(sha.digest("hex").slice(0, 16)).toBe(MARKS[type]);
});
