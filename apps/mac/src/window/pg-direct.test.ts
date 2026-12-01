import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, describe, expect, it } from "vitest";
import { parseTree, ShellDirectFS, type Transport } from "./pg-direct";

// The shell's pgfs:// protocol (src-tauri/src/pgfs.rs), answered by Node's fs for the test, so PGlite runs on
// ShellDirectFS exactly as in the window.
function nodeTransport(root: string): Transport & { calls: Record<string, number> } {
  const calls: Record<string, number> = {};
  const at = (p: string | number) => join(root, String(p));
  const ok = (bytes: Uint8Array = new Uint8Array()) => ({ status: 200, bytes });
  const t = ((op, q, body) => {
    calls[op] = (calls[op] ?? 0) + 1;
    try {
      switch (op) {
        case "tree": {
          const lines: string[] = [];
          const walk = (d: string, rel: string) => {
            for (const name of readdirSync(d).sort()) {
              const s = statSync(join(d, name));
              lines.push(`${s.isDirectory() ? "d" : "f"} ${s.size} ${Math.round(s.mtimeMs)} ${rel}/${name}`);
              if (s.isDirectory()) walk(join(d, name), `${rel}/${name}`);
            }
          };
          walk(root, "");
          return ok(new TextEncoder().encode(lines.join("\n")));
        }
        case "read": {
          const fd = openSync(at(q.p!), "r");
          const buf = Buffer.alloc(Number(q.n));
          const n = readSync(fd, buf, 0, buf.length, Number(q.at));
          closeSync(fd);
          return ok(new Uint8Array(buf.subarray(0, n)));
        }
        case "write": {
          const fd = openSync(at(q.p!), existsSync(at(q.p!)) ? "r+" : "w");
          writeSync(fd, body!, 0, body!.length, Number(q.at));
          closeSync(fd);
          return ok();
        }
        case "writefile":
          writeFileSync(at(q.p!), body ?? new Uint8Array());
          return ok();
        case "truncate": {
          const fd = openSync(at(q.p!), "r+");
          ftruncateSync(fd, Number(q.n));
          closeSync(fd);
          return ok();
        }
        case "mkdir":
          if (existsSync(at(q.p!))) return { status: 409, bytes: new Uint8Array() };
          mkdirSync(at(q.p!), { recursive: true });
          return ok();
        case "rmdir":
          rmdirSync(at(q.p!));
          return ok();
        case "unlink":
          unlinkSync(at(q.p!));
          return ok();
        case "rename":
          renameSync(at(q.p!), at(q.to!));
          return ok();
        default:
          return { status: 400, bytes: new TextEncoder().encode(`unknown ${op}`) };
      }
    } catch (e) {
      return { status: (e as NodeJS.ErrnoException).code === "ENOENT" ? 404 : 400, bytes: new TextEncoder().encode(String(e)) };
    }
  }) as Transport & { calls: Record<string, number> };
  t.calls = calls;
  return t;
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("PGlite on the shell's files, on demand", () => {
  it("reads the shell's file list", () => {
    const m = parseTree("d 0 1 /base\nf 8192 2 /base/1259\nnonsense");
    expect(m.get("/base")).toEqual({ dir: true, size: 0, mtime: 1 });
    expect(m.get("/base/1259")?.size).toBe(8192);
    expect(m.get("/")?.dir).toBe(true);
    expect(m.size).toBe(3);
  });

  it("makes a database the Node engine opens, and opens the Node engine's", async () => {
    const root = mkdtempSync(join(tmpdir(), "climbos-pgdirect-"));
    dirs.push(root);
    const t = nodeTransport(root);
    const fsA = new ShellDirectFS(t);
    const a = await PGlite.create({ fs: fsA });
    await a.exec("create table t (id int primary key, name text); insert into t select g, 'row ' || g from generate_series(1, 5000) g;");
    await a.exec("update t set name = name || '!' where id % 7 = 0; delete from t where id > 4990;");
    expect((await a.query<{ n: number }>("select count(*)::int as n from t")).rows[0]!.n).toBe(4990);
    await a.close();
    expect(t.calls.read ?? 0).toBeGreaterThan(0);
    expect(t.calls.write ?? 0).toBeGreaterThan(0);
    // Read-ahead: most reads are served from a 64 KB chunk already fetched.
    expect(fsA.stats.chunkHits).toBeGreaterThan(t.calls.read ?? 0);

    // The Node engine's PGlite (its own filesystem) opens the same folder.
    const b = await PGlite.create({ dataDir: root });
    expect((await b.query<{ n: number; bang: number }>("select count(*)::int as n, count(*) filter (where name like '%!')::int as bang from t")).rows[0]).toEqual({ n: 4990, bang: 712 });
    await b.exec("insert into t values (9999, 'from node')");
    await b.close();

    // And back.
    const c = await PGlite.create({ fs: new ShellDirectFS(nodeTransport(root)) });
    expect((await c.query<{ name: string }>("select name from t where id = 9999")).rows[0]?.name).toBe("from node");
    await c.close();
  }, 120_000);
});
