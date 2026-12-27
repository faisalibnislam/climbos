// How large the requests of today's jobs get, for the address in Convex that takes 16 MB (docs/cloud-plan.md has the figures). What doesn't fit there goes to the
// runner, so nothing here may break when a figure moves: this tells which jobs still fit. Pictures are drawn as the browser draws them, of a page that is one large photograph.
import sharp from "sharp";
import { Analyst, MOST_EVIDENCE, MOST_STEPS, askVisitor, batches, imageScale, newVisit, playVisit, translate, viewport, type Brain, type Browsers, type Device, type Request, type Run, type Visit } from "@climbos/engine";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import { MOST_ASKED } from "@climbos/cloud/sizes";
import { beforeAll, describe, expect, test } from "vitest";
import { encode } from "../src/browser.ts";

const example = (raw as unknown as { run: Run }).run, signal = new AbortController().signal, MB = 1_000_000;
const interview = example.visits.find((v) => v.interview)!.interview!, act = { action: "scroll_down", comment: "Let me see what else there is on this page before I make up my mind.", count: 1, issue: "", leave_reason: "not_leaving", mood: "delighted", target: "", text: "", x: 0, y: 0 };
const pictures = {} as Record<Device, Uint8Array>;
beforeAll(async () => {
  for (const d of ["desktop", "phone"] as const) {
    const { width, height } = viewport(d), k = imageScale(d), w = Math.round(width * k), h = Math.round(height * k);
    const photo = await sharp({ create: { width: w, height: h, channels: 3, background: "#777", noise: { type: "gaussian", mean: 120, sigma: 60 } } }).blur(1.1).png().toBuffer();
    pictures[d] = (await encode(photo, w, h, false)).jpeg;
  }
});
/** Answers like Claude and notes the largest request. */
function brainOf(answer: (r: Request) => unknown) {
  const b = { most: 0, asked: 0, async send(r: Request) {
    b.asked++; b.most = Math.max(b.most, Buffer.byteLength(JSON.stringify(r)));
    const said = answer(r) as { tool?: string; input: unknown };
    return { content: [{ type: "thinking", thinking: "", signature: "s".repeat(1200) }, said.tool ? { type: "tool_use", id: `t${b.asked}`, name: said.tool, input: said.input } : { type: "text", text: JSON.stringify(said.input) }] as never, stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model };
  } };
  return b;
}
const figures: [string, number][] = [];
const note = (what: string, bytes: number) => { figures.push([what, Math.round(bytes / 10_000) / 100]); return bytes; };

async function longest(device: Device) {
  let n = 0;
  const browser = { device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: pictures[device], grey: new Uint8Array(1) }), state: async () => ({ url: "https://a.com/", title: "A", y: n * 100, height: 90_000, view: 800, textLength: ++n }), close: async () => {}, settle: async () => 0, scroll: async () => {}, scrolled: async () => {}, options: async () => [], takeEvents: () => ({ stopped: null, dialog: null, loadError: null, sound: null }) };
  const brain = brainOf((r) => (JSON.stringify(r.messages.at(-1)).includes("closed the") ? { tool: "interview", input: interview } : { tool: "act", input: act }));
  const person = { ...example.visits[0]!.persona, patience: 100, attention: 100, frustrationTolerance: 100, need: "none" as const };
  const v = await playVisit(newVisit("V01", person, device), { setup: { ...example.setup, subject: undefined }, brain: brain as Brain, browsers: (async () => browser) as unknown as Browsers, signal, save: async () => {}, update: () => {} });
  return { most: brain.most, steps: v.steps.length };
}
/** The example's visits over again, until there are fifty with thirty steps each. */
const crowd = (): Run => ({ ...example, setup: { ...example.setup, personas: Array.from({ length: 50 }, (_, n) => ({ ...example.setup.personas[n % example.setup.personas.length]!, id: `p${n}` })) },
  visits: Array.from({ length: 50 }, (_, n): Visit => { const v = example.visits[n % example.visits.length]!; return { ...v, id: `V${String(n + 1).padStart(2, "0")}`, steps: Array.from({ length: MOST_STEPS }, (_, k) => v.steps[k % v.steps.length]!) }; }) });

describe("the largest requests", () => {
  test("a visit of thirty steps fits, on a laptop and on a phone", async () => {
    for (const d of ["desktop", "phone"] as const) {
      const { most, steps } = await longest(d);
      expect(steps).toBe(MOST_STEPS);
      expect(note(`visit, ${d}, ${steps} steps, ${Math.round(pictures[d].length / 1000)} KB a picture`, most)).toBeLessThan(MOST_ASKED);
    }
  });
  test("a report on fifty visitors is words only, and small", async () => {
    const brain = brainOf(() => ({ input: {} })), run = crowd();
    await new Analyst(brain as Brain, "claude-opus-5-6", signal).analyse(run, run.site!, run.audit!, run.analysis).catch(() => {});
    expect(brain.asked).toBeGreaterThan(0);
    expect(note("report, 50 visitors of 30 steps", brain.most)).toBeLessThan(3 * MB);
  });
  test("a second look fits with the findings a report usually has, and may not with the most", async () => {
    const run = crowd(), look = async (findings: number, each: number) => {
      const brain = brainOf(() => ({ input: {} })), f = run.analysis!.findings[0]!;
      const all = Array.from({ length: findings }, (_, n) => ({ ...f, id: `F${n + 1}`, evidence: Array.from({ length: each }, (_, k) => ({ visitor: run.visits[k]!.id, step: k })) }));
      await new Analyst(brain as Brain, "claude-opus-5-6", signal).secondLook(run, { ...run.analysis!, findings: all }, async () => pictures.desktop).catch(() => {});
      return note(`second look, ${findings} findings with ${each} screens each`, brain.most);
    };
    expect(await look(10, 3)).toBeLessThan(MOST_ASKED);
    await look(15, 4);
  });
  test("what the website asks for itself is words only", async () => {
    const words = { most: 0 }, add = (what: string, b: { most: number }) => { words.most = Math.max(words.most, note(what, b.most)); };
    const people = brainOf(() => ({ input: {} })), question = brainOf(() => ({ input: { answer: "It was fine." } })), other = brainOf((r) => ({ input: { items: (JSON.parse(String(JSON.stringify(r.messages).match(/\[.*\]/)?.[0] ?? "[]")) as unknown[]).map(() => "x") } }));
    await new Analyst(people as Brain, "claude-opus-5-6", signal).people("People with balconies", 50, () => crypto.randomUUID(), "They said so. ".repeat(MOST_EVIDENCE / 14)).catch(() => {});
    add("create 50 visitors from notes", people);
    const run = crowd();
    await askVisitor(question as Brain, "claude-opus-5-6", run, run.visits[0]!, Array.from({ length: 6 }, () => ({ question: "q".repeat(1000), answer: "a".repeat(2000) })), "Why?", signal);
    add("a question to a visitor", question);
    await translate(other as Brain, "claude-haiku-5-5", batches(Array.from({ length: 400 }, () => "A sentence of a report. ".repeat(8)))[0]!, "Spanish", signal).catch(() => {});
    add("a part of a translation", other);
    expect(words.most).toBeLessThan(MB);
    console.log(figures.map(([w, n]) => `${n.toFixed(2)} MB  ${w}`).join("\n"));
  });
});
