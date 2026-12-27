// The New test forms of the types of phase 6 and of a translated page: what each shows, why Start waits, and exactly what a start is given.
import { costsOf } from "@/lib/costs";
import { confirmCost, siteCost, testCost } from "@/lib/more-cost";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { exchangesText, likelyVisit, personas, type Persona, type Setup } from "@climbos/engine";

const TEAM = vi.hoisted(() => ({ defaults: { spendLimit: 20_000_000, visitorCount: 10, parallel: 2 }, use: Object.fromEntries(["people", "visitors", "report", "prepare", "situations", "check"].map((k) => [k, "claude-haiku-5-5"])), models: false, pays: "credit" }));
Object.defineProperty(TEAM, "costs", { enumerable: true, get: () => costsOf(TEAM.use as never) });
const at = vi.hoisted(() => ({ mac: false, info: null as unknown, sets: undefined as unknown, q: "", watches: undefined as unknown, clicks: new Map<string, () => void>(), call: vi.fn(async (_fn: string, _args: unknown): Promise<unknown> => ({ uuid: "r1", status: "queued" })) }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams(at.q), usePathname: () => "/app" }));
vi.mock("@/lib/mac", async (original) => ({ ...(await original<object>()), useMac: () => at.mac, useMacInfo: () => at.info, useMacSignIns: () => ({ hosts: [], again: () => {} }), playHere: async () => {} }));
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), call: at.call, refresh: () => {},
  useData: (fn: string, args: unknown) => ({ data: args ? ({ "projects.names": { names: [], last: { any: null, types: [] } }, "teams.get": TEAM, "credits.balance": { balance: 5_000_000 }, "runs.sets": at.sets, "watches.list": at.watches } as Record<string, unknown>)[fn] : undefined, error: undefined }),
  useAct: () => ({ busy: false, error: null, setError: () => {}, /* The page goes on to the test's own page, which nothing drawn on a server can. */ act: async (work: () => Promise<void>) => { try { await work(); } catch (e) { if (!/startTransition/.test(String(e))) throw e; } return true; } }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { staff: false } }) }));
vi.mock("@/ui/kit", async (original) => {
  const kit = await original<typeof import("@/ui/kit")>();
  return { ...kit, Button: (p: React.ComponentProps<typeof kit.Button>) => { if (p.onClick && !p.disabled) at.clicks.set([p.children].flat().join(""), p.onClick as never); return <kit.Button {...p} />; } };
});
const { blank, draft } = await import("./app"), { opened, againOf, macPlays, macSays, fromWatch, pickType, subjectStart, afterStart } = await import("./new-test-types"), { NewTest } = await import("./new-test"), { subjectWhy } = await import("./new-test-email");
const { cardsOf, daysOf, moved, readInto, withDay, withoutEmail } = await import("@/lib/more-draft"), { LISTING_REFUSED } = await import("@/server/listing"), { readPage } = await import("./new-test-kinds"), { moreTrouble } = await import("@/lib/more-words");
type Draft = import("./app").Draft;
type DraftFile = import("./app").DraftFile;
type DraftSubject = import("./app").DraftSubject;

const file = (key: string, over: Partial<DraftFile> = {}): DraftFile => ({ key, id: key, name: `${key}.png`, mime: "image/png", size: 9, progress: 1, ...over });
const eml = (n: number, over: Partial<DraftFile> = {}) => file(`e${n}`, { name: `mail-${n}.eml`, mime: "message/rfc822", subject: `Day ${n}`, from: "mia@larkfield.example", ...over });
const html = (n: number, over: Partial<DraftFile> = {}) => eml(n, { name: `mail-${n}.html`, mime: "text/html", subject: "", from: "", ...over });
const of = (type: DraftSubject["type"], part: Partial<DraftSubject> = {}, more: Partial<Draft> = {}) => { const d = pickType(blank(), type); return { ...d, address: "https://larkfield.example", ...more, subject: { ...d.subject!, ...part } } as Draft & { subject: DraftSubject }; };
const page = (d?: Draft) => { if (d) draft.now = d; at.clicks.clear(); return renderToStaticMarkup(<NewTest />); };
/** The page with its second or third step open. */
const stepped = (step: 2 | 3, d?: Draft) => { const q = at.q; at.q = `${q}&step=${step}`; try { return page(d); } finally { at.q = q; } };
const everyStep = (d?: Draft) => page(d) + stepped(2) + stepped(3);
type Asked = Record<string, unknown> & { subject?: { title: string; text?: string; files: string[]; fields: Record<string, string> } };
/** Draws the last step, presses Start and gives what tests.start was asked. */
const started = async (d: Draft) => { stepped(3, d); at.call.mockClear(); at.clicks.get("Start test")?.(); await new Promise((r) => setTimeout(r, 0)); return at.call.mock.calls.find(([fn]) => fn === "tests.start")?.[1] as Asked; };
const pieces = (...all: [string, string][]) => ({ cards: JSON.stringify(all.map(([title, text]) => ({ title, text }))) });
const exchanges = (...all: [string, string][]) => ({ cards: JSON.stringify(all.map(([asked, reply]) => ({ asked, reply }))) });
const LISTING = { title: "Larkfield Meals", text: "Plan a week of meals.", files: [file("icon", { icon: true }), file("s1"), file("s2")], fields: { maker: "Larkfield Labs", category: "Food", term: "meal planner" } };
const VIDEO = { title: "Five dinners in an hour", files: [file("clip", { name: "clip.mp4", mime: "video/mp4" }), file("thumb")], fields: { channel: "Larkfield Kitchen", topic: "quick home cooking" } };
beforeEach(() => { Object.assign(at, { mac: false, info: null, sets: undefined, q: "", watches: undefined }); at.call.mockClear(); draft.now = blank(); });

describe("each form", () => {
  const SHOWS: [DraftSubject["type"], string[]][] = [
    ["sequence", ["The emails, in the order they are sent", "A personal inbox", "A work inbox", "Name of this sequence", "Quick check", "Each reader gets the emails one day at a time, and stops getting them if they unsubscribe."]],
    ["productEmail", ["When does it arrive?", "Password reset", "Your brand’s name", "Subject line", "Quick check"]],
    ["appListing", ["Link to the listing", "Read from the store page", "App name", "Subtitle", "Maker", "Category", "Leave it empty for a free app.", "The first lines of the description", "What people search for", "Icon", "Screenshots", "Quick check", "climbOS writes seven others so yours sits among them. That is one small charge when the test starts."]],
    ["youtube", ["Title", "Channel name", "Used to pick the other videos. Viewers are never told.", "Thumbnail", "The first 30 seconds", "An MP4 or MOV of up to 60 seconds. People see still frames, sound off.", "Captions", "Add a version", "Quick check", "climbOS writes seven others"]],
    ["aiAnswer", ["Your brand’s name", "What do buyers ask about?", "Your name is never part of the question.", "Competitors to look for", "Each person asks their own question. Every question is a paid web search.", "This shows what Claude answers today, with web search. Other assistants may answer differently, and so may Claude tomorrow."]],
    ["brandVoice", ["The pieces", "Add a piece", "Company name", "Your rules", "Readers are never told.", "Words you never use", "Quick check"]],
    ["support", ["Written by a person", "Written by a chatbot", "Readers aren’t told which.", "What the customer wrote", "The reply", "Company name", "Your rules", "Words you never use", "Names inside a sentence aren’t found."]],
  ];
  test("an AI answer's form asks for nothing the report doesn't use, and promises no link check", () => {
    expect(everyStep(of("aiAnswer"))).not.toMatch(/Your website|link to it/);
  });
  test("shows its parts, with nothing of the browser's own", () => {
    for (const [type, parts] of SHOWS) {
      const out = everyStep(of(type));
      for (const p of parts) expect(out, `${type}: ${p}`).toContain(p);
      expect(out, type).not.toMatch(/<select\b/);
      expect(out, type).not.toMatch(/<[^>]*\stitle="/);
      expect(out, type).not.toMatch(/Mac app|MCP/);
    }
  });
  test("has no Quick check where it would leave too few, and starts there as a full test", () => {
    for (const type of ["aiAnswer", "support"] as const) {
      expect(everyStep(of(type))).not.toContain("Quick check");
      expect(pickType({ ...blank(), kind: "quick" }, type).kind).toBe("full");
    }
  });
});

describe("why Start waits, one thing at a time", () => {
  const why = (d: Draft, people?: number) => subjectWhy(d, people);
  test("a sequence", () => {
    expect(why(of("sequence"))).toBe("A sequence has 3 to 7 emails.");
    expect(why(of("sequence", { files: [eml(1), eml(2)] }))).toBe("A sequence has 3 to 7 emails.");
    expect(why(of("sequence", { files: [eml(1), html(2), eml(3)] }))).toBe("“mail-2.html” has no subject line. Type one.");
    expect(why(of("sequence", { files: [eml(1), html(2, { subject: "Hello" }), eml(3)] }))).toBe("Type the address these emails are sent from.");
    expect(why(of("sequence", { files: [eml(1), eml(2), eml(3)], fields: { fromAddress: "mia" } }))).toBe("Type the From address as name@example.com.");
    expect(why(of("sequence", { files: [eml(1), eml(2), eml(3)] }, { address: "" }))).toBeNull();
    expect(why(of("sequence", { files: [eml(1), eml(2), eml(3, { id: undefined })] }))).toBe("Wait for the files to finish uploading.");
    expect(why(of("sequence", { files: [eml(1), eml(2), eml(3), eml(4, { id: undefined, error: "x", refused: true })] }))).toBe("Remove the files that can’t be used.");
    expect(why(of("sequence", { files: [eml(1), eml(2), eml(3)] }))).toBeNull();
  });
  test("a product email asks for its moment first", () => {
    expect(why(of("productEmail"))).toBe("Choose when the email arrives.");
    expect(why(of("productEmail", { fields: { moment: "welcome" } }))).toBe("Add the subject line.");
  });
  test("a listing", () => {
    expect(why(of("appListing"))).toBe("Type the app’s name.");
    expect(why(of("appListing", { title: "A" }))).toBe("Paste the description.");
    expect(why(of("appListing", { title: "A", text: "x".repeat(4001) }))).toBe("The description is over 4,000 characters.");
    expect(why(of("appListing", { title: "A", text: "b", files: [file("s1"), file("s2")] }))).toBe("Upload the icon and at least one screenshot.");
    expect(why(of("appListing", { title: "A", text: "b", files: [file("i", { icon: true })] }))).toBe("Upload the icon and at least one screenshot.");
    expect(why(of("appListing", LISTING, { address: "" }))).toBeNull();
    expect(why(of("appListing", LISTING))).toBeNull();
  });
  test("a video and its versions", () => {
    expect(why(of("youtube"))).toBe("Type the video’s title.");
    expect(why(of("youtube", { title: "A", files: [VIDEO.files[0]!] }))).toBe("Upload the thumbnail.");
    expect(why(of("youtube", VIDEO))).toBeNull();
    const same = { type: "youtube" as const, title: VIDEO.title, text: "", files: [file("x", { id: "thumb" })] };
    expect(why(of("youtube", VIDEO, { versions: [{ ...same, title: "" }] }))).toBe("Version B: Type the video’s title.");
    expect(why(of("youtube", VIDEO, { versions: [same] }))).toBe("Versions A and B are the same. Change one of them.");
    expect(why(of("youtube", VIDEO, { versions: [{ ...same, title: "Dinner, sorted" }] }))).toBeNull();
  });
  test("an AI answer, a voice and support replies", () => {
    expect(why(of("aiAnswer"))).toBe("Type your brand’s name.");
    expect(why(of("aiAnswer", { title: "Larkfield" }))).toMatch(/^Say what people would ask about/);
    expect(why(of("aiAnswer", { title: "Larkfield", fields: { category: "meal planners", rivals: "a\nb\nc\nd\ne\nf" } }))).toBe("Name up to 5 competitors.");
    expect(why(of("aiAnswer", { title: "Larkfield", fields: { category: "meal planners" } }), 13)).toMatch(/takes up to 10 people/);
    expect(why(of("aiAnswer", { title: "Larkfield", fields: { category: "meal planners" } }), 10)).toBeNull();
    expect(why(of("brandVoice"))).toBe("Add at least two pieces.");
    expect(why(of("brandVoice", { fields: pieces(["Home", "Hi there"], ["Mail", ""]) }))).toBe("“Mail” has no text. Paste it, or remove the piece.");
    expect(why(of("brandVoice", { fields: { ...pieces(["Home", "Hi there"], ["", "Bye"]), rules: Array(11).fill("a").join("\n") } }))).toBe("Give up to 10 rules, each in one line.");
    expect(why(of("brandVoice", { fields: pieces(["Home", "Hi there"], ["", "Bye"]) }))).toBeNull();
    expect(why(of("support"))).toBe("Add at least one exchange: what the customer wrote and the reply.");
    expect(why(of("support", { fields: exchanges(["Late?", "Sorry."], ["Broken", ""]) }))).toBe("Exchange 2 is missing the reply.");
    expect(why(of("support", { fields: exchanges(["Late?", "Sorry."], ["Broken", "A new one is on its way."]) }), 5)).toBe("With 2 exchanges you need at least 6 people, so each reply is read by three.");
    expect(why(of("support", { fields: exchanges(["Late?", "Sorry."]) }), 5)).toBeNull();
  });
});

describe("a sequence's emails", () => {
  const s = of("sequence", { files: [eml(1), eml(2), file("bad", { refused: true, error: "no" }), html(3, { subject: "Third" })] }).subject;
  test("get days that fill themselves in, and moving one never makes the days go down", () => {
    expect(daysOf(s)).toEqual([0, 2, 4]);
    const set = { ...s, fields: { gaps: withDay(s, 1, 6) } };
    expect(daysOf(set)).toEqual([0, 6, 6]);
    const after = { ...set, files: moved(set, 2, -1) };
    expect(after.files.filter((f) => !f.refused).map((f) => f.key)).toEqual(["e1", "e3", "e2"]);
    expect(daysOf(after)).toEqual([0, 6, 6]);
    expect(moved(set, 0, -1)).toEqual(set.files);
    expect(withDay(s, 2, 1)).toBe("0,2,2");
    expect(withoutEmail({ ...s, fields: { gaps: "0,3,5" } }, "e1")).toBe("0,2");
    expect(withoutEmail({ ...s, fields: { gaps: "0,3,5" } }, "e2")).toBe("0,5");
  });
  test("each show their subject: an .html email's can be typed, an .eml's can't", () => {
    const out = page(of("sequence", s));
    expect(out).toContain("Day 2");
    expect(out.match(/aria-label="Subject line of email \d"/g)).toEqual(['aria-label="Subject line of email 3"']);
    expect(out).toContain('aria-label="Move email 3 up"');
    expect(out).toContain('aria-label="Days after the first, email 2"');
  });
  test("are sent in order with their days, and typed subjects stand beside the right one", async () => {
    const sent = (await started(of("sequence", { ...s, files: moved(s, 2, -1).filter((f) => !f.refused), title: "Welcome", fields: { inbox: "work", fromAddress: "mia@larkfield.example" } }))).subject!;
    expect(sent).toEqual({ type: "sequence", title: "Welcome", files: ["e1", "e3", "e2"], fields: { gaps: "0,2,4", inbox: "work", fromAddress: "mia@larkfield.example", subjects: "\nThird\n" } });
  });
  test("a sequence of .eml files sends no subjects", async () => {
    expect((await started(of("sequence", { files: [eml(1), eml(2), eml(3)] }))).subject!.fields).toEqual({ gaps: "0,2,4", inbox: "personal" });
  });
});

describe("a store page that is read", () => {
  const GOT = { name: "Larkfield Meals", subtitle: "Dinner, sorted", maker: "Larkfield Labs", category: "Food", price: "", text: "Plan a week.", icon: "https://pics.example/icon.png", shots: ["https://pics.example/1.png"] };
  const now = () => of("appListing", { title: "Typed", fields: { term: "meals", price: "$2", page: "store.example/larkfield" } });
  test("is asked for once, fills the fields and never adds a picture", async () => {
    draft.now = now(); at.call.mockResolvedValueOnce(GOT);
    const set = (part: Partial<Draft>) => { draft.now = { ...draft.now, ...part }; };
    expect(await readPage("t1" as never, "store.example/larkfield", set)).toEqual({ read: true });
    expect(at.call.mock.calls).toEqual([["listing.read", { team: "t1", address: "store.example/larkfield" }]]);
    expect(draft.now.subject).toMatchObject({ title: "Larkfield Meals", text: "Plan a week.", files: [], fields: { subtitle: "Dinner, sorted", maker: "Larkfield Labs", term: "meals", price: "$2" } });
    const out = page();
    expect(out).toContain("https://pics.example/icon.png");
    expect(out).toContain("https://pics.example/1.png");
    expect(at.call.mock.calls).toHaveLength(1);
  });
  test("a refusal is said and leaves the fields as they were", async () => {
    draft.now = now(); at.call.mockResolvedValueOnce({ refused: LISTING_REFUSED });
    const before = draft.now, set = vi.fn();
    expect(await readPage("t1" as never, "store.example/larkfield", set)).toEqual({ refused: LISTING_REFUSED });
    expect(set).not.toHaveBeenCalled();
    expect(draft.now).toBe(before);
    expect(page()).toMatch(/<input(?=[^>]*aria-label="App name")(?=[^>]*value="Typed")(?![^>]* disabled=)/);
  });
  test("what was typed while it was read stays, and the rest is filled", async () => {
    draft.now = now();
    const set = (part: Partial<Draft>) => { draft.now = { ...draft.now, ...part }; }, typed = (part: Partial<DraftSubject>) => set({ subject: { ...draft.now.subject!, ...part } });
    at.call.mockImplementationOnce(async () => { typed({ title: "Typed since", fields: { ...draft.now.subject!.fields, maker: "" , category: "Cooking" } }); return GOT; });
    expect(await readPage("t1" as never, "store.example/larkfield", set)).toEqual({ read: true, kept: true });
    expect(draft.now.subject).toMatchObject({ title: "Typed since", text: "Plan a week.", fields: { subtitle: "Dinner, sorted", category: "Cooking", price: "$2" } });
    // Everything it gives was typed over, so nothing may be called read from the page.
    draft.now = now();
    at.call.mockImplementationOnce(async () => { typed({ title: "Mine" }); return { ...GOT, subtitle: "", maker: "", category: "", text: "" }; });
    expect(await readPage("t1" as never, "store.example/larkfield", set)).toEqual({ kept: true });
    expect(draft.now.subject!.title).toBe("Mine");
  });
  test("an answer about an address that was changed meanwhile is dropped, a refusal too", async () => {
    for (const answer of [GOT, { refused: LISTING_REFUSED }]) {
      draft.now = now();
      const set = vi.fn();
      at.call.mockImplementationOnce(async () => { draft.now = { ...draft.now, subject: { ...draft.now.subject!, fields: { ...draft.now.subject!.fields, page: "store.example/other" } } }; return answer; });
      expect(await readPage("t1" as never, "store.example/larkfield", set)).toBeNull();
      expect(set).not.toHaveBeenCalled();
    }
  });
  test("a lost connection leaves the fields alone", async () => {
    draft.now = now(); at.call.mockRejectedValueOnce(new Error("offline"));
    const before = draft.now, set = vi.fn();
    await expect(readPage("t1" as never, "store.example/larkfield", set)).rejects.toThrow("offline");
    expect([set.mock.calls, draft.now === before]).toEqual([[], true]);
  });
  test("fills the listing even when another type is shown by then", () => {
    const aside = pickType(now(), "newsletter");
    expect(readInto(aside, GOT, now().subject!).part).toMatchObject({ others: { appListing: { title: "Larkfield Meals" } } });
    expect(readInto(blank(), GOT, now().subject!)).toEqual({ part: null, kept: false });
  });
  test("what was read about the page isn't sent", async () => {
    const sent = (await started(of("appListing", { ...LISTING, fields: { ...LISTING.fields, page: "store.example/x", pictures: "[]" } }))).subject!;
    expect(sent).toEqual({ type: "appListing", title: "Larkfield Meals", text: "Plan a week of meals.", files: ["icon", "s1", "s2"], fields: { ...LISTING.fields, icon: "icon" } });
  });
});

describe("what a start is given", () => {
  test("a video sends its thumbnail first, and a version only its own title and thumbnail", () => {
    const d = of("youtube", { ...VIDEO, text: "Recipes below", fields: { ...VIDEO.fields, captions: "Hello" } } as never, { versions: [{ type: "youtube", title: "Dinner, sorted", text: "", files: [file("t2")], fields: {} }] });
    const got = subjectStart(d);
    expect(got.subject).toEqual({ type: "youtube", title: VIDEO.title, text: "Recipes below", files: ["thumb", "clip"], fields: { ...VIDEO.fields, captions: "Hello" } });
    expect(got.versions).toEqual([{ type: "youtube", title: "Dinner, sorted", text: "Recipes below", files: ["t2", "clip"], fields: { ...VIDEO.fields, captions: "Hello" } }]);
  });
  test("an email address in a support card is shown as removed, and never sent", async () => {
    const d = of("support", { fields: { ...exchanges(["Write to sarah@pellowick.example please", "We will."]), rules: "Say sorry once.", never: "unfortunately", company: "Larkfield" } });
    const out = page(d);
    expect(out).toContain("Removed: 1 email address.");
    expect(out).toContain("Preview what is kept");
    const sent = await started(d), { subject, ...rest } = sent;
    expect(subject!.text).toContain("[email]");
    expect(subject!.fields).toEqual({ rules: "Say sorry once.", never: "unfortunately", company: "Larkfield", from: "person" });
    expect(JSON.stringify(sent)).not.toContain("sarah@");
    expect(JSON.stringify([rest, subject!.text, subject!.title])).not.toMatch(/Say sorry|unfortunately/);
  });
  test("a name found in one exchange is taken out of the others, and the company's own name stays", async () => {
    const fields = { ...exchanges(["It broke.\n\nThanks,\nJosé Núñez", "Sorry about that."], ["Did it ship?", "José is right, it did. Larkfield Support"], ["", ""]), company: "Larkfield" };
    const sent = (await started(of("support", { fields }))).subject!;
    expect(sent.text).not.toMatch(/José|Núñez/);
    expect(sent.text).toContain("Larkfield Support");
    expect(moreTrouble({ ...sent, type: "support", files: [], people: 9 })).toBeNull();
    // Without the company's name, or typed as it was, the server's own check says so.
    expect(moreTrouble({ type: "support", text: exchangesText([{ asked: "Did it ship?", reply: "Yes.\n\nThanks,\nJosé Núñez" }]), files: [], fields: {}, people: 9 })).toMatch(/^Exchange 1 still has personal details in it\. Take these out first: 1 name\.$/);
  });
  test("a channel's topic and a voice's rules go only in the subject's fields", async () => {
    const { subject, ...rest } = await started(of("youtube", VIDEO));
    expect(subject!.fields.topic).toBe("quick home cooking");
    expect(JSON.stringify([rest, subject!.title, subject!.text])).not.toContain("quick home cooking");
    const voice = await started(of("brandVoice", { fields: { ...pieces(["Home", "Hi there"], ["", "Bye"], ["", ""]), rules: "We say you" } }));
    expect(voice.subject).toMatchObject({ text: "=== Home ===\nHi there\n=== Piece 2 ===\nBye", fields: { rules: "We say you" } });
    expect(voice.subject!.fields).not.toHaveProperty("cards");
  });
  test("an AI answer takes ten people at most, and three more to confirm only when they fit", async () => {
    const d = of("aiAnswer", { title: "Larkfield", fields: { category: "meal planners" } }, { count: 25 });
    expect(await started(d)).toMatchObject({ count: 10, confirm: undefined });
    expect(await started({ ...d, count: 5, confirm: true })).toMatchObject({ count: 5, confirm: true });
    expect(await started({ ...d, count: 10, confirm: true })).toMatchObject({ count: 10, confirm: undefined });
  });
  test("support says how many people its exchanges need", () => {
    expect(stepped(2, of("support", { fields: exchanges(["a", "b"], ["c", "d"], ["e", "f"]) }))).toContain("3 exchanges need at least 9 people");
  });
});

describe("the price before Start", () => {
  test("says the likely figure and the most, for every type, never past the limit", () => {
    for (const type of ["page", "sequence", "appListing", "aiAnswer"] as const) expect(stepped(3, of(type)), type).toMatch(/At most [\d,]+ credits/);
    // Its exchanges are all alike, so the likely number is the most as well and stands alone.
    expect(stepped(3, of("support"))).toMatch(/About [\d,]+ credits/); expect(stepped(3, of("support"))).not.toContain("At most");
    expect(stepped(3, { ...blank(), address: "https://larkfield.example", limit: 3, count: 50 })).toMatch(/At most [\d,]+ credits/);
    const use = TEAM.use; TEAM.use = Object.fromEntries(Object.keys(use).map((k) => [k, "claude-opus-5-5"]));
    const most = (n: number) => Number(/At most ([\d,]+) credit/.exec(stepped(3, of("sequence", { files: Array.from({ length: n }, (_, i) => eml(i + 1)) }, { limit: 400 })))![1]!.replace(",", ""));
    expect(most(7)).toBeGreaterThan(most(3));
    TEAM.use = use;
  });
});

test("at most is never more than the limit, and a limit below the likely cost says the test will pause", () => {
  const use = TEAM.use; TEAM.use = Object.fromEntries(Object.keys(use).map((k) => [k, "claude-opus-5-5"]));
  const PAUSES = "With this limit the test is likely to pause and ask before it is done.";
  const deck = (limit: number) => stepped(3, of("deck", { title: "Plan", files: [file("d", { mime: "application/pdf" })] }, { count: 5, limit, confirm: false }));
  for (const limit of [1, 2, 3]) { const html = deck(limit); expect(Number(/At most ([\d,]+) credit/.exec(html)![1]!.replace(",", ""))).toBeLessThanOrEqual(limit * 100); expect(html).toContain(PAUSES); }
  expect(deck(400)).toMatch(/At most [\d,]+ credits/); expect(deck(400)).not.toContain(PAUSES);
  TEAM.use = use;
});
test("three more people who confirm a deck add what their own visits can cost at most", () => {
  const use = TEAM.use; TEAM.use = Object.fromEntries(Object.keys(use).map((k) => [k, "claude-opus-5-5"]));
  const deck = (confirm: boolean) => Number(/At most ([\d,]+) credit/.exec(stepped(3, of("deck", { title: "Plan", files: [file("d", { mime: "application/pdf" })] }, { count: 5, limit: 400, confirm })))![1]!.replace(",", ""));
  const visit = likelyVisit({ subject: { type: "deck" } }), more = (confirmCost(costsOf(TEAM.use as never), visit) + testCost(costsOf(TEAM.use as never), 3, { type: "deck" }).most - siteCost(costsOf(TEAM.use as never), 3, visit)) * 100;
  expect(Math.abs(deck(true) - deck(false) - more)).toBeLessThanOrEqual(50); // each is rounded to 50
  TEAM.use = use;
});

describe("the Mac app", () => {
  const SEVEN = ["sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support"] as const;
  test("plays them only when it says so, and starts pass its word on", () => {
    for (const type of SEVEN) expect([macPlays(type, { more: true }), macPlays(type, { emails: true, social: true, docs: true }), macPlays(type, null)]).toEqual([true, false, false]);
    expect(macSays({ more: true })).toMatchObject({ macMore: true });
    expect(macSays({ docs: true })).not.toHaveProperty("macMore");
  });
});

describe("testing one again", () => {
  const setup = (subject: object, more: object = {}) => ({ url: "https://scene.climbos.invalid/", personas: [], ...more, subject: { title: "T", files: [], fields: {}, ...subject } }) as unknown as Setup;
  const asset = (name: string, mime = "image/png", more = {}) => ({ name, mime, size: 1, asset: `a-${name}`, ...more });
  test("keeps what was typed and the files, and drops what climbOS added", () => {
    const list = againOf(setup({ type: "appListing", text: "Plan", files: [asset("s.png"), asset("i.png")], fields: { icon: "i.png", maker: "L", brand: "x", shelf: "[]", shelfBy: "bank", sizes: "1x1", seed: "0a1b2c3d" } }), "larkfield.example", "run-1").subject!;
    expect(list.fields).toEqual({ maker: "L", seed: "0a1b2c3d", shelfOf: "run-1" });
    expect(list.files.map((f) => [f.name, f.icon])).toEqual([["s.png", undefined], ["i.png", true]]);
    const mail = againOf(setup({ type: "sequence", files: [asset("a.eml", "message/rfc822"), asset("b.html", "text/html"), asset("p.png", "image/png", { source: "https://x.example/p.png" })], fields: { gaps: "0,1", inbox: "work", subjects: "\nHello", brand: "x" } }), "larkfield.example").subject!;
    expect(mail.files.map((f) => [f.name, f.subject])).toEqual([["a.eml", undefined], ["b.html", "Hello"]]);
    expect(mail.fields).toEqual({ gaps: "0,1", inbox: "work" });
    const voice = againOf(setup({ type: "brandVoice", text: "=== Home ===\nHi\n=== Mail ===\nBye", fields: { company: "L", rules: "r", brand: "x" } }), "larkfield.example").subject!;
    expect(cardsOf(voice)).toEqual([{ title: "Home", text: "Hi" }, { title: "Mail", text: "Bye" }]);
    expect(voice.fields).toEqual({ company: "L", rules: "r" });
    expect(againOf(setup({ type: "aiAnswer", fields: { category: "c", host: "h", brand: "x" } }), "larkfield.example").subject!.fields).toEqual({ category: "c" });
    expect(againOf(setup({ type: "productEmail", fields: { moment: "welcome", company: "L", brand: "larkfield.example" } }), "larkfield.example").subject!.fields).toEqual({ moment: "welcome", company: "L" });
    expect(cardsOf(of("brandVoice").subject)).toEqual([{ title: "", text: "" }, { title: "", text: "" }]);
  });
  test("a translated page stays one", () => {
    expect(againOf({ url: "https://larkfield.example/de", personas: [], translated: { language: "de", from: "https://larkfield.example/" } } as unknown as Setup, "larkfield.example")).toMatchObject({ address: "https://larkfield.example/de", translated: { language: "de", from: "https://larkfield.example/" } });
  });
});

describe("a translated page", () => {
  const german = (n: number): Persona[] => personas.slice(0, 10).map((p, i) => ({ ...p, id: `p${i}`, ...(i < n ? { language: "German", english: "fluent" as const } : { language: "English", english: "native" as const }) }));
  const group = (n: number) => { at.sets = [{ id: "g1", name: "Mixed", about: "", people: JSON.stringify(german(n)) }]; };
  const site = (more: Partial<Draft> = {}): Draft => ({ ...blank(), address: "https://larkfield.example/de", set: "g1", count: 5, ...more });
  test("says how many read it, and only they take part", async () => {
    group(4);
    expect(stepped(3, site())).not.toContain("This page is a translation"); // under More options until someone wants it
    opened.options = true;
    expect(stepped(3, site())).toContain("This page is a translation");
    opened.options = null;
    const d = site({ translated: { language: "de", from: "" } }), out = stepped(3, d);
    expect(out).toContain("4 of the 10 people in this group read German as their first language. Only they take part.");
    expect(out).not.toContain("Write people who do");
    expect(await started(d)).toMatchObject({ count: 4, translated: { language: "de" } });
    group(2);
    expect(stepped(3, d)).toContain("Write people who do");
    group(0);
    expect(stepped(3, d)).toContain("Nobody in this group reads German as their first language.");
    expect(at.clicks.has("Start test")).toBe(false);
  });
  test("asks for the language first", () => {
    group(4);
    expect(stepped(3, site({ translated: { language: "", from: "" } }))).toContain("Choose the language of the page.");
  });
  test("with the switch off, a start is given what it was given before", async () => {
    group(4);
    expect(JSON.parse(JSON.stringify(await started(site())))).toEqual({ team: "t1", url: "https://larkfield.example/de", mode: "motivation", task: "", devices: "mixed", set: "g1", count: 5, spendLimit: 20, signedIn: false, macPages: false, macEmails: false, macAds: false, macSocial: false, macDocs: false, macScreenReader: false });
  });
  test("isn't offered for a comparison, and needs the Mac app's word", () => {
    group(4);
    expect(stepped(3, site({ kind: "versions" }))).not.toContain("This page is a translation");
    Object.assign(at, { mac: true, info: { docs: true, screenReader: true } });
    expect(stepped(3, site({ place: "mac", translated: { language: "de", from: "" } }))).not.toContain("Now, on this Mac");
    at.info = { docs: true, more: true, screenReader: true };
    expect(stepped(3, site({ place: "mac", translated: { language: "de", from: "" } }))).toContain("Now, on this Mac");
  });
});

describe("a test for a competitor watch", () => {
  test("opens with its type and website, says whose watch it is for and sends it", async () => {
    at.q = "type=youtube&site=https%3A%2F%2Fpellowick.example&watch=w1"; at.watches = [{ id: "w1", name: "Pellowick", host: "pellowick.example" }];
    // In the browser the link becomes the draft; the server, which draws for everyone, keeps nothing of it.
    draft.now = blank(); page();
    expect(draft.now.watch).toBeUndefined();
    vi.stubGlobal("window", globalThis);
    const out = page(blank());
    vi.unstubAllGlobals();
    expect(out).toContain("For your watch on Pellowick.");
    expect(draft.now).toMatchObject({ type: "youtube", address: "https://pellowick.example", watch: { id: "w1", host: "pellowick.example" } });
    at.q = "";
    expect(await started({ ...draft.now, subject: { ...draft.now.subject!, ...VIDEO } })).toMatchObject({ watch: "w1" });
    const other = { ...of("youtube", VIDEO), watch: { id: "w1", host: "pellowick.example" } };
    expect(await started(other)).not.toHaveProperty("watch");
    expect(page(other)).not.toContain("For your watch on");
  });
  test("a link that names nothing usable changes nothing", () => {
    const d = blank();
    for (const [type, site] of [["toString", "https://a.example"], ["page", "not an address"], [null, null]] as const) expect(fromWatch(d, { watch: "w1", type, site })).toBe(d);
    expect(fromWatch(d, { watch: null, type: "page", site: "https://a.example" })).toBe(d);
    expect(afterStart({ ...of("youtube", VIDEO), watch: { id: "w1", host: "h" } }).watch).toBeUndefined();
  });
});
