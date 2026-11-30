import { hkdfSync } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { applyChanges, myVector, type Change } from "./store";
import { open, seal, syncKey, teamTag, type Team } from "./team";

// The cloud path for team sync (always on, owner rule): every round this Mac
// pushes changes the relay doesn't have yet and pulls ones it doesn't have,
// alongside the local network. Bodies are sealed with the team key; the relay
// (apps/relay, a Cloudflare Durable Object per team) only stores and forwards.

export const DEFAULT_RELAY = "https://sync.climbos.app";

type Sealed = { origin: string; hlc: string; blob: string };
type Body = Pick<Change, "tbl" | "pk" | "op" | "row">;

export function relayToken(team: Team): string {
  return Buffer.from(hkdfSync("sha256", Buffer.from(team.teamKey, "base64"), team.teamId, "climbos-relay-auth-v1", 32)).toString("base64url");
}

export class CloudRelay {
  lastOk: number | null = null;
  lastError: string | null = null;

  constructor(
    private readonly db: PGlite,
    private readonly team: () => Team | null,
    private readonly relayUrl: () => string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async install(): Promise<void> {
    await this.db.exec("alter table climbos_sync.state add column if not exists cloud_seq bigint not null default 0");
  }

  private async call<T>(action: "push" | "pull", body: unknown): Promise<T> {
    const team = this.team()!;
    const res = await this.fetchImpl(`${this.relayUrl().replace(/\/$/, "")}/v1/teams/${teamTag(team.teamId)}/${action}`, {
      method: "POST",
      headers: { authorization: `Bearer ${relayToken(team)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`climbOS cloud answered ${res.status}`);
    return (await res.json()) as T;
  }

  /** One round: push, then pull. Returns changes applied here. Throws if the relay can't be reached. */
  async round(): Promise<{ pushed: number; applied: number }> {
    const team = this.team();
    if (!team) return { pushed: 0, applied: 0 };
    const key = syncKey(team);
    try {
      let pushed = 0;
      for (let i = 0; i < 100; i++) {
        const batch = await this.db.query<Change & { seq: string }>(
          "select seq::text, hlc, origin, tbl, pk, op, row from climbos_sync.changes where seq > (select cloud_seq from climbos_sync.state where id = 1) order by seq limit 500",
        );
        if (!batch.rows.length) break;
        const out = await this.call<{ vector: Record<string, string> }>("push", {
          changes: batch.rows.map((c): Sealed => ({ origin: c.origin, hlc: c.hlc, blob: seal(key, { tbl: c.tbl, pk: c.pk, op: c.op, row: c.row } satisfies Body) })),
        });
        await this.db.query("update climbos_sync.state set cloud_seq = $1::bigint where id = 1", [batch.rows[batch.rows.length - 1]!.seq]);
        const mine = out.vector[team.deviceId];
        if (mine) await this.db.query("insert into climbos_sync.acks (peer, hlc) values ('cloud', $1) on conflict (peer) do update set hlc = greatest(climbos_sync.acks.hlc, excluded.hlc), at = now()", [mine]);
        pushed += batch.rows.length;
      }
      let applied = 0;
      for (let i = 0; i < 1000; i++) {
        const { changes, more } = await this.call<{ changes: Sealed[]; more: boolean }>("pull", { vector: await myVector(this.db), limit: 500 });
        const opened = changes.map((c): Change => ({ origin: c.origin, hlc: c.hlc, ...open<Body>(key, c.blob) }));
        applied += await applyChanges(this.db, opened);
        if (!more) break;
      }
      this.lastOk = Date.now();
      this.lastError = null;
      return { pushed, applied };
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      throw e;
    }
  }
}
