// Outreach links from the Mac app: the link address is the team's relay (https
// only), and the relay client pulls and acknowledges with the team token.
import { describe, expect, it } from "vitest";
import { HttpUnsubscribeRelay, outreachLinks } from "./outreach-links";
import { relayToken, teamTag, type Team } from "./sync/team-core";

const team: Team = { teamId: "11111111-2222-4333-8444-555555555555", teamKey: Buffer.alloc(32, 7).toString("base64"), deviceId: "dev1", connectionsKey: "c", unsubscribeSecret: "s".repeat(43) };
const noDb = {} as never;
const log = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as never;

describe("outreach links", () => {
  it("points links at the team's https relay, and has none without a team or on a local http relay", async () => {
    const tag = await teamTag(team.teamId);
    let current: Team | null = null;
    let url = "https://sync.climbos.app/";
    const l = outreachLinks({ db: noDb, log, team: () => current, relayUrl: () => url });
    expect(await l.refresh()).toBeNull();
    current = team;
    expect(await l.refresh()).toEqual({ secret: team.unsubscribeSecret, appUrl: `https://sync.climbos.app/o/${tag}`, relay: true });
    expect(l.links()).toMatchObject({ appUrl: `https://sync.climbos.app/o/${tag}` });
    url = "http://127.0.0.1:8787";
    expect(await l.refresh()).toBeNull();
    expect(l.links()).toBeNull();
  });

  it("pulls and acknowledges with the team token, and treats a team the relay hasn't seen as empty", async () => {
    const calls: { url: string; auth: string | null; body: unknown }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
      if (url.endsWith("/unsubs") && calls.length === 1) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify(url.endsWith("/unsubs") ? { items: [{ id: 4, token: "t", at: 1 }], more: false } : { ok: true }), { status: 200 });
    }) as typeof fetch;
    const r = new HttpUnsubscribeRelay(() => team, () => "https://sync.example/", fetchImpl);
    expect(await r.pull(500)).toEqual({ items: [], more: false });
    expect(await r.pull(500)).toEqual({ items: [{ id: 4, token: "t", at: 1 }], more: false });
    await r.ack(4);
    const tag = await teamTag(team.teamId);
    expect(calls.map((c) => c.url)).toEqual([`https://sync.example/v1/teams/${tag}/unsubs`, `https://sync.example/v1/teams/${tag}/unsubs`, `https://sync.example/v1/teams/${tag}/unsubs_ack`]);
    expect(calls[0]!.auth).toBe(`Bearer ${await relayToken(team)}`);
    expect(calls[2]!.body).toEqual({ upTo: 4 });
  });
});
