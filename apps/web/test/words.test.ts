import { describe, expect, it } from "vitest";
import { plusMonths, readDay, readTime } from "@/lib/dates";
import { bareLink, fromWords, safeLink, words } from "@/lib/values";

const now = "2026-12-20", day = (t: string, us = true) => readDay(t, now, us);
describe("days people type", () => {
  it("reads the usual ways", () => {
    expect([day("today"), day("Tomorrow"), day("+3d"), day("in 2 weeks"), day("3 days ago"), day("next month")]).toEqual(["2026-12-20", "2026-12-21", "2026-12-23", "2027-01-03", "2026-12-17", "2027-01-20"]);
    expect([day("20 Dec"), day("Dec 24, 2025"), day("2 jan"), day("1st Mar 27"), day("2026-02-28")]).toEqual(["2026-12-20", "2025-12-24", "2027-01-02", "2027-03-01", "2026-02-28"]);
    expect([day("fri"), day("next fri"), day("sunday"), day("last mon")]).toEqual(["2026-12-25", "2026-12-25", "2026-12-27", "2026-12-14"]);
  });
  it("puts the month where the reader’s region does", () => { expect([day("12/10"), day("12/10", false), day("25/12"), day("12/25/26")]).toEqual(["2026-12-10", "2026-10-12", "2026-12-25", "2026-12-25"]); });
  it("refuses days that don’t exist and words that aren’t days", () => { expect([day("31 feb"), day("13/13"), day("soon"), day("monk"), day("")]).toEqual([null, null, null, null, null]); });
  it("keeps the end of a short month", () => { expect(plusMonths("2026-01-31", 1)).toBe("2026-02-28"); });
  it("reads times", () => { expect(["9", "9:30", "2pm", "12am", "14.15", "25", "9:75"].map(readTime)).toEqual(["09:00", "09:30", "14:00", "00:00", "14:15", null, null]); });
});
describe("values from a spreadsheet", () => {
  const f = (type: string, choices?: { value: string; label: string; color: string }[]) => ({ type: type as never, choices });
  it("fits them to the column", () => {
    expect(fromWords(f("money"), "$1,250.50")).toEqual({ amount: 1250.5, currency: "USD" }); expect(fromWords(f("money"), "1.250,50 EUR")).toEqual({ amount: 1250.5, currency: "EUR" }); expect(fromWords(f("number"), "(40)")).toBe(-40);
    expect(fromWords(f("emails"), "Ann@Acme.test; b@acme.test")).toEqual(["ann@acme.test", "b@acme.test"]); expect(fromWords(f("choice", [{ value: "WON", label: "Won", color: "green" }]), "won")).toBe("WON"); expect(fromWords(f("yes"), "No")).toBe(false);
  });
  it("leaves alone what doesn’t fit", () => { for (const [t, x] of [["number", "lots"], ["emails", "not an address"], ["date", "soon"], ["choice", "Lost"], ["rating", "9"], ["record", "Acme"], ["link", "javascript:alert(1)"]]) expect(fromWords(f(t!), x!)).toBeUndefined(); });
  it("empties", () => { expect(fromWords(f("text"), "")).toBeNull(); expect(fromWords(f("phones"), "")).toEqual([]); });
});
it("never makes a link of anything but a web address", () => { expect([safeLink("acme.test"), safeLink("javascript:alert(1)"), safeLink("data:text/html,x"), safeLink("http://acme.test/a")]).toEqual(["https://acme.test/", null, null, "http://acme.test/a"]); expect(bareLink("https://www.linkedin.com/in/ann-lee/")).toBe("linkedin.com/in/ann-lee"); });
it("says values in words", () => { expect(words({ type: "choices", choices: [{ value: "A", label: "Alpha", color: "red" }] }, ["A", "B"])).toBe("Alpha, B"); expect(words({ type: "record" }, { kind: "company", id: "1", title: "Acme" })).toBe("Acme"); });
