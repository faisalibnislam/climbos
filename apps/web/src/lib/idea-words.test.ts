// What New test and the server both ask of a quick look, an idea and a shelf before one may start, and what their parts are for the estimate.
import { describe, expect, test } from "vitest";
import { IDEA_FORMS, LOOK_FORMS, readShelf, SHELF_FORMS } from "@climbos/engine";
import { aboutTold, fieldsSent, ideaTrouble, isIdeas, MOST_WORDS, onlySeen, partsOf, pictureBytes, sees, versionsIn, type Given } from "./idea-words";
import { CURRENCIES, currencyTitle, findCurrency } from "./currencies";

const LONG = Array.from({ length: 1200 }, () => "word").join(" ");
const look = (form: string, over: Partial<Given> = {}): Given => ({ type: "look", title: "", text: "", pictures: 0, ...over, fields: { form, what: "A bakery", ...over.fields } });
const idea = (over: Partial<Given> = {}): Given => ({ type: "idea", title: "", text: "Somebody brings bread at six in the morning, still warm.", pictures: 0, ...over, fields: { form: "idea", about: "breakfast on weekdays", ...over.fields } });
const shelf = (over: Partial<Given> = {}): Given => ({ type: "shelf", title: "Norrland", text: "", pictures: 0, ...over, fields: { form: "packaging", what: "oat drink", ...over.fields } });
const rivals = (...names: string[]) => JSON.stringify(names.map((name) => ({ name })));

describe("why one can't start", () => {
  test("a name and a slogan are typed, and anything else is a picture", () => {
    for (const form of LOOK_FORMS) {
      const typed = form === "name" || form === "slogan";
      expect([form, ideaTrouble(look(form))]).toEqual([form, { logo: "Add a picture of the logo.", name: "Type the name.", slogan: "Type the slogan.", poster: "Add a picture of the poster.", screen: "Add a picture of the first screen." }[form]]);
      expect([form, ideaTrouble(look(form, typed ? { text: "Norrland" } : { pictures: 1 }))]).toEqual([form, null]);
      // Somebody has to know what it is, or nobody can say who guessed right.
      expect([form, ideaTrouble(look(form, { ...(typed ? { text: "Norrland" } : { pictures: 1 }), fields: { what: "" } }))]).toEqual([form, "Say what it is really for."]);
    }
    expect(ideaTrouble(look("name", { text: "x".repeat(101) }))).toBe("The name is over 100 characters.");
    expect(ideaTrouble(look("logo", { pictures: 2 }))).toBe("Add one picture.");
  });
  test("an idea needs a part of life to talk about, and is one sentence to 1,000 words", () => {
    expect(ideaTrouble(idea())).toBeNull();
    expect(ideaTrouble(idea({ text: "Warm bread at your door." }))).toBeNull();
    expect(ideaTrouble(idea({ text: "" }))).toBe("Write the idea down, or add pictures of it.");
    expect(ideaTrouble(idea({ fields: { about: " " } }))).toBe("Say what part of life it is about.");
    expect(ideaTrouble(idea({ text: LONG }))).toBe(`This is 1,200 words. A test takes up to ${MOST_WORDS.toLocaleString("en-US")}, so use a shorter version.`);
    // In pictures alone nobody can tell the report's writer what it is.
    expect(ideaTrouble(idea({ text: "", pictures: 2 }))).toBe("Say in one line what it is.");
    expect(ideaTrouble(idea({ text: "", pictures: 2, fields: { what: "Bread at the door" } }))).toBeNull();
    expect(ideaTrouble(idea({ text: "", pictures: 7, fields: { what: "Bread" } }))).toBe("Add up to 6 pictures.");
    expect(ideaTrouble(idea({ fields: { currency: "dollars" } }))).toBe("Choose a currency from the list.");
    expect(ideaTrouble(idea({ fields: { per: "week" } }))).toBe("Say what the price is for: once, a month, a year or one use.");
  });
  test("prices need the plans, and nothing else", () => {
    expect(ideaTrouble({ ...idea({ text: "" }), fields: { form: "pricing" } })).toBe("Type the plans, or add pictures of them.");
    expect(ideaTrouble({ ...idea({ text: "Pro: $12 a month" }), fields: { form: "pricing" } })).toBeNull();
    expect(ideaTrouble({ ...idea({ text: "", pictures: 1 }), fields: { form: "pricing" } })).toBe("Say in one line what is sold.");
  });
  test("a shelf needs a name and what people came for, and rivals with names of their own", () => {
    expect(ideaTrouble(shelf())).toBeNull();
    expect(ideaTrouble(shelf({ title: "" }))).toBe("Type the name of what you test.");
    expect(ideaTrouble(shelf({ fields: { what: "" } }))).toBe("Say what people are looking for.");
    expect(ideaTrouble(shelf({ fields: { rivals: rivals("A", "") } }))).toBe("Type the name of every rival.");
    expect(ideaTrouble(shelf({ fields: { rivals: rivals("Dale", "dale ") } }))).toBe("Give every rival a name of its own.");
    expect(ideaTrouble(shelf({ fields: { rivals: rivals("norrland") } }))).toBe("Give every rival a name of its own.");
    expect(ideaTrouble(shelf({ fields: { rivals: rivals("a", "b", "c", "d", "e", "f") } }))).toBe("Add up to 5 rivals.");
    expect(ideaTrouble(shelf({ fields: { form: "local", rating: "7" } }))).toBe("The stars go from 1 to 5.");
    // A shop's shelf shows none, so a number left there from another form changes nothing.
    expect(ideaTrouble(shelf({ fields: { rating: "7" } }))).toBeNull();
  });
  test("an unknown form is refused by name", () => {
    expect(ideaTrouble(look("sticker"))).toBe("form: use logo, name, slogan, poster or screen.");
  });
});

describe("who can take part", () => {
  test("nobody who is blind where there is only a picture", () => {
    expect([look("logo", { pictures: 1 }), look("poster", { pictures: 1 }), look("name", { text: "N" }), idea(), idea({ text: "", pictures: 1 }), shelf()].map(onlySeen)).toEqual([true, true, false, false, true, false]);
    const all = [{ need: "none" }, { need: "screenReader" }, { need: "lowVision" }] as never[];
    expect(sees(look("logo", { pictures: 1 }), all)).toHaveLength(2);
    expect(sees(shelf(), all)).toHaveLength(3);
  });
});

describe("what is told of the part of life", () => {
  test("says when it gives the idea away", () => {
    expect(aboutTold(idea({ title: "Breakfast Club", fields: { about: "breakfast on weekdays" } }))).toMatch(/“breakfast” is in its name too/);
    expect(aboutTold(idea({ title: "Doorstep" }))).toBeNull();
    expect(aboutTold(idea({ fields: { about: "" } }))).toBeNull();
  });
});

describe("what is stored", () => {
  test("only what the form asks for, on one line each, and no longer than people are told", () => {
    expect(fieldsSent(look("name", { text: "N", fields: { name: "left over", price: "1", what: " A\nbakery " } }))).toEqual({ form: "name", what: "A bakery" });
    expect(fieldsSent(look("logo", { pictures: 1, fields: { name: "Norrland" } }))).toEqual({ form: "logo", what: "A bakery", name: "Norrland" });
    expect(fieldsSent(idea({ fields: { currency: "usd", per: "month", price: "3" } }))).toEqual({ form: "idea", about: "breakfast on weekdays", currency: "USD", per: "month" });
    const sent = fieldsSent(shelf({ fields: { form: "local", place: "0.6 miles", price: "$80", rating: "4.7", line: "Fast", rivals: JSON.stringify([{ name: " Dale ", price: "$90", key: "r1", odd: "x" }]) } }));
    expect(sent).toEqual({ form: "local", what: "oat drink", price: "$80", rating: "4.7", line: "Fast", place: "0.6 miles", rivals: JSON.stringify([{ name: "Dale", price: "$90" }]) });
    // A place says nothing in a shop.
    expect(fieldsSent(shelf({ fields: { place: "0.6 miles", rating: "4" } }))).toEqual({ form: "packaging", what: "oat drink" });
    expect(readShelf({ type: "shelf", title: "N", files: [], fields: sent }).things).toHaveLength(2);
  });
  test("versions are for everything but listings and local businesses", () => {
    expect([...LOOK_FORMS, ...IDEA_FORMS].every((form) => versionsIn(LOOK_FORMS.includes(form as never) ? "look" : "idea", form))).toBe(true);
    expect(SHELF_FORMS.map((form) => versionsIn("shelf", form))).toEqual([true, false, false]);
    expect([isIdeas("look"), isIdeas("shelf"), isIdeas("story"), isIdeas(undefined), isIdeas("toString")]).toEqual([true, true, false, false, false]);
  });
});

describe("what the estimate is asked", () => {
  const subject = (g: Given) => ({ type: g.type, title: g.title, text: g.text, files: [], fields: fieldsSent(g) }) as never;
  test("each step of the test, with its words and its pictures", () => {
    const name = partsOf(subject(look("name", { text: "Norrland" })), []), logo = partsOf(subject(look("logo", { pictures: 1 })), [{ width: 640, height: 640 }]);
    expect([name.length, logo.length]).toEqual([7, 6]);
    // Eight letters at 2.5 to a token, in bytes at 3.5 to a token.
    expect(name[0]!.bytes).toBe(12);
    expect(logo[0]!.bytes).toBe(pictureBytes(640, 640));
    expect(partsOf(subject(idea()), []).map((p) => p.bytes > 0)).toEqual([false, true, false]);
  });
  test("a shelf is another picture for each order, so little of it is shared", () => {
    const parts = partsOf(subject(shelf()), []);
    expect(parts).toHaveLength(3);
    expect([parts[0]!.bytes, parts[0]!.own! > pictureBytes(1200, 960), parts[1]!.own! > 0]).toEqual([0, true, true]);
  });
});

describe("the currencies", () => {
  test("start with the US dollar, are real, and are found by name, letters or country", () => {
    expect(CURRENCIES[0]).toBe("USD");
    expect(new Set(CURRENCIES).size).toBe(CURRENCIES.length);
    const known = new Set(Intl.supportedValuesOf("currency"));
    expect(CURRENCIES.filter((c) => !known.has(c))).toEqual([]);
    expect(currencyTitle("USD")).toBe("US dollar (USD)");
    expect(currencyTitle("")).toBe("Each in their own money");
    for (const [typed, code] of [["usd", "USD"], ["taka", "BDT"], ["bangladesh", "BDT"], ["Swiss", "CHF"], ["yen", "JPY"], ["pound", "GBP"], ["brazil", "BRL"]] as const) expect([typed, findCurrency(typed).includes(code)]).toEqual([typed, true]);
    expect(findCurrency("zzzz")).toEqual([]);
    expect(findCurrency("")).toEqual(CURRENCIES);
  });
});
