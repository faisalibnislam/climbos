import { beforeAll, describe, expect, it } from "vitest";
import { loadPlaces } from "../directory-fields";

beforeAll(() => loadPlaces());
import { applyToDirectory, toParams } from "./pages";
import { parseQuery } from "./parse";

// Time in role and distance read from plain language (owner, 2026-12-02).
const NOW = new Date("2026-12-01T12:00:00Z");
const read = (q: string, page: "find" | "people" | "signals" = "find", unit?: "km" | "mi") => parseQuery(q, { page, now: NOW, unit });
const chip = (q: string, field: string, page: "find" | "people" | "signals" = "find", unit?: "km" | "mi") => read(q, page, unit).chips.find((c) => c.field === field);

describe("Time in role chips", () => {
  it("reads 'CTOs who started this year' as a title and a start since 1 January", () => {
    const r = read("CTOs who started this year");
    expect(r.chips.find((c) => c.field === "title")?.values).toEqual(["CTO"]);
    expect(chip("CTOs who started this year", "time_in_role")).toMatchObject({ values: ["2026-01-01.."], labels: ["Started since 1 Jan 2026"] });
    expect(r.keywords).toBe("");
    expect(r.notes).toEqual([]);
  });
  it("reads 'new VPs of sales in the last 6 months' as VP, Sales and the last 6 months", () => {
    const r = read("new VPs of sales in the last 6 months");
    expect(r.chips.find((c) => c.field === "time_in_role")).toMatchObject({ values: ["6m"], labels: ["Last 6 months"] });
    expect(r.chips.some((c) => c.field === "seniority" && c.values.includes("vp")) || r.chips.some((c) => c.field === "title")).toBe(true);
    expect(r.chips.find((c) => c.field === "department")?.values).toEqual(["sales"]);
    expect(r.keywords).toBe("");
  });
  it("reads other ways of saying it", () => {
    expect(chip("new CFOs", "time_in_role")?.values).toEqual(["3m"]);
    expect(chip("marketing directors who joined last year", "time_in_role")?.values).toEqual(["2025-01-01..2025-12-31"]);
    expect(chip("engineers who started in 2024", "time_in_role")?.values).toEqual(["2024-01-01..2024-12-31"]);
    expect(chip("founders who started recently", "time_in_role")?.values).toEqual(["3m"]);
    expect(chip("CEOs in role for more than 5 years", "time_in_role")?.values).toEqual(["3y+"]);
    expect(chip("newly appointed CMOs in Texas", "time_in_role")?.values).toEqual(["3m"]);
  });
  it("leaves founding years, places and other pages alone", () => {
    expect(chip("companies founded in 2015", "time_in_role")).toBeUndefined();
    expect(chip("startups in New York", "time_in_role")).toBeUndefined();
    expect(read("new companies").chips.find((c) => c.field === "founded")).toBeTruthy();
    // Signals has no Time in role: "new CEO" is still a leadership signal there.
    expect(chip("new CEO appointments this week", "signal_kind", "signals")?.values).toEqual(["leadership"]);
  });
  it("becomes Find's filter and People's address", () => {
    const r = read("CTOs who started this year");
    expect(applyToDirectory({}, r).person?.timeInRole).toEqual({ from: "2026-01-01" });
    const p = read("CTOs who started this year", "people");
    expect(toParams("people", p.text, p.chips, p.keywords)).toMatchObject({ tir: "2026-01-01.." });
  });
});

describe("Distance chips", () => {
  it("reads 'near Chicago' and 'within 50 miles of Austin'", () => {
    expect(chip("sales managers near Chicago", "near")).toMatchObject({ labels: ["Within 50 km of Chicago, Illinois"] });
    expect(chip("near Chicago", "near", "find", "mi")).toMatchObject({ labels: ["Within 30 mi of Chicago, Illinois"] });
    const a = chip("CTOs within 50 miles of Austin", "near")!;
    expect(a.labels).toEqual(["Within 50 mi of Austin, Texas"]);
    const f = applyToDirectory({}, read("CTOs within 50 miles of Austin"));
    expect(f.person?.near).toMatchObject({ lat: 30.27, lng: -97.74, km: 80.5, unit: "mi" });
    expect(chip("founders within 25 km of Toronto with verified emails", "near")?.labels).toEqual(["Within 25 km of Toronto, Ontario"]);
    expect(chip("engineers near New York", "near")?.labels).toEqual(["Within 50 km of New York City, New York"]);
  });
  it("needs a known place", () => {
    expect(chip("near Xyzzyville", "near")).toBeUndefined();
    expect(chip("around 50 employees", "near")).toBeUndefined();
  });
  it("goes into People's address", () => {
    const p = read("VPs near Boston", "people");
    expect(toParams("people", p.text, p.chips, p.keywords).near).toMatch(/^42\.36,-71\.06,50\|km,Boston, Massachusetts$/);
  });
});
