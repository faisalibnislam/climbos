import type { Database } from "../../../worker/src/db";
import type { Log } from "../../../worker/src/log";
import type { PublicLinks } from "../../../worker/src/outreach/deps";
import { runUnsubscribePull, type UnsubscribeRelay, type UnsubscribePullSummary } from "../../../worker/src/tasks/outreach-unsubscribes";
import { relayToken, teamTag, type Team } from "./sync/team-core";

// Outreach links from the Mac app (docs/outreach.md "Unsubscribe links from
// the Mac app"). Every outreach email needs an unsubscribe link that works
// while every Mac is asleep, so the links point at the team's relay
// (https://sync.climbos.app/o/<team tag>/u/<token>, apps/relay unsubscribe.ts),
// signed with the team's unsubscribe secret. One cron task on the worker's
// runner, which runs cron only on the Mac holding the team's sending lease
// (the cloud device when the sending Mac is off):
//
//   outreach_unsubscribes_pull  every 5 minutes: pull queued unsubscribes,
//                               check each signature, apply, acknowledge.
//
// Until the Mac is in a team with an https relay there are no links, and the
// engine holds cold sending ("finishing setting up unsubscribe links").

export const OUTREACH_LINKS_CRONTAB = [
  "*/5 * * * * outreach_unsubscribes_pull ?max=1&queue=outreach_checks&jobKey=cron_outreach_unsubscribes_pull&jobKeyMode=preserve_run_at",
];

/** The relay's unsubscribe queue for one team (POST /v1/teams/<tag>/unsubs and /unsubs_ack, team token). */
export class HttpUnsubscribeRelay implements UnsubscribeRelay {
  constructor(
    private readonly team: () => Team | null,
    private readonly relayUrl: () => string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call<T>(action: "unsubs" | "unsubs_ack", body: unknown): Promise<T> {
    const team = this.team();
    if (!team) throw new Error("This Mac isn't in a team yet.");
    const res = await this.fetchImpl(`${this.relayUrl().replace(/\/$/, "")}/v1/teams/${await teamTag(team.teamId)}/${action}`, {
      method: "POST",
      headers: { authorization: `Bearer ${await relayToken(team)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    // A team that hasn't synced to this relay yet has nothing queued.
    if (res.status === 404 && action === "unsubs") return { items: [], more: false } as T;
    if (!res.ok) throw new Error(`climbOS cloud answered ${res.status}`);
    return (await res.json()) as T;
  }

  pull(limit: number) {
    return this.call<{ items: { id: number; token: string; at: number }[]; more: boolean }>("unsubs", { limit });
  }
  async ack(upTo: number) {
    await this.call("unsubs_ack", { upTo });
  }
}

export type OutreachLinksDeps = {
  db: Database;
  log: Log;
  team: () => Team | null;
  relayUrl: () => string;
  relay?: UnsubscribeRelay;
  /** The relay calls' fetch (the background window passes its own, through the shell). */
  fetchImpl?: typeof fetch;
};

export function outreachLinks(deps: OutreachLinksDeps) {
  let current: { key: string; links: PublicLinks | null } | null = null;
  /** Works out the team's link address (teamTag is async), once per team and relay. */
  const refresh = async (): Promise<PublicLinks | null> => {
    const team = deps.team();
    const base = deps.relayUrl().replace(/\/+$/, "");
    const key = team ? `${team.teamId}|${base}|${team.unsubscribeSecret.length}` : "";
    if (current?.key === key) return current.links;
    // Links must be https and signed with a long secret; a local test relay (http) means no links.
    const links = team && /^https:\/\//.test(base) && team.unsubscribeSecret.length >= 32 ? { secret: team.unsubscribeSecret, appUrl: `${base}/o/${await teamTag(team.teamId)}`, relay: true } : null;
    current = { key, links };
    return links;
  };
  const relay = deps.relay ?? new HttpUnsubscribeRelay(deps.team, deps.relayUrl, deps.fetchImpl);
  let running: Promise<UnsubscribePullSummary> | null = null;
  return {
    refresh,
    /** For the outreach engine: the links as last worked out (refresh runs at start and with each pull). */
    links: (): PublicLinks | null => current?.links ?? null,
    crontab: OUTREACH_LINKS_CRONTAB,
    tasks: {
      outreach_unsubscribes_pull: async () => {
        const links = await refresh();
        if (!links) return;
        running ??= runUnsubscribePull(deps.db, relay, links.secret, deps.log).finally(() => (running = null));
        await running;
      },
    },
  };
}
