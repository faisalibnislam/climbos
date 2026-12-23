// Builds the example report on climbos.app: a real run of the engine in a real browser, on an invented shop, with visitors we scripted.
//   node --import tsx sample/make.ts            → apps/web/public/sample.html and apps/web/public/sample/
//   node --import tsx sample/make.ts <folder>   → also writes run.json and the original pictures there, to load into a local team
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { newRun, personas, describe, faceUrl, Patience, reportHtml, RunEngine, imageScale, type Brain, type Json, type Run } from "@climbos/engine";
import sharp from "sharp";
import { auditor } from "../src/audit.ts";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy } from "../src/net.ts";
import { server } from "../test/site.ts";
import { shop } from "./shop.ts";
import { analysis, answerKey, people, scripts, type Move } from "./visits.ts";

const out = new URL("../../web/public/", import.meta.url), keep = process.argv[2], ADDRESS = "http://larkmoor.example";
const web = await server((r) => shop(r.path.split("?")[0]!)), reach = { allowPrivate: true }, proxy = await startProxy(reach), engine = await launch(proxy);
const run = newRun("5a6d706c-6500-4000-8000-000000000001", {
  url: web.base, mode: "motivation", task: "", devices: "mixed", personas: people.map((n) => personas.find((p) => p.name === n)!), signedIn: false,
  spendLimit: 5, visitorModel: "chat/a script we wrote", reportModel: "chat/the climbOS team", parallelVisitors: 1,
}, new Date("2026-12-19T15:00:00Z"));
let open: CloudBrowser | null = null;

/** Where a control is, in the picture the visitor sees. */
async function where(m: Move) {
  if (!m.on) return { x: 0, y: 0 };
  const b = open as unknown as { tab: import("playwright").Page; zoom: number; device: "desktop" | "phone" };
  const found = m.on === "Email" ? b.tab.getByLabel("Email") : b.tab.getByText(m.on, { exact: true }).first(), box = await found.boundingBox(), size = b.tab.viewportSize()!;
  if (!box || box.y < 0 || box.y + box.height > size.height) throw new Error(`“${m.on}” isn’t on ${open!.device}’s screen: ${JSON.stringify(box)} of ${size.height}`);
  const k = b.zoom * imageScale(b.device);
  return { x: Math.round((box.x + box.width / 2) * k), y: Math.round((box.y + box.height / 2) * k) };
}
const brain: Brain = {
  async send(r) {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, reply = (content: Json, stopReason: string) => ({ content: content as never, stopReason, usage, model: "script", cost: 0 });
    if (r.schema) {
      const keys = r.schema.properties as Record<string, Json>;
      const answer = keys.purpose ? answerKey : keys.items ? { items: people.map((n, i) => ({ visitor: `V0${i + 1}`, situation: scripts[n]!.situation })) } : analysis;
      return reply([{ type: "text", text: JSON.stringify(answer) }], "end_turn");
    }
    const about = JSON.stringify(r.system) + JSON.stringify(r.messages[0]), name = people.find((n) => about.includes(n))!, s = scripts[name]!, turn = r.messages.filter((m) => m.role === "assistant").length;
    const last = turn >= s.moves.length, m = s.moves[turn]!;
    const input = last ? s.after : { comment: m.say, mood: m.mood ?? "neutral", issue: m.issue ?? "", action: m.action, target: m.on ?? "", ...(await where(m)), text: m.text ?? "", count: 1, leave_reason: m.leave ?? "not_leaving" };
    return reply([{ type: "tool_use", id: `t${turn}`, name: last ? "interview" : "act", input: input as Json }], "tool_use");
  },
};
const pictures = new Map<string, Uint8Array>();
const done = await new RunEngine(run, {
  brain, audit: (setup, progress, signal) => auditor(engine, proxy, reach)(setup.url, progress, signal), browsers: async (device, need, signal) => (open = await CloudBrowser.open(engine, device, need, proxy, signal)),
  store: { run: async () => {}, visit: async (v) => { console.log(v.id, Object.keys(v.status)[0], v.steps.length, "failed" in v.status ? v.status.failed._0 : ""); }, image: async (name, jpeg) => { pictures.set(name, jpeg); } },
}).play();
await engine.close(); await proxy.close(); web.close();
if (done.status !== "finished") throw new Error(done.failure ?? done.status);

const final = JSON.parse(JSON.stringify(done).replaceAll(web.base, ADDRESS)) as Run, folder = new URL("sample/", out);
// Before the old sample goes, so that a missing picture leaves it alone.
const faces = new Map<string, Buffer>();
for (const p of final.setup.personas) {
  const r = await fetch(faceUrl(p.face!));
  if (!r.ok) throw new Error(`No picture ${p.face}`);
  faces.set(p.face!, Buffer.from(await r.arrayBuffer()));
}
await rm(folder, { recursive: true, force: true }); await mkdir(folder, { recursive: true });
const used = new Set<string>(), web_ = (name: string) => name.replace(/\.jpg$/, "").replace(/\W/g, "-");
const note = "<main style='padding-bottom:0;font-size:13px;line-height:1.5;color:var(--muted)'><a href='/' style='color:inherit'>climbOS</a> example report. Larkmoor Tea is an invented shop. climbOS opened it in a real browser and measured it, but we scripted the six visitors and wrote the findings ourselves. <a href='/test' style='color:inherit'>See what you can test</a></main>";
// Small copies of the visitors' pictures, kept beside the others so the page needs no other address.
for (const [id, data] of faces) await writeFile(new URL(`sample/face-${id}.webp`, out), data);
const html = reportHtml(final, { face: (id) => `/sample/face-${id}.webp`, picture: (name) => { if (!pictures.has(name)) return ""; used.add(name); return `/sample/${web_(name)}.webp`; } })
  .replace("img-src data:", "img-src 'self'").replace("<body>", `<body>${note}`).replace("The visitors are simulations played by Claude.", "In a real test, the visitors are simulations played by Claude.").replace("</title>", "</title><meta name=\"description\" content=\"A complete example of a climbOS report, on an invented tea shop.\">");
for (const name of used) await writeFile(new URL(`${web_(name)}.webp`, folder), await sharp(pictures.get(name)!).webp({ quality: 78 }).toBuffer());
await writeFile(new URL("sample.html", out), html);
// The same visits, for the player on the site, which draws the shop itself. Which page and spot belong to a step is kept in the file by hand (`page`, `spot`, `typed`). Patience is worked out again, the way the engine counts it.
const player = new URL("../src/site/visits.json", out), drawn = JSON.parse(await readFile(player, "utf8")) as { steps: { page: string; spot: string; typed?: string }[] }[];
const visits = final.visits.map((v, n) => {
  const patience = new Patience(v.persona), p = v.persona;
  return { name: p.name, age: p.age, job: p.occupation, country: p.country, face: `/sample/face-${p.face}.webp`, device: v.device, situation: v.situation, steps: v.steps.map((s, k) => {
    patience.spend(s.act.mood, s.nothingHappened, s.loadSeconds ?? 0);
    const { page, spot, typed } = drawn[n]!.steps[k]!;
    return { did: describe(s.act), say: s.act.comment, mood: s.act.mood, dead: s.nothingHappened, stopped: s.stoppedAt ?? null, patience: Math.round(patience.left), page, spot, ...(typed ? { typed } : {}) };
  }) };
});
await writeFile(player, `${JSON.stringify(visits, null, 1)}\n`);
if (keep) { await mkdir(keep, { recursive: true }); await writeFile(`${keep}/run.json`, JSON.stringify(final)); for (const [n, j] of pictures) await writeFile(`${keep}/${web_(n)}.jpg`, j); }
console.log(`${used.size} pictures, ${Math.round(html.length / 1024)} KB`);
