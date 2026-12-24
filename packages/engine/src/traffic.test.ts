// A group of people matched to a team's real traffic: what is read from an export, what is kept of it, and who is picked.
import { describe, expect, test } from "vitest";
import { fitsTraffic } from "../../../apps/cloud/convex/trafficRules.ts";
import { type Persona } from "./types.ts";
import { builtIn } from "./people.ts";
import { countryCode, countryName, decodeText, fitOf, groupLine, inCountry, matchPeople, mostlyReturning, readTables, shapeAudience, THREE, trafficShape, unknownShare, typedShape, type Shape, type Table } from "./traffic.ts";

const PEOPLE = "This file lists individual people. Export a summary by country or by device instead. Nothing was kept.";
const NO_COLUMN = "This file has no country, device or new-versus-returning column climbOS knows. If it is in another language, export it in English.", NO_NUMBERS = "This file has no numbers climbOS can use.";
const all = (text: string) => { const t = readTables(text); if ("error" in t) throw new Error(t.error); return t; };
const read = (text: string) => { const t = all(text); expect(t).toHaveLength(1); return t[0]!; };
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
    const one = (cell: string) => { return read(`Country;Users\nFrance;${cell}\nSpain;1`).rows.find(([n]) => n === "France")?.[1]; };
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

  test("a chart's table and the full one are never added together: the one with the most countries counts", () => {
    const chart = "Country,Active users\nUnited States,900\nFrance,100", full = "Country,Active users\nUnited States,900\nFrance,100\nSpain,50\nKenya,20";
    for (const text of [`${chart}\n\n${full}`, `${full}\n# ------\n${chart}`, `${chart}\n${full}`]) expect(read(text).rows).toEqual([["United States", 900], ["France", 100], ["Spain", 50], ["Kenya", 20]]);
    // A chart by day has more rows, not more countries.
    expect(read(`Country,Day,Users\n${Array.from({ length: 20 }, (_, i) => `France,${i},5`).join("\n")}\n\n${full}`).rows).toHaveLength(4);
  });
  test("of two tables with the same countries, the shorter one is the full one", () => {
    const full = "Country,Users\nSpain,5\nChile,5", daily = "Country,Day,Users\nSpain,1,3\nSpain,2,1\nChile,1,1\nSpain,3,2";
    for (const text of [`${daily}\n\n${full}`, `${full}\n\n${daily}`]) expect(read(text).rows).toEqual([["Spain", 5], ["Chile", 5]]);
  });
  test("an empty line after every row doesn't end the table; two do", () => {
    expect(read("Country,Users\n\nFrance,30\n\nSpain,10\n\nChile,5\n").rows).toHaveLength(3);
    expect(read("Country,Users\n\nFrance,30\n\nSpain,10\n\n\nParis,20").rows).toHaveLength(2);
    // A table of one row still ends at one.
    expect(read("Country,Users\nFrance,30\n\nCity,Rate\nParis,20").rows).toHaveLength(1);
  });
  test("UTF-16 without a mark says how to save it", () => {
    const text = "Country,Users\nFrance,5\n", wide = new Uint8Array(text.length * 2); [...text].forEach((c, i) => { wide[i * 2] = c.charCodeAt(0); });
    expect(readTables(decodeText(wide))).toEqual({ error: "climbOS can’t read how this file was saved. Save it as CSV UTF-8 and add it again." });
  });
  test("a table by country ends where one by city or language starts", () => {
    for (const gap of ["\n\n", "\n# City\n", "\n"]) expect(all(`Country,Users\nFrance,30\nSpain,10${gap}City,Users\nParis,20\nSingapore,10${gap}Language,Users\nde,20\nfr,7`)).toEqual([{ kind: "country", rows: [["France", 30], ["Spain", 10]], counted: "users" }]);
  });
  test("a table by country and one by device in one file are both read, each on its own", () => {
    expect(all("Country,Users\nFrance,30\n\nDevice category,Sessions\nmobile,3\ndesktop,1")).toEqual([{ kind: "country", rows: [["France", 30]], counted: "users" }, { kind: "device", rows: [["mobile", 3], ["desktop", 1]], counted: "sessions" }]);
  });
  test("a later table of individual people refuses the file too", () => { expect(readTables("Country,Users\nFrance,30\n\nEmail,Users\nann@x.test,1")).toEqual({ error: PEOPLE }); });
  test("Search Console, Plausible, Matomo and PostHog's series", () => {
    expect(read("Country,Clicks,Impressions,CTR,Position\nUnited States,120,9000,1.3%,8.1")).toEqual({ kind: "country", rows: [["United States", 120]], counted: "clicks" });
    expect(read("Device,Clicks,Impressions,CTR,Position\nMobile,120,9000,1.3%,8.1")).toMatchObject({ kind: "device", counted: "clicks" });
    expect(read("name,visitors\nGermany,12\nFrance,3")).toMatchObject({ kind: "country", rows: [["Germany", 12], ["France", 3]] });
    expect(read("name,visitors\nMobile,12\nLaptop,3\nUltra-wide,1")).toMatchObject({ kind: "device" });
    expect(read("Label,Unique visitors,Visits\nSmartphone,12,20\nDesktop,3,4")).toMatchObject({ kind: "device", rows: [["Smartphone", 12], ["Desktop", 3]] });
    expect(read("series,total count\nUS,12\nDE,3")).toMatchObject({ kind: "country", counted: "total count" });
  });
  test("a column called name, label or series counts only when most of it is countries or devices", () => {
    for (const rows of ["Ann Lee,3\nBob Ray,2\nJordan,1", "/pricing,30\n/home,20", "de,20\nfr,7\nes,3"]) expect(readTables(`name,visitors\n${rows}`)).toEqual({ error: NO_COLUMN });
  });
  test("countries without a number climbOS knows are said to be just that", () => {
    expect(readTables("Country,Bounce rate\nFrance,30")).toEqual({ error: "climbOS found countries here but no column of users, sessions, visits or clicks." });
    expect(readTables("Device,Bounce rate\nMobile,30")).toEqual({ error: "climbOS found devices here but no column of users, sessions, visits or clicks." });
  });
  test("UTF-16 and UTF-8 files are read by their byte-order mark", () => {
    const text = "Country\tUsers\nTürkiye\t5", wide = (big: boolean) => { const b = new Uint8Array(2 + text.length * 2), v = new DataView(b.buffer); v.setUint16(0, 0xfeff, !big); [...text].forEach((c, i) => v.setUint16(2 + i * 2, c.charCodeAt(0), !big)); return b; };
    for (const bytes of [wide(false), wide(true), new TextEncoder().encode(text), new TextEncoder().encode(`\uFEFF${text}`)]) expect(read(decodeText(bytes)).rows).toEqual([["Türkiye", 5]]);
  });
  test("how much of a file isn't known", () => {
    expect(unknownShare(read("Country,Users\nFrankreich,30\nSpain,60\n(other),10"))).toBe(0.3);
    expect(unknownShare(read("Device,Users\nMobile,1\nKonsole,1"))).toBe(0.5);
    expect(unknownShare(read("Country,Users\nFrance,30"))).toBe(0);
  });

  test("a file of individual people is refused, whatever else it holds", () => {
    for (const h of ["Email,Country,Users", "e-mail address;Country;Users", "User ID,Country,Sessions", "client_id,Device,Count", "distinct_id,Country,Count", "Session ID,Country,Count", "IP,Country,Count", "Phone number,Country,Count", "phone_number;Country;Count", "Telephone,Country,Count", "Full name,Country,Count", "Name,Email"])
      expect(readTables(`${h}\nann@x.test,Germany,3`)).toEqual({ error: PEOPLE });
    // A title line first doesn't hide it.
    expect(readTables("My report, December\nEmail,Country,Users\nann@x.test,Germany,3")).toEqual({ error: PEOPLE });
  });
  test("a column of phones is no phone number", () => { expect(read("Country,Phone,Users\nFrance,3,9").rows).toEqual([["France", 9]]); });
  test("a phone among the devices is a device, and a channel called Email is no person", () => {
    expect(read("Device,Users\nphone,3").rows).toEqual([["phone", 3]]);
    expect(readTables("Channel,Users\nEmail,30")).toEqual({ error: NO_COLUMN });
  });
  test("gender, age and income are never read", () => {
    for (const h of ["Gender", "Age", "Household income"]) expect(readTables(`${h},Users\nfemale,30`)).toEqual({ error: NO_COLUMN });
    expect(JSON.stringify(read("Gender,Country,Age,Users\nzzgender,France,zzage,30"))).not.toMatch(/zz/);
  });
  test("a long file is read to 5,000 lines, and says so", () => {
    const t = read(`Country,Users\n${"France,1\n".repeat(50_000)}`);
    expect(t.rows.length).toBe(4999);
    expect(t.cut).toBe(true);
    expect(read("Country,Users\nFrance,1").cut).toBeUndefined();
  });
  test("an empty file, a binary one and one without numbers give a sentence and never throw", () => {
    expect(readTables("")).toEqual({ error: NO_COLUMN });
    expect(readTables("\uFEFF\n\n")).toEqual({ error: NO_COLUMN });
    expect(readTables(String.fromCharCode(...Array.from({ length: 20_000 }, (_, i) => (i * 7919) % 256)))).toEqual({ error: NO_COLUMN });
    expect(readTables(`"${"x".repeat(100_000)}`)).toEqual({ error: NO_COLUMN });
    expect(readTables("Country,Users\nTotal,9\n(not set),3")).toEqual({ error: NO_NUMBERS });
    expect(readTables("Country,Users")).toEqual({ error: NO_NUMBERS });
  });
});

describe("countries", () => {
  test("names, codes and the ways people write them", () => {
    expect(["united states", "USA", "U.S.", "Türkiye", "Turkey", "turkiye", "de", "DEU", "UK", "Great Britain", "Czech Republic", "South Korea", "Russia", "Viet Nam", "UAE", "Cote d'Ivoire", "Hong Kong", "Bosnia and Herzegovina", "Myanmar"].map(countryCode))
      .toEqual(["US", "US", "US", "TR", "TR", "TR", "DE", "DE", "GB", "GB", "CZ", "KR", "RU", "VN", "AE", "CI", "HK", "BA", "MM"]);
    expect(["Saint Lucia", "The Gambia", "Gambia, The", "The Bahamas", "QAT", "KAZ", "Iran (Islamic Republic of)", "Korea, Republic of", "Tanzania, United Republic of", "Bolivia (Plurinational State of)", "Venezuela (Bolivarian Republic of)", "Lao People's Democratic Republic", "Moldova, Republic of", "Taiwan, Province of China", "Congo, Democratic Republic of the", "Democratic Republic of the Congo", "United Kingdom of Great Britain and Northern Ireland", "Syrian Arab Republic", "Brunei Darussalam", "Micronesia (Federated States of)", "Korea (Democratic People's Republic of)"].map(countryCode))
      .toEqual(["LC", "GM", "GM", "BS", "QA", "KZ", "IR", "KR", "TZ", "BO", "VE", "LA", "MD", "TW", "CD", "CD", "GB", "SY", "BN", "FM", "KP"]);
    for (const no of ["Atlantis", "", "ZZ", "XX", "EU", "constructor", "Other"]) expect(countryCode(no)).toBeNull();
  });
  test("every country in the built-in groups is known", () => { expect(builtIn.flatMap((b) => b.people).filter((p) => !countryCode(p.country))).toEqual([]); });
  test("every three-letter code leads to a country, and no two to the same one", () => {
    const codes = Object.values(THREE);
    expect(codes.length).toBeGreaterThan(190);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.filter((c) => countryCode(c) !== c)).toEqual([]);
  });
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
    const many = [...pool, ...from("Germany", 3), ...from("Brazil", 3)], people = matchPeople(many, shape(), 10);
    expect(countriesOf(people)).toEqual([5, 3, 2]);
    expect(people.filter((p) => p.device === "phone")).toHaveLength(6);
    const at = people.map((p) => many.findIndex((m) => m.id === p.id));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(matchPeople(many, shape(), 10)).toEqual(people);
  });
  test("places a country can't fill go to others, and the fit says so for each country", () => {
    const people = matchPeople(pool.filter((p) => p.country !== "Brazil"), shape({ countries: [["US", 0.9], ["BR", 0.1]] }), 50);
    expect(people).toHaveLength(49);
    expect(fitOf(people, shape({ countries: [["US", 0.9], ["BR", 0.1]] }))).toEqual([{ code: "US", share: 0.9, places: 44, got: 7 }, { code: "BR", share: 0.1, places: 5, got: 0 }]);
    // A share too small for a place is no gap.
    expect(fitOf(matchPeople(pool, shape({ countries: [["US", 0.99], ["FJ", 0.01]] }), 5), shape({ countries: [["US", 0.99], ["FJ", 0.01]] }))[1]).toEqual({ code: "FJ", share: 0.01, places: 0, got: 0 });
  });
  test("other countries are filled by people from none of the named ones", () => {
    const s = shape({ countries: [["US", 0.5], ["ZZ", 0.5]] }), people = matchPeople([...from("United States", 9), ...from("Kenya", 9)], s, 10);
    expect(people.filter((p) => p.country === "Kenya")).toHaveLength(5);
    expect(fitOf(people, s).map((f) => [f.places, f.got])).toEqual([[5, 5], [5, 5]]);
    expect(fitOf(matchPeople(from("United States", 10), s, 10), s)[1]).toMatchObject({ code: "ZZ", places: 5, got: 0 });
  });
  test("devices change for as few people as they can, and nobody in the pool changes", () => {
    const all = [...from("United States", 4, "phone"), ...from("Germany", 6)], before = structuredClone(all), people = matchPeople(all, shape({ countries: [], devices: [0.5, 0.3, 0.2] }), 10);
    expect(people.filter((p, i) => p.device !== all[i]!.device)).toHaveLength(1);
    expect(people.filter((p) => p.device === "phone")).toHaveLength(5);
    expect(all).toEqual(before);
    // With no device share known, everyone keeps their own.
    expect(matchPeople(all, shape({ devices: [0, 0, 0] }), 4).every((p) => p.device === all.find((a) => a.id === p.id)!.device)).toBe(true);
  });
  test("someone who only uses a keyboard keeps the computer while others can change", () => {
    const all = [{ ...from("Germany", 1)[0]!, id: "k", need: "keyboardOnly" as const }, ...from("Germany", 3)];
    expect(matchPeople(all, shape({ countries: [], devices: [0.25, 0.75, 0] }), 4).find((p) => p.id === "k")!.device).toBe("desktop");
  });
  test("a small pool gives who it has, and an empty one nobody", () => {
    expect(matchPeople(from("Kenya", 3), shape(), 10)).toHaveLength(3);
    expect(matchPeople([], shape(), 10)).toEqual([]);
  });
  test("gender and income play no part", () => {
    const bare = pool.map(({ gender: _, income: __, ...p }) => p as Persona);
    expect(matchPeople(bare, shape(), 12).map((p) => p.id)).toEqual(matchPeople(pool, shape(), 12).map((p) => p.id));
  });
});

describe("in words", () => {
  test("the line is about the people picked, and says matched only when every place is filled", () => {
    const s = shape({ devices: [0.4, 0.6, 0] }), people = matchPeople([...pool, ...from("Germany", 3), ...from("Brazil", 3)], s, 10);
    expect(groupLine(people, s)).toBe("Matched to your traffic on 22 Dec 2026. This group: 60% on phones; United States 50%, Germany 30%, Brazil 20%");
    const us = shape({ countries: [["US", 0.9], ["ZZ", 0.1]] });
    expect(groupLine(matchPeople(pool, us, 50), us)).toBe("Picked for your traffic on 22 Dec 2026: 7 of 50 in the United States (90% of your traffic)");
    const none = shape({ countries: [["FJ", 0.6], ["US", 0.4]], devices: [0, 0, 0] });
    expect(groupLine(matchPeople(from("Kenya", 10), none, 10), none)).toBe("Picked for your traffic on 22 Dec 2026: 0 of 10 in Fiji (60% of your traffic), 0 of 10 in the United States (40%)");
    const rest = shape({ countries: [["US", 0.5], ["ZZ", 0.5]] });
    expect(groupLine(matchPeople(from("United States", 10), rest, 10), rest)).toContain("0 of 10 in other countries (50% of your traffic)");
    expect(groupLine(matchPeople(pool, shape({ countries: [], devices: [0.5, 0.5, 0] }), 10), shape({ countries: [], devices: [0.5, 0.5, 0] }))).toBe("Matched to your traffic on 22 Dec 2026. This group: 50% on phones");
    const unknown = shape({ countries: [["ZZ", 1]], devices: [0, 0, 0] });
    expect(groupLine(pool, unknown)).toBe("Picked on 22 Dec 2026. No country or device in your traffic was recognised.");
    const long = groupLine(from("Kenya", 40), shape({ countries: ["GS", "BQ", "VC", "BA", "PM", "TC", "CC", "ST"].map((c): [string, number] => [c, 0.125]) }));
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long).toMatch(/, and \d more$/);
  });
  test("country names in a sentence", () => { expect(["US", "GB", "NL", "KY", "FR", "ZZ"].map(inCountry)).toEqual(["the United States", "the United Kingdom", "the Netherlands", "the Cayman Islands", "France", "other countries"]); });
  test("what Claude is told: the person's own words, then whole people by country and device, and nothing else of the file", () => {
    const s = made(trafficShape([read("Country,City,Gender,Users\nFrance,zzcity,zzgender,3\nzzland,zzcity,zzgender,1")], "2026-12-22"));
    expect(shapeAudience(s, " Café owners ", 8)).toBe("Café owners\nWhere they live, 8 people in all: 6 in France, 2 in other countries. Give only the name of the country.");
    expect(shapeAudience(shape(), "", 10)).toBe("Where they live, 10 people in all: 5 in the United States, 3 in Germany, 2 in Brazil. Give only the name of the country.\nWhat they use: 4 a computer, 6 a phone");
    // A country without a place isn't asked for.
    expect(shapeAudience(shape({ countries: [["US", 0.99], ["FJ", 0.01]], devices: [0, 0, 0] }), "", 5)).toBe("Where they live, 5 people in all: 5 in the United States. Give only the name of the country.");
  });
  test("mostly returning is half or more", () => {
    expect([0.6, 0.5, 0.3, null].map((returning) => mostlyReturning(JSON.stringify(shape({ returning }))))).toEqual([true, true, false, false]);
    for (const bad of [undefined, "", "{", "null", "[]"]) expect(mostlyReturning(bad)).toBe(false);
  });
});
