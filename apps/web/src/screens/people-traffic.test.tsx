// "From your traffic" on the People page: the file stays in the browser, typed numbers do the same job, and a group keeps percentages only.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { builtIn, type Persona, type Shape } from "@climbos/engine";
import { fitsTraffic } from "@climbos/cloud/traffic";

const call = vi.hoisted(() => vi.fn(async (_fn: string, _args: Record<string, unknown>): Promise<unknown> => null));
vi.mock("@/lib/call", async (orig) => ({ ...(await orig<typeof import("@/lib/call")>()), call, refresh: () => {} }));
const { ComeBack, foundIn, GroupStep, NumbersStep, shapeNow, saveMatched, trafficFiles, typedNothing, writeMatched } = await import("./people-traffic");

const html = (node: React.ReactElement) => renderToStaticMarkup(node).replace(/&quot;/g, '"').replace(/&#x27;/g, "'");
const team = "t" as never, today = "2026-12-22", pool = builtIn[0]!.people;
const csv = (text: string, name = "traffic.csv") => new File([text], name, { type: "text/csv" });
const shape: Shape = { v: 1, countries: [["US", 0.5], ["BR", 0.12], ["FJ", 0.08], ["ZZ", 0.3]], devices: [0.4, 0.6, 0], returning: 0.6, at: today };
const line = "Matched to your traffic on 22 Dec 2026: 60% phone; United States 50%, Brazil 12%, Fiji 8%";
beforeEach(() => { call.mockReset(); call.mockResolvedValue(null); });

describe("your numbers", () => {
  test("a dropped file is read here and nothing is sent", async () => {
    const f = trafficFiles(() => {});
    await f.add([csv("Country,Active users\nFrance,40210\nSpain,8000"), csv("Device category,Users\nmobile,3\ndesktop,1", "devices.csv")]);
    expect(f.files().map((x) => x.note)).toEqual(["Countries: 2, from 48,210 active users", "Devices: 2, from 4 users"]);
    expect(f.files().every((x) => x.done && !x.error)).toBe(true);
    expect(f.tables()).toHaveLength(2);
    expect(call).not.toHaveBeenCalled();
    f.remove(f.files()[0]!.key);
    expect(f.tables().map((t) => t.kind)).toEqual(["device"]);
  });
  test("what can't be used says why in a sentence, and is never read when it is too big or one too many", async () => {
    const f = trafficFiles(() => {}), big = csv("Country,Users\nFrance,1"), read = vi.spyOn(big, "text");
    Object.defineProperty(big, "size", { value: 2 * 1024 * 1024 + 1 });
    await f.add([csv("Email,Country,Users\nann@x.test,France,1"), big]);
    expect(f.files().map((x) => x.error)).toEqual(["This file lists individual people. Export a summary by country or by device instead. Nothing was kept.", "This file is over 2 MB. Export a summary by country or by device instead."]);
    expect(read).not.toHaveBeenCalled();
    expect(f.tables()).toEqual([]);
    const ok = csv("Country,Users\nFrance,1");
    await f.add([ok, ok, ok, ok]);
    expect(f.files().filter((x) => x.done)).toHaveLength(3);
    expect(f.files().at(-1)!.error).toBe("Add at most 3 files.");
    const broken = csv("x"); vi.spyOn(broken, "text").mockRejectedValue(new Error("gone"));
    const g = trafficFiles(() => {}); await g.add([broken]);
    expect(g.files()[0]!.error).toBe("This file couldn’t be opened. Export it again.");
    expect(html(<NumbersStep files={f.files()} tables={[]} onAdd={() => {}} onRemove={() => {}} typed={typedNothing()} onType={() => {}} />)).toContain("This file lists individual people.");
  });
  test("percentages and long files are described as what they are", () => {
    expect(foundIn({ kind: "country", rows: [["France", 60], ["Spain", 40]], counted: "" })).toBe("Countries: 2, as percentages");
    expect(foundIn({ kind: "returning", rows: [["new", 6], ["returning", 4]], counted: "users" })).toBe("New and returning visitors, from 10 users");
    expect(foundIn({ kind: "country", rows: [["France", 1], ["France", 1]], counted: "users", cut: true })).toBe("Countries: 1, from 2 users. Only the first 5,000 lines were read.");
  });
  test("files and typed numbers fill each other's gaps, and a file's own numbers win", () => {
    const country = { kind: "country" as const, rows: [["France", 3], ["Spain", 1]] as [string, number][], counted: "users" };
    const typed = { rows: [{ code: "DE", percent: "50" }], devices: ["40", "50", "10"] as [string, string, string], returning: "60" };
    expect(shapeNow([country], typed, today)).toEqual({ v: 1, countries: [["FR", 0.75], ["ES", 0.25]], devices: [0.4, 0.5, 0.1], returning: 0.6, at: today });
    expect(shapeNow([], typed, today)).toEqual({ v: 1, countries: [["DE", 1]], devices: [0.4, 0.5, 0.1], returning: 0.6, at: today });
    expect(shapeNow([], { ...typedNothing(), devices: ["", "62,5", "37.5"] }, today)).toMatchObject({ devices: [0, 0.625, 0.375], returning: null });
    expect(shapeNow([], typedNothing(), today)).toEqual({ error: "Add countries or devices." });
    expect(shapeNow([], { ...typedNothing(), returning: "60" }, today)).toEqual({ error: "Add countries or devices." });
    for (const bad of [{ ...typed, rows: [{ code: "DE", percent: "" }] }, { ...typed, devices: ["x", "", ""] as [string, string, string] }]) expect(shapeNow([], bad, today)).toEqual({ error: "The percentages must be above zero." });
    expect(shapeNow([country], { ...typed, returning: "140" }, today)).toEqual({ error: "The percentages must be above zero." });
  });
  test("the step says where the file goes and how to get one, with climbOS's own controls", () => {
    const out = html(<NumbersStep files={[]} tables={[]} onAdd={() => {}} onRemove={() => {}} typed={{ ...typedNothing(), rows: [{ code: "DE", percent: "40" }] }} onType={() => {}} />);
    for (const words of ["The file is read here in your browser and never uploaded. climbOS keeps percentages only.", "Export a table by country or by device from your analytics as CSV.", "Google Analytics", "PostHog", "Germany", "Add a country", "Computer", "Phone", "Tablet", "Returning visitors"]) expect(out).toContain(words);
    expect(out).not.toMatch(/<select| title=|Mac app|gender|income/i);
    const known = html(<NumbersStep files={[]} tables={[{ kind: "country", rows: [["France", 1]], counted: "users" }]} onAdd={() => {}} onRemove={() => {}} typed={typedNothing()} onType={() => {}} />);
    expect(known).toContain("From your file");
    expect(known).not.toContain("Add a country");
  });
});

describe("the group", () => {
  const props = { sets: [{ id: "a", name: "Everyday people", about: "", people: pool }], from: "a", onFrom: () => {}, shape, count: 10, onCount: () => {}, name: "Shoppers", onName: () => {}, about: "", onAbout: () => {}, cost: "Under $1", onWrite: () => {}, busy: null, error: null };
  test("puts the traffic beside the group, names who is missing and shows the estimate before anything is written", () => {
    const out = html(<GroupStep {...props} />);
    for (const words of ["Your traffic", "This group", "United States", "Other countries", "Nobody in this group lives in Fiji (8% of your traffic).", "Write people to match", "Under $1"]) expect(out).toContain(words);
    expect(out).not.toContain("lives in Brazil");
    expect(out).not.toMatch(/<select| title=/);
    expect(call).not.toHaveBeenCalled();
  });
  test("a small group says how many it gives; waiting shows a progress bar and an error its sentence", () => {
    expect(html(<GroupStep {...props} sets={[{ ...props.sets[0]!, people: pool.slice(0, 4) }]} />)).toContain("Everyday people has 4 people, so this group gets 4.");
    const out = html(<GroupStep {...props} busy="Claude is creating 10 people. This can take a minute." error="Out of credit." />);
    expect(out).toContain('role="status"');
    expect(out).toContain("Claude is creating 10 people.");
    expect(out).toContain("Out of credit.");
  });
  test("Save this group keeps the match and percentages the cloud takes", async () => {
    const people = pool.slice(0, 5);
    await saveMatched(team, { id: "g1", name: " Shoppers ", about: "Everyone", people, shape });
    expect(call.mock.calls).toEqual([["people.save", { team, id: "g1", name: "Shoppers", about: "Everyone", people, basedOn: line, traffic: JSON.stringify(shape) }]]);
    expect(fitsTraffic(JSON.stringify(shape))).toBe(true);
  });
  test("people are written for the traffic, put on its devices and saved; a failed save never pays twice", async () => {
    const back = pool.slice(0, 5).map((p): Persona => ({ ...p, device: "desktop" })), kept = { current: null }, group = { id: "g1", name: "Shoppers", about: "Café owners", shape, count: 5 }, signal = new AbortController().signal;
    let fails = true;
    call.mockImplementation(async (fn) => { if (fn === "people.write") return { people: back }; if (fails) throw new Error("away"); return null; });
    await expect(writeMatched(team, group, kept, signal)).rejects.toThrow("away");
    fails = false;
    await writeMatched(team, group, kept, signal);
    const written = call.mock.calls.filter(([fn]) => fn === "people.write"), saved = call.mock.calls.at(-1)![1] as { id: string; people: Persona[]; traffic: string; basedOn: string };
    expect(written).toHaveLength(1);
    expect(written[0]![1]).toEqual({ team, count: 5, audience: "Café owners\nWhere they live, by share: United States 50%, Brazil 12%, Fiji 8%, Other countries 30%\nDevices: 40% computer, 60% phone or tablet" });
    expect(saved).toMatchObject({ id: "g1", traffic: JSON.stringify(shape), basedOn: line });
    expect(saved.people.map((p) => p.id)).toEqual(back.map((p) => p.id));
    expect(saved.people.filter((p) => p.device === "phone")).toHaveLength(3);
    // Another audience is new work.
    await writeMatched(team, { ...group, about: "Bakers" }, kept, signal);
    expect(call.mock.calls.filter(([fn]) => fn === "people.write")).toHaveLength(2);
  });
});

test("a group whose visitors mostly come back is told about the condition for it", () => {
  const said = (returning: number | null) => html(<ComeBack traffic={JSON.stringify({ ...shape, returning })} />);
  expect(said(0.6)).toContain("Most of your visitors have been before. Choose Coming back under Trial conditions when you test a website.");
  expect([said(0.3), said(null), html(<ComeBack />)]).toEqual(["", "", ""]);
});
