// Who may use a team's Durable Object (docs/gaps-2026-12.md G43).
//
// The Macs send a bearer token derived from the team key; the relay keeps only
// its SHA-256. The first push for a team records the hash; afterwards only the
// same token works.
//
// When an Owner or Admin removes someone, their Mac makes a new team key and
// calls `rotate` with the current token: the relay swaps in the new token's
// hash and keeps the old one with the Mac's signed change-of-key record. From
// then on the old token gets that record (410) and nothing else: no changes,
// no pushes, no lease, no budget, no backups. A teammate still on the old key
// opens its sealed copy of the new key in the record; the removed person's Mac
// sees it was removed and erases the team's data. The relay can't read or
// check the record (only the Macs know the keys that sign and seal it); it
// only stores and hands it back.
//
// Plain code over a SQLite-shaped interface, so it runs in the Worker and in
// tests on node:sqlite.

import type { SqlLike } from "./site";

export const AUTH_LIMITS = {
  /** A change-of-key record (the new key sealed to each Mac, and a signature): at most this many characters. */
  recordChars: 256 * 1024,
  /** Retired tokens are answered with their record this long; after that they're just wrong. */
  keepRetiredMs: 400 * 86_400_000,
} as const;

const HASH = /^[a-f0-9]{64}$/;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export type Check = { ok: true } | { ok: false; response: Response };

export class TeamAuthCore {
  private ready = false;

  constructor(
    private readonly sql: SqlLike,
    private readonly now: () => number = Date.now,
  ) {}

  private init() {
    if (this.ready) return;
    this.sql.exec(`create table if not exists meta (key text primary key, value text not null)`);
    this.sql.exec(`create table if not exists retired (token_hash text primary key, record text not null, epoch integer not null, retired_at integer not null)`);
    this.ready = true;
  }

  private owner(): string | undefined {
    return this.sql.exec<{ value: string }>("select value from meta where key = 'token'").toArray()[0]?.value;
  }

  /** Whether the team has been set up here (its first push came). */
  known(): boolean {
    this.init();
    return this.owner() !== undefined;
  }

  /**
   * Checks a call's token hash. `firstPush`: the call may set the team up (only a push does). A retired token gets
   * its record (410); an unknown one 403.
   */
  check(tokenHash: string, firstPush: boolean): Check {
    this.init();
    const owner = this.owner();
    if (!owner) {
      if (!firstPush) return { ok: false, response: json(404, { error: "No such team yet" }) };
      this.sql.exec("insert into meta (key, value) values ('token', ?)", tokenHash);
      return { ok: true };
    }
    if (owner === tokenHash) return { ok: true };
    const old = this.sql.exec<{ record: string; retired_at: number }>("select record, retired_at from retired where token_hash = ?", tokenHash).toArray()[0];
    if (old && old.retired_at > this.now() - AUTH_LIMITS.keepRetiredMs) return { ok: false, response: json(410, { error: "The team's key changed", rotated: old.record }) };
    return { ok: false, response: json(403, { error: "Wrong team token" }) };
  }

  /** `rotate`, for a caller already checked with the current token: the new token's hash and the signed record. */
  rotate(currentHash: string, input: unknown): Response {
    this.init();
    const { tokenHash, record, epoch } = (input ?? {}) as { tokenHash?: unknown; record?: unknown; epoch?: unknown };
    if (typeof tokenHash !== "string" || !HASH.test(tokenHash) || tokenHash === currentHash) return json(400, { error: "Bad new token" });
    if (typeof record !== "string" || !record || record.length > AUTH_LIMITS.recordChars) return json(400, { error: "Bad record" });
    const n = Number(epoch);
    if (!Number.isInteger(n) || n < 1 || n > 1_000_000) return json(400, { error: "Bad key number" });
    if (this.owner() !== currentHash) return json(403, { error: "Wrong team token" });
    const now = this.now();
    this.sql.exec("insert into retired (token_hash, record, epoch, retired_at) values (?, ?, ?, ?) on conflict (token_hash) do update set record = excluded.record, epoch = excluded.epoch, retired_at = excluded.retired_at", currentHash, record, n, now);
    this.sql.exec("update meta set value = ? where key = 'token'", tokenHash);
    this.sql.exec("delete from retired where retired_at < ?", now - AUTH_LIMITS.keepRetiredMs);
    return json(200, { ok: true });
  }
}
