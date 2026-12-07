// Cloud copies of the team's backups (docs/gaps-2026-12.md G46; owner's answer
// 2026-12-07: "encrypted R2 cloud copies, 7 daily + 4 weekly, with Restore
// from cloud copy").
//
// A Mac encrypts the newest database dump with a key derived from the team key
// before anything leaves it; the relay only stores the encrypted bytes in R2,
// under the team's own prefix (`teams/<team tag>/backups/`), and never sees
// the plaintext or the key. Every route needs the team's current token (the
// Durable Object checks it, team-auth.ts), so a removed teammate's Mac can't
// list, read or delete the copies after the key changed.
//
// Uploads are multipart (R2's), so a dump of any size goes up in parts of a
// few tens of megabytes that fit in one Worker request each, and an upload
// that stopped can carry on. Which copies to keep is the Mac's decision (it
// deletes the others); the relay also refuses names that aren't one per day.
//
// The Durable Object also hands out one claim per day (`backup_claim`), so
// only one of the team's Macs uploads each day.
//
// Plain code over the small part of the R2 API it uses, so tests run it on an
// in-memory bucket.

import type { SqlLike } from "./site";

export const BACKUP_LIMITS = {
  /** One part of a multipart upload at most (a Worker request body). */
  partBytes: 90 * 1024 * 1024,
  /** Copies listed at most. */
  listMax: 100,
  /** A claim lasts this long unless the Mac says it's done (then the next day's Mac is someone else's turn). */
  claimMs: 3 * 3_600_000,
} as const;

/** One copy per day: `2026-12-07.cbak`. */
export const COPY_NAME = /^\d{4}-\d{2}-\d{2}\.cbak$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DEVICE = /^[a-f0-9]{8,64}$/;
const UPLOAD_ID = /^[A-Za-z0-9._~+/=-]{1,1024}$/;

export type BackupOp = "start" | "part" | "complete" | "abort" | "list" | "get" | "delete";

/** What these routes use of an R2 bucket binding. */
export interface BucketLike {
  createMultipartUpload(key: string, options?: { customMetadata?: Record<string, string> }): Promise<{ uploadId: string }>;
  resumeMultipartUpload(key: string, uploadId: string): {
    uploadPart(partNumber: number, value: ArrayBuffer | ReadableStream | Uint8Array): Promise<{ partNumber: number; etag: string }>;
    complete(parts: { partNumber: number; etag: string }[]): Promise<{ size: number }>;
    abort(): Promise<void>;
  };
  list(options: { prefix: string; limit?: number; include?: ("customMetadata" | "httpMetadata")[] }): Promise<{ objects: { key: string; size: number; uploaded: Date; customMetadata?: Record<string, string> }[] }>;
  get(key: string): Promise<{ body: ReadableStream; size: number } | null>;
  delete(keys: string | string[]): Promise<void>;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const META_KEYS = ["created", "device", "keyId", "plainBytes", "sha256", "epoch"] as const;

function cleanMeta(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const k of META_KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "string" || typeof v === "number") out[k] = String(v).slice(0, 128);
  }
  return out;
}

export class BackupsCore {
  constructor(
    private readonly bucket: BucketLike,
    /** `teams/<team tag>/backups/`. */
    private readonly prefix: string,
  ) {}

  /** One route. `query` carries name, upload and n for the binary ones (part, get); `body` is the JSON or the part. */
  async handle(op: BackupOp, query: URLSearchParams, body: () => Promise<ArrayBuffer>): Promise<Response> {
    const read = async (): Promise<Record<string, unknown> | null> => {
      try {
        const text = new TextDecoder().decode(await body());
        return text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        return null;
      }
    };
    if (op === "part") {
      const name = query.get("name") ?? "";
      const upload = query.get("upload") ?? "";
      const n = Number(query.get("n"));
      if (!COPY_NAME.test(name) || !UPLOAD_ID.test(upload) || !Number.isInteger(n) || n < 1 || n > 10_000) return json(400, { error: "Bad part" });
      const bytes = await body();
      if (bytes.byteLength === 0 || bytes.byteLength > BACKUP_LIMITS.partBytes) return json(413, { error: "Bad part size" });
      try {
        const part = await this.bucket.resumeMultipartUpload(this.prefix + name, upload).uploadPart(n, bytes);
        return json(200, part);
      } catch {
        return json(404, { error: "No such upload" });
      }
    }
    if (op === "get") {
      const name = query.get("name") ?? "";
      if (!COPY_NAME.test(name)) return json(400, { error: "Bad name" });
      const obj = await this.bucket.get(this.prefix + name);
      if (!obj) return json(404, { error: "No such copy" });
      return new Response(obj.body, { headers: { "content-type": "application/octet-stream", "content-length": String(obj.size), "cache-control": "no-store" } });
    }
    const input = await read();
    if (input === null) return json(400, { error: "Bad JSON" });
    switch (op) {
      case "start": {
        const name = String(input.name ?? "");
        if (!COPY_NAME.test(name)) return json(400, { error: "Bad name" });
        const up = await this.bucket.createMultipartUpload(this.prefix + name, { customMetadata: cleanMeta(input.meta) });
        return json(200, { uploadId: up.uploadId });
      }
      case "complete": {
        const name = String(input.name ?? "");
        const upload = String(input.uploadId ?? "");
        const parts = Array.isArray(input.parts) ? (input.parts as { partNumber?: unknown; etag?: unknown }[]) : [];
        if (!COPY_NAME.test(name) || !UPLOAD_ID.test(upload) || !parts.length || parts.length > 10_000) return json(400, { error: "Bad upload" });
        const clean = parts.map((p) => ({ partNumber: Number(p.partNumber), etag: String(p.etag ?? "") }));
        if (!clean.every((p) => Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.etag)) return json(400, { error: "Bad parts" });
        try {
          const done = await this.bucket.resumeMultipartUpload(this.prefix + name, upload).complete(clean);
          return json(200, { ok: true, size: done.size });
        } catch {
          return json(404, { error: "No such upload" });
        }
      }
      case "abort": {
        const name = String(input.name ?? "");
        const upload = String(input.uploadId ?? "");
        if (!COPY_NAME.test(name) || !UPLOAD_ID.test(upload)) return json(400, { error: "Bad upload" });
        try {
          await this.bucket.resumeMultipartUpload(this.prefix + name, upload).abort();
        } catch {
          // already gone
        }
        return json(200, { ok: true });
      }
      case "list": {
        const r = await this.bucket.list({ prefix: this.prefix, limit: BACKUP_LIMITS.listMax, include: ["customMetadata"] });
        const copies = r.objects
          .map((o) => ({ name: o.key.slice(this.prefix.length), size: o.size, uploaded: o.uploaded.getTime(), meta: o.customMetadata ?? {} }))
          .filter((c) => COPY_NAME.test(c.name))
          .sort((a, b) => b.name.localeCompare(a.name));
        return json(200, { copies });
      }
      case "delete": {
        const names = Array.isArray(input.names) ? input.names.map(String) : [];
        if (!names.length || names.length > BACKUP_LIMITS.listMax || !names.every((n) => COPY_NAME.test(n))) return json(400, { error: "Bad names" });
        await this.bucket.delete(names.map((n) => this.prefix + n));
        return json(200, { deleted: names.length });
      }
      default:
        return json(404, { error: "Not found" });
    }
  }
}

/** The daily upload claim in the team's Durable Object: one Mac per day, until it's done or its claim runs out. */
export class BackupClaimCore {
  private ready = false;

  constructor(
    private readonly sql: SqlLike,
    private readonly now: () => number = Date.now,
  ) {}

  private init() {
    if (this.ready) return;
    this.sql.exec(`create table if not exists backup_claims (day text primary key, device text not null, until integer not null, done integer not null default 0)`);
    this.ready = true;
  }

  manage(action: "backup_claim" | "backup_done", input: unknown): Response {
    this.init();
    const { device, day, ttlMs } = (input ?? {}) as { device?: unknown; day?: unknown; ttlMs?: unknown };
    if (typeof device !== "string" || !DEVICE.test(device) || typeof day !== "string" || !DAY.test(day)) return json(400, { error: "Bad claim" });
    const now = this.now();
    const cur = this.sql.exec<{ device: string; until: number; done: number }>("select device, until, done from backup_claims where day = ?", day).toArray()[0];
    if (action === "backup_done") {
      if (cur && cur.device !== device && cur.until >= now && !cur.done) return json(409, { error: "Another Mac holds today's claim" });
      this.sql.exec("insert into backup_claims (day, device, until, done) values (?, ?, ?, 1) on conflict (day) do update set device = excluded.device, until = excluded.until, done = 1", day, device, now);
      this.sql.exec("delete from backup_claims where day < ?", new Date(now - 40 * 86_400_000).toISOString().slice(0, 10));
      return json(200, { ok: true });
    }
    if (cur?.done) return json(200, { granted: false, holder: cur.device, done: true });
    if (cur && cur.device !== device && cur.until >= now) return json(200, { granted: false, holder: cur.device, done: false });
    const ttl = Math.max(60_000, Math.min(BACKUP_LIMITS.claimMs, Number(ttlMs) || BACKUP_LIMITS.claimMs));
    this.sql.exec("insert into backup_claims (day, device, until, done) values (?, ?, ?, 0) on conflict (day) do update set device = excluded.device, until = excluded.until, done = 0", day, device, now + ttl);
    return json(200, { granted: true, holder: device, done: false, until: now + ttl });
  }
}
