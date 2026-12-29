// The whole way of an audit request in German with a small deck: from another website's calls, through the email's link and the test, to the report. The website's code, the
// backend and the engine are the real ones. Claude, the browser and everything outside are stand-ins, and anything else that is asked for is refused.
import { host } from "@climbos/cloud/host/hosted";
import { cloud as connect } from "@climbos/cloud/client";
import raw from "@climbos/engine/shared/examples.json" with { type: "json" };
import type { Block, Brain, Browsers, Request as Asked, Reply, Run } from "@climbos/engine";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { asked } from "../../../cloud/test/asked";

const later: (() => unknown)[] = [];
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (f: () => unknown) => { later.push(f); } }));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const example = (raw as unknown as { run: Run }).run;
/** Something that fits a schema. */
function fill(s: Any, name = ""): unknown {
  if (s.enum) return s.enum.includes("leave") ? "leave" : s.enum[0];
  if (s.type === "object") return Object.fromEntries(Object.entries(s.properties as Any).map(([k, x]) => [k, fill(x as Any, k)]));
  if (s.type === "array") return name === "visitors" ? ["V01"] : [fill(s.items as Any)];
  return s.type === "string" ? (name === "visitor" ? "V01" : name === "headline" ? "Nobody saw the price" : `Some ${name || "words"}`) : s.type === "boolean" ? true : name === "step" ? 0 : 3;
}
const jobs: string[] = [];
/** Claude: whoever reads leaves at once, and a translator puts "DE " before everything. */
const brain: Brain = { send: async (r: Asked): Promise<Reply> => {
  jobs.push(r.job ?? "");
  const say = (content: Block[]): Reply => ({ content, stopReason: "end_turn", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: r.model });
  if (r.job === "translate") return say([{ type: "text", text: JSON.stringify({ items: (JSON.parse((r.messages[0]!.content as string).split("\n\n")[1]!) as string[]).map((t) => `DE ${t}`) }) }]);
  if (r.schema) return say([{ type: "text", text: JSON.stringify(fill(r.schema as Any)) }]);
  const over = /closed the|is over/.test(JSON.stringify(r.messages.at(-1))), tools = r.tools as Any[], tool = (over && tools.find((x) => x.name === "interview")) || tools[0]!;
  return say([{ type: "tool_use", id: `t${jobs.length}`, name: tool.name, input: fill(tool.input_schema) } as Block]);
} };
const browsers = (async (device: string) => ({ device, crashed: false, open: async () => 1, picture: async () => ({ jpeg: new Uint8Array([1]), grey: new Uint8Array(1) }), state: async () => ({ url: "https://scene.invalid/", title: "Deck", y: 0, height: 1, view: 1, textLength: 1 }), shows: async () => true, close: async () => {}, settle: async () => 0, click: async () => null, options: async () => [], takeEvents: () => ({ stopped: null, dialog: null, loadError: null }) })) as unknown as Browsers;

beforeEach(() => { later.length = jobs.length = 0; });
afterEach(() => { vi.unstubAllGlobals(); });
test("a German request with a deck is confirmed, played and ends with a German report", async () => {
  const back = await asked();
  vi.stubGlobal("fetch", back.outside);
  const v1 = await import("@/app/api/v1/[...path]/route"), link = await import("@/app/audit/[secret]/route"), share = await import("@/app/r/[share]/[[...image]]/route");
  const api = async (method: "GET" | "POST", path: string, body?: object) => {
    const r = await v1[method](new Request(`https://climbos.test/api/v1/${path}`, { method, headers: { authorization: `Bearer ${back.key}` }, body: body && JSON.stringify(body) }), { params: Promise.resolve({ path: path.split("?")[0]!.split("/") }) }), text = await r.text();
    return { status: r.status, text, body: text.startsWith("{") ? (JSON.parse(text) as Any) : {} };
  };

  // The website asks what is on offer, sends the deck and hands the request in.
  const options = (await api("GET", "requests/options?files=true")).body;
  expect(options.offers.find((o: Any) => o.type === "deck").files.types).toContain("application/pdf");
  const deck = new TextEncoder().encode("%PDF-1.7\n1 0 obj <</Type /Pages /Count 1>> endobj\n2 0 obj <</Type /Page>> endobj\n");
  const place = await api("POST", "requests/files", { name: "Preise.pdf", type: "application/pdf", size: deck.length });
  expect(place.status).toBe(201);
  expect(await (await fetch(place.body.upload_url, { method: "PUT", headers: { "content-type": "application/pdf" }, body: deck })).json()).toMatchObject({ id: place.body.id });
  const want = { email: "sam@mail.com", may_test: true, language: "de", subject: { type: "deck", title: "Unser Angebot", files: [place.body.id] } }, made = await api("POST", "requests", want);
  expect(made).toMatchObject({ status: 202, body: { state: "confirm_email", type: "deck", language: "de", report_language: null } });

  // The link that starts it is in the email and in no answer. Looking at it starts nothing.
  const secret = /\/audit\/([\w-]+)/.exec((await back.mails()).find((m) => m.to === "sam@mail.com")!.text)![1]!, at = { params: Promise.resolve({ secret }) }, id = made.body.id as string;
  for (const text of [made.text, (await api("GET", `requests/${id}`)).text]) expect(text).not.toContain(secret);
  expect(await (await link.GET(new Request("https://climbos.test/audit/x"), at)).text()).toContain("Unser Angebot");
  expect(later).toHaveLength(0);
  expect(await (await link.POST(new Request("https://climbos.test/audit/x", { method: "POST" }), at)).text()).toContain("Your audit has started");
  await later[0]!();
  const waiting = await back.rows();
  expect([waiting.asks[0]!.problem, waiting.runs.length, waiting.askFiles.length]).toEqual([undefined, 1, 0]);
  // What a translation may cost is in the limit and in what the month has set aside.
  expect(waiting.runs[0]!.limit).toBe(waiting.asks[0]!.most);
  expect(waiting.asks[0]!.most).toBeGreaterThan(12_000_000);

  // A runner plays it.
  const runner = connect("runner", "https://backend.test", "runner"), claimed = (await runner("runs.claim", { kinds: ["website", "deck"] }))!;
  let read = "";
  await host(claimed, { cloud: runner, brain, parallel: 3 }, ({ run, download }) => ({ browsers, audit: async (_, __, signal) => {
    read = new TextDecoder().decode((await download(run.setup.subject!.files[0]!.asset, signal))!);
    return { audit: { ...structuredClone(example.audit!), pages: [] }, homeDesktop: new Uint8Array([1]), homePhone: new Uint8Array([1]) };
  } })).done;
  expect(read).toContain("%PDF-1.7");
  expect(jobs).toContain("translate");

  // The website is told in German, and the link and the file are in it.
  const got = (await api("GET", `requests/${id}`)).body;
  expect(got).toMatchObject({ state: "ready", language: "de", report_language: "de", result: { headline: "DE Nobody saw the price" } });
  expect(got.checks.first[0].title).toMatch(/^DE /);
  expect(got.report_url).toMatch(/^https:\/\/climbos\.test\/r\/[\w-]+\?lang=de$/);
  const token = /\/r\/([\w-]+)/.exec(got.report_url)![1]!, page = await (await share.GET(new Request(got.report_url, { headers: { host: "climbos.test" } }), { params: Promise.resolve({ share: token }) } as never)).text();
  expect(page).toContain('lang="de"');
  expect(page).toContain("DE Nobody saw the price");
  const file = await api("GET", `requests/${id}/report?format=html`);
  expect(file.status).toBe(200);
  expect(file.text).toContain("DE Nobody saw the price");
  expect(file.text).toContain("Airly");
  expect((await back.mails()).filter((m) => m.to === "sam@mail.com").at(-1)!.text).toContain(`Read the report in German: ${got.report_url}`);

  // The deck went with that request, and its address is spent.
  expect((await api("POST", "requests", { ...want, email: "eve@mail.com" })).status).toBe(404);
  expect((await fetch(place.body.upload_url, { method: "PUT", body: deck })).status).toBe(404);
});
