import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { MemfsFrontendFS } from "@electric-sql/pglite/memfs-frontend";
import { describe, expect, it } from "vitest";
import { packChanges, ShellFilesBackend, unpackEntries } from "./pg-files";
import { nodeFileIo } from "./pg-files-node";

// The background window keeps PGlite's files in the data folder through the
// shell. These tests run the same backend in Node (nodeFileIo mirrors the
// shell's Rust commands) and check that the files are the Node engine's own
// layout: a database made by one opens in the other, which is what lets
// existing Macs move their `<data>/pg` to the window without converting it.

const open = (base: string, dir: string) => PGlite.create({ fs: new MemfsFrontendFS(new ShellFilesBackend(nodeFileIo(base), dir)) });

describe("PGlite's files through the shell", () => {
  it("packs and unpacks the shell's formats", () => {
    const body = packChanges(
      {
        ops: [{ op: "mkdir", path: "/base/1" }],
        files: { wal: [{ path: "/pg_wal/1", size: 3, full: true, truncate: false, chunks: [{ at: 0, data: Uint8Array.of(1, 2, 3) }] }], data: [], control: [] },
      },
      true,
    );
    expect(body[0]).toBe(1);
    expect(body.length).toBe(1 + 4 + 1 + 4 + 7 + 4 + (4 + 9 + 8 + 1 + 1 + 4 + 8 + 4 + 3) + 4 + 4);
    expect([...unpackEntries(new Uint8Array())]).toEqual([]);
  });

  it("keeps data across reopening, and the files open with the Node engine's PGlite and back", async () => {
    const base = mkdtempSync(join(tmpdir(), "pg-files-"));
    const a = await open(base, "pg");
    await a.exec("create table notes (id int primary key, body text); insert into notes select g, 'note ' || g from generate_series(1, 2000) g");
    await a.query("update notes set body = 'changed' where id = 7");
    await a.close();

    const b = await open(base, "pg");
    expect((await b.query<{ n: number }>("select count(*)::int as n from notes")).rows[0]!.n).toBe(2000);
    expect((await b.query("select body from notes where id = 7")).rows).toEqual([{ body: "changed" }]);
    await b.close();

    // The Node engine (NodeFS) opens the window's files…
    const node = await PGlite.create(join(base, "pg"));
    expect((await node.query<{ n: number }>("select count(*)::int as n from notes")).rows[0]!.n).toBe(2000);
    await node.exec("insert into notes values (5000, 'from node')");
    await node.close();

    // …and the window opens the Node engine's.
    const c = await open(base, "pg");
    expect((await c.query("select body from notes where id = 5000")).rows).toEqual([{ body: "from node" }]);
    await c.close();
  }, 60_000);

  it("a transaction that fails leaves nothing behind after reopening", async () => {
    const base = mkdtempSync(join(tmpdir(), "pg-files-"));
    const a = await open(base, "pg");
    await a.exec("create table t (id int primary key)");
    await expect(a.transaction(async (tx) => {
      await tx.query("insert into t values (1)");
      await tx.query("insert into t values (1)");
    })).rejects.toThrow();
    await a.query("insert into t values (2)");
    await a.close();
    const b = await open(base, "pg");
    expect((await b.query("select id from t")).rows).toEqual([{ id: 2 }]);
    await b.close();
  }, 60_000);
});
