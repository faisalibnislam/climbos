import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { csvChunks, detectKind, dumpChunks, guessEncoding, previewSource } from "./sources";
import { copyValue, looksLikeDump, SqlDumpReader, tableName } from "./sql-dump";

const dir = () => mkdtempSync(join(tmpdir(), "src-"));

function readAll(text: string, pieceSize = text.length) {
  const out: { t: string; v: (string | null)[] }[] = [];
  const r = new SqlDumpReader({ onRow: (t, v) => out.push({ t, v }) });
  for (let i = 0; i < text.length; i += pieceSize) r.push(text.slice(i, i + pieceSize));
  r.end();
  return { rows: out, tables: r.tables };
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
DROP TABLE IF EXISTS \`contacts\`;
CREATE TABLE \`contacts\` (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`email\` varchar(255) DEFAULT NULL,
  \`full_name\` varchar(255) DEFAULT NULL,
  PRIMARY KEY (\`id\`),
  KEY \`email\` (\`email\`)
) ENGINE=InnoDB;
INSERT INTO \`contacts\` VALUES (1,'a@b.com','It\\'s me'),(2,'c@d.com','Semi; colon, (paren)'),(3,NULL,'x\\\\y');
`;

describe("SQL dumps", () => {
  it("reads pg_dump COPY blocks and INSERTs, never function bodies", () => {
    const { rows, tables } = readAll(PG);
    expect(tables.get("public.people")).toEqual(["id", "Email", "name", "note"]);
    expect(rows.map((r) => r.v)).toEqual([
      ["1", "jane@acme.com", "Jane Doe", "line1\nline2"],
      ["2", null, "Bob", "tab\there"],
      ["3", "O'Neill, Sarah", "sarah@x.ie", "back\\slash"],
      ["4", "Ann (x)", "ann@y.com", null],
    ]);
  });

  it("reads mysqldump extended INSERTs with backslash escapes, in pieces of any size", () => {
    for (const size of [1, 7, 64, MY.length]) {
      const { rows, tables } = readAll(MY, size);
      expect(tables.get("contacts")).toEqual(["id", "email", "full_name"]);
      expect(rows.map((r) => r.v)).toEqual([
        ["1", "a@b.com", "It's me"],
        ["2", "c@d.com", "Semi; colon, (paren)"],
        ["3", null, "x\\y"],
      ]);
    }
  });

  it("names, values and detection", () => {
    expect(tableName('"public"."People"')).toBe("public.People");
    expect(tableName("`db`.`t`")).toBe("db.t");
    expect(copyValue("a\\tb\\\\c\\101")).toBe("a\tb\\cA");
    expect(looksLikeDump(MY)).toBe("mysql");
    expect(looksLikeDump(PG)).toBe("pg");
    expect(looksLikeDump("name,email\n")).toBeNull();
  });

  it("writes a table's rows as CSV chunks, in the table's column order, skipping rows already taken", async () => {
    const d = dir();
    const f = join(d, "dump.sql");
    writeFileSync(f, PG);
    expect(await detectKind(f)).toBe("sql");
    const pv = await previewSource(f);
    expect(pv.table).toBe("public.people");
    expect(pv.headers).toEqual(["id", "Email", "name", "note"]);
    const got: string[] = [];
    for await (const c of dumpChunks(f, d, { table: "public.people", skipRows: 1, chunkBytes: 1, firstIndex: 0 })) got.push(readFileSync(c.file, "utf8"));
    expect(got.join("")).toBe('2,,Bob,tab\there\n3,sarah@x.ie,"O\'Neill, Sarah",back\\slash\n4,ann@y.com,Ann (x),\n');
  });
});

describe("CSV chunks", () => {
  it("cut only between rows, never inside a quoted field, and resume from a saved offset", async () => {
    const d = dir();
    const f = join(d, "people.csv");
    const lines = ["name,email,note"];
    for (let i = 0; i < 200; i++) lines.push(i % 7 === 0 ? `"Person ${i}",p${i}@x.com,"multi\nline ""quoted"", note"` : `Person ${i},p${i}@x.com,plain`);
    const text = `${lines.join("\n")}\n`;
    writeFileSync(f, text);
    const parts: { text: string; header: boolean; parallel: boolean; next: number }[] = [];
    for await (const c of csvChunks(f, d, { offset: 0, chunkBytes: 300, firstIndex: 0 })) parts.push({ text: readFileSync(c.file, "utf8"), header: c.header, parallel: c.parallel, next: c.next.offset! });
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.map((p) => p.text).join("")).toBe(text);
    for (const p of parts) expect((p.text.match(/"/g) ?? []).length % 2).toBe(0);
    expect(parts[0]!.header).toBe(true);
    expect(parts.slice(1).every((p) => !p.header)).toBe(true);
    expect(parts.some((p) => !p.parallel)).toBe(true);
    // Resume after the third chunk: the rest is the same.
    const rest: string[] = [];
    for await (const c of csvChunks(f, d, { offset: parts[2]!.next, chunkBytes: 300, firstIndex: 3 })) rest.push(readFileSync(c.file, "utf8"));
    expect(rest.join("")).toBe(parts.slice(3).map((p) => p.text).join(""));
  });

  it("previews a CSV: separator, header, sample, encoding", async () => {
    const d = dir();
    const f = join(d, "semi.csv");
    writeFileSync(f, Buffer.concat([Buffer.from("﻿Name;Email\n"), Buffer.from([0x4a, 0xf6, 0x72, 0x67]), Buffer.from(";j@x.se\n")]));
    const pv = await previewSource(f);
    expect(pv).toMatchObject({ kind: "csv", delimiter: ";", encoding: "latin-1", headers: ["Name", "Email"], sample: [["Jörg", "j@x.se"]] });
    expect(guessEncoding(Buffer.from("héllo"))).toBe("utf-8");
  });
});
