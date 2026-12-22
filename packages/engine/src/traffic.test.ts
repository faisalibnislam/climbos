// A group of people matched to a team's real traffic: what is read from an export, what is kept of it, and who is picked.
import { describe, expect, test } from "vitest";
import { fitsTraffic } from "../../../apps/cloud/convex/trafficRules.ts";
import { builtIn, type Persona } from "./types.ts";
import { countryCode, countryName, matchPeople, mostlyReturning, readTable, sameMix, shapeAudience, shapeLine, trafficShape, typedShape, type Shape, type Table } from "./traffic.ts";

const PEOPLE = "This file lists individual people. Export a summary by country or by device instead. Nothing was kept.";
const NO_COLUMN = "This file has no country, device or new-versus-returning column.", NO_NUMBERS = "This file has no numbers climbOS can use.";
const read = (text: string) => { const t = readTable(text); if ("error" in t) throw new Error(t.error); return t; };
const shape = (over: Partial<Shape> = {}): Shape => ({ v: 1, countries: [["US", 0.5], ["DE", 0.3], ["BR", 0.2]], devices: [0.4, 0.6, 0], returning: null, at: "2026-12-22", ...over });
const made = (s: Shape | { error: string }) => { if ("error" in s) throw new Error(s.error); return s; };
const pool = builtIn[0]!.people;
const from = (country: string, n: number, device: Persona["device"] = "desktop") => Array.from({ length: n }, (_, i): Persona => ({ ...pool[0]!, id: `${country}${i}`, country, device, need: "none" }));

describe("reading an export", () => {
  test("Google Analytics by country: comment lines, a row not set and a total are left out", () => {
    expect(read("# ----------\n# Demographic details\n# ----------\n\nCountry,Active users,New users\nUnited States,\"1,204\",900\n(not set),44,40\nGermany,300,10\nTotal,1548,950\n,3,3\n"))
      .toEqual({ kind: "country", rows: [["United States", 1204], ["Germany", 300]], counted: "active users" });
  });
  test("semicolons and a byte-order mark; tabs; and Windows line ends", () => {
    expect(read("\uFEFFDevice category;Sessions\r\nmobile;1.234\r\ndesktop;500\r\n")).toEqual({ kind: "device", rows: [["mobile", 1234], ["desktop", 500]], counted: "sessions" });
    expect(read("New / returning\tTotal users\nnew\t70\nreturning\t30")).toMatchObject({ kind: "returning", rows: [["new", 70], ["returning", 30]] });
  });
  test("numbers in the ways exports write them", () => {
    const one = (cell: string) => { const t = readTable(`Country;Users\nFrance;${cell}\nSpain;1`); return "error" in t ? null : t.rows.find(([n]) => n === "France")?.[1]; };
    expect(["1.234", "1,234", "1 234", "1.234.567", "1,234.5", "1.234,5", "12%", "12.5%", "12,5 %", "0.125", "7.0"].map(one)).toEqual([1234, 1234, 1234, 1234567, 1234.5, 1234.5, 12, 12.5, 12.5, 0.125, 7]);
    expect(["-5", "n/a", "", "1e999", "9".repeat(400), "12abc", "0"].map(one)).toEqual(Array(7).fill(undefined));
  });
  test("a share isn't called a count of anyone", () => { expect(read("Country,Users\nFrance,60%\nSpain,40%").counted).toBe(""); });
  test("the number column people count comes first, whatever order the file has", () => { expect(read("Country,Views,Users\nFrance,900,10")).toMatchObject({ rows: [["France", 10]], counted: "users" }); });
  test("quoted cells keep their commas and quotes", () => { expect(read('"Country","Users"\n"Congo, ""DR""",5')).toMatchObject({ rows: [['Congo, "DR"', 5]] }); });
  test("PostHog's names", () => {
    expect(read("$geoip_country_code,count\nUS,5").kind).toBe("country");
    expect(read("$device_type,Unique users\nMobile,5").kind).toBe("device");
  });

  test("a file of individual people is refused, whatever else it holds", () => {
    for (const h of ["Email,Country,Users", "e-mail address;Country;Users", "User ID,Country,Sessions", "client_id,Device,Count", "distinct_id,Country,Count", "Session ID,Country,Count", "IP,Country,Count", "Phone,Country,Count", "Full name,Country,Count", "Name,Email"])
      expect(readTable(`${h}\nann@x.test,Germany,3`)).toEqual({ error: PEOPLE });
    // A title line first doesn't hide it.
    expect(readTable("My report, December\nEmail,Country,Users\nann@x.test,Germany,3")).toEqual({ error: PEOPLE });
  });
  test("a phone among the devices is a device, and a channel called Email is no person", () => {
    expect(read("Device,Users\nphone,3").rows).toEqual([["phone", 3]]);
    expect(readTable("Channel,Users\nEmail,30")).toEqual({ error: NO_COLUMN });
  });
  test("gender, age and income are never read", () => {
    for (const h of ["Gender", "Age", "Household income"]) expect(readTable(`${h},Users\nfemale,30`)).toEqual({ error: NO_COLUMN });
    expect(JSON.stringify(read("Gender,Country,Age,Users\nzzgender,France,zzage,30"))).not.toMatch(/zz/);
  });
  test("a long file is read to 5,000 lines, and says so", () => {
    const t = read(`Country,Users\n${"France,1\n".repeat(50_000)}`);
    expect(t.rows.length).toBe(4999);
    expect(t.cut).toBe(true);
    expect(read("Country,Users\nFrance,1").cut).toBeUndefined();
  });
  test("an empty file, a binary one and one without numbers give a sentence and never throw", () => {
    expect(readTable("")).toEqual({ error: NO_COLUMN });
    expect(readTable("\uFEFF\n\n")).toEqual({ error: NO_COLUMN });
    expect(readTable(String.fromCharCode(...Array.from({ length: 20_000 }, (_, i) => (i * 7919) % 256)))).toEqual({ error: NO_COLUMN });
    expect(readTable(`"${"x".repeat(100_000)}`)).toEqual({ error: NO_COLUMN });
    expect(readTable("Country,Users\nTotal,9\n(not set),3")).toEqual({ error: NO_NUMBERS });
    expect(readTable("Country,Users")).toEqual({ error: NO_NUMBERS });
  });
});

describe("countries", () => {
  test("names, codes and the ways people write them", () => {
    expect(["united states", "USA", "U.S.", "Türkiye", "Turkey", "turkiye", "de", "DEU", "UK", "Great Britain", "Czech Republic", "South Korea", "Russia", "Viet Nam", "UAE", "Cote d'Ivoire", "Hong Kong", "Bosnia and Herzegovina", "Myanmar"].map(countryCode))
      .toEqual(["US", "US", "US", "TR", "TR", "TR", "DE", "DE", "GB", "GB", "CZ", "KR", "RU", "VN", "AE", "CI", "HK", "BA", "MM"]);
    for (const no of ["Atlantis", "", "ZZ", "XX", "EU", "constructor", "Other"]) expect(countryCode(no)).toBeNull();
  });
  test("every country in the built-in groups is known", () => { expect(builtIn.flatMap((b) => b.people).filter((p) => !countryCode(p.country))).toEqual([]); });
  test("and back", () => { expect([countryName("US"), countryName("DE"), countryName("ZZ")]).toEqual(["United States", "Germany", "Other countries"]); });
});

describe("the shares that are kept", () => {
  const countries = (rows: [string, number][]): Table => ({ kind: "country", rows, counted: "users" }), devices = (rows: [string, number][]): Table => ({ kind: "device", rows, counted: "users" });
  test("device words fold, and what is neither is dropped", () => {
    expect(made(trafficShape([devices([["Mobile", 40], ["smartphone", 20], ["Tablet", 10], ["Desktop", 20], ["laptop", 10], ["smart tv", 900]])], "2026-12-22"))).toMatchObject({ devices: [0.3, 0.6, 0.1], countries: [], returning: null, at: "2026-12-22" });
  });
  test("the eight largest countries, and the rest as other countries with the ones nobody knows", () => {
    const names = ["United States", "Germany", "France", "Spain", "Italy", "Japan", "India", "Brazil", "Kenya", "Atlantis"], s = made(trafficShape([countries(names.map((n, i) => [n, 100 - i * 10]))], "2026-12-22"));
    expect(s.countries.map(([c]) => c)).toEqual(["US", "DE", "FR", "ES", "IT", "JP", "IN", "BR", "ZZ"]);
    expect(s.countries.at(-1)![1]).toBeCloseTo(30 / 550, 3);
    expect(made(trafficShape([countries([["Atlantis", 1], ["USA", 2], ["United States", 1]])], "2026-12-22")).countries).toEqual([["US", 0.75], ["ZZ", 0.25]]);
  });
  test("new and returning", () => {
    const s = trafficShape([countries([["France", 1]]), { kind: "returning", rows: [["New Visitor", 40], ["Returning Visitor", 60], ["what", 9]], counted: "users" }], "2026-12-22");
    expect(made(s).returning).toBe(0.6);
  });
  test("neither countries nor devices is no shape", () => {
    for (const t of [[], [devices([["smart tv", 3]])], [{ kind: "returning", rows: [["returning", 1]], counted: "" } as Table]]) expect(trafficShape(t, "2026-12-22")).toEqual({ error: "Add countries or devices." });
  });
  test("the cloud takes what is made of a file and of typed numbers", () => {
    const file = made(trafficShape([countries([["United States", 1], ["Germany", 1], ["Atlantis", 1]]), devices([["mobile", 2], ["desktop", 1]])], "2026-12-22"));
    const typed = made(typedShape([{ code: "US", percent: 70 }, { code: "DE", percent: 20 }, { code: "ZZ", percent: 10 }], [33, 33, 33], 55, "2026-12-22"));
    expect(typed.countries).toEqual([["US", 0.7], ["DE", 0.2], ["ZZ", 0.1]]);
    expect(typed.returning).toBe(0.55);
    for (const s of [file, typed]) expect(fitsTraffic(JSON.stringify(s))).toBe(true);
  });
  test("typed numbers are scaled to add up to 100%, and must be above zero", () => {
    expect(made(typedShape([{ code: "US", percent: 30 }, { code: "DE", percent: 10 }], [0, 0, 0], null, "2026-12-22"))).toMatchObject({ countries: [["US", 0.75], ["DE", 0.25]], devices: [0, 0, 0] });
    const error = { error: "The percentages must be above zero." };
    expect(typedShape([{ code: "US", percent: 0 }], [50, 50, 0], null, "2026-12-22")).toEqual(error);
    expect(typedShape([{ code: "US", percent: NaN }], [50, 50, 0], null, "2026-12-22")).toEqual(error);
    expect(typedShape([], [0, 0, 0], null, "2026-12-22")).toEqual(error);
    expect(typedShape([], [120, -20, 0], null, "2026-12-22")).toEqual(error);
  });
});

describe("who is picked", () => {
  const countriesOf = (people: Persona[]) => ["US", "DE", "BR"].map((c) => people.filter((p) => countryCode(p.country) === c).length);
  test("countries and devices by share, in the pool's order, the same every time", () => {
    const many = [...pool, ...from("Germany", 3), ...from("Brazil", 3)], { people, missing } = matchPeople(many, shape(), 10);
    expect(countriesOf(people)).toEqual([5, 3, 2]);
    expect(people.filter((p) => p.device === "phone")).toHaveLength(6);
    expect(missing).toEqual([]);
    const at = people.map((p) => many.findIndex((m) => m.id === p.id));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(matchPeople(many, shape(), 10)).toEqual({ people, missing });
  });
  test("a country nobody lives in is named, and its places go to others", () => {
    const { people, missing } = matchPeople(pool.filter((p) => p.country !== "Brazil"), shape(), 10);
    expect(people).toHaveLength(10);
    expect(missing).toEqual([{ code: "BR", share: 0.2 }]);
    // Named even when its share is too small for a place.
    expect(matchPeople(pool, shape({ countries: [["US", 0.99], ["FJ", 0.01]] }), 5).missing).toEqual([{ code: "FJ", share: 0.01 }]);
  });
  test("other countries are filled by people from none of the named ones", () => {
    const { people, missing } = matchPeople([...from("United States", 9), ...from("Kenya", 9)], shape({ countries: [["US", 0.5], ["ZZ", 0.5]] }), 10);
    expect(people.filter((p) => p.country === "Kenya")).toHaveLength(5);
    expect(missing).toEqual([]);
  });
  test("devices change for as few people as they can, and nobody in the pool changes", () => {
    const all = [...from("United States", 4, "phone"), ...from("Germany", 6)], before = structuredClone(all), { people } = matchPeople(all, shape({ countries: [], devices: [0.5, 0.3, 0.2] }), 10);
    expect(people.filter((p, i) => p.device !== all[i]!.device)).toHaveLength(1);
    expect(people.filter((p) => p.device === "phone")).toHaveLength(5);
    expect(all).toEqual(before);
    // With no device share known, everyone keeps their own.
    expect(matchPeople(all, shape({ devices: [0, 0, 0] }), 4).people.every((p) => p.device === all.find((a) => a.id === p.id)!.device)).toBe(true);
  });
  test("someone who only uses a keyboard keeps the computer while others can change", () => {
    const all = [{ ...from("Germany", 1)[0]!, id: "k", need: "keyboardOnly" as const }, ...from("Germany", 3)];
    expect(matchPeople(all, shape({ countries: [], devices: [0.25, 0.75, 0] }), 4).people.find((p) => p.id === "k")!.device).toBe("desktop");
  });
  test("a small pool gives who it has, and an empty one nobody", () => {
    expect(matchPeople(from("Kenya", 3), shape(), 10).people).toHaveLength(3);
    expect(matchPeople([], shape(), 10).people).toEqual([]);
  });
  test("gender and income play no part", () => {
    const bare = pool.map(({ gender: _, income: __, ...p }) => p as Persona);
    expect(matchPeople(bare, shape(), 12).people.map((p) => p.id)).toEqual(matchPeople(pool, shape(), 12).people.map((p) => p.id));
  });
  test("a group still fits its traffic after a rename, and not once someone's country or device changes or the people do", () => {
    const g = pool.slice(0, 3);
    expect(sameMix(g, g.map((p, i) => (i ? p : { ...p, name: "New", age: 61 })))).toBe(true);
    expect(sameMix(g, g.map((p, i) => (i ? p : { ...p, country: "Fiji" })))).toBe(false);
    expect(sameMix(g, g.map((p, i) => (i ? p : { ...p, device: p.device === "phone" ? "desktop" : "phone" })))).toBe(false);
    expect(sameMix(g, g.slice(1))).toBe(false);
    expect(sameMix(g, [...g, pool[4]!])).toBe(false);
  });
});

describe("in words", () => {
  test("one line about the match", () => {
    expect(shapeLine(shape({ countries: [["US", 0.41], ["DE", 0.12], ["IN", 0.09], ["FR", 0.05], ["ZZ", 0.33]], devices: [0.36, 0.64, 0] }))).toBe("Matched to your traffic on 22 Dec 2026: 64% phone; United States 41%, Germany 12%, India 9%");
    expect(shapeLine(shape({ countries: [], devices: [0.36, 0.6, 0.04] }))).toBe("Matched to your traffic on 22 Dec 2026: 64% phone or tablet");
    expect(shapeLine(shape({ countries: [["US", 0.996], ["DE", 0.004]], devices: [0, 0, 0] }))).toBe("Matched to your traffic on 22 Dec 2026: United States 100%, Germany under 1%");
    const long = shapeLine(shape({ countries: [["GS", 0.3], ["BQ", 0.3], ["VC", 0.3]] }));
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long).not.toContain("\n");
  });
  test("what Claude is told: the person's own words, then countries and devices, and nothing else of the file", () => {
    const s = made(trafficShape([read("Country,City,Gender,Users\nFrance,zzcity,zzgender,3\nzzland,zzcity,zzgender,1") as Table], "2026-12-22"));
    expect(shapeAudience(s, " Café owners ")).toBe("Café owners\nWhere they live, by share: France 75%, Other countries 25%");
    expect(shapeAudience(shape(), "")).toBe("Where they live, by share: United States 50%, Germany 30%, Brazil 20%\nDevices: 40% computer, 60% phone or tablet");
  });
  test("mostly returning is half or more", () => {
    expect([0.6, 0.5, 0.3, null].map((returning) => mostlyReturning(JSON.stringify(shape({ returning }))))).toEqual([true, true, false, false]);
    for (const bad of [undefined, "", "{", "null", "[]"]) expect(mostlyReturning(bad)).toBe(false);
  });
});
