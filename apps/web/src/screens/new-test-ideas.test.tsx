// @vitest-environment happy-dom
// New test for quick looks, ideas, prices and shelves: what each form asks, what Start waits for, who takes part, the credits, and exactly what a start is given. Nothing leaves this file.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { costsOf, readingOf } from "@/lib/costs";
import { personas, shelfOrders } from "@climbos/engine";
import { all, clear, click, draw, find, said, type as typeIn, waits } from "./dom.fixture";

// These types aren't open yet; this is what a developer's own computer says.
vi.hoisted(() => { process.env.CLIMBOS_COMING = "1"; });
const USE = Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-opus-5-5"]));
const at = vi.hoisted(() => ({ q: "", may: false, mac: false, info: null as unknown, call: vi.fn(), sent: [] as { name: string; type: string }[], kept: new Map<string, unknown>(), keeps: true }));
const answer = (fn: string, args: never): unknown => {
  const a = args as { type: "look"; form: string; looks: boolean; works: { bytes: number; own?: number }[][] };
  return ({ "projects.names": () => ({ names: [], last: { any: null, types: [] } }), "teams.get": () => ({ defaults: { spendLimit: 20_000_000, visitorCount: 10, parallel: 2 }, use: USE, models: false, pays: "credit", costs: costsOf(USE as never) }), "credits.balance": () => ({ balance: 90_000_000, held: 0 }), "assets.mayTest": () => ({ on: at.may }),
    "tests.readingCost": () => a.works.map((parts) => readingOf(USE as never, { type: a.type, form: a.form, looks: a.looks, parts })) } as Record<string, () => unknown>)[fn]?.();
};
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app/new" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => at.info, useMacSignIns: () => ({ hosts: [], again: () => {} }), playHere: async () => {} }));
vi.mock("@/lib/call", async (original) => {
  const { useSyncExternalStore, useState } = await import("react");
  let n = 0; const heard = new Set<() => void>();
  return { ...(await original<object>()), call: at.call, refresh: () => { n++; heard.forEach((l) => l()); }, useData: (fn: string, args: unknown) => { useSyncExternalStore((l) => { heard.add(l); return () => heard.delete(l); }, () => n); return { data: args ? answer(fn, args as never) : undefined, error: undefined }; },
    useAct: () => { const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false); return { busy, error, setError, act: async (work: () => Promise<void>) => { setBusy(true); try { await work(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); } } }; } };
});
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { id: "u1", staff: false } }) }));
vi.mock("@/lib/uploads", async (original) => ({ ...(await original<object>()), uploadAsset: async (_: string, { file }: { file: File }) => { at.sent.push({ name: file.name, type: file.type }); return `id-${at.sent.length}`; } }));
// happy-dom has no database, so this stands in for the browser's. The real one is tried in a real browser.
vi.mock("@/lib/works", async (original) => ({ ...(await original<object>()), keepWorks: async (place: string, works: { text?: unknown }[]) => { if (!at.keeps) return false; if (works.some((w) => w.text !== undefined)) at.kept.set(place, works); else at.kept.delete(place); return true; }, keptWorks: async (place: string) => at.kept.get(place) ?? null }));
vi.mock("@/lib/picture", async (original) => ({ ...(await original<object>()), readPicture: async (f: File, side: number) => { if (f.name.includes("bad")) throw new Error("This picture can’t be opened, so try another one."); return { blob: new Blob([f.name], { type: "image/jpeg" }), width: side, height: 400, ...(f.name.includes("pale") ? { dark: true } : {}) }; } }));
vi.mock("@/lib/pdf-pictures", () => ({ pdfPictures: async () => [1, 2].map((n) => ({ blob: new Blob([`${n}`]), width: 900, height: 1200 })) }));
vi.mock("@/lib/shelf-picture", () => ({ drawShelf: async (s: { things: unknown[] }, _p: unknown, most = 6) => shelfOrders(s.things.length).slice(0, most).map((_, i) => new File(["s"], `shelf-${i + 1}.jpg`, { type: "image/jpeg" })), drawClose: async (s: { things: { id: string }[] }) => s.things.map((t) => new File(["c"], `close-${t.id}-1.jpg`, { type: "image/jpeg" })) }));
const { blank, draft } = await import("./app"), { NewTest } = await import("./new-test"), { pickType, opened, againOf } = await import("./new-test-types"), { dropPictures } = await import("@/lib/ideas"), { TYPE_GROUPS } = await import("@/lib/test-types");

const paused = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const until = async (what: () => boolean) => { for (let i = 0; i < 100 && !what(); i++) await paused(20); if (!what()) throw new Error(`Still not there. The page says: ${said().slice(0, 1800)}`); };
const open = async (type: "look" | "idea" | "shelf") => { draft.now = pickType(blank(), type); await draw(<NewTest />); await paused(5); };
const drop = async (label: string, ...files: File[]) => {
  const input = document.querySelector<HTMLInputElement>(`[aria-label="${label}"] input[type=file]`)!;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await paused(30);
};
const png = (name = "logo.png") => new File(["x"], name, { type: "image/png" });
const step = async (n: 1 | 2 | 3) => { at.q = n === 1 ? "" : `step=${n}`; await draw(<NewTest />); await paused(5); };
const start = () => find("button", /^Start (test|\d tests)$/) as HTMLButtonElement;
const box = async (label: string, value: string) => { const e = document.querySelector<HTMLTextAreaElement | HTMLInputElement>(`[aria-label="${label}"]:is(input,textarea)`)!; if (!e) throw new Error(`No field ${label}: ${said().slice(0, 900)}`); await act(async () => { Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(e, value); e.dispatchEvent(new Event("input", { bubbles: true })); }); };
/** What the server is asked to start. */
const asked = () => at.call.mock.calls.find(([fn]) => fn === "tests.start")![1] as { mode: string; count: number; subject: { title: string; text?: string; files: string[]; fields: Record<string, string> }; versions?: unknown[]; quick?: boolean };
beforeEach(() => { Object.assign(at, { q: "", may: true, mac: false, info: null, keeps: true }); at.sent.length = 0; at.kept.clear(); at.call.mockReset(); at.call.mockImplementation(async (fn: string) => (fn === "tests.start" ? { uuid: "r1", status: "queued" } : await new Promise(() => {}))); opened.tab = null; vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {}; });
afterEach(async () => { dropPictures(draft.now.subject?.work); await clear(); });

describe("the picker", () => {
  test("has them in a group of their own, each with a name, an icon and a short line", () => {
    const g = TYPE_GROUPS.find((x) => x.title === "Ideas and names")!;
    expect(g.types.map((t) => [t.title, t.short!.length <= 20, t.note.length > 0])).toEqual([["Quick look", true, true], ["Idea or pricing", true, true], ["Shelf", true, true]]);
  });
});

describe("every form", () => {
  test("has no control of the browser's own, and offers no quick check", async () => {
    for (const [type, forms] of [["look", ["Logo", "Name", "Slogan", "Poster", "Screen"]], ["idea", ["Business idea", "Pricing"]], ["shelf", ["Package", "Listing", "Local business"]]] as const) {
      await open(type);
      for (const f of forms) { await click("radio", f); expect([f, document.querySelectorAll("select, input[type=checkbox], input[type=radio], input[type=number]").length, said().includes("undefined")]).toEqual([f, 0, false]); expect([f, said().includes("Compare versions")]).toEqual([f, f !== "Listing" && f !== "Local business"]); }
      await step(3); expect([type, start().disabled, said().includes("How thorough?"), said().includes("Devices")]).toEqual([type, true, false, false]);
      await clear();
    }
  });
});

test("an idea or prices name nobody who is left out before there is a picture", async () => {
  await open("idea");
  for (const f of ["Business idea", "Pricing"]) { await click("radio", f); expect([f, said().includes("nobody who is blind")]).toEqual([f, false]); }
  await click("radio", "Pictures or PDF"); expect(said()).not.toContain("nobody who is blind");
  await drop("The prices", png()); expect(said()).toContain("There are only pictures, so nobody who is blind takes part.");
});

describe("a logo", () => {
  test("is started blind, with its small picture, by people who can see it", async () => {
    await open("look");
    expect(said()).toContain("It is deleted 30 days after the test.");
    expect(said()).toContain("nobody who is blind takes part");
    await step(3); expect(said()).toContain("Add a picture of the logo.");
    await step(1); await drop("The logo", png());
    await step(3); expect(said()).toContain("Say what it is really for.");
    await step(1); await box("What it is for", "A bakery"); await box("The name on it", "Norrland");
    await step(3); expect(said()).toContain("Logo, Norrland");
    expect(said()).toMatch(/About \d+ credits/);
    await click("button", /^Start test$/); await until(() => at.call.mock.calls.some(([fn]) => fn === "tests.start"));
    expect(asked()).toMatchObject({ mode: "blind", count: 10, subject: { type: "look", title: "Norrland", files: ["id-1"], fields: { form: "logo", what: "A bakery", name: "Norrland" } } });
    expect([at.sent, asked().quick]).toEqual([[{ name: "look.jpg", type: "image/jpeg" }], undefined]);
    // What was started is out of this browser.
    await until(() => at.kept.size === 0);
  });
  test("that can't be opened says why, and one that is nearly white says what is behind it", async () => {
    await open("look"); await drop("The logo", png("bad.png"));
    expect(all("alert")[0]!.textContent).toBe("This picture can’t be opened, so try another one.");
    await drop("The logo", png("pale.png"));
    expect([all("alert").length, said().includes("Shown on a dark ground")]).toEqual([0, true]);
  });
  test("waits for the yes that it may be tested", async () => {
    at.may = false; await open("look"); await drop("The logo", png()); await box("What it is for", "A bakery");
    expect(said()).toContain("I may test the logos I add");
    await step(3); expect([start().disabled, said().includes("Confirm that you may test this logo.")]).toEqual([true, true]);
  });
  test("comes back after the page was closed, with its picture", async () => {
    await open("look"); await drop("The logo", png()); await box("What it is for", "A bakery");
    await paused(700); expect(at.kept.size).toBe(1);
    await clear(); draft.now = pickType(blank(), "look"); await draw(<NewTest />);
    await until(() => said().includes("logo.png"));
    expect(document.querySelector<HTMLInputElement>('[aria-label="What it is for"]')!.value).toBe("A bakery");
  });
});

describe("a name", () => {
  test("is compared with two others by the same people, and everybody can take part", async () => {
    await open("look"); await click("radio", "Name"); await box("The name", "Brisa"); await box("What it is for", "A cleaning spray");
    expect(said()).not.toContain("blind");
    await click("button", "Add a version"); await step(3); expect(said()).toContain("Version B: Type the name.");
    await step(1); await box("The name of version B", "Tidy Tin");
    await step(3); expect(said()).toContain("Estimate for both versions");
    await click("button", /^Start 2 tests$/); await until(() => at.call.mock.calls.some(([fn]) => fn === "tests.start"));
    expect(asked().versions).toEqual([{ type: "look", title: "Tidy Tin", text: "Tidy Tin", files: [], fields: { form: "name", what: "A cleaning spray" } }]);
  });
});

describe("an idea", () => {
  test("asks for a part of life that doesn't give it away, says so while it is typed, and asks in dollars", async () => {
    await open("idea"); await box("What part of life is it about?", "what children eat at school"); await box("Name of the idea", "School plate");
    expect(said()).toContain("“school” is in its name too, so it may give the idea away.");
    await box("Name of the idea", "Warm box"); expect(said()).not.toContain("give the idea away.");
    await box("The idea", "A warm lunch, brought to school."); await box("What part of life is it about?", "lunch on weekdays");
    expect(said()).toContain("US dollar (USD)");
    await step(2); expect(said()).toContain("A price range takes five answers or more");
    await step(3); expect(said()).toContain("Warm box, 6 words");
    await click("button", /^Start test$/); await until(() => at.call.mock.calls.some(([fn]) => fn === "tests.start"));
    expect(asked().subject).toEqual({ type: "idea", title: "Warm box", text: "A warm lunch, brought to school.", files: [], fields: { form: "idea", about: "lunch on weekdays", currency: "USD", per: "once" } });
  });
  test("of 1,200 words is refused with what to do", async () => {
    await open("idea"); await box("What part of life is it about?", "lunch"); await box("The idea", "word ".repeat(1200));
    expect(said()).toContain("1,200/1,000");
    await step(3); expect(said()).toContain("This is 1,200 words. A test takes up to 1,000, so use a shorter version.");
  });
  test("asks for one kind of price unless each is to say for themselves, which it says takes more people", async () => {
    const per = () => document.querySelector('[role=combobox][aria-label="The price is for"]')!.textContent, sent = async () => { at.call.mockClear(); await step(3); await click("button", /^Start test$/); await until(() => at.call.mock.calls.some(([fn]) => fn === "tests.start")); return asked().subject.fields.per; };
    await open("idea"); expect(per()).toBe("One payment"); await click("radio", "Pricing"); expect(per()).toBe("One payment");
    for (const [text, says] of [["Pro: $12 a month", "A month"], ["Pro: $12/mo", "A month"], ["Pro: $120, billed monthly", "A month"], ["The Works: $90 for good", "One payment"]] as const) { await box("The plans", text); expect([text, per()]).toEqual([text, says]); }
    // Nothing is read from a picture, so the form says that somebody has to look.
    const CHECK = "climbOS can’t take this from a picture"; expect(said()).not.toContain(CHECK); await click("radio", "Pictures or PDF"); expect(said()).toContain(CHECK); await click("radio", "Type the plans"); expect(said()).not.toContain(CHECK);
    await box("The plans", "Pro: $12 a month"); expect(await sent()).toBe("month");
    await clear(); await open("idea"); await click("radio", "Pricing"); await box("The plans", "Pro: $12 a month"); expect(said()).not.toContain("takes more people");
    await click("combobox", "The price is for"); await until(() => all("option").length > 0); await click("option", "Each says for themselves");
    expect(per()).toBe("Each says for themselves"); expect(said()).toContain("They may price it in different ways, so a range takes more people.");
    expect(await sent()).toBeUndefined();
  });
  test("finds a currency by typing, or everybody's own", async () => {
    await open("idea"); await click("combobox", "Currency"); await until(() => Boolean(document.querySelector('[aria-label="Find a currency or country"]')));
    await box("Find a currency or country", "bangla"); await until(() => all("option").length === 1);
    expect(all("option")[0]!.textContent).toBe("Bangladeshi taka (BDT)");
    await click("option", "Bangladeshi taka (BDT)"); expect(draft.now.subject!.fields!.currency).toBe("BDT");
    await click("combobox", "Currency"); await until(() => Boolean(document.querySelector('[aria-label="Find a currency or country"]')));
    await box("Find a currency or country", "own"); await until(() => all("option").length === 1); await click("option", "Each in their own money");
    expect(said()).toContain("which mixed groups seldom give");
  });
  test("a price list is a PDF as well, whose pages become pictures", async () => {
    await open("idea"); await click("radio", "Pricing"); await click("radio", "Pictures or PDF");
    await drop("The prices", new File(["%PDF"], "prices.pdf", { type: "application/pdf" })); await until(() => said().includes("prices.pdf, page 2"));
    await step(3); expect(said()).toContain("Say in one line what is sold.");
    await step(1); await box("What is sold, in one line", "An appointment book"); await step(3);
    await click("button", /^Start test$/); await until(() => at.call.mock.calls.some(([fn]) => fn === "tests.start"));
    expect([asked().subject.files.length, asked().subject.fields, asked().subject.text]).toEqual([2, { form: "pricing", what: "An appointment book", currency: "USD", per: "once" }, undefined]);
  });
});

describe("a shelf", () => {
  test("sends six orders and everything close up, among made-up rivals", async () => {
    await open("shelf"); await box("What do people come for?", "oat drink"); await box("Name", "Norrland"); await box("Price", "£2.49");
    expect(said()).toContain("some cheaper and some dearer than yours");
    await click("button", /^See what they see first/); await until(() => Boolean(document.querySelector('img[alt="“Norrland” among its rivals"]')));
    await step(3); expect(said()).toContain("Norrland, among made-up rivals");
    await click("button", /^Start test$/); await until(() => at.call.mock.calls.some(([fn]) => fn === "tests.start"));
    expect(asked()).toMatchObject({ mode: "blind", subject: { title: "Norrland", fields: { form: "packaging", what: "oat drink", price: "£2.49" } } });
    expect(asked().subject.files).toHaveLength(12);
  });
  test("says when a price has no number, since then nobody's is shown", async () => {
    await open("shelf"); await box("What do people come for?", "oat drink"); await box("Name", "Norrland"); await box("Price", "ask us");
    expect(said()).toContain("There is no number in your price, so nobody’s is shown.");
  });
  test("takes rivals of the person's own, and waits for their names", async () => {
    await open("shelf"); await click("radio", "Local business"); await box("What are people looking for?", "a plumber"); await box("Name", "Brook"); await click("radio", "Rivals you add");
    expect(said()).toContain("a shared report says Rival A.");
    await step(3); expect(said()).toContain("Type the name of every rival.");
    await step(1); await box("Name of rival 1", "Dale"); await box("Stars of rival 1", "4.1"); await click("button", "Add a rival"); await box("Name of rival 2", "Zeal"); await drop("Picture of rival 2", png("zeal.png"));
    await step(3); await click("button", /^Start test$/); await until(() => at.call.mock.calls.some(([fn]) => fn === "tests.start"));
    expect(JSON.parse(asked().subject.fields.rivals!)).toEqual([{ name: "Dale", rating: "4.1" }, { name: "Zeal" }]);
  });
});

describe("test again", () => {
  test("opens the same form with what was typed, and asks for the pictures", async () => {
    const setup = { subject: { type: "shelf", title: "Norrland", text: "Oats.", files: [{ name: "shelf-1.jpg", mime: "image/jpeg", size: 1, asset: "a" }], fields: { form: "packaging", what: "oat drink" } }, personas: [personas[0]] };
    draft.now = { ...blank(), ...againOf(setup as never, "norrland.example", "u1"), again: "u1" }; await draw(<NewTest />);
    expect([document.querySelector<HTMLInputElement>('[aria-label="Name"]')!.value, draft.now.subject!.files]).toEqual(["Norrland", []]);
  });
});
