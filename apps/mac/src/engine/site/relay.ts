import type { RelayStatus, SiteRelay } from "../../../../worker/src/tasks/site-intent";
import { relayToken, type Team } from "../sync/team-core";

// The relay's website endpoints (apps/relay/src/site.ts) with the team's
// relay token, the same one sync uses: the relay records it at a site's first
// registration, so only this team's Macs can change, pull or remove the site.

export class HttpSiteRelay implements SiteRelay {
  constructor(
    private readonly team: () => Team | null,
    private readonly relayUrl: () => string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call<T>(siteKey: string, action: "register" | "pull" | "ack" | "status" | "remove", body: unknown): Promise<T> {
    const team = this.team();
    if (!team) throw new Error("This Mac isn't in a team yet.");
    const res = await this.fetchImpl(`${this.relayUrl().replace(/\/$/, "")}/v1/sites/${siteKey}/${action}`, {
      method: "POST",
      headers: { authorization: `Bearer ${await relayToken(team)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (action === "remove" && res.status === 404) return {} as T;
    if (!res.ok) throw new Error(res.status === 403 ? "Another team registered this site key." : `climbOS cloud answered ${res.status}`);
    return (await res.json()) as T;
  }

  async register(siteKey: string, config: Parameters<SiteRelay["register"]>[1]): Promise<void> {
    await this.call(siteKey, "register", config);
  }
  pull(siteKey: string, limit: number): Promise<{ events: unknown[]; more: boolean }> {
    return this.call(siteKey, "pull", { limit });
  }
  async ack(siteKey: string, upTo: number): Promise<void> {
    await this.call(siteKey, "ack", { upTo });
  }
  status(siteKey: string): Promise<RelayStatus> {
    return this.call(siteKey, "status", {});
  }
  async remove(siteKey: string): Promise<void> {
    await this.call(siteKey, "remove", {});
  }
}
