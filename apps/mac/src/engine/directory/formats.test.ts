import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Duck } from "./duck";
import { dirHost, dirHostBinary } from "./host";
import { openSource, previewSource, type Chunk, type Field, type SourceCursor, type SourcePayload } from "./sources";
import { writeXlsx } from "./xlsx-write";

// File formats read without loading them whole, by the Directory's Rust module (src-tauri/directory/src/sources,
// whose own tests go into each format's details): Excel (calamine's streaming reader), JSON and NDJSON, and Parquet
// (DuckDB, built in). These check the engine's side: previews and chunks through dir.source.*.

const dir = () => mkdtempSync(join(tmpdir(), "fmt-"));

// A DuckDB of the tests' own in the Rust host (JSON and Parquet chunks are written there).
const DB = `fmt-${process.pid}`;
const duck = { id: DB } as unknown as Duck;
const host = () => dirHost();

beforeAll(async () => {
  dirHostBinary();
  await host().request("duck.open", { db: DB, config: { threads: "2", memory_limit: "1GB", temp_directory: dir() } });
  await host().request("duck.connect", { db: DB, conn: `${DB}:t` });
}, 600_000);

async function sql<T = Record<string, unknown>>(q: string): Promise<T[]> {
  const r = await host().request<{ names: string[]; rows: unknown[][] }>("duck.read", { conn: `${DB}:t`, sql: q });
  return r.rows.map((row) => Object.fromEntries(r.names.map((n, i) => [n, row[i]]))) as T[];
}

async function chunksOf(file: string, payload: SourcePayload, opts: { cursor?: SourceCursor; chunkBytes: number; width: number; firstIndex?: number }) {
  const o = await openSource(file, payload, { duck }, { work: dir(), cursor: opts.cursor ?? {}, width: opts.width, chunkBytes: opts.chunkBytes, firstIndex: opts.firstIndex ?? 0 });
  const out: (Chunk & { columns?: string[] })[] = [];
  for await (const c of o.chunks) out.push(c);
  return out;
}

const readParquet = (files: string[]) =>
  sql<Record<string, string | boolean | null>>(`select * exclude (filename, file_row_number) from read_parquet([${files.map((f) => `'${f}'`).join(", ")}], filename = true, file_row_number = true) order by filename, file_row_number`);

function workbookFixture(path: string) {
  writeXlsx(path, [
    { name: "Notes", rows: [["Just a note"], null, ["nothing to import"]] },
    {
      name: "People & Co",
      rows: [
        null,
        ["Name", "Email", "Joined", "Last seen", "Score", "Active", "Phone", null, "Note"],
        ["Jane Doe", "jane@acme.com", new Date(Date.UTC(2024, 2, 1)), new Date(Date.UTC(2024, 2, 1, 14, 30)), 12.5, true, 4155550100, null, { inline: "inline <b>&amp;</b>" }],
        ["Bob", "bob@shop.co.uk", null, null, null, false, 1.2e10, null, { formula: "A3&\"!\"", cached: "Bob!" }],
        [],
        [null, "empty@cells.io"],
      ],
    },
  ]);
}

describe("Excel", () => {
  it("lists sheets with their columns, sample rows and size", async () => {
    const f = join(dir(), "book.xlsx");
    workbookFixture(f);
    const pv = await previewSource(f, "People & Co");
    expect(pv.kind).toBe("xlsx");
    expect(pv.tables!.map((t) => t.name)).toEqual(["Notes", "People & Co"]);
    const people = pv.tables![1]!;
    expect(people.columns).toEqual(["Name", "Email", "Joined", "Last seen", "Score", "Active", "Phone", "", "Note"]);
    expect(people.sample[0]).toEqual(["Jane Doe", "jane@acme.com", "2024-03-01", "2024-03-01 14:30:00", "12.5", "TRUE", "4155550100", null, "inline <b>&amp;</b>"]);
    expect(people.sample[1]).toEqual(["Bob", "bob@shop.co.uk", null, null, null, "FALSE", "12000000000", null, "Bob!"]);
    expect(people.sample[2]).toEqual([null, "empty@cells.io", null, null, null, null, null, null, null]);
    expect(people.rows).toBe(5);
    expect(pv).toMatchObject({ table: "People & Co", headers: people.columns, rows: 5 });
  });

  it("streams rows as CSV chunks, skipping rows already taken", async () => {
    const f = join(dir(), "book.xlsx");
    workbookFixture(f);
    const all = await chunksOf(f, { format: "xlsx", table: "People & Co" }, { chunkBytes: 1e6, width: 9 });
    const text = all.map((c) => readFileSync(c.file, "utf8")).join("");
    expect(text.trim().split("\n")).toHaveLength(3);
    expect(text.split("\n")[1]).toBe("Bob,bob@shop.co.uk,,,,FALSE,12000000000,,Bob!");
    const rest = await chunksOf(f, { format: "xlsx", table: "People & Co" }, { cursor: { rows: 2 }, chunkBytes: 1e6, width: 9 });
    expect(rest.map((c) => readFileSync(c.file, "utf8")).join("")).toBe(",empty@cells.io,,,,,,,\n");
    expect(rest[0]!.next).toEqual({ rows: 3 });
  });
});

const NDJSON = [
  '{"email":"a@x.com","name":{"first":"Ann","last":"Lee"},"tags":["vip","new"],"age":31,"ok":true}',
  "",
  '{"email":"b@x.com","name":{"first":"Bo"},"company":{"name":"Acme","address":{"city":"Austin","geo":{"lat":1,"deep":{"x":1}}}}}',
  "not json at all",
  '{"email":"c@x.com","name":null,"note":"line\\nbreak \\"quoted\\""}\r',
  '{"email":"d@x.com"}',
].join("\n");

const JSON_ARRAY = `﻿[
  {"email": "a@x.com", "name": {"first": "Ann"}, "tags": ["x", "y]"]},
  {"email": "b@x.com", "note": "comma, and } brace"},
  {"email": "c@x.com",
   "name": {"first": "Cy"}}
]
`;

describe("JSON", () => {
  it("previews NDJSON: nested objects become dotted columns, arrays stay as JSON", async () => {
    const f = join(dir(), "people.ndjson");
    writeFileSync(f, NDJSON);
    const p = await previewSource(f, null, { duck });
    expect(p.kind).toBe("json");
    expect(p.headers).toEqual(["email", "name.first", "name.last", "tags", "age", "ok", "company.name", "company.address.city", "company.address.geo.lat", "company.address.geo.deep", "note"]);
    expect(p.sample[0]).toEqual(["a@x.com", "Ann", "Lee", `["vip","new"]`, "31", "true", "", "", "", "", ""]);
    expect(p.sample[1]![7]).toBe("Austin");
    expect(p.sample[1]!.slice(8, 10)).toEqual(["1", `{"x":1}`]);
    expect(p.fields![1]).toEqual({ path: ["name", "first"] });
  });

  it("writes Parquet chunks with the mapped columns, keeps unreadable lines as rejects, and resumes from a record boundary", async () => {
    const f = join(dir(), "people.ndjson");
    writeFileSync(f, NDJSON);
    const p = await previewSource(f, null, { duck });
    const fields = p.fields as Field[];
    const chunks = await chunksOf(f, { format: "json", fields }, { chunkBytes: 60, width: fields.length });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.format === "parquet" && c.parallel)).toBe(true);
    expect(chunks.at(-1)!.bytesDone).toBe(Buffer.byteLength(NDJSON));
    const all = await readParquet(chunks.map((c) => c.file));
    expect(all.map((r) => r.c0)).toEqual(["a@x.com", "b@x.com", null, "c@x.com", "d@x.com"]);
    expect(all[2]).toMatchObject({ ok: false, line: "not json at all" });
    expect(all[1]).toMatchObject({ c1: "Bo", c7: "Austin", c3: null });
    expect(all[3]).toMatchObject({ c1: null, c10: 'line\nbreak "quoted"' });
    const work = chunks[0]!.file.replace(/\/[^/]+$/, "");
    expect(readdirSync(work).filter((x) => x.endsWith(".ndjson"))).toEqual([]);
    // From the first chunk's boundary: the rest only.
    const rest = await chunksOf(f, { format: "json", fields }, { cursor: chunks[0]!.next, chunkBytes: 1e6, width: fields.length, firstIndex: 5 });
    const after = await readParquet(rest.map((c) => c.file));
    expect(after.map((r) => r.c0)).toEqual(all.slice(all.length - after.length).map((r) => r.c0));
    expect(after.length).toBeLessThan(all.length);
  });

  it("reads a JSON array file the same way, resuming mid-array", async () => {
    const f = join(dir(), "people.json");
    writeFileSync(f, JSON_ARRAY);
    const p = await previewSource(f, null, { duck });
    expect(p.headers).toEqual(["email", "name.first", "tags", "note"]);
    const chunks = await chunksOf(f, { format: "json", fields: p.fields }, { chunkBytes: 40, width: 4 });
    const all = await readParquet(chunks.map((c) => c.file));
    expect(all.map((r) => [r.c0, r.c1, r.c2, r.c3])).toEqual([
      ["a@x.com", "Ann", '["x","y]"]', null],
      ["b@x.com", null, null, "comma, and } brace"],
      ["c@x.com", "Cy", null, null],
    ]);
    expect(chunks.length).toBe(3);
    const rest = await chunksOf(f, { format: "json", fields: p.fields }, { cursor: chunks[0]!.next, chunkBytes: 1e6, width: 4 });
    expect((await readParquet(rest.map((c) => c.file))).map((r) => r.c0)).toEqual(["b@x.com", "c@x.com"]);
  });
});

describe("Parquet", () => {
  it("flattens structs, keeps lists as JSON, and reads chunks by row number", async () => {
    const f = join(dir(), "people.parquet");
    await sql(
      `copy (select 'p' || i || '@x.com' as email, {'first': 'F' || i, 'geo': {'city': 'C' || i}} as name, [i, i + 1] as nums,
         date '2024-01-01' + i::int as joined, i * 1.5 as score, 'blob'::blob as raw from range(10) t(i)) to '${f}' (format parquet, row_group_size 3)`,
    );
    const p = await previewSource(f, null, { duck });
    expect(p.kind).toBe("parquet");
    expect(p.headers).toEqual(["email", "name.first", "name.geo.city", "nums", "joined", "score"]);
    expect(p.rows).toBe(10);
    expect(p.sample[1]).toEqual(["p1@x.com", "F1", "C1", "[1,2]", "2024-01-02", "1.5"]);
    const chunks = await chunksOf(f, { format: "parquet", fields: p.fields }, { chunkBytes: 200, width: 6 });
    expect(chunks.length).toBeGreaterThan(1);
    const all = await readParquet(chunks.map((ch) => ch.file));
    expect(all.map((r) => r.c0)).toEqual(Array.from({ length: 10 }, (_, i) => `p${i}@x.com`));
    const rest = await chunksOf(f, { format: "parquet", fields: p.fields }, { cursor: chunks[0]!.next, chunkBytes: 1e9, width: 6 });
    expect((await readParquet(rest.map((ch) => ch.file))).map((r) => r.c0)).toEqual(all.slice(chunks[0]!.next.rows!).map((r) => r.c0));
  });
});
