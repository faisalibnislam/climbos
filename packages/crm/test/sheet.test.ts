import { describe, expect, test } from "vitest";
import { memory } from "../src/index";
import { cells, csv, dayFirstIn, match, proper, rowOf, separatorOf, sheetUrl, table, textOf } from "../src/sheet";

const people = await memory().fields("person"), companies = await memory().fields("company"), deals = await memory().fields("deal"), f = (key: string) => [...people, ...companies, ...deals].find((x) => x.key === key)!;

describe("reading tables", () => {
  test("quotes, line breaks, marks and separators", () => {
    expect(cells('a,b\r\n"x, ""y""\nz",2\n,\n', ",")).toEqual([["a", "b"], ['x, "y"\nz', "2"], ["", ""]]);
    expect(cells('a,"never closed\nb,c', ",")).toEqual([["a", '"never closed'], ["b", "c"]]);
    expect(cells('"say "hi" now",2', ",")).toEqual([['say "hi" now', "2"]]);
    expect([separatorOf("a;b;c\n1,5;2;3"), separatorOf("a\tb\n1\t2"), separatorOf("just text"), separatorOf("sep=|\na|b")]).toEqual([";", "\t", ",", "|"]);
    expect(table("\uFEFFName;Email\n\n Ann ;ann@a.test;\n")).toEqual({ columns: ["Name", "Email"], rows: [["Ann", "ann@a.test"]], headed: true, problem: null });
    expect(table("ann@a.test\nbob@a.test")).toMatchObject({ columns: ["Column 1"], rows: [["ann@a.test"], ["bob@a.test"]], headed: false });
    expect(table("Name\n").problem).toBe("There are no rows in it.");
    expect(table(`n\n${"x\n".repeat(50_001)}`).problem).toMatch(/50,000/);
    expect(table(`${"a,".repeat(100)}a\n${"x,".repeat(100)}x`).problem).toMatch(/101 columns/);
  });
  test("only Google Sheets links", () => {
    expect(sheetUrl("https://docs.google.com/spreadsheets/d/abc_DEF-1234567/edit?usp=sharing#gid=42")).toBe("https://docs.google.com/spreadsheets/d/abc_DEF-1234567/export?format=csv&gid=42");
    expect(sheetUrl("https://docs.google.com/spreadsheets/u/1/d/abcDEF1234567")).toBe("https://docs.google.com/spreadsheets/d/abcDEF1234567/export?format=csv");
    expect(sheetUrl("https://docs.google.com/spreadsheets/d/e/2PACX-abcdefgh/pubhtml")).toBe("https://docs.google.com/spreadsheets/d/e/2PACX-abcdefgh/pub?output=csv");
    for (const bad of ["http://docs.google.com/spreadsheets/d/abcDEF1234567", "https://docs.google.com.evil.test/spreadsheets/d/abcDEF1234567", "https://x@docs.google.com/spreadsheets/d/abcDEF1234567", "https://docs.google.com:8443/spreadsheets/d/abcDEF1234567", "https://docs.google.com/document/d/abcDEF1234567", "nothing"]) expect(sheetUrl(bad)).toBeNull();
  });
  test("a file can't make a spreadsheet run something, and comes back the same", () => {
    expect(csv([["=1+1", "+880 1", "-5", "@x", 'a "b", c', "\tx"]])).toBe('\'=1+1,\'+880 1,\'-5,\'@x,"a ""b"", c","\'\tx"\r\n');
    expect(proper(f("phones"), "'+8801711000000")).toEqual({ value: ["+8801711000000"] });
    expect([textOf(f("amount"), { amount: 5, currency: "EUR" }), textOf(f("stage"), "NEW"), textOf(f("emails"), ["a@a.test", "b@a.test"]), textOf(f("owner"), "u1", { u1: "Ann" })]).toEqual(["5 EUR", "New", "a@a.test; b@a.test", "Ann"]);
  });
});

test("text becomes values, or says why not", () => {
  const ok = (key: string, s: unknown, o = {}) => { const r = proper(f(key), s, o); return "value" in r ? r.value : `! ${r.problem}`; };
  expect(ok("emails", "Ann <Ann@A.test>; bob@a.test ann@a.test")).toEqual(["ann@a.test", "bob@a.test"]);
  expect(ok("emails", "ann at a")).toMatch(/isn’t an email/);
  expect([ok("phones", "0044 (0) 20 7946-0000 ext 5"), ok("phones", "call me")]).toEqual([["+442079460000"], expect.stringMatching(/isn’t a phone/)]);
  expect([ok("amount", "$1,234.50"), ok("amount", "1.234,50 €"), ok("amount", "1,234"), ok("amount", "12,5 GBP"), ok("amount", "lots")]).toEqual([{ amount: 1234.5, currency: "USD" }, { amount: 1234.5, currency: "EUR" }, { amount: 1234, currency: "USD" }, { amount: 12.5, currency: "GBP" }, expect.stringMatching(/amount/)]);
  expect([ok("closeDate", "3/4/2026"), ok("closeDate", "3/4/2026", { dayFirst: true }), ok("closeDate", "2026-02-30"), ok("closeDate", "25.12.26"), ok("closeDate", "Dec 5, 2026")]).toEqual(["2026-03-04", "2026-04-03", expect.stringMatching(/date/), "2026-12-25", "2026-12-05"]);
  expect([dayFirstIn(["1/2/2026", "13/2/2026"]), dayFirstIn(["1/13/2026"]), dayFirstIn(["1/2/2026"])]).toEqual([true, false, null]);
  expect([ok("stage", "proposal"), ok("stage", "Nope")]).toEqual(["PROPOSAL", expect.stringMatching(/choices of Stage/)]);
  expect([ok("website", "www.a.test/x"), ok("website", "javascript:alert(1)"), ok("website", "hello")]).toEqual(["https://www.a.test/x", expect.stringMatching(/web address/), expect.stringMatching(/web address/)]);
  const team = [{ id: "u1", name: "Ann Lee", email: "ann@a.test" }];
  expect([ok("owner", "ann lee", { people: team }), ok("owner", "Bob", { people: team })]).toEqual(["u1", expect.stringMatching(/in the team/)]);
});

describe("matching", () => {
  test("by name in several spellings, then by what is in it", () => {
    expect(match("person", people, ["First Name", "SURNAME", "E-mail Address", "Mobile", "Company Name", "Title", "Notes", "Person Linkedin Url", "Website"], [])).toEqual(["firstName", "lastName", "emails", "phones", "company", "jobTitle", null, "linkedin", "companyWebsite"]);
    expect(match("person", people, ["Vorname", "Nachname", "Prénom"], [])).toEqual(["firstName", "lastName", null]);
    expect(match("person", people, ["Column 1", "Column 2", "Column 3", "Email opt in", "Email"], [["Ann Lee", "ann@a.test", "+880 1711 000000", "yes", "no"], ["Bob", "bob@a.test", "", "no", "yes"]])).toEqual([null, "emails", "phones", null, null]);
    expect(match("company", companies, ["Company", "URL", "Country", "Annual revenue"], [])).toEqual(["name", "website", "address.country", "revenue"]);
    const own = [...people, { id: "x", key: "roleField", label: "Role", type: "text" as const, custom: true }];
    expect(match("person", own, ["Role", "Title"], [])).toEqual(["roleField", "jobTitle"]);
  });
  test("a row becomes a record and its company", () => {
    const r = rowOf("person", people, ["name", "emails", "emails", "company", "companyWebsite"], ["Name", "Email", "Email 2", "Company", "Site"], ["Lee, Ann", "Ann@A.test", "b@a.test", "Acme", "www.acme.test"]);
    expect(r).toEqual({ values: { firstName: "Ann", lastName: "Lee", emails: ["ann@a.test", "b@a.test"] }, company: { name: "Acme", website: "https://acme.test" }, problem: null, key: "ann@a.test" });
    expect(rowOf("person", people, ["name", "emails"], ["Name", "Email"], ["Ann", "nope"]).problem).toBe("Email: “nope” isn’t an email address.");
    expect(rowOf("person", people, ["name", "emails"], ["Name", "Email"], ["", ""]).problem).toMatch(/no name/);
    expect(rowOf("company", companies, ["website", "address.city", "address.country"], ["Site", "City", "Country"], ["acme.test", "Dhaka", "Bangladesh"])).toMatchObject({ values: { name: "acme.test", website: "https://acme.test", address: { city: "Dhaka", country: "Bangladesh", street: "" } }, problem: null, key: "site acme.test" });
  });
});
