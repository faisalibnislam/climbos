// @vitest-environment happy-dom
// The Branding page in Settings: each change saves by itself and alone, the preview shows it before that, and only owners and admins change anything.
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type EmailKind, usualLook, type Wording } from "@climbos/engine/brand";
import { changed, type Change, type Saved } from "@/lib/branding";
vi.mock("server-only", () => ({}));
// Most of these wait for a save or two, which takes long on a busy Mac.
vi.setConfig({ testTimeout: 30_000 });
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/app/settings/branding" }));
const { draw, clear, said, find, all, click } = await import("./dom.fixture");
const { server, refuse, askedFor, wait, Team } = await import("./audit.fixture");
const { refresh } = await import("@/lib/call");
const { Branding } = await import("./branding");

const words = (subject: string): Wording => ({ subject, heading: "Heading", message: "{summary}", button: "Open" });
const start = (): Saved => ({ on: true, company: "Studio", color: "#112233", website: "", footer: "", look: usualLook("#112233"), pictures: {}, drawn: {}, fonts: {}, wordings: {}, usual: { report: words("Website report for {site}"), start: words("Start"), ready: words("Ready"), hear: words("Hear") } });
let kept: Saved, more: (fn: string, args: Record<string, never>) => unknown;
const t = (o: object = {}) => ({ name: "One", owner: "u1", people: [], domain: null, branding: null, ...o }) as never;
const change = (c: Change) => { kept = changed(kept, c); };
beforeEach(() => {
  kept = start(); more = () => undefined; server.asked = [];
  server.answer = (fn, args) => {
    const own = more(fn, args); if (own !== undefined) return own;
    const { team: _, kind, ...a } = args as Record<string, never>;
    switch (fn) {
      case "looks.get": return structuredClone(kept);
      case "teams.setBranding": change({ brand: a }); return null;
      case "looks.set": change({ look: a.part }); return kept.look;
      case "looks.setWording": change({ words: { [kind]: a } }); return null;
      case "looks.preview": return { from: (a.brand as { company: string }).company, subject: (a.words as Wording).subject || "Usual subject", html: `<html><head></head><body>${JSON.stringify(a.part)}</body></html>`, text: "" };
      case "look.report": return { html: "<html><head></head><body>A report</body></html>" };
      default: return null;
    }
  };
});
afterEach(async () => { await clear(); refresh("looks.get", "senders.get"); });
const open = async (role = "owner", team: object = {}) => { refresh("looks.get", "senders.get"); await draw(<Team role={role}><Branding t={t(team)} /></Team>); await wait(60); };
const field = (label: string) => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]:is(input,textarea)`)!;
const type = async (label: string, value: string) => { const e = field(label); await act(async () => { e.focus(); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }); };
const leave = async (label: string) => { await act(async () => field(label).blur()); };
const saves = () => server.asked.filter((a) => ["teams.setBranding", "looks.set", "looks.setWording"].includes(a.fn)).map(({ fn, args: { team: _, ...rest } }) => [fn, rest]);
const frames = () => [...document.querySelectorAll("iframe")];
const saved = () => wait(900);

test("each change saves only what it is about, and changes close together go at once", async () => {
  await open(); await click("switch", "Use our branding"); await saved(); expect(saves()).toEqual([["teams.setBranding", { on: false }]]); server.asked = [];
  await click("radio", "4 px"); await type("Button", "#AA0000"); await type("Footer", "By us"); await type("Subject", "Hello {site}"); await saved();
  expect(saves()).toEqual([["teams.setBranding", { footer: "By us" }], ["looks.set", { part: { corners: 4, color: { button: "#aa0000" } } }], ["looks.setWording", { kind: "report", subject: "Hello {site}" }]]);
});
test("the preview shows a change before it is saved, and the old one stays until the new one is whole", async () => {
  // What the test before left behind shows first, until this one's settings are here.
  await open(); await wait(600); expect(frames()).toHaveLength(1); expect(frames()[0]!.srcdoc).not.toContain("#aa0000"); server.asked = [];
  const seen = new Set<string>(), look = () => seen.add(frames().map((f) => `${f.srcdoc.includes("#aa0000") ? "new" : "old"} ${f.style.opacity === "1" ? "shows" : "waits"}`).join(", ")), watch = new MutationObserver(look); watch.observe(document.body, { childList: true, subtree: true, attributes: true });
  await type("Button", "#aa0000"); await wait(500); watch.disconnect(); look(); expect(saves()).toEqual([]);
  expect(askedFor("looks.preview").at(-1)).toMatchObject({ kind: "report", part: { color: { button: "#aa0000" } }, brand: { company: "Studio", color: "#112233" } });
  expect([...seen]).toEqual(["old shows", "old shows, new waits", "new shows"]);
  // It runs nothing and is a stranger to this page.
  expect(frames()[0]!.getAttribute("sandbox")).toBe("");
});
test("the preview goes to what is being changed, and back", async () => {
  await open(); await type("Introduction", "Hi"); await wait(500); expect(askedFor("look.report").at(-1)).toMatchObject({ medium: "report", part: { report: { intro: "Hi" } } }); expect(find("radio", "Shared report")!.getAttribute("aria-checked")).toBe("true");
  await type("Subject", "Mine"); await wait(500); expect(find("radio", "Email")!.getAttribute("aria-checked")).toBe("true"); expect(said()).toContain("Mine");
  await click("radio", "PDF"); await wait(500); expect(askedFor("look.report").at(-1)).toMatchObject({ medium: "pdf" }); expect(find("radio", "Phone")).toBeUndefined();
});
test("with the branding off, the choices can be made and the preview says they aren’t used yet", async () => {
  kept.on = false; await open(); expect(said()).toContain("Not used yet"); await click("radio", "8 px"); await wait(500); expect(askedFor("looks.preview").at(-1)).toMatchObject({ part: { corners: 8 } });
});
test("a color that isn’t finished is said and not saved, and a pair that is hard to read is named", async () => {
  await open(); await type("Main color", "#11"); expect(said()).toContain("Use # and six"); await saved(); expect(saves()).toEqual([]);
  await click("button", "More colors"); await type("Text", "#bbbbbb"); expect(said()).toContain("The text is hard to read on the paper: 1.9 to 1");
});
test("the main color takes the header and the button along", async () => { await open(); await type("Main color", "#445566"); expect([field("Header").value, field("Button").value]).toEqual(["#445566", "#445566"]); await saved(); expect(saves()).toEqual([["teams.setBranding", { color: "#445566" }]]); });
test("what is being typed keeps its space while it is saved", async () => {
  more = (fn, a) => { if (fn === "teams.setBranding") { change({ brand: { footer: String(a.footer).trim() } }); return null; } };
  await open(); await type("Footer", "By "); await saved(); expect(field("Footer").value).toBe("By "); await leave("Footer"); expect(field("Footer").value).toBe("By");
});
test("an address is saved once it is whole, with its https://", async () => {
  await open(); await type("Website", "studio"); await leave("Website"); expect(said()).toContain("Type a whole address"); await saved(); expect(saves()).toEqual([]);
  await type("Website", "studio.example"); await leave("Website"); await saved(); expect(saves()).toEqual([["teams.setBranding", { website: "https://studio.example" }]]);
});
test("a blank goes in at the cursor, and climbOS’s words come back with one press", async () => {
  await open(); expect(field("Subject").value).toBe("Website report for {site}"); expect(find("button", "Use climbOS’s words")).toBeUndefined(); expect(find("button", "Their name")).toBeUndefined();
  await type("Subject", "Your , ready"); await act(async () => field("Subject").setSelectionRange(5, 5)); await click("button", "Grade");
  expect(field("Subject").value).toBe("Your {grade}, ready"); expect(field("Subject").selectionStart).toBe(12); expect(document.activeElement).toBe(field("Subject")); await saved(); expect(kept.wordings.report!.subject).toBe("Your {grade}, ready");
  await click("button", "Use climbOS’s words"); expect(field("Subject").value).toBe("Website report for {site}"); await saved(); expect(kept.wordings.report).toEqual({ subject: "", heading: "", message: "", button: "" });
});
test("an emptied field goes back to climbOS’s words, and typing those keeps them climbOS’s", async () => {
  await open(); await type("Heading", ""); await leave("Heading"); expect(field("Heading").value).toBe("Heading"); await type("Heading", "Heading"); await saved(); expect(saves()).toEqual([["looks.setWording", { kind: "report", heading: "" }]]);
});
test("what the server refuses goes back and says why, and what didn’t get there is kept to try again", async () => {
  more = (fn) => (fn === "looks.set" ? refuse("Not that color.", "invalid") : undefined); await open(); await type("Button", "#aa0000"); await leave("Button"); await saved(); expect(said()).toContain("Not that color."); expect(field("Button").value).toBe("#112233");
  let down = true; more = (fn) => (fn === "looks.set" && down ? refuse("climbOS can’t be reached.", "offline") : undefined); await type("Button", "#00aa00"); await leave("Button"); await saved(); expect(said()).toContain("can’t be reached"); expect(field("Button").value).toBe("#00aa00");
  down = false; await click("button", "Try again"); await wait(60); expect(kept.look.color.button).toBe("#00aa00"); expect(said()).not.toContain("can’t be reached");
});
const upload = async (picture: string, file: File) => { const input = document.querySelector<HTMLInputElement>(`input[data-picture=${picture}]`)!; Object.defineProperty(input, "files", { value: [file], configurable: true }); await act(async () => input.dispatchEvent(new Event("change", { bubbles: true }))); await wait(60); };
test("a picture that can’t be used says why beside its place, and one that can shows", async () => {
  await open(); await upload("wide", new File([new Uint8Array(3_000_001)], "big.png")); expect(said()).toContain("Use a picture under 3 MB."); expect(askedFor("look.picture")).toEqual([]);
  more = (fn) => (fn === "look.picture" ? refuse("Use a PNG, JPEG, WebP or SVG picture of at most 40 megapixels.", "invalid") : undefined); await upload("wide", new File(["x"], "a.txt")); expect(find("group", "Horizontal logo on light")!.textContent).toContain("Use a PNG, JPEG");
  more = (fn, a) => (fn === "look.picture" ? ((kept.pictures as Record<string, string>)[String(a.picture)] = "https://files.example/a", null) : undefined); await upload("square", new File(["x"], "a.png")); await saved();
  expect(askedFor("look.picture").at(-1)).toMatchObject({ picture: "square", file: btoa("x") }); expect(document.querySelector('[aria-label="Square logo on light"] img')!.getAttribute("src")).toBe("https://files.example/a");
  // It is the only logo, so it is the one that shows.
  expect(kept.look.logo.show).toBe("square"); expect(find("button", "Remove: Square logo on light")).toBeTruthy();
});
test("members see every choice and change none", async () => {
  kept.look.color.ink = "#000000"; await open("member"); expect(said()).toContain("Only the team’s owner and admins"); await click("button", /^More colors/); expect(field("Text").value).toBe("#000000");
  const typing = [...document.querySelectorAll<HTMLInputElement>("input:not([type=file]), textarea")].filter((e) => !e.closest("[aria-hidden=true]") && e.type !== "checkbox" && e.type !== "range" && e.getAttribute("aria-label")); expect(typing.length).toBeGreaterThan(8); expect(typing.filter((e) => !e.disabled).map((e) => e.getAttribute("aria-label"))).toEqual([]);
  expect(find("button", /Choose|Replace|Remove/)).toBeUndefined(); expect(find("radio", "4 px")).toHaveProperty("disabled", true); await click("radio", "PDF"); await wait(500); expect(askedFor("look.report")).toHaveLength(1); expect(saves()).toEqual([]);
});
test("Send me a test says where it went, and a viewer isn’t offered it", async () => {
  more = (fn) => (fn === "looks.test" ? "ann@example.com" : undefined); await open(); await type("Subject", "Not saved yet"); await click("button", "Send me a test"); await wait(); expect(said()).toContain("Sent to ann@example.com."); expect(askedFor("looks.test")[0]).toMatchObject({ kind: "report", words: { subject: "Not saved yet" } });
  await clear(); await open("viewer"); expect(find("button", "Send me a test")).toBeUndefined();
});
test("a part of the report moves by the keyboard’s own buttons, and the whole order is kept", async () => {
  await open(); await click("button", /^Order of the parts/); await click("button", "Move Findings and what works up"); expect(said()).toContain("Findings and what works is now 1 of 7"); await saved(); expect(kept.look.report.order).toEqual(["findings", "overview", "compare", "groups", "visitors", "technical", "questions"]);
  await click("button", "Usual order"); await saved(); expect(kept.look.report.order).toEqual([]);
});
test("a button in the report waits until it has words and an address", async () => {
  await open(); await type("What the button says", "Call us"); await saved(); expect(saves()).toEqual([]); expect(said()).toContain("Add an address, and it shows."); await type("Where the button leads", "studio.example/call"); await saved(); expect(kept.look.report.button).toEqual({ label: "Call us", url: "https://studio.example/call" });
});
test("a social link is kept once its address is whole", async () => {
  await open(); await click("button", /^Sign-off/); await click("button", "Add a link"); await type("Address of LinkedIn", "linkedin"); await saved(); expect(saves()).toEqual([]); await type("Address of LinkedIn", "linkedin.com/company/studio"); await saved(); expect(kept.look.email.social).toEqual([{ kind: "linkedin", url: "https://linkedin.com/company/studio" }]);
  await click("button", "Remove this link"); await saved(); expect(kept.look.email.social).toEqual([]);
});
test("the sending address shows its records to copy, what is wrong, and asks before it goes", async () => {
  const records = [{ record: "DKIM", name: "resend._domainkey", type: "TXT", value: "p=MIG", ttl: "Auto", status: "pending" }, { record: "SPF", name: "send", type: "MX", value: "feedback.example", ttl: "Auto", status: "verified", priority: 10 }], sender = { address: "hi@studio.example", domain: "studio.example", state: "broken", records, checkedAt: 1, problem: "The DNS records weren’t found any more." };
  let now: object | null = null; more = (fn) => { if (fn === "senders.get") return now; if (fn === "sender.add") { now = { ...sender, state: "waiting", problem: null }; return now; } if (fn === "sender.remove") { now = null; return null; } };
  await open(); await type("Address your emails come from", "hi@studio.example"); await act(async () => field("Address your emails come from").form!.requestSubmit()); await wait(60); expect(askedFor("sender.add")).toEqual([{ team: "t1", address: "hi@studio.example" }]);
  for (const x of ["Waiting for DNS", "resend._domainkey", "p=MIG", "Priority 10", "Not found yet"]) expect(said()).toContain(x); expect(all("button").filter((b) => b.textContent === "Copy value")).toHaveLength(2);
  now = sender; refresh("senders.get"); await wait(); expect(said()).toContain("weren’t found any more"); await click("button", "Remove…"); await wait(60); expect(askedFor("sender.remove")).toEqual([]); expect(said()).toContain("Remove hi@studio.example?"); await click("button", "Remove"); await wait(60); expect(askedFor("sender.remove")).toHaveLength(1);
});
test("a record that isn't found yet is said, so nobody thinks the button is broken", async () => {
  const now = { address: "hi@studio.example", domain: "studio.example", state: "proof", records: [{ record: "TXT", name: "_climbos.studio.example", type: "TXT", value: "climbos-domain=abc", ttl: "", status: "" }], checkedAt: 0, problem: null }; more = (fn) => (fn === "senders.get" || fn === "sender.check" ? now : undefined);
  await open(); expect(said()).not.toContain("Not found yet"); await click("button", "Check now"); await wait(60); expect(said()).toContain("Not found yet. It can take an hour or more after you add it. climbOS keeps looking.");
});
test("a domain is proved with one record first, and Resend’s records come after it", async () => {
  const txt = { record: "TXT", name: "_climbos.studio.example", type: "TXT", value: "climbos-domain=abc", ttl: "", status: "" }; let now: object = { address: "hi@studio.example", domain: "studio.example", state: "proof", records: [txt], checkedAt: 0, problem: null };
  more = (fn) => { if (fn === "senders.get") return now; if (fn === "sender.check") { now = { ...now, state: "waiting", records: [{ ...txt, record: "DKIM", name: "resend._domainkey.studio.example", value: "p=key" }] }; return now; } };
  await open(); expect(said()).toContain("Step 1 of 2"); expect(said()).toContain("shows that studio.example is yours"); expect(said()).toContain("climbos-domain=abc");
  await click("button", "Check now"); await wait(60); expect(said()).toContain("Step 2 of 2"); expect(said()).toContain("resend._domainkey.studio.example"); expect(said()).not.toContain("climbos-domain=abc");
});
