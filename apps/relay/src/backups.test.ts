// Cloud copies of the team's backups (backups.ts) on an in-memory bucket:
// a multipart upload under the team's prefix, listing newest first, reading a
// copy back byte for byte, deleting, names that aren't one per day refused,
// and the daily claim so only one Mac uploads each day.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SqlLike } from "./site";
import { BackupClaimCore, BackupsCore, type BucketLike } from "./backups";

function sqlite(): SqlLike {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...bindings: unknown[]) {
      const st = db.prepare(query);
      const rows = /^\s*select/i.test(query) ? (st.all(...(bindings as never[])) as Record<string, unknown>[]) : (st.run(...(bindings as never[])), []);
      return { toArray: () => rows as never[] };
    },
  };
}

type Obj = { bytes: Uint8Array; meta: Record<string, string>; uploaded: Date };

function bucket() {
  const objects = new Map<string, Obj>();
  const uploads = new Map<string, { key: string; meta: Record<string, string>; parts: Map<number, Uint8Array> }>();
  let n = 0;
  const b: BucketLike = {
    async createMultipartUpload(key, options) {
      const uploadId = `u${++n}`;
      uploads.set(uploadId, { key, meta: options?.customMetadata ?? {}, parts: new Map() });
      return { uploadId };
    },
    resumeMultipartUpload(key, uploadId) {
      return {
        async uploadPart(partNumber, value) {
          const u = uploads.get(uploadId);
          if (!u || u.key !== key) throw new Error("no such upload");
          u.parts.set(partNumber, new Uint8Array(value as ArrayBuffer));
          return { partNumber, etag: `e${partNumber}` };
        },
        async complete(parts) {
          const u = uploads.get(uploadId);
          if (!u) throw new Error("no such upload");
          const chunks = parts.sort((a, z) => a.partNumber - z.partNumber).map((p) => u.parts.get(p.partNumber)!);
          const size = chunks.reduce((s, c) => s + c.length, 0);
          const all = new Uint8Array(size);
          let at = 0;
          for (const c of chunks) {
            all.set(c, at);
            at += c.length;
          }
          objects.set(key, { bytes: all, meta: u.meta, uploaded: new Date() });
          uploads.delete(uploadId);
          return { size };
        },
        async abort() {
          uploads.delete(uploadId);
        },
      };
    },
    async list({ prefix }) {
      return { objects: [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.bytes.length, uploaded: o.uploaded, customMetadata: o.meta })) };
    },
    async get(key) {
      const o = objects.get(key);
      return o ? { body: new Response(o.bytes).body!, size: o.bytes.length } : null;
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
  };
  return { b, objects, uploads };
}

const enc = (v: unknown) => async () => new TextEncoder().encode(JSON.stringify(v)).buffer as ArrayBuffer;
const raw = (u: Uint8Array) => async () => u.slice().buffer as ArrayBuffer;
const q = (o: Record<string, string> = {}) => new URLSearchParams(o);
const out = async (r: Response) => ({ status: r.status, ...((await r.json()) as Record<string, unknown>) });

describe("cloud copies", () => {
  it("uploads in parts under the team's prefix, lists, reads back and deletes", async () => {
    const { b, objects } = bucket();
    const team = new BackupsCore(b, "teams/abcdef123456/backups/");
    const other = new BackupsCore(b, "teams/999999999999/backups/");
    const start = await out(await team.handle("start", q(), enc({ name: "2026-12-07.cbak", meta: { device: "aaaa000000000001", keyId: "k1", secret: "dropped" } })));
    expect(start.status).toBe(200);
    const uploadId = String(start.uploadId);
    const p1 = new Uint8Array(1000).fill(1);
    const p2 = new Uint8Array(10).fill(2);
    const e1 = await out(await team.handle("part", q({ name: "2026-12-07.cbak", upload: uploadId, n: "1" }), raw(p1)));
    const e2 = await out(await team.handle("part", q({ name: "2026-12-07.cbak", upload: uploadId, n: "2" }), raw(p2)));
    const done = await out(await team.handle("complete", q(), enc({ name: "2026-12-07.cbak", uploadId, parts: [e2, e1] })));
    expect(done).toEqual({ status: 200, ok: true, size: 1010 });
    expect([...objects.keys()]).toEqual(["teams/abcdef123456/backups/2026-12-07.cbak"]);
    expect(objects.get("teams/abcdef123456/backups/2026-12-07.cbak")!.meta).toEqual({ device: "aaaa000000000001", keyId: "k1" });

    // A second day, then the list is newest first and only this team's.
    const s2 = await out(await team.handle("start", q(), enc({ name: "2026-12-08.cbak" })));
    await team.handle("part", q({ name: "2026-12-08.cbak", upload: String(s2.uploadId), n: "1" }), raw(p2));
    await team.handle("complete", q(), enc({ name: "2026-12-08.cbak", uploadId: s2.uploadId, parts: [{ partNumber: 1, etag: "e1" }] }));
    const list = (await out(await team.handle("list", q(), enc({})))) as unknown as { copies: { name: string; size: number }[] };
    expect(list.copies.map((c) => [c.name, c.size])).toEqual([
      ["2026-12-08.cbak", 10],
      ["2026-12-07.cbak", 1010],
    ]);
    expect(((await out(await other.handle("list", q(), enc({})))) as unknown as { copies: unknown[] }).copies).toEqual([]);

    const got = await team.handle("get", q({ name: "2026-12-07.cbak" }), enc({}));
    const bytes = new Uint8Array(await got.arrayBuffer());
    expect(bytes.length).toBe(1010);
    expect(bytes[0]).toBe(1);
    expect(bytes[1009]).toBe(2);
    expect((await other.handle("get", q({ name: "2026-12-07.cbak" }), enc({}))).status).toBe(404);

    expect(await out(await team.handle("delete", q(), enc({ names: ["2026-12-07.cbak"] })))).toEqual({ status: 200, deleted: 1 });
    expect([...objects.keys()]).toEqual(["teams/abcdef123456/backups/2026-12-08.cbak"]);
  });

  it("refuses names that aren't one copy per day and parts that don't fit", async () => {
    const { b } = bucket();
    const team = new BackupsCore(b, "teams/abcdef123456/backups/");
    for (const name of ["../x.cbak", "2026-12-07.dump", "latest.cbak", "2026-12-07.cbak/x"]) {
      expect((await team.handle("start", q(), enc({ name }))).status).toBe(400);
      expect((await team.handle("get", q({ name }), enc({}))).status).toBe(400);
    }
    expect((await team.handle("delete", q(), enc({ names: ["../../other/x"] }))).status).toBe(400);
    expect((await team.handle("part", q({ name: "2026-12-07.cbak", upload: "u1", n: "0" }), raw(new Uint8Array(1)))).status).toBe(400);
    expect((await team.handle("part", q({ name: "2026-12-07.cbak", upload: "nope", n: "1" }), raw(new Uint8Array(1)))).status).toBe(404);
    expect((await team.handle("part", q({ name: "2026-12-07.cbak", upload: "u1", n: "1" }), raw(new Uint8Array(0)))).status).toBe(413);
    expect((await team.handle("complete", q(), enc({ name: "2026-12-07.cbak", uploadId: "nope", parts: [{ partNumber: 1, etag: "e" }] }))).status).toBe(404);
  });
});

describe("daily upload claim", () => {
  it("gives each day to one Mac until it's done or its claim runs out", async () => {
    let now = 1_000_000;
    const c = new BackupClaimCore(sqlite(), () => now);
    const A = "aaaa000000000001";
    const B = "bbbb000000000002";
    const day = "2026-12-07";
    expect(await out(c.manage("backup_claim", { device: A, day }))).toMatchObject({ granted: true, holder: A });
    expect(await out(c.manage("backup_claim", { device: B, day }))).toMatchObject({ granted: false, holder: A, done: false });
    // A asks again (a retry): still its.
    expect(await out(c.manage("backup_claim", { device: A, day }))).toMatchObject({ granted: true });
    // A stops answering: once its claim runs out, B takes the day.
    now += 4 * 3_600_000;
    expect(await out(c.manage("backup_claim", { device: B, day }))).toMatchObject({ granted: true, holder: B });
    expect((await c.manage("backup_done", { device: A, day })).status).toBe(409);
    expect((await c.manage("backup_done", { device: B, day })).status).toBe(200);
    // Done: nobody uploads again that day, B included.
    expect(await out(c.manage("backup_claim", { device: A, day }))).toMatchObject({ granted: false, done: true, holder: B });
    expect(await out(c.manage("backup_claim", { device: B, day }))).toMatchObject({ granted: false, done: true });
    // The next day is open again.
    expect(await out(c.manage("backup_claim", { device: A, day: "2026-12-08" }))).toMatchObject({ granted: true });
    expect((await c.manage("backup_claim", { device: "nope", day })).status).toBe(400);
  });
});
