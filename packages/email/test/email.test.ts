import { expect, test } from "vitest";
import { csvField, csvHeader, csvRow, distance, explain, extract, fromCsv, hidesMailboxes, isDisposable, isFreeOfCharge, isRole, judge, likelyDomain, notAnAddress, parse, parseCsv, REASONS } from "../src/index";

test("addresses: what mail servers accept, and what they don't", () => {
  expect(parse(" <mailto:Ann.Lee+news@Example.COM> ")).toEqual({ email: "Ann.Lee+news@example.com", name: "Ann.Lee+news", domain: "example.com" });
  expect(parse("mailto:ann@example.com?subject=Hi")?.email).toBe("ann@example.com");
  expect(parse("o'brien@mail.example.co.uk.")?.domain).toBe("mail.example.co.uk");
  for (const bad of ["", "ann", "@example.com", "ann@", "ann@example", "a b@example.com", ".ann@example.com", "ann.@example.com", "a..b@example.com", "ann@-x.com", "ann@x-.com", "ann@ex_ample.com", "ann@1.2.3.4", "ann@example.c", "é@example.com", `${"a".repeat(65)}@example.com`, `ann@${"a".repeat(64)}.com`]) expect(parse(bad), bad).toBeNull();
});
test("pasted text: every address once, in order, broken ones included", () => {
  expect(extract('Ann <ann@example.com>, ANN@example.com; "bob@example.com"\n(mailto:cy@example.com)\tno-at bad@@x')).toEqual(["ann@example.com", "bob@example.com", "cy@example.com", "bad@@x"]);
});
test("typing mistakes", () => {
  for (const [typed, meant] of [["gmial.com", "gmail.com"], ["gmai.com", "gmail.com"], ["hotmial.com", "hotmail.com"], ["outlok.com", "outlook.com"], ["yaho.com", "yahoo.com"], ["gmail.con", "gmail.com"], ["acme-tools.con", "acme-tools.com"], ["acme.ogr", "acme.org"]]) expect(likelyDomain(typed!), typed).toBe(meant);
  for (const fine of ["gmail.com", "gmx.net", "acme.com", "mail.ru", "example.co"]) expect(likelyDomain(fine), fine).toBeNull();
  expect(distance("ab", "ba")).toBe(1);
  expect(distance("", "abc")).toBe(3);
});
test("lists of domains and names", () => {
  expect([isDisposable("mailinator.com"), isDisposable("x.mailinator.com"), isDisposable("notmailinator.com")]).toEqual([true, true, false]);
  expect([isRole("Info"), isRole("sales+eu"), isRole("ann")]).toEqual([true, true, false]);
  expect([hidesMailboxes("yahoo.com", []), hidesMailboxes("acme.com", ["mta5.am0.yahoodns.net."]), hidesMailboxes("acme.com", ["mx.notaol.com"])]).toEqual([true, true, false]);
});
test("verdicts: what the address gives away is added to what the server said", () => {
  const yes = { verdict: "deliverable" as const, reasons: ["mailbox_exists" as const], acceptsAll: false, mx: ["mx.x.com"] }, unsure = { ...yes, verdict: "unknown" as const, reasons: [] };
  expect(judge(parse("info@acme.com")!, yes)).toMatchObject({ verdict: "deliverable", reasons: ["mailbox_exists", "role_account"], role: true, free: false });
  expect(judge(parse("ann@mailinator.com")!, unsure)).toMatchObject({ verdict: "risky", reasons: ["disposable"], disposable: true });
  expect(judge(parse("ann@acme.com")!, unsure)).toMatchObject({ verdict: "unknown", reasons: ["unclear"] });
  expect(judge(parse("ann@gmial.com")!, unsure).suggestion).toBe("ann@gmail.com");
  expect([isFreeOfCharge(notAnAddress), isFreeOfCharge(unsure), isFreeOfCharge(yes)]).toEqual([true, true, false]);
  for (const r of REASONS) for (const s of Object.values(explain(r, "acme.com"))) expect(s.length, r).toBeGreaterThan(10);
});
test("CSV: quotes, separators, the right column, and no formulas on the way out", () => {
  expect(parseCsv('\uFEFFa,b\r\n"x ""y"", z","two\nlines"\r\n\r\n')).toEqual([["a", "b"], ['x "y", z', "two\nlines"]]);
  expect(fromCsv("Name;E-mail;Site\nAnn;ann@example.com;x@y\nBob;;z\nAnn again;ANN@example.com;")).toEqual(["ann@example.com"]);
  expect(fromCsv("who,contact\nAnn,ann@example.com\nBob,bob@example.com")).toEqual(["ann@example.com", "bob@example.com"]);
  expect(fromCsv("ann@example.com\nbob@example.com\n")).toEqual(["ann@example.com", "bob@example.com"]);
  expect(fromCsv("a,b\n1,2")).toEqual([]);
  expect([csvField("=1+1"), csvField('a"b'), csvField("plain")]).toEqual(["'=1+1", '"a""b"', "plain"]);
  const line = csvRow({ email: "=cmd@x.com", verdict: "risky", reasons: ["accepts_everything"], suggestion: null, at: 0, disposable: false, role: false, free: false, acceptsAll: true, mx: ["mx.x.com"] });
  expect(line.startsWith("'=cmd@x.com,risky,")).toBe(true);
  expect(parseCsv(csvHeader + line).map((r) => r.length)).toEqual([10, 10]);
});
