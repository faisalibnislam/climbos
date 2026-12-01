import type { PGlite } from "@electric-sql/pglite";
import { applyChanges, myVector, type Change } from "./store";
import { hex, normaliseCode, open, pairingKey, relayToken, seal, sha256, syncKey, teamTag, type Team } from "./team-core";

// The cloud path for team sync (always on, owner rule): every round this Mac
// pushes changes the relay doesn't have yet and pulls ones it doesn't have,
// alongside the local network. Bodies are sealed with the team key; the relay
// (apps/relay, a Cloudflare Durable Object per team) only stores and forwards.
// Plain Web Crypto and fetch, so the background window runs it too (with the
// HTTP plugin's fetch).

export const DEFAULT_RELAY = "https://sync.climbos.app";

type Sealed = { origin: string; hlc: string; blob: string };
type Body = Pick<Change, "tbl" | "pk" | "op" | "row">;

export { relayToken };

/** A round moving changes right now (the sync center's transfers): what's sent and what's received so far. */
export type RelayTransfer = { direction: "send" | "receive"; done: number; total: number | null; startedAt: number; byType: Record<string, number> };

/** Row data per push, so one round never holds more than a few megabytes of changes and their sealed copies. */
export const PUSH_BATCH_BYTES = 1_000_000;

export class CloudRelay {
  lastOk: number | null = null;
  lastError: string | null = null;
  /** When lastError was set (the sync center's "since"). */
  lastErrorAt: number | null = null;
  /** The relay's HTTP status on the last failed call (401 and 403 mean it refused this Mac). */
  lastStatus: number | null = null;
  /** How long the last answered call took, in ms (relay latency). */
  lastLatencyMs: number | null = null;
  /** Set while a round is sending or receiving at least one change. */
  transfer: RelayTransfer | null = null;

  constructor(
    private readonly db: PGlite,
    private readonly team: () => Team | null,
    private readonly relayUrl: () => string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async install(): Promise<void> {
    await this.db.exec("alter table climbos_sync.state add column if not exists cloud_seq bigint not null default 0");
  }

  private async call<T>(action: "push" | "pull" | "lease", body: unknown): Promise<T> {
    const team = this.team()!;
    const t0 = Date.now();
    this.lastStatus = null;
    const res = await this.fetchImpl(`${this.relayUrl().replace(/\/$/, "")}/v1/teams/${await teamTag(team.teamId)}/${action}`, {
      method: "POST",
      headers: { authorization: `Bearer ${await relayToken(team)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    this.lastLatencyMs = Date.now() - t0;
    if (!res.ok) {
      this.lastStatus = res.status;
      throw new Error(`climbOS cloud answered ${res.status}`);
    }
    return (await res.json()) as T;
  }

  /** Asks the relay for the sending lease (see apps/relay). Returns whether this device holds it now. */
  async lease(preferred: boolean, ttlMs = 60_000): Promise<{ granted: boolean; holder: string; until: number }> {
    const team = this.team();
    if (!team) return { granted: false, holder: "", until: 0 };
    return this.call<{ granted: boolean; holder: string; until: number }>("lease", { device: team.deviceId, preferred, ttlMs });
  }

  /** Whether the relay answers at all (GET /health, no team call): checked before a push after a failed round. */
  private async reachable(): Promise<void> {
    const t0 = Date.now();
    const res = await this.fetchImpl(`${this.relayUrl().replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(10_000) });
    this.lastLatencyMs = Date.now() - t0;
    if (!res.ok) {
      this.lastStatus = res.status;
      throw new Error(`climbOS cloud answered ${res.status}`);
    }
    await res.body?.cancel().catch(() => {});
  }

  /** One round: push, then pull. Returns changes applied here. Throws if the relay can't be reached. */
  async round(): Promise<{ pushed: number; applied: number }> {
    const team = this.team();
    if (!team) return { pushed: 0, applied: 0 };
    const key = await syncKey(team);
    try {
      // After a failed round, a cheap check first: reading and sealing a batch that can't be sent was what filled
      // the background window's memory while the relay was out of reach (each try read and sealed up to 500 rows).
      if (this.lastError !== null) await this.reachable();
      let pushed = 0;
      for (let i = 0; i < 1000; i++) {
        // Up to 500 changes and about PUSH_BATCH_BYTES of row data per push (always at least one change).
        const batch = await this.db.query<Change & { seq: string }>(
          `select seq::text, hlc, origin, tbl, pk, op, row from (
             select c.seq, c.hlc, c.origin, c.tbl, c.pk, c.op, c.row,
                    sum(octet_length(c.row::text)) over (order by c.seq) as run, row_number() over (order by c.seq) as rn
               from (select * from climbos_sync.changes where seq > (select cloud_seq from climbos_sync.state where id = 1) order by seq limit 500) c
           ) t where rn = 1 or run <= $1 order by seq`,
          [PUSH_BATCH_BYTES],
        );
        if (!batch.rows.length) break;
        // What's left, once, for the progress ring.
        if (i === 0) {
          const total = Number((await this.db.query<{ n: number }>("select count(*)::int as n from climbos_sync.changes where seq > (select cloud_seq from climbos_sync.state where id = 1)")).rows[0]?.n ?? 0);
          this.transfer = { direction: "send", done: 0, total, startedAt: Date.now(), byType: {} };
        }
        for (const c of batch.rows) this.transfer!.byType[c.tbl] = (this.transfer!.byType[c.tbl] ?? 0) + 1;
        const out = await this.call<{ vector: Record<string, string> }>("push", {
          changes: await Promise.all(batch.rows.map(async (c): Promise<Sealed> => ({ origin: c.origin, hlc: c.hlc, blob: await seal(key, { tbl: c.tbl, pk: c.pk, op: c.op, row: c.row } satisfies Body) }))),
        });
        await this.db.query("update climbos_sync.state set cloud_seq = $1::bigint where id = 1", [batch.rows[batch.rows.length - 1]!.seq]);
        const mine = out.vector[team.deviceId];
        if (mine) await this.db.query("insert into climbos_sync.acks (peer, hlc) values ('cloud', $1) on conflict (peer) do update set hlc = greatest(climbos_sync.acks.hlc, excluded.hlc), at = now()", [mine]);
        pushed += batch.rows.length;
        this.transfer!.done = pushed;
      }
      this.transfer = null;
      let applied = 0;
      for (let i = 0; i < 1000; i++) {
        const { changes, more } = await this.call<{ changes: Sealed[]; more: boolean }>("pull", { vector: await myVector(this.db), limit: 500 });
        const opened = await Promise.all(changes.map(async (c): Promise<Change> => ({ origin: c.origin, hlc: c.hlc, ...(await open<Body>(key, c.blob)) })));
        if (opened.length) {
          this.transfer ??= { direction: "receive", done: 0, total: null, startedAt: Date.now(), byType: {} };
          for (const c of opened) this.transfer.byType[c.tbl] = (this.transfer.byType[c.tbl] ?? 0) + 1;
        }
        applied += await applyChanges(this.db, opened);
        if (this.transfer) this.transfer.done += opened.length;
        if (!more) break;
      }
      this.lastOk = Date.now();
      this.lastError = null;
      this.lastErrorAt = null;
      return { pushed, applied };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (this.lastError === null) this.lastErrorAt = Date.now();
      this.lastError = message;
      throw e;
    } finally {
      this.transfer = null;
    }
  }
}

// ---------------------------------------------------------------- pairing across networks

const offerHash = async (code: string) => hex(await sha256(`climbos-pair-relay:${normaliseCode(code)}`));
const OFFER_SALT = "climbos-relay-offer";

/** Leaves the team's shared settings on the relay, sealed with a key only `code` opens, for a Mac on another network. */
export async function offerPairing(relayUrl: string, code: string, expiresAt: number, shared: Omit<Team, "deviceId">, fetchImpl: typeof fetch = fetch): Promise<void> {
  const res = await fetchImpl(`${relayUrl.replace(/\/$/, "")}/v1/pair/${await offerHash(code)}/offer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ blob: await seal(await pairingKey(code, OFFER_SALT), shared), expiresAt }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`climbOS cloud answered ${res.status}`);
}

/** Takes (once) the team settings an owner's Mac left on the relay for `code`. */
export async function takePairing(relayUrl: string, code: string, fetchImpl: typeof fetch = fetch): Promise<Omit<Team, "deviceId">> {
  const res = await fetchImpl(`${relayUrl.replace(/\/$/, "")}/v1/pair/${await offerHash(code)}/take`, { method: "POST", body: "{}", signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) throw new Error("That code didn't work. Check it, or ask for a new one.");
  if (!res.ok) throw new Error(`climbOS cloud answered ${res.status}`);
  const { blob } = (await res.json()) as { blob: string };
  return open<Omit<Team, "deviceId">>(await pairingKey(code, OFFER_SALT), blob);
}
