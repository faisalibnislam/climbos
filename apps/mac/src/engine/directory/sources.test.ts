import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Duck } from "./duck";
import { dirHostBinary } from "./host";
import { openSource, previewSource, SourceError, type Chunk, type SourceCursor, type SourcePayload } from "./sources";

// The engine's side of the file readers (which run in Rust, src-tauri/directory/src/sources: their own tests cover
// each format in detail): previews and chunks through dir.source.*, resuming, and errors the import doesn't retry.

const dir = () => mkdtempSync(join(tmpdir(), "src-"));

// Builds climbos-dirhost first when the Rust sources are newer (a minute or two), outside any one test's time.
beforeAll(() => void dirHostBinary(), 600_000);

async function chunksOf(file: string, payload: SourcePayload, opts: { cursor?: SourceCursor; chunkBytes: number; firstIndex?: number; width?: number }) {
  const work = dir();
  const o = await openSource(file, payload, { duck: undefined as unknown as Duck }, { work, cursor: opts.cursor ?? {}, width: opts.width ?? 1, chunkBytes: opts.chunkBytes, firstIndex: opts.firstIndex ?? 0 });
  const out: (Chunk & { columns?: string[] })[] = [];
  for await (const c of o.chunks) out.push(c);
  return { chunks: out, total: o.total, unit: o.unit };
}

const PG = `--
-- PostgreSQL database dump
--
SET standard_conforming_strings = on;
CREATE TABLE public.people (
    id integer NOT NULL,
    "Email" text,
    name character varying(200),
    note text,
    CONSTRAINT people_pkey PRIMARY KEY (id)
);
CREATE FUNCTION public.f() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
INSERT INTO public.people VALUES (99, 'nope@x.com', 'Not data', null);
$$;
COPY public.people (id, "Email", name, note) FROM stdin;
1\tjane@acme.com\tJane Doe\tline1\\nline2
2\t\\N\tBob\ttab\\there
\\.
INSERT INTO public.people (id, name, "Email", note) VALUES (3, 'O''Neill, Sarah', 'sarah@x.ie', E'back\\\\slash'), (4, 'Ann (x)', 'ann@y.com', NULL);
`;

const MY = `-- MySQL dump 10.13  Distrib 8.0.36
/*!40101 SET NAMES utf8mb4 */;
CREATE TABLE \`contacts\` (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`email\` varchar(255) DEFAULT NULL,
  \`full_name\` varchar(255) DEFAULT NULL,
  PRIMARY KEY (\`id\`)
) ENGINE=InnoDB;
INSERT INTO \`contacts\` VALUES (1,'a@b.com','It\\'s me'),(2,'c@d.com','Semi; colon, (paren)'),(3,NULL,'x\\\\y');
`;

describe("SQL dumps", () => {
  it("previews a pg_dump and writes a table's rows as CSV chunks, in the table's column order, skipping rows already taken", async () => {
    const d = dir();
    const f = join(d, "dump.sql");
    writeFileSync(f, PG);
    const pv = await previewSource(f);
    expect(pv).toMatchObject({ kind: "sql", table: "public.people", headers: ["id", "Email", "name", "note"] });
    expect(pv.sample).toEqual([
      ["1", "jane@acme.com", "Jane Doe", "line1\nline2"],
      ["2", "", "Bob", "tab\there"],
      ["3", "sarah@x.ie", "O'Neill, Sarah", "back\\slash"],
      ["4", "ann@y.com", "Ann (x)", ""],
    ]);
    const { chunks, total, unit } = await chunksOf(f, { format: "sql", table: "public.people" }, { cursor: { rows: 1 }, chunkBytes: 1 });
    expect({ total, unit }).toEqual({ total: PG.length, unit: "bytes" });
    expect(chunks.map((c) => readFileSync(c.file, "utf8")).join("")).toBe('2,,Bob,tab\there\n3,sarah@x.ie,"O\'Neill, Sarah",back\\slash\n4,ann@y.com,Ann (x),\n');
    expect(chunks.at(-1)).toMatchObject({ format: "csv", header: false, next: { rows: 4 }, columns: ["id", "Email", "name", "note"] });
  });

  it("reads mysqldump extended INSERTs with backslash escapes", async () => {
    const f = join(dir(), "my.sql");
    writeFileSync(f, MY);
    const pv = await previewSource(f);
    expect(pv).toMatchObject({ kind: "sql", table: "contacts", headers: ["id", "email", "full_name"] });
    expect(pv.sample).toEqual([
      ["1", "a@b.com", "It's me"],
      ["2", "c@d.com", "Semi; colon, (paren)"],
      ["3", "", "x\\y"],
    ]);
  });

  it("a table that isn't in the file fails for good", async () => {
    const f = join(dir(), "dump.sql");
    writeFileSync(f, PG);
    await expect(chunksOf(f, { format: "sql", table: "public.gone" }, { chunkBytes: 1e6 })).rejects.toThrow(SourceError);
  });
});

describe("CSV", () => {
  it("chunks cut only between rows, never inside a quoted field, and resume from a saved offset", async () => {
    const d = dir();
    const f = join(d, "people.csv");
    const lines = ["name,email,note"];
    for (let i = 0; i < 200; i++) lines.push(i % 7 === 0 ? `"Person ${i}",p${i}@x.com,"multi\nline ""quoted"", note"` : `Person ${i},p${i}@x.com,plain`);
    const text = `${lines.join("\n")}\n`;
    writeFileSync(f, text);
    const { chunks } = await chunksOf(f, { format: "csv" }, { chunkBytes: 300 });
    const parts = chunks.map((c) => ({ text: readFileSync(c.file, "utf8"), header: c.header, parallel: c.parallel, next: c.next.offset! }));
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.map((p) => p.text).join("")).toBe(text);
    for (const p of parts) expect((p.text.match(/"/g) ?? []).length % 2).toBe(0);
    expect(parts[0]!.header).toBe(true);
    expect(parts.slice(1).every((p) => !p.header)).toBe(true);
    expect(parts.some((p) => !p.parallel)).toBe(true);
    // Resume after the third chunk: the rest is the same.
    const rest = await chunksOf(f, { format: "csv" }, { cursor: { offset: parts[2]!.next }, chunkBytes: 300, firstIndex: 3 });
    expect(rest.chunks[0]!.file).toMatch(/src-000003\.csv$/);
    expect(rest.chunks.map((c) => readFileSync(c.file, "utf8")).join("")).toBe(parts.slice(3).map((p) => p.text).join(""));
  });

  it("previews a CSV: separator, header, sample, encoding", async () => {
    const d = dir();
    const f = join(d, "semi.csv");
    writeFileSync(f, Buffer.concat([Buffer.from("﻿Name;Email\n"), Buffer.from([0x4a, 0xf6, 0x72, 0x67]), Buffer.from(";j@x.se\n")]));
    const pv = await previewSource(f);
    expect(pv).toMatchObject({ kind: "csv", delimiter: ";", encoding: "latin-1", headers: ["Name", "Email"], sample: [["Jörg", "j@x.se"]], filename: "semi.csv" });
  });

  it("says plainly what it can't read, as errors the import doesn't retry", async () => {
    const d = dir();
    const xls = join(d, "old.xls");
    writeFileSync(xls, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]));
    await expect(previewSource(xls)).rejects.toThrow(/old Excel file/);
    await expect(previewSource(xls)).rejects.toBeInstanceOf(SourceError);
    await expect(previewSource(d)).rejects.toThrow(/folder/);
  });
});
