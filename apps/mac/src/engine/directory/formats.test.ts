import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDuck, rows, type Duck } from "./duck";
import { jsonChunks, jsonPreview, JsonSplitter, parquetChunks, parquetPreview } from "./duck-sources";
import { excelDate, formatKind, numberText, openWorkbook, readSharedStrings, sheetRows, workbookTables } from "./xlsx";
import { writeXlsx } from "./xlsx-write";

// File formats read without loading them whole: Excel (our own streaming
// .xlsx reader), JSON and NDJSON, and Parquet (DuckDB, built in).

const dir = () => mkdtempSync(join(tmpdir(), "fmt-"));

export function workbookFixture(path: string) {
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
    const { tables } = await workbookTables(f);
    expect(tables.map((t) => t.name)).toEqual(["Notes", "People & Co"]);
    const people = tables[1]!;
    expect(people.columns).toEqual(["Name", "Email", "Joined", "Last seen", "Score", "Active", "Phone", "", "Note"]);
    expect(people.sample[0]).toEqual(["Jane Doe", "jane@acme.com", "2024-03-01", "2024-03-01 14:30:00", "12.5", "TRUE", "4155550100", null, "inline <b>&amp;</b>"]);
    expect(people.sample[1]).toEqual(["Bob", "bob@shop.co.uk", null, null, null, "FALSE", "12000000000", null, "Bob!"]);
    expect(people.sample[2]).toEqual([null, "empty@cells.io", null, null, null, null, null, null, null]);
    expect(people.rows).toBe(5);
  });

  it("streams rows, skipping rows already taken", async () => {
    const f = join(dir(), "book.xlsx");
    workbookFixture(f);
    const wb = await openWorkbook(f);
    const sst = await readSharedStrings(wb);
    const all: (string | null)[][] = [];
    for await (const r of sheetRows(wb, wb.sheets[1]!, sst)) all.push(r);
    expect(all.length).toBe(4);
    const rest: (string | null)[][] = [];
    for await (const r of sheetRows(wb, wb.sheets[1]!, sst, { skip: 2 })) rest.push(r);
    expect(rest).toEqual(all.slice(2));
  });

  it("formats dates and numbers the way Excel shows them", () => {
    expect(formatKind("yyyy\\-mm\\-dd")).toBe("date");
    expect(formatKind('[$-409]d mmm yyyy;@')).toBe("date");
    expect(formatKind("hh:mm AM/PM")).toBe("datetime");
    expect(formatKind("0.00")).toBeNull();
    expect(formatKind("General")).toBeNull();
    expect(formatKind('"Day" 0')).toBeNull();
    expect(excelDate(45352, "date", false)).toBe("2024-03-01");
    expect(excelDate(0.5, "datetime", false)).toBe("12:00:00");
    expect(excelDate(1, "date", true)).toBe("1904-01-02");
    expect(excelDate(59, "date", false)).toBe("1900-02-28");
    expect(excelDate(61, "date", false)).toBe("1900-03-01");
    expect(numberText("4.1555501E+9")).toBe("4155550100");
    expect(numberText("12.5")).toBe("12.5");
  });
});

export const NDJSON = [
  '{"email":"a@x.com","name":{"first":"Ann","last":"Lee"},"tags":["vip","new"],"age":31,"ok":true}',
  "",
  '{"email":"b@x.com","name":{"first":"Bo"},"company":{"name":"Acme","address":{"city":"Austin","geo":{"lat":1,"deep":{"x":1}}}}}',
  "not json at all",
  '{"email":"c@x.com","name":null,"note":"line\\nbreak \\"quoted\\""}\r',
  '{"email":"d@x.com"}',
].join("\n");

export const JSON_ARRAY = `\ufeff[
  {"email": "a@x.com", "name": {"first": "Ann"}, "tags": ["x", "y]"]},
  {"email": "b@x.com", "note": "comma, and } brace"},
  {"email": "c@x.com",
   "name": {"first": "Cy"}}
]
`;

let duck: Duck;
beforeAll(async () => {
  duck = await openDuck({ tempDir: join(dir(), "tmp"), threads: 2, memoryLimit: "1GB", child: process.env.DUCK_CHILD === "1" });
});
afterAll(() => duck?.close());

async function readChunks(files: string[]) {
  const c = await duck.connect();
  try {
    return await rows<Record<string, string | boolean | null>>(c, `select * from read_parquet([${files.map((f) => `'${f}'`).join(", ")}]) order by filename, file_row_number`.replace("from read_parquet(", "from read_parquet(").replace(/read_parquet\((\[.*\])\)/, "read_parquet($1, filename = true, file_row_number = true)"));
  } finally {
    c.closeSync();
  }
}

describe("JSON", () => {
  it("previews NDJSON: nested objects become dotted columns, arrays stay as JSON", async () => {
    const f = join(dir(), "people.ndjson");
    writeFileSync(f, NDJSON);
    const p = await jsonPreview(f);
    expect(p.layout).toBe("lines");
    expect(p.headers).toEqual(["email", "name.first", "name.last", "tags", "age", "ok", "company.name", "company.address.city", "company.address.geo.lat", "company.address.geo.deep", "note"]);
    expect(p.sample[0]).toEqual(["a@x.com", "Ann", "Lee", `["vip","new"]`, "31", "true", null, null, null, null, null]);
    expect(p.sample[1]![7]).toBe("Austin");
    expect(p.sample[1]!.slice(8, 10)).toEqual(["1", `{"x":1}`]);
  });

  it("splits a pretty-printed array into records, in pieces of any size", () => {
    const text = Buffer.from(JSON_ARRAY, "utf8");
    for (const size of [1, 3, 7, text.length]) {
      const got: string[] = [];
      const s = new JsonSplitter("array", true);
      for (let i = 0; i < text.length; i += size) s.push(text.subarray(i, i + size), i, (r) => got.push(r.toString()));
      expect(got.map((g) => JSON.parse(g).email)).toEqual(["a@x.com", "b@x.com", "c@x.com"]);
      expect(got.every((g) => !g.includes("\n"))).toBe(true);
    }
  });

  it("writes Parquet chunks with the mapped columns, keeps unreadable lines as rejects, and resumes from a record boundary", async () => {
    const f = join(dir(), "people.ndjson");
    writeFileSync(f, NDJSON);
    const p = await jsonPreview(f);
    const out = dir();
    const chunks = [];
    for await (const ch of jsonChunks(f, out, { duck, fields: p.fields, width: p.fields.length, offset: 0, chunkBytes: 60, firstIndex: 0 })) chunks.push(ch);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.at(-1)!.bytesDone).toBe(Buffer.byteLength(NDJSON));
    const all = await readChunks(chunks.map((c) => c.file));
    expect(all.map((r) => r.c0)).toEqual(["a@x.com", "b@x.com", null, "c@x.com", "d@x.com"]);
    expect(all[2]).toMatchObject({ ok: false, line: "not json at all" });
    expect(all[1]).toMatchObject({ c1: "Bo", c7: "Austin", c3: null });
    expect(all[3]).toMatchObject({ c1: null, c10: 'line\nbreak "quoted"' });
    expect(readdirSync(out).filter((x) => x.endsWith(".ndjson"))).toEqual([]);
    // From the second chunk's boundary: the rest only.
    const rest = [];
    for await (const ch of jsonChunks(f, dir(), { duck, fields: p.fields, width: p.fields.length, offset: chunks[0]!.next.offset!, chunkBytes: 1e6, firstIndex: 5 })) rest.push(ch);
    const after = await readChunks(rest.map((c) => c.file));
    expect(after.map((r) => r.c0)).toEqual(all.slice(all.length - after.length).map((r) => r.c0));
    expect(after.length).toBeLessThan(all.length);
  });

  it("reads a JSON array file the same way, resuming mid-array", async () => {
    const f = join(dir(), "people.json");
    writeFileSync(f, JSON_ARRAY);
    const p = await jsonPreview(f);
    expect(p.layout).toBe("array");
    expect(p.headers).toEqual(["email", "name.first", "tags", "note"]);
    const chunks = [];
    for await (const ch of jsonChunks(f, dir(), { duck, fields: p.fields, width: 4, offset: 0, chunkBytes: 40, firstIndex: 0 })) chunks.push(ch);
    const all = await readChunks(chunks.map((c) => c.file));
    expect(all.map((r) => [r.c0, r.c1, r.c2, r.c3])).toEqual([
      ["a@x.com", "Ann", '["x","y]"]', null],
      ["b@x.com", null, null, "comma, and } brace"],
      ["c@x.com", "Cy", null, null],
    ]);
    const rest = [];
    for await (const ch of jsonChunks(f, dir(), { duck, fields: p.fields, width: 4, offset: chunks[0]!.next.offset!, chunkBytes: 1e6, firstIndex: 0 })) rest.push(ch);
    expect(chunks.length).toBe(3);
    expect((await readChunks(rest.map((c) => c.file))).map((r) => r.c0)).toEqual(["b@x.com", "c@x.com"]);
  });
});

describe("Parquet", () => {
  it("flattens structs, keeps lists as JSON, and reads chunks by row number", async () => {
    const f = join(dir(), "people.parquet");
    const c = await duck.connect();
    await c.run(
      `copy (select 'p' || i || '@x.com' as email, {'first': 'F' || i, 'geo': {'city': 'C' || i}} as name, [i, i + 1] as nums,
         date '2024-01-01' + i::int as joined, i * 1.5 as score, 'blob'::blob as raw from range(10) t(i)) to '${f}' (format parquet, row_group_size 3)`,
    );
    c.closeSync();
    const p = await parquetPreview(duck, f);
    expect(p.headers).toEqual(["email", "name.first", "name.geo.city", "nums", "joined", "score"]);
    expect(p.rows).toBe(10);
    expect(p.sample[1]).toEqual(["p1@x.com", "F1", "C1", "[1,2]", "2024-01-02", "1.5"]);
    const chunks = [];
    for await (const ch of parquetChunks(f, dir(), { duck, fields: p.fields, width: 6, rows: 0, chunkBytes: 200, firstIndex: 0 })) chunks.push(ch);
    expect(chunks.length).toBeGreaterThan(1);
    const all = await readChunks(chunks.map((ch) => ch.file));
    expect(all.map((r) => r.c0)).toEqual(Array.from({ length: 10 }, (_, i) => `p${i}@x.com`));
    const rest = [];
    for await (const ch of parquetChunks(f, dir(), { duck, fields: p.fields, width: 6, rows: chunks[0]!.next.rows!, chunkBytes: 1e9, firstIndex: 0 })) rest.push(ch);
    expect((await readChunks(rest.map((ch) => ch.file))).map((r) => r.c0)).toEqual(all.slice(chunks[0]!.next.rows!).map((r) => r.c0));
  });
});
