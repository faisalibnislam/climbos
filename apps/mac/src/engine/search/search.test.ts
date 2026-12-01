import { describe, expect, it } from "vitest";
import { fromBase64 } from "@climbos/leads/topics";
import type { LocalPg } from "../local-supabase/pg";
import type { RpcCaller } from "../local-supabase/rest";
import type { ShellClient } from "../shell";
import { searchRpc } from "./rpc";
import { ValueIndexer, ValueVectors } from "./values";

// A shell with an in-memory value store and a fake e5 (one dimension per known word).
const WORDS = ["it", "head", "director", "information", "plumber", "leadership", "signal", "funding"];
function fakeEmbed(texts: string[]): number[][] {
  return texts.map((t) => {
    const v = new Array(384).fill(0);
    const words = t.replace(/^query: /, "").toLowerCase().split(/\W+/);
    WORDS.forEach((w, i) => {
      if (words.includes(w)) v[i] = 1;
    });
    if (words.includes("cio")) v[0] = v[3] = 1;
    const n = Math.hypot(...v) || 1;
    return v.map((x) => x / n);
  });
}
function fakeShell() {
  const stores = new Map<string, { values: string[]; vectors: Int8Array[] }>();
  const calls: string[] = [];
  const shell = {
    available: true,
    async request(command: string, params: Record<string, unknown>) {
      calls.push(command);
      if (command === "models.values_close") return { open: 0 };
      const s = stores.get(String(params.dir)) ?? { values: [], vectors: [] };
      stores.set(String(params.dir), s);
      if (command === "models.values_has") return { has: (params.values as string[]).map((v) => s.values.includes(v)) };
      if (command === "models.values_append") {
        const u8 = fromBase64(String(params.vectors));
        const bytes = new Int8Array(u8.buffer, u8.byteOffset, u8.byteLength);
        (params.values as string[]).forEach((v, i) => {
          if (s.values.includes(v)) return;
          s.values.push(v);
          s.vectors.push(bytes.slice(i * 384, (i + 1) * 384));
        });
        return { count: s.values.length };
      }
      if (command === "models.values_search") {
        const u8 = fromBase64(String(params.queries));
        const q = new Int8Array(u8.buffer, u8.byteOffset, u8.byteLength);
        const hits = s.vectors
          .map((v, i) => ({ value: s.values[i]!, score: v.reduce((a, x, j) => a + x * q[j]!, 0) / (127 * 127) }))
          .filter((h) => h.score >= Number(params.floor))
          .sort((a, b) => b.score - a.score)
          .slice(0, Number(params.k));
        return { hits: [hits] };
      }
      if (command === "models.values_stats") return { count: s.values.length, bytes: s.values.length * 384 };
      throw new Error(`unexpected ${command}`);
    },
    on: () => () => {},
    close() {},
  } as unknown as ShellClient;
  return { shell, stores, calls };
}

const WS = "11111111-1111-4111-8111-111111111111";
const caller = { role: "authenticated", claims: { sub: "u" } } as unknown as RpcCaller;
function fakePg(member = true): LocalPg {
  return {
    as: async (_role: string, _claims: unknown, fn: (tx: { query: (sql: string) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
      fn({
        query: async (sql: string) => {
          if (sql.includes("is_workspace_member")) return { rows: [{ ok: member }] };
          if (sql.includes("intent_topics")) return { rows: [{ id: "t1", name: "Payments" }] };
          return { rows: [] };
        },
      }),
  } as unknown as LocalPg;
}

describe("value vectors", () => {
  it("stores distinct values once and finds the nearest above the floor", async () => {
    const { shell } = fakeShell();
    const vv = new ValueVectors({ shell, dataDir: "/tmp/x", embed: async (t) => fakeEmbed(t) });
    expect(await vv.add("title", ["Head of IT", "IT Director", "Head of IT", " Plumber ", "CIO"])).toBe(4);
    expect(await vv.add("title", ["Head of IT"])).toBe(0);
    const [hits] = await vv.nearest("title", ["IT leadership"], { k: 10, floor: 0.4 });
    expect(hits!.map((h) => h.value)).toEqual(expect.arrayContaining(["Head of IT", "IT Director", "CIO"]));
    expect(hits!.map((h) => h.value)).not.toContain("Plumber");
    expect((await vv.stats("title")).count).toBe(4);
  });

  it("returns nothing without the model", async () => {
    const vv = new ValueVectors({ shell: fakeShell().shell, dataDir: "/tmp/x", embed: async () => null });
    expect(await vv.nearest("title", ["x"], { k: 5, floor: 0 })).toEqual([[]]);
    expect(await vv.add("title", ["a"])).toBe(0);
  });

  it("indexes in the background only when the models may run, and pages through the Directory's titles", async () => {
    const { shell, stores } = fakeShell();
    const vv = new ValueVectors({ shell, dataDir: "/d", embed: async (t) => fakeEmbed(t) });
    const pages: number[] = [];
    let may = false;
    const ix = new ValueIndexer(
      vv,
      {
        titles: async (after, limit) => {
          pages.push(after);
          return after === 0 ? { values: ["Head of Funding"], next: limit } : { values: ["Plumber"], next: null };
        },
        version: () => "v1",
        small: async () => ({ signal: ["Acme raised funding"] }),
      },
      { canRun: async () => may },
    );
    expect(await ix.pass()).toBe(false);
    expect(stores.size).toBe(0);
    may = true;
    expect(await ix.pass()).toBe(true);
    expect(pages).toEqual([0, 5000]);
    expect(stores.get("/d/search/values/title")!.values).toEqual(expect.arrayContaining(["Head of Funding", "Plumber"]));
    expect(stores.get("/d/search/values/signal")!.values).toEqual(["Acme raised funding"]);
    expect(stores.get("/d/search/values/industry")!.values.length).toBeGreaterThan(100);
    // Same Directory version: not read again.
    await ix.pass();
    expect(pages).toEqual([0, 5000]);
    ix.stop();
  });
});

describe("climbos_smart_parse", () => {
  it("checks membership, reads by rules and meaning, and caches", async () => {
    const vv = {
      nearest: async (kind: string) => [kind === "title" ? [{ value: "Head of IT", score: 0.93 }, { value: "IT Director", score: 0.92 }, { value: "CIO", score: 0.9 }] : []],
    } as unknown as ValueVectors;
    let generated = 0;
    const rpc = searchRpc({
      pg: fakePg(),
      values: vv,
      embed: async (t) => fakeEmbed(t),
      generate: async <T>() => {
        generated++;
        return { filters: [{ field: "signal_kind", value: "funding", words: "Finanzierungsrunden" }] } as T;
      },
    });
    const parse = rpc.get("climbos_smart_parse")!;
    const r = (await parse({ ws: WS, page: "find", q: "people who run IT in Austria" }, caller)) as { chips: { field: string; values: string[] }[]; timings: { rules: number } };
    expect(r.chips.find((c) => c.field === "title_like")!.values).toEqual(expect.arrayContaining(["Head of IT", "IT Director", "CIO"]));
    expect(r.chips.find((c) => c.field === "country")!.values).toEqual(["AT"]);
    expect(r.timings.rules).toBeLessThan(1_000);
    expect(await parse({ ws: WS, page: "find", q: "people who run IT in Austria" }, caller)).toBe(r);
    // Leftover words go to the model, which can only ask.
    const s = (await parse({ ws: WS, page: "signals", q: "payments Finanzierungsrunden" }, caller)) as { chips: { field: string; values: string[] }[]; ambiguities: { choices: { chips: { field: string }[] }[] }[]; by: string[] };
    expect(s.chips.find((c) => c.field === "topic")!.values).toEqual(["t1"]);
    expect(generated).toBe(1);
    expect(s.ambiguities.some((a) => a.choices[0]!.chips[0]?.field === "signal_kind")).toBe(true);
    expect(s.by).toContain("model");
    await expect(parse({ ws: WS, page: "nope", q: "x" }, caller)).rejects.toThrow(/Unknown page/);
    const outsider = searchRpc({ pg: fakePg(false), values: null, embed: null, generate: null }).get("climbos_smart_parse")!;
    await expect(outsider({ ws: WS, page: "find", q: "x" }, caller)).rejects.toThrow(/not found/);
  });

  it("answers without a model that is too slow", async () => {
    const rpc = searchRpc({ pg: fakePg(), values: null, embed: null, generate: () => new Promise(() => {}), modelMs: 20 });
    const t = Date.now();
    const r = (await rpc.get("climbos_smart_parse")!({ ws: WS, page: "find", q: "Einkaufsleiter" }, caller)) as { keywords: string; timings: { model: number } };
    expect(Date.now() - t).toBeLessThan(500);
    expect(r.keywords).toBe("Einkaufsleiter");
    expect(r.timings.model).toBeGreaterThanOrEqual(19);
  });
});

describe("climbos_smart_palette", () => {
  it("adds the Directory's people by name and pages by meaning", async () => {
    const rpc = searchRpc({
      pg: fakePg(),
      values: null,
      embed: async (t) => fakeEmbed(t),
      generate: null,
      directorySearch: async () => ({ people: [{ id: 7, full_name: "Ada Head", job_title: "Head of IT", company: { name: "Acme" } }] }),
    });
    const r = (await rpc.get("climbos_smart_palette")!({ ws: WS, q: "information director", pages: [{ id: "p1", label: "Information director page", kind: "page" }, { id: "p2", label: "Plumber", kind: "page" }] }, caller)) as { items: { kind: string; title: string; source: string }[] };
    expect(r.items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "directory", title: "Ada Head", source: "keyword" }), expect.objectContaining({ kind: "page", title: "Information director page", source: "meaning" })]));
    expect(r.items.some((i) => i.title === "Plumber")).toBe(false);
  });
});
