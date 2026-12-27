// What New test sends for a quick look, an idea and a shelf, why one can't start yet, and what its estimate is asked for.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { blank, type Draft, type DraftSubject } from "@/screens/app";

const sent = vi.hoisted(() => ({ files: [] as string[], drawn: [] as unknown[][] }));
vi.mock("./uploads", () => ({ uploadAsset: async (_team: string, { file }: { file: File }, _mime: string, say: (n: number) => void) => { sent.files.push(file.name); say(1); return `id-${file.name}`; } }));
vi.mock("./shelf-picture", () => ({
  drawShelf: async (...a: unknown[]) => { sent.drawn.push(a); return [1, 2, 3, 4, 5, 6].map((n) => new File(["s"], `shelf-${n}.jpg`, { type: "image/jpeg" })); },
  drawClose: async (s: { things: { id: string }[] }) => s.things.map((t) => new File(["c"], `close-${t.id}-1.jpg`, { type: "image/jpeg" })),
}));
const { forgetSentIdeas, ideasAgain, ideasCost, ideasWhy, sendIdeas, unseenIn, wordsOfIdeas } = await import("./ideas-draft"), { newPictures } = await import("./ideas"), { versionsOf } = await import("./social-draft");

const pic = (name = "logo.png", width = 640, height = 400) => ({ key: name, name, blob: new Blob([name]), width, height });
const held = (at: Record<string, ReturnType<typeof pic>[]>) => newPictures({ at });
const s = (type: "look" | "idea" | "shelf", over: Partial<DraftSubject> = {}): DraftSubject => ({ type, title: "", text: "", files: [], ...over });
const d = (subject: DraftSubject, versions: DraftSubject[] = []): Draft => ({ ...blank(), type: subject.type, subject, versions });
beforeEach(() => { sent.files = []; sent.drawn = []; });

describe("a quick look", () => {
  test("of a logo sends its one picture, and what is said about it", async () => {
    const draft = d(s("look", { work: held({ own: [pic()] }), fields: { form: "logo", what: "A bakery", name: "Norrland" } }));
    expect(ideasWhy(draft)).toBeNull();
    expect((await sendIdeas("t" as never, draft, () => {})).subject).toEqual({ type: "look", title: "Norrland", files: ["id-look.jpg"], fields: { form: "logo", what: "A bakery", name: "Norrland" } });
    expect(ideasCost(draft)).toMatchObject({ type: "look", form: "logo", looks: false, works: [Array.from({ length: 6 }, () => ({ bytes: expect.any(Number) }))] });
  });
  test("of a name sends only the word, in up to three versions that share what it is", async () => {
    const draft = d(s("look", { text: "Brisa", fields: { form: "name", what: "A cleaning spray" } }), [s("look", { text: "Tidy Tin" })]);
    const got = await sendIdeas("t" as never, draft, () => {});
    expect([got.subject, ...got.versions!]).toEqual(["Brisa", "Tidy Tin"].map((text) => ({ type: "look", title: text, text, files: [], fields: { form: "name", what: "A cleaning spray" } })));
    expect(sent.files).toEqual([]);
    expect(ideasWhy(d(draft.subject!, [s("look", { text: "" })]))).toBe("Version B: Type the name.");
    expect(ideasWhy(d(draft.subject!, [s("look", { text: "Brisa " })]))).toBe("Versions A and B are the same. Change one of them.");
  });
  test("says when only people who see can take part", () => { expect([unseenIn(d(s("look", { fields: { form: "logo" } }))), unseenIn(d(s("look", { fields: { form: "name" } })))]).toEqual([true, false]); });
});

describe("an idea", () => {
  const idea = (over: Partial<DraftSubject> = {}) => s("idea", { title: "Doorstep", text: "Bread at your door.", ...over, fields: { form: "idea", about: "breakfast", currency: "USD", per: "month", ...over.fields } });
  test("sends its text, its money and what people are asked about first", async () => {
    expect((await sendIdeas("t" as never, d(idea()), () => {})).subject).toEqual({ type: "idea", title: "Doorstep", text: "Bread at your door.", files: [], fields: { form: "idea", about: "breakfast", currency: "USD", per: "month" } });
  });
  test("is asked for in dollars until another money is chosen, or everybody's own", async () => {
    const money = async (currency?: string) => { const { currency: _, ...rest } = idea().fields!; return (await sendIdeas("t" as never, d({ ...idea(), fields: { ...rest, ...(currency === undefined ? {} : { currency }) } }), () => {})).subject.fields!.currency; };
    expect([await money(), await money("EUR"), await money("own")]).toEqual(["USD", "EUR", undefined]);
    const before = (per?: string) => { const { currency, per: p } = ideasAgain({ type: "idea", title: "", text: "x", files: [], fields: { form: "idea", about: "y", ...(per ? { per } : {}) } }).fields!; return [currency, p]; };
    // As it was asked before, though the form would now begin with something else.
    expect([before(), before("year")]).toEqual([["own", ""], ["own", "year"]]);
  });
  test("in pictures sends them in order, and never the text that was typed before", async () => {
    const draft = d(idea({ work: held({ own: [pic("a", 1200, 800), pic("b", 900, 1200)] }), fields: { by: "pictures", what: "Bread at the door" } }));
    expect(unseenIn(draft)).toBe(true);
    const { subject } = await sendIdeas("t" as never, draft, () => {});
    expect([subject.text, subject.files, subject.fields!.what]).toEqual([undefined, ["id-idea-1.jpg", "id-idea-2.jpg"], "Bread at the door"]);
    expect(ideasWhy(d(idea({ fields: { by: "pictures" } })))).toBe("Write the idea down, or add pictures of it.");
  });
  test("its versions are asked for in the same money and about the same part of life", async () => {
    const got = await sendIdeas("t" as never, d(idea(), [s("idea", { text: "Bread at your desk.", fields: { about: "other", currency: "EUR" } })]), () => {});
    expect(got.versions![0]!.fields).toEqual({ form: "idea", about: "breakfast", currency: "USD", per: "month" });
  });
});

describe("a shelf", () => {
  const shelf = (over: Partial<DraftSubject> = {}) => s("shelf", { title: "Norrland", text: "Oats.", ...over, fields: { form: "packaging", what: "oat drink", price: "£2.49", ...over.fields } });
  test("sends six orders and each thing close up", async () => {
    const work = held({ own: [pic("front")], close: [pic("back")] }), got = await sendIdeas("t" as never, d(shelf({ work })), () => {});
    expect(got.subject.files).toHaveLength(12);
    expect(got.subject).toMatchObject({ title: "Norrland", text: "Oats.", fields: { form: "packaging", what: "oat drink", price: "£2.49" } });
    // Its pictures go to the letter it has among the others.
    expect(sent.drawn[0]![1]).toEqual({ B: { front: expect.any(Blob), close: [expect.any(Blob)] } });
  });
  test("rivals of their own go with their pictures, and the names of the form's own fields never leave", async () => {
    const rivals = JSON.stringify([{ key: "r1", name: "Dale", price: "£2" }, { key: "r2", name: "Zeal" }]), made = await sendIdeas("t" as never, d(shelf({ fields: { rivals } })), () => {}), got = await sendIdeas("t" as never, d(shelf({ work: held({ r2: [pic("zeal")] }), fields: { rivals, others: "own" } })), () => {});
    // While made-up ones are chosen, what was typed of the others stays here.
    expect(made.subject.fields).not.toHaveProperty("rivals"); sent.drawn.shift();
    expect(got.subject.fields!.rivals).toBe(JSON.stringify([{ name: "Dale", price: "£2" }, { name: "Zeal" }]));
    expect(sent.drawn[0]![1]).toEqual({ C: { front: expect.any(Blob) } });
  });
  test("a listing has no versions, though some were typed for a package", () => {
    const draft = d(shelf({ fields: { form: "listing" } }), [shelf({ title: "B" })]);
    expect([versionsOf(draft).length, versionsOf(d(shelf(), [shelf({ title: "B" })])).length]).toEqual([0, 1]);
  });
  test("a second try sends nothing twice, and a change sends it again", async () => {
    const draft = d(shelf({ work: held({}) }));
    await sendIdeas("t" as never, draft, () => {}); const first = sent.files.length;
    await sendIdeas("t" as never, draft, () => {}); expect(sent.files.length).toBe(first);
    await sendIdeas("t" as never, d({ ...draft.subject!, fields: { ...draft.subject!.fields, price: "£3" } }), () => {}); expect(sent.files.length).toBe(2 * first);
    forgetSentIdeas(draft);
  });
});

describe("the form again", () => {
  test("brings back what was typed, with a key for each rival, and asks for the pictures", () => {
    const again = ideasAgain({ type: "shelf", title: "Norrland", text: "Oats.", files: [{ name: "shelf-1.jpg", mime: "image/jpeg", size: 1, asset: "a" }], fields: { form: "packaging", what: "oat drink", rivals: JSON.stringify([{ name: "Dale" }]) } });
    expect([again.title, again.text, again.files]).toEqual(["Norrland", "Oats.", []]);
    expect(JSON.parse(again.fields!.rivals!)).toEqual([{ name: "Dale", key: expect.any(String) }]);
    expect(ideasAgain({ type: "idea", title: "", files: [{ name: "idea-1.jpg", mime: "image/jpeg", size: 1, asset: "a" }], fields: { form: "idea", about: "x", what: "y" } }).fields!.by).toBe("pictures");
  });
  test("what fits which people is what was typed, and never a rival's name", () => {
    expect(wordsOfIdeas(s("shelf", { title: "Norrland", text: "Oats.", fields: { form: "packaging", what: "oat drink", rivals: JSON.stringify([{ name: "Dale" }]) } })).join(" ")).not.toContain("Dale");
  });
});
