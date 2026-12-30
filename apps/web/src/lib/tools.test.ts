// Which tool of climbOS is on screen, and where a switch leads.
import { DESK } from "@climbos/engine/desk-parts";
import { beforeEach, describe, expect, test } from "vitest";
import { findTools, homeOf, opens, place, remember, TOOLS, toolAt, toolsOf } from "./tools";

const store = new Map<string, string>(), kept = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } as Storage;
beforeEach(() => store.clear());
describe("tools", () => {
  test("each has a place of its own, and no address belongs to two", () => {
    expect(TOOLS.map((t) => t.id)).toEqual(["visitors", "critics", "council", ...DESK.filter((d) => d.ready).map((d) => d.id)]);
    for (const t of TOOLS) { expect(toolAt(t.home)).toBe(t.id); for (const r of t.rows) expect(toolAt(r.href)).toBe(t.id); expect(toolAt(t.start.href)).toBe(t.id); }
  });
  test("old addresses are visitor tests, and shared ones belong to none", () => {
    for (const p of ["/app", "/app/tests/x?tab=findings", "/app/projects/shop.example", "/app/new", "/app/visitors", "/app/criticsx"]) expect([p, toolAt(p)]).toEqual([p, "visitors"]);
    for (const p of ["/app/critics", "/app/critics/new", "/app/critics/projects/a.b"]) expect(toolAt(p)).toBe("critics");
    for (const p of ["/app/settings/credits", "/app/search?q=x", "/app/admin", "/sign-in"]) expect([p, toolAt(p)]).toEqual([p, null]);
  });
  test("a team sees what is open to it, and visitor tests always", () => { expect(toolsOf([]).map((t) => t.id)).toEqual(["visitors"]); expect(toolsOf(["critics"]).map((t) => t.id)).toEqual(["visitors", "critics"]); expect(toolsOf(undefined).map((t) => t.id)).toEqual(["visitors"]); });
  test("switching leads to the page a tool was left on, for that team", () => {
    expect(opens("critics", "t1", kept)).toBe("/app/critics");
    remember("/app/critics/reviews/r1", "t1", kept); remember("/app/projects/a.b", "t1", kept); remember("/app/settings/account", "t1", kept);
    expect([opens("critics", "t1", kept), opens("visitors", "t1", kept), opens("critics", "t2", kept)]).toEqual(["/app/critics/reviews/r1", "/app/projects/a.b", "/app/critics"]);
  });
  test("a form isn't come back to, and a broken memory is no page", () => {
    remember("/app/critics/new?step=2", "t1", kept); expect(opens("critics", "t1", kept)).toBe("/app/critics");
    for (const bad of ["https://evil.example", "/app/tests/x", "{", "//evil.example"]) { store.set("climbos.tool.critics.t1", bad); expect(opens("critics", "t1", kept)).toBe("/app/critics"); }
  });
  test("a shared page keeps the tool that was used last", () => { remember("/app/critics", "t1", kept); expect(place("/app/settings/account", "t1", kept)).toBe("critics"); expect(place("/app", "t1", kept)).toBe("visitors"); expect(place("/app/settings/account", "t2", kept)).toBe("visitors"); });
  test("the search finds a tool by its name or by what it does", () => {
    const all = toolsOf(["critics"]); for (const q of ["critic", "MARKET", "specialist"]) expect(findTools(q, all).map((t) => t.id)).toEqual(["critics"]);
    expect(findTools("visitor", all).map((t) => t.id)).toEqual(["visitors"]); expect(findTools("c", all)).toEqual([]); expect(findTools("shop.example", all)).toEqual([]);
  });
  test("a desk tool is there once it is ready, and until then nobody is shown it, whatever the backend says", () => {
    for (const d of DESK) { expect(toolsOf(["critics", d.id]).some((t) => t.id === d.id)).toBe(d.ready); expect(toolAt(`${d.home}/new`)).toBe(d.ready ? d.id : "visitors"); }
    expect(toolAt("/app/search")).toBeNull();
  });
  test("the Design council is there only where its door is open, with its three places", () => {
    expect(toolsOf(["critics"]).some((t) => t.id === "council")).toBe(false); const it = toolsOf(["council"]).find((t) => t.id === "council")!; expect([it.name, it.start.title, ...it.rows.map((r) => r.title)]).toEqual(["Design council", "New review", "Home", "Reviews", "Council"]);
    for (const p of ["/app/council", "/app/council/new?step=2", "/app/council/reviews/c1"]) expect(toolAt(p)).toBe("council"); expect(findTools("designer", [it])).toEqual([it]);
  });
  test("each has its home", () => { expect(homeOf("critics")).toBe("/app/critics"); expect(homeOf("visitors")).toBe("/app"); });
});
