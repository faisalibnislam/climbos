// "From your traffic" on the People page: the file stays in the browser, typed numbers do the same job, and a group keeps percentages only.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { builtIn, groupLine, type Persona, type Shape } from "@climbos/engine";
import { fitsTraffic } from "@climbos/cloud/traffic";

const call = vi.hoisted(() => vi.fn(async (_fn: string, _args: Record<string, unknown>): Promise<unknown> => null));
vi.mock("@/lib/call", async (orig) => ({ ...(await orig<typeof import("@/lib/call")>()), call, refresh: () => {} }));
const { ComeBack, foundIn, GroupStep, NumbersStep, shapeNow, saveMatched, trafficFiles, typedNothing, writeLate, writeMatched, WrittenStep } = await import("./people-traffic");

const html = (node: React.ReactElement) => renderToStaticMarkup(node).replace(/&quot;/g, '"').replace(/&#x27;/g, "'");
const team = "t" as never, today = "2026-12-22", pool = builtIn[0]!.people;
const csv = (text: string, name = "traffic.csv") => new File([text], name, { type: "text/csv" });
const shape: Shape = { v: 1, countries: [["US", 0.5], ["BR", 0.12], ["FJ", 0.08], ["ZZ", 0.3]], devices: [0.4, 0.6, 0], returning: 0.6, at: today };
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
    const f = trafficFiles(() => {}), big = csv("Country,Users\nFrance,1"), read = vi.spyOn(big, "arrayBuffer");
    Object.defineProperty(big, "size", { value: 2 * 1024 * 1024 + 1 });
    await f.add([csv("Email,Country,Users\nann@x.test,France,1"), big]);
    expect(f.files().map((x) => x.error)).toEqual(["This file lists individual people. Export a summary by country or by device instead. Nothing was kept.", "This file is over 2 MB. Export a summary by country or by device instead."]);
    expect(read).not.toHaveBeenCalled();
    expect(f.tables()).toEqual([]);
    const ok = csv("Country,Users\nFrance,1");
    await f.add([ok, ok, ok, ok]);
    expect(f.files().filter((x) => x.done)).toHaveLength(3);
    expect(f.files().at(-1)!.error).toBe("Add at most 3 files.");
    const broken = csv("x"); vi.spyOn(broken, "arrayBuffer").mockRejectedValue(new Error("gone"));
    const g = trafficFiles(() => {}); await g.add([broken]);
    expect(g.files()[0]!.error).toBe("This file couldn’t be opened. Export it again.");
    expect(html(<NumbersStep files={f.files()} tables={[]} onAdd={() => {}} onRemove={() => {}} typed={typedNothing()} onType={() => {}} />)).toContain("This file lists individual people.");
  });
  test("a UTF-16 file and one with two tables are read too", async () => {
    const text = "Country\tUsers\nFrance\t5\n\nDevice\tUsers\nMobile\t2", wide = new Uint8Array(2 + text.length * 2); wide.set([255, 254]);
    [...text].forEach((c, i) => { wide[2 + i * 2] = c.charCodeAt(0); });
    const f = trafficFiles(() => {});
    await f.add([new File([wide], "a.csv")]);
    expect(f.files()[0]!.note).toBe("Countries: 1, from 5 users. Devices: 1, from 2 users");
    expect(f.tables().map((t) => t.kind)).toEqual(["country", "device"]);
  });
  test("a file mostly in names climbOS doesn't know gets a warning", () => {
    const show = (rows: [string, number][]) => html(<NumbersStep files={[]} tables={[{ kind: "country", rows, counted: "users" }]} onAdd={() => {}} onRemove={() => {}} typed={typedNothing()} onType={() => {}} />);
    expect(show([["Frankreich", 3], ["Spain", 1]])).toContain("75% of your countries file is in names climbOS doesn’t know. An export in English works best.");
    expect(show([["France", 30], ["Atlantis", 1]])).not.toContain("doesn’t know");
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
    for (const words of ["The file is read here in your browser and never uploaded. climbOS keeps percentages only.", "Export a table by country or by device from your analytics as CSV, in English.", "Google Analytics", "Germany", "Add a country", "Computer", "Phone", "Tablet", "Returning visitors"]) expect(out).toContain(words);
    expect(out).not.toMatch(/<select| title=|Mac app|gender|income|PostHog/i);
    const known = html(<NumbersStep files={[]} tables={[{ kind: "country", rows: [["France", 1]], counted: "users" }]} onAdd={() => {}} onRemove={() => {}} typed={typedNothing()} onType={() => {}} />);
    expect(known).toContain("From your file");
    expect(known).not.toContain("Add a country");
  });
});

describe("the group", () => {
  const props = { sets: [{ id: "a", name: "Everyday people", about: "", people: pool }], from: "a", onFrom: () => {}, shape, count: 10, onCount: () => {}, name: "Shoppers", onName: () => {}, about: "", onAbout: () => {}, cost: "Under $1", onWrite: () => {}, chat: null, picker: null, job: null, going: false, busy: null, error: null };
  test("puts the traffic beside the group, names who is missing and shows the estimate before anything is written", () => {
    const out = html(<GroupStep {...props} />);
    for (const words of ["Your traffic", "This group", "United States", "Other countries", "Nobody in this group lives in Fiji (8% of your traffic).", "Estimate for 10 people", "Write people to match", "Under $1"]) expect(out).toContain(words);
    expect(out).not.toContain("lives in Brazil");
    // Names stand on a line of their own, so none is cut off.
    expect(out).not.toContain("truncate\">United States");
    expect(out).not.toMatch(/<select| title=/);
    expect(call).not.toHaveBeenCalled();
  });
  test("every country with fewer people than its places is named", () => {
    const out = html(<GroupStep {...props} count={50} shape={{ ...shape, countries: [["US", 0.9], ["ZZ", 0.1]] }} />);
    expect(out).toContain("7 of 45 places for the United States could be filled from this group.");
    const us = pool.filter((p) => p.country === "United States");
    expect(html(<GroupStep {...props} sets={[{ ...props.sets[0]!, people: us }]} count={6} shape={{ ...shape, countries: [["US", 0.5], ["ZZ", 0.5]] }} />)).toContain("0 of 3 places for other countries could be filled from this group.");
  });
  test("with a chat app chosen, writing goes to it and no price is shown", () => {
    const out = html(<GroupStep {...props} chat="ChatGPT" picker={<i>picker</i>} />);
    for (const words of ["Hand to ChatGPT", "$0, on your ChatGPT plan", "picker"]) expect(out).toContain(words);
    expect(out).not.toMatch(/Under \$1|Write people to match/);
    expect(html(<GroupStep {...props} chat="ChatGPT" going job={<i>its progress</i>} />)).toContain("its progress");
  });
  test("what was written is shown against the traffic before the sheet closes", () => {
    const people = pool.filter((p) => p.country === "United States").slice(0, 5), out = html(<WrittenStep people={people} shape={shape} name="Shoppers" asked={5} />);
    for (const words of ["5 people are saved in “Shoppers”.", "Your traffic", "This group", "Nobody in this group lives in Fiji", "0 of 1 place for other countries was filled."]) expect(out).toContain(words);
    expect(html(<WrittenStep people={null} shape={shape} name="Shoppers" asked={5} />)).toContain('role="status"');
  });
  test("fewer people than asked for is said", () => {
    expect(html(<WrittenStep people={pool.slice(0, 18)} shape={shape} name="Shoppers" asked={20} />)).toContain("18 of the 20 people you asked for are saved in “Shoppers”.");
  });
  test("closing the sheet while Claude writes keeps the work, and the page is told how it ended", async () => {
    const told: unknown[] = [], shown: unknown[] = [], closed = { current: false };
    let come: (p: Persona[]) => void = () => {};
    const work = writeLate(new Promise<Persona[]>((r) => { come = r; }), "Shoppers", closed, (p) => shown.push(p), (n) => told.push(n));
    closed.current = true; come(pool.slice(0, 5)); await work;
    expect(shown).toEqual([]);
    expect(told).toEqual([{ tone: "sage", text: "5 people are saved in “Shoppers”." }]);
    await writeLate(Promise.reject(new Error("away")), "Shoppers", closed, () => {}, (n) => told.push(n)).catch(() => {});
    expect(told[1]).toEqual({ tone: "red", text: "The people for “Shoppers” couldn’t be written or saved." });
    closed.current = false;
    await writeLate(Promise.resolve(pool.slice(0, 5)), "Shoppers", closed, (p) => shown.push(p), (n) => told.push(n));
    expect([shown.length, told.length]).toEqual([1, 2]);
    await expect(writeLate(Promise.reject(new Error("away")), "Shoppers", closed, () => {}, (n) => told.push(n))).rejects.toThrow("away");
  });
  test("a small group says how many it gives; waiting shows a progress bar and an error its sentence", () => {
    expect(html(<GroupStep {...props} sets={[{ ...props.sets[0]!, people: pool.slice(0, 4) }]} />)).toContain("Everyday people has 4 people, so this group gets 4.");
    const out = html(<GroupStep {...props} busy="Claude is creating 10 people. This can take a minute." error="Out of credit." />);
    expect(out).toContain('role="status"');
    expect(out).toContain("Claude is creating 10 people.");
    expect(out).toContain("Out of credit.");
  });
  test("Save this group says what it is, without the description of the group it came from", async () => {
    const people = pool.slice(0, 5);
    await saveMatched(team, { id: "g1", name: " Shoppers ", about: "", people, shape });
    expect(call.mock.calls).toEqual([["people.save", { team, id: "g1", name: "Shoppers", about: "", people, basedOn: groupLine(people, shape), traffic: JSON.stringify(shape) }]]);
    expect(groupLine(people, shape)).toMatch(/^Picked for your traffic/);
    expect(fitsTraffic(JSON.stringify(shape))).toBe(true);
  });
  test("people are written for the traffic, put on its devices and saved; a failed save never pays twice", async () => {
    const back = pool.slice(0, 5).map((p): Persona => ({ ...p, device: "desktop" })), kept = { current: null }, group = { id: "g1", name: "Shoppers", about: "Café owners", shape, count: 5 };
    let fails = true;
    call.mockImplementation(async (fn) => { if (fn === "people.write") return { people: back }; if (fails) throw new Error("away"); return null; });
    await expect(writeMatched(team, group, kept)).rejects.toThrow("away");
    fails = false;
    const made = await writeMatched(team, group, kept);
    const written = call.mock.calls.filter(([fn]) => fn === "people.write"), saved = call.mock.calls.at(-1)![1] as { id: string; people: Persona[]; traffic: string; basedOn: string };
    expect(written).toHaveLength(1);
    expect(written[0]![1]).toEqual({ team, count: 5, audience: "Café owners\nWhere they live, 5 people in all: 3 in the United States, 1 in Brazil, 1 in other countries. Give only the name of the country.\nWhat they use: 2 a computer, 3 a phone" });
    expect(saved).toMatchObject({ id: "g1", traffic: JSON.stringify(shape), basedOn: groupLine(saved.people, shape) });
    expect(made).toEqual(saved.people);
    expect(saved.people.map((p) => p.id)).toEqual(back.map((p) => p.id));
    expect(saved.people.filter((p) => p.device === "phone")).toHaveLength(3);
    // Another audience is new work.
    await writeMatched(team, { ...group, about: "Bakers" }, kept);
    expect(call.mock.calls.filter(([fn]) => fn === "people.write")).toHaveLength(2);
  });
});

test("a group whose visitors mostly come back is told about the condition for it", () => {
  const said = (returning: number | null) => html(<ComeBack traffic={JSON.stringify({ ...shape, returning })} />);
  expect(said(0.6)).toContain("Most of your visitors have been before. Choose Coming back under Trial conditions when you test a website.");
  expect([said(0.3), said(null), html(<ComeBack />)]).toEqual(["", "", ""]);
});
