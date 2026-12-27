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
  aiAnswer: "ae52ad65292ddbb8", appListing: "5f876c4e55e6f93e", banner: "0bdc753c32236dce", brandVoice: "47822f270b629c03",
  coldEmail: "9600f33e28b1e0fc", deck: "d48312e1ad753d47", jobPost: "cc9e7139e9ed964f", newsletter: "ac6c3ad3a721c3f4",
  onePager: "b715bde25a6765ff", page: "da19b155e7ab69fa", pressRelease: "ff5911bcc3dd639a", productEmail: "a9619cf16f686d8c",
  profile: "61320137802d3487", proposal: "ef5a11ef085a7ca2", prototype: "e81439d72f2ff5c5", searchAd: "f2fbe2355ddb3085",
  sequence: "cb617e4b05f57bb9", socialAd: "4945f2d063606911", socialPost: "47b0f6be969e5a57", support: "9f0f7c669ae18d9c",
  website: "5bc45d25f372eaea", youtube: "1597158825e8d30b",
};
const OLDER = (Object.keys(KINDS) as E.SubjectType[]).filter((t) => !KINDS[t]!.reads);

test("there are 22 of them", () => expect(OLDER.length).toBe(22));
test.each(OLDER)("a report of the kind %s, byte for byte", async (type) => {
  const sha = createHash("sha256");
  // From before severity was measured, and as tests are played now.
  for (const version of [2, E.ENGINE_VERSION]) sha.update(await everything(type, version));
  expect(sha.digest("hex").slice(0, 16)).toBe(MARKS[type]);
});
