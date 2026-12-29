// A team's own look: who may change it, that two people at once don't undo each other, and that every file goes when it is replaced or its team is erased.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BLANKS_OF, EMAILS, LIMITS, PICTURES, usualLook } from "@climbos/engine/brand";
import type { Id } from "../convex/_generated/dataModel";
import { internal as i } from "../convex/_generated/api";
import { DAY } from "../convex/lib";
import { at, done, join, NOW, said, settings, start, type T, type Who } from "./reviews";

beforeEach(() => { vi.useFakeTimers({ now: NOW }); Object.assign(process.env, settings); });
afterEach(() => { vi.useRealTimers(); });
/** The pretend store forgets a file's type, which the real one keeps. */
const file = (t: T, type = "image/png", size = 50) => t.run(async (c) => { const id = await c.storage.store(new Blob([new Uint8Array(size)])); await c.db.patch(id as never, { contentType: type } as never); return id; });
const kept = (t: T, who: Who) => t.run(async (c) => { const b = (await c.db.get(who.team))!.branding!; return { ...b.pictures, wide: b.logo } as Record<string, Id<"_storage"> | undefined>; });
const there = (t: T, id: Id<"_storage">) => t.run(async (c) => (await c.db.system.get(id)) !== null);
const branding = { on: true, company: "Acme", color: "#112233", website: "https://acme.example", footer: "" };
const brand = (t: T, who: Who) => t.query(i.shares.brand, { ...at(who), report: true }), look = (t: T, who: Who) => t.query(i.looks.get, at(who));
const team = async (t: T, email = "ann@x.test") => { const ann = await join(t, email); await t.mutation(i.teams.setBranding, { ...at(ann), ...branding }); return ann; };

describe("the look", () => {
  test("a team that set none has none, and Settings shows what is used today", async () => {
    const t = start(), ann = await team(t);
    expect(await brand(t, ann)).toEqual({ company: "Acme", color: "#112233", website: "https://acme.example", footer: "", logo: null, look: null, pictures: {}, drawn: {}, fonts: {} });
    expect(await look(t, ann)).toEqual({ on: true, company: "Acme", color: "#112233", website: "https://acme.example", footer: "", look: usualLook("#112233"), pictures: {}, drawn: {}, fonts: {}, wordings: {}, usual: expect.any(Object) });
    // Also before it ever touched its branding.
    const bob = await join(t, "bob@x.test"); expect(await brand(t, bob)).toBeNull(); expect(await look(t, bob)).toMatchObject({ on: false, company: "bob@x.test", look: usualLook("#4b7f0f") });
  });
  test("two admins at once keep each other's changes", async () => {
    const t = start(), ann = await team(t), mia = await join(t, "mia@x.test", { into: ann, role: "admin" });
    await t.mutation(i.looks.set, { ...at(ann), part: { heading: "lora" } }); await t.mutation(i.looks.set, { ...at(mia), part: { color: { ink: "#000000" } } });
    const now = await t.mutation(i.looks.set, { ...at(ann), part: { color: { button: "#AA0000" }, text: "work-sans", nonsense: 1 } }), usual = usualLook("#112233");
    expect(now).toEqual({ ...usual, heading: "lora", text: "work-sans", color: { ...usual.color, ink: "#000000", button: "#aa0000" } });
    expect((await brand(t, ann))!.look).toEqual(now); expect((await look(t, mia)).look).toEqual(now);
  });
  test("the company, color, website and footer change one at a time too", async () => {
    const t = start(), ann = await team(t), mia = await join(t, "mia@x.test", { into: ann, role: "admin" });
    await t.mutation(i.teams.setBranding, { ...at(ann), footer: "By Ann" }); await t.mutation(i.teams.setBranding, { ...at(mia), color: "#445566" }); await t.mutation(i.teams.setBranding, { ...at(ann), on: false });
    expect(await look(t, ann)).toMatchObject({ on: false, company: "Acme", color: "#445566", website: "https://acme.example", footer: "By Ann" });
    // A team that never touched its branding starts from its own name.
    const bob = await join(t, "bob@x.test"); await t.mutation(i.teams.setBranding, { ...at(bob), on: true }); expect(await look(t, bob)).toMatchObject({ on: true, company: "bob@x.test", color: "#4b7f0f" });
  });
  test("the old settings leave it alone, and a color nobody chose apart follows the team's", async () => {
    const t = start(), ann = await team(t); await t.mutation(i.looks.set, { ...at(ann), part: { heading: "lora", color: { button: "#aa0000" } } });
    await t.mutation(i.teams.setBranding, { ...at(ann), ...branding, color: "#445566" }); await t.mutation(i.teams.setLogo, { ...at(ann), logo: await file(t) });
    expect((await brand(t, ann))!.look).toMatchObject({ heading: "lora", color: { header: "#445566", button: "#aa0000" } });
  });
  test("one that is set back to what it was is none again", async () => {
    const t = start(), ann = await team(t), set = (part: unknown) => t.mutation(i.looks.set, { ...at(ann), part });
    await set({ corners: 0, email: { signName: "Ann", social: [{ kind: "x", url: "https://x.example/ann" }] } }); expect((await brand(t, ann))!.look).not.toBeNull();
    await set({ corners: 12, email: { signName: "", social: [] } }); expect((await brand(t, ann))!.look).toBeNull();
  });
  test("a logo for dark backgrounds is enough to have one, or it would never show", async () => {
    const t = start(), ann = await team(t); await t.mutation(i.looks.setPicture, { ...at(ann), picture: "square", file: await file(t) }); expect((await brand(t, ann))!.look).toBeNull();
    await t.mutation(i.looks.setPicture, { ...at(ann), picture: "wideDark", file: await file(t) }); expect((await brand(t, ann))!.look).toEqual(usualLook("#112233")); await t.mutation(i.looks.setPicture, { ...at(ann), picture: "wideDark", file: null }); expect((await brand(t, ann))!.look).toBeNull();
  });
  test("a chosen Georgia is kept as a choice, and corners alone change no font", async () => {
    const t = start(), ann = await team(t), set = (part: unknown) => t.mutation(i.looks.set, { ...at(ann), part });
    await set({ corners: 0 }); expect((await brand(t, ann))!.look).toMatchObject({ heading: "usual", text: "usual" });
    await set({ heading: "georgia", text: "inter", corners: 12 }); expect((await brand(t, ann))!.look).toMatchObject({ heading: "georgia", text: "inter" });
    await set({ heading: "usual", text: "usual" }); expect((await brand(t, ann))!.look).toBeNull();
  });
  test("a bad color is refused in a sentence and changes nothing", async () => {
    const t = start(), ann = await team(t); expect(await said(t.mutation(i.looks.set, { ...at(ann), part: { corners: 0, color: { ink: "red" } } }))).toBe("invalid: Use # and six digits or letters for a color, such as #1f6feb.");
    expect((await brand(t, ann))!.look).toBeNull();
  });
  test("nothing of it shows while the branding is off", async () => {
    const t = start(), ann = await team(t); await t.mutation(i.looks.set, { ...at(ann), part: { corners: 0 } }); await t.mutation(i.teams.setBranding, { ...at(ann), ...branding, on: false });
    expect(await brand(t, ann)).toBeNull(); expect((await look(t, ann)).look.corners).toBe(0);
  });
});

test("only owners and admins change anything, and everyone in the team sees it", async () => {
  const t = start(), ann = await team(t), png = await file(t), woff = await file(t, "font/woff2");
  const changes = (who: { token: string; team: Id<"teams"> }) => [
    () => t.mutation(i.looks.set, { ...who, part: { corners: 0 } }), () => t.mutation(i.looks.setPicture, { ...who, picture: "icon", file: png }), () => t.mutation(i.looks.setFont, { ...who, part: "text", font: { file: woff, name: "Acme" } }),
    () => t.mutation(i.looks.setWording, { ...who, kind: "report", subject: "x" }), () => t.mutation(i.looks.resetWording, { ...who, kind: "report" }),
  ];
  for (const role of ["member", "viewer"] as const) {
    const them = await join(t, `${role}@x.test`, { into: ann, role }); expect(await look(t, them)).toEqual(await look(t, ann));
    for (const change of changes(at(them))) expect(await said(change())).toMatch(/^forbidden/);
  }
  const eve = await join(t, "eve@y.test"), outside = { token: eve.token, team: ann.team }; expect(await said(t.query(i.looks.get, outside))).toMatch(/^not_found/);
  for (const change of changes(outside)) expect(await said(change())).toMatch(/^not_found/);
  const mia = await join(t, "mia@x.test", { into: ann, role: "admin" }); for (const change of changes(at(mia))) expect(await said(change())).toBe("ok");
});

describe("pictures", () => {
  test("each has its place, and the one before is deleted", async () => {
    const t = start(), ann = await team(t), put = (picture: (typeof PICTURES)[number], f: Id<"_storage"> | null) => t.mutation(i.looks.setPicture, { ...at(ann), picture, file: f }), first = {} as Record<string, Id<"_storage">>;
    for (const p of PICTURES) await put(p, first[p] = await file(t));
    const { pictures, logo } = (await brand(t, ann))!; expect(Object.keys(pictures).sort()).toEqual([...PICTURES].sort()); expect(await kept(t, ann)).toEqual(first);
    // The horizontal one is the logo that emails and reports have had all along.
    expect(pictures.wide).toBe(logo); expect((await look(t, ann)).pictures).toEqual(pictures);
    for (const p of PICTURES) {
      const next = await file(t); await put(p, next); expect([await there(t, first[p]!), await there(t, next)], p).toEqual([false, true]);
      await put(p, next); expect(await there(t, next)).toBe(true); await put(p, null); expect(await there(t, next)).toBe(false);
    }
    expect(await brand(t, ann)).toMatchObject({ logo: null, pictures: {} });
  });
  test("one stays beside another and beside the look", async () => {
    const t = start(), ann = await team(t); await t.mutation(i.looks.set, { ...at(ann), part: { corners: 0 } });
    for (const picture of ["square", "banner"] as const) await t.mutation(i.looks.setPicture, { ...at(ann), picture, file: await file(t) });
    expect(Object.keys((await brand(t, ann))!.pictures).sort()).toEqual(["banner", "square"]); expect((await brand(t, ann))!.look!.corners).toBe(0);
  });
  test("its size and color are kept with it, and go or change when it does", async () => {
    const t = start(), ann = await team(t), drawn = { width: 600, height: 100, shade: "#ffffff" }, now = async () => (await brand(t, ann))!.drawn;
    const put = async (picture: (typeof PICTURES)[number], more: object) => t.mutation(i.looks.setPicture, { ...at(ann), picture, file: await file(t), ...more });
    await put("wide", { drawn }); await put("square", { drawn: { width: 50, height: 50 } }); expect(await now()).toEqual({ wide: drawn, square: { width: 50, height: 50 } });
    await put("wide", {}); expect(await now()).toEqual({ square: { width: 50, height: 50 } });
    await t.mutation(i.teams.setLogo, { ...at(ann), logo: await file(t), drawn }); await t.mutation(i.looks.setPicture, { ...at(ann), picture: "square", file: null }); expect(await now()).toEqual({ wide: drawn });
    await t.mutation(i.teams.setLogo, { ...at(ann), logo: await file(t) }); expect(await now()).toEqual({});
    expect(await said(put("wide", { drawn: { ...drawn, shade: "red;x" } }))).toBe("invalid: That picture can’t be kept.");
  });
  test("only a picture the web server drew is kept", async () => {
    const t = start(), ann = await team(t), put = async (f: Id<"_storage">) => said(t.mutation(i.looks.setPicture, { ...at(ann), picture: "square", file: f })), NO = "invalid: That picture can’t be kept.";
    expect(await put(await file(t, "image/svg+xml"))).toBe(NO); expect(await put(await file(t, "image/png", 6_000_001))).toBe(NO);
    const gone = await file(t); await t.run((c) => c.storage.delete(gone)); expect(await put(gone)).toBe(NO); expect((await brand(t, ann))!.pictures).toEqual({});
  });
});

describe("own fonts", () => {
  const set = (t: T, who: Who, part: "heading" | "text", font: { file: Id<"_storage">; name: string } | null) => t.mutation(i.looks.setFont, { ...at(who), part, font });
  test("one that is added is used, its name is harmless, and the one before is deleted", async () => {
    const t = start(), ann = await team(t), one = await file(t, "font/woff2"), two = await file(t, "font/ttf"), text = await file(t, "font/otf");
    await set(t, ann, "heading", { file: one, name: "Acme';} Display" }); await set(t, ann, "text", { file: text, name: "Acme Text" });
    expect(await brand(t, ann)).toMatchObject({ look: { heading: "own", text: "own" }, fonts: { heading: { name: "Acme Display", url: expect.stringMatching(/^http/) }, text: { name: "Acme Text" } } });
    await set(t, ann, "heading", { file: two, name: "';" }); expect([await there(t, one), await there(t, two), await there(t, text)]).toEqual([false, true, true]); expect((await brand(t, ann))!.fonts.heading!.name).toBe("Your font");
    // Taken away, the usual one is back. The other stays.
    await set(t, ann, "heading", null); expect(await there(t, two)).toBe(false); expect(await brand(t, ann)).toMatchObject({ look: { heading: "usual", text: "own" }, fonts: { text: { name: "Acme Text" } } });
  });
  test("a team can go back to one of the list and keep its file, which pages then don't carry", async () => {
    const t = start(), ann = await team(t), own = await file(t, "font/woff2"), choose = (text: string) => t.mutation(i.looks.set, { ...at(ann), part: { text } });
    await set(t, ann, "text", { file: own, name: "Acme" }); await choose("lora");
    expect((await brand(t, ann))!.fonts).toEqual({}); expect((await look(t, ann)).fonts.text!.name).toBe("Acme"); await choose("own"); expect((await brand(t, ann))!.fonts.text!.name).toBe("Acme");
    // Taking the file away then leaves the chosen one.
    await choose("lora"); await set(t, ann, "text", null); expect((await look(t, ann)).look.text).toBe("lora");
  });
  test("one without a file can't be chosen, and only a font is kept", async () => {
    const t = start(), ann = await team(t); expect(await said(t.mutation(i.looks.set, { ...at(ann), part: { heading: "own" } }))).toBe("invalid: Add a font file first.");
    for (const f of [await file(t), await file(t, "font/woff2", 1_000_001)]) expect(await said(set(t, ann, "text", { file: f, name: "x" }))).toBe("invalid: That font can’t be kept.");
    expect((await look(t, ann)).fonts).toEqual({});
  });
});

describe("wording", () => {
  const set = (t: T, who: Who, kind: (typeof EMAILS)[number], words: object) => t.mutation(i.looks.setWording, { ...at(who), kind, ...words }), own = async (t: T, who: Who) => (await look(t, who)).wordings, rows = (t: T) => t.run(async (c) => (await c.db.query("wordings").collect()).length);
  test("a field at a time, for each email and team apart", async () => {
    const t = start(), ann = await team(t), bob = await team(t, "bob@y.test");
    await set(t, ann, "report", { subject: "  A report\non {site} " }); await set(t, ann, "report", { message: "Hi {name},\n\nhere it is." }); await set(t, ann, "ready", { button: "Open" }); await set(t, bob, "report", { subject: "Bob’s" });
    expect(await own(t, ann)).toEqual({ report: { subject: "A report on {site}", heading: "", message: "Hi {name},\n\nhere it is.", button: "" }, ready: { subject: "", heading: "", message: "", button: "Open" } });
    expect(await own(t, bob)).toEqual({ report: { subject: "Bob’s", heading: "", message: "", button: "" } });
  });
  test("is cut at the limits, and goes when it is emptied or set back", async () => {
    const t = start(), ann = await team(t), long = "x".repeat(3000); await set(t, ann, "hear", { subject: long, heading: long, message: long, button: long });
    expect((await own(t, ann)).hear).toEqual({ subject: "x".repeat(LIMITS.subject), heading: "x".repeat(LIMITS.heading), message: "x".repeat(LIMITS.message), button: "x".repeat(LIMITS.button) });
    await set(t, ann, "hear", { subject: "", heading: " ", message: "\n", button: "" }); expect([await own(t, ann), await rows(t)]).toEqual([{}, 0]);
    await set(t, ann, "start", { heading: "x" }); await set(t, ann, "hear", { heading: "y" }); for (let n = 0; n < 2; n++) await t.mutation(i.looks.resetWording, { ...at(ann), kind: "start" }); expect(Object.keys(await own(t, ann))).toEqual(["hear"]);
  });
});

describe("the preview and the test email", () => {
  const see = (t: T, who: Who, more: object = {}) => t.query(i.looks.preview, { ...at(who), kind: "report", ...more }), box = (t: T) => t.run((c) => c.db.query("outbox").collect());
  test("shows what is typed before it is saved, over what is saved, and changes nothing", async () => {
    const t = start(), ann = await team(t); await t.mutation(i.looks.set, { ...at(ann), part: { corners: 4 } }); await t.mutation(i.looks.setWording, { ...at(ann), kind: "report", subject: "Saved", button: "Open" });
    const saved = await see(t, ann); expect(saved.subject).toBe("Saved"); expect(saved.html).toContain("border-radius:4px"); expect(saved.html).toContain(">Open</a>");
    const typed = await see(t, ann, { part: { color: { button: "#00aa00" } }, words: { subject: "For {site}" }, brand: { company: "New name", footer: "New footer" } });
    expect(typed.subject).toBe("For larkmoor.example"); for (const x of ["border-radius:4px", 'bgcolor="#00aa00"', "New name", "New footer", ">Open</a>"]) expect(typed.html).toContain(x);
    expect(await see(t, ann)).toEqual(saved); expect(await box(t)).toEqual([]);
  });
  test("each kind has one, also before the branding is on, and a bad color is said in a sentence", async () => {
    const t = start(), bob = await join(t, "bob@x.test"); for (const kind of EMAILS) { const m = await see(t, bob, { kind }); expect(m.subject).toBeTruthy(); expect(`${m.subject}${m.html}${m.text}`).toContain("larkmoor.example"); expect(`${m.html}${m.text}`).not.toMatch(/climbos|undefined/i); }
    expect(await said(see(t, bob, { part: { color: { ink: "red" } } }))).toMatch(/^invalid: Use # and six/);
  });
  test("Settings gets climbOS's own words with their blanks open, and they fill in to what the email says", async () => {
    const t = start(), ann = await team(t), { usual } = await look(t, ann);
    expect(usual.report).toEqual({ subject: "Website report for {site}", heading: "Website report for {site}", message: "{summary}", button: "Read the report" });
    expect(usual.start.message).toBe("You asked {company} for an audit of {site}. Press the button and it starts."); expect(usual.hear.subject).toBe("Get audit requests from {company}?");
    for (const kind of EMAILS) expect((await see(t, ann, { kind, words: usual[kind] })).subject).toBe((await see(t, ann, { kind })).subject);
  });
  test("a blank that a real email has no value for is empty in the preview too", async () => {
    const t = start(), ann = await team(t), all = "N{name} G{grade} O{score} M{summary} S{site} C{company}"; expect(BLANKS_OF.hear).toEqual(["site", "company"]);
    const says = async (kind: string) => (await see(t, ann, { kind, words: { subject: all } })).subject;
    expect(await says("hear")).toBe("N G O M Slarkmoor.example CAcme"); expect(await says("start")).toMatch(/^NSam G O M Slark/); expect(await says("report")).toMatch(/^N GC O71 MMost people/); expect(await says("ready")).toMatch(/^NSam GC O71 MMost/);
  });
  test("everyone in the team may look, and nobody else", async () => {
    const t = start(), ann = await team(t), vera = await join(t, "vera@x.test", { into: ann, role: "viewer" }), eve = await join(t, "eve@y.test"); expect(await see(t, vera)).toEqual(await see(t, ann)); expect(await said(see(t, { ...eve, team: ann.team }))).toMatch(/^not_found/);
  });
  test("the test email goes to whoever asks and to nobody else, ten times an hour", async () => {
    const t = start(), ann = await team(t), mia = await join(t, "mia@x.test", { into: ann }), send = (who: Who, more: object = {}) => t.mutation(i.looks.test, { ...at(who), kind: "start", ...more });
    expect(await send(mia, { words: { subject: "Typed" } })).toBe("mia@x.test"); const [m] = await box(t); expect(m).toMatchObject({ to: "mia@x.test", subject: "Typed", name: "Acme" }); expect(m!.html).toBe((await see(t, mia, { kind: "start", words: { subject: "Typed" } })).html);
    for (let n = 0; n < 9; n++) await send(mia); expect(await said(send(mia))).toBe("slow_down: You sent 10 test emails this hour. Try again later."); expect(await said(send(ann))).toBe("ok");
    vi.setSystemTime(NOW + 3_600_001); expect(await said(send(mia))).toBe("ok");
    const vera = await join(t, "vera@x.test", { into: ann, role: "viewer" }); expect(await said(send(vera))).toMatch(/^forbidden/);
  });
});

test("a deleted team's files and words are erased with it, and nobody else's", async () => {
  const t = start(), ann = await team(t), bob = await team(t, "bob@y.test"), files: Record<"ann" | "bob", Id<"_storage">[]> = { ann: [], bob: [] };
  for (const [name, who] of [["ann", ann], ["bob", bob]] as const) {
    for (const picture of PICTURES) { const f = await file(t); files[name].push(f); await t.mutation(i.looks.setPicture, { ...at(who), picture, file: f }); }
    for (const part of ["heading", "text"] as const) { const f = await file(t, "font/woff2"); files[name].push(f); await t.mutation(i.looks.setFont, { ...at(who), part, font: { file: f, name: "x" } }); }
    await t.mutation(i.looks.setWording, { ...at(who), kind: "report", subject: name });
  }
  // The round for files nobody names leaves every one of them.
  vi.setSystemTime(NOW + 8 * DAY); await t.mutation(i.assets.sweepFiles, { from: 0 }); for (const f of [...files.ann, ...files.bob]) expect(await there(t, f)).toBe(true);
  await t.run((c) => c.db.patch(ann.team, { deletedAt: Date.now() - 31 * DAY })); await t.mutation(i.teams.purge, {}); await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run((c) => c.db.get(ann.team))).toBeNull();
  for (const f of files.ann) expect(await there(t, f)).toBe(false); for (const f of files.bob) expect(await there(t, f)).toBe(true);
  expect(await t.run(async (c) => (await c.db.query("wordings").collect()).map((w) => w.subject))).toEqual(["bob"]);
});

test("whoever has a link gets the team's icon and preview picture, and nobody else's", async () => {
  const t = start(), ann = await team(t), eve = await team(t, "eve@x.test"), r = await done(t, ann), { share } = await t.mutation(i.reviews.share, { ...r, on: true }), asked = (picture: "icon" | "preview", of = share!, host: string | null = null) => t.query(i.shares.picture, { share: of, host, picture });
  expect(await asked("icon")).toBeNull();
  const files = { square: await file(t), preview: await file(t), icon: await file(t) }, url = (id: Id<"_storage">) => t.run((c) => c.storage.getUrl(id));
  await t.mutation(i.looks.setPicture, { ...at(ann), picture: "square", file: files.square }); expect(await asked("icon")).toBe(await url(files.square)); expect(await asked("preview")).toBeNull();
  for (const picture of ["icon", "preview"] as const) { await t.mutation(i.looks.setPicture, { ...at(ann), picture, file: files[picture] }); expect(await asked(picture)).toBe(await url(files[picture])); }
  // What a desk tool made, and a test's report, have it too.
  await t.run(async (c) => { await c.db.insert("works", { team: ann.team, uuid: "w1", tool: "voice", title: "x", status: "done", by: ann.user, createdAt: 1, share: "w".repeat(32) } as never); await c.db.insert("works", { team: ann.team, uuid: "w2", tool: "voice", title: "x", status: "working", by: ann.user, createdAt: 1, share: "v".repeat(32) } as never); });
  expect(await asked("icon", "w".repeat(32))).toBe(await url(files.icon)); expect(await asked("icon", "v".repeat(32))).toBeNull(); expect(await asked("icon", "n".repeat(32))).toBeNull();
  // On a team's own address only that team's links answer.
  await t.run((c) => c.db.patch(eve.team, { domain: { host: "eve.example", verified: true, checkedAt: 1 } })); expect(await asked("icon", share!, "eve.example")).toBeNull();
  await t.run((c) => c.db.patch(ann.team, { domain: { host: "ann.example", verified: true, checkedAt: 1 } })); expect(await asked("icon", share!, "ann.example")).toBe(await url(files.icon));
  await t.mutation(i.teams.setBranding, { ...at(ann), ...branding, on: false }); expect(await asked("icon")).toBeNull();
});

test("after the last day of a review or a result its link gives no picture of the team either", async () => {
  const t = start(), ann = await team(t), r = await done(t, ann), { share } = await t.mutation(i.reviews.share, { ...r, on: true }), icon = (of: string) => t.query(i.shares.picture, { share: of, host: null, picture: "icon" });
  await t.mutation(i.looks.setPicture, { ...at(ann), picture: "icon", file: await file(t) });
  await t.run(async (c) => { await c.db.insert("works", { team: ann.team, uuid: "w1", tool: "voice", title: "x", status: "done", by: ann.user, createdAt: 1, share: "w".repeat(32), access: { last: { day: "2026-01-01", zone: "UTC", until: 1 } } } as never); });
  expect(await icon(share!)).toBeTruthy(); expect(await icon("w".repeat(32))).toBeNull();
  await t.run(async (c) => { const x = (await c.db.query("reviews").collect())[0]!; await c.db.patch(x._id, { access: { last: { day: "2026-01-01", zone: "UTC", until: 1 } } }); });
  expect(await icon(share!)).toBeNull();
});
