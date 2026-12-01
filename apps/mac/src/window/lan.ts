import type { PGlite } from "@electric-sql/pglite";
import { LanCore, type LanEvents, type Peer } from "../engine/sync/lan-core";
import type { Team } from "../engine/sync/team-core";
import { netFetch, windowMdns } from "./net";
import { shell, type HttpEvent } from "./shell";

// Sync over the local network from the background window: lan-core.ts (the
// same protocol as the Node engine, so 1.0 Macs and windows sync together),
// served by the shell's small Rust server (a webview can't listen on a port)
// and pulled with the HTTP plugin.

export class WindowLan {
  private readonly core: LanCore;
  private port = 0;
  private off: (() => void) | null = null;

  constructor(db: PGlite, team: Team | null, deviceName: string, events: LanEvents & { mdns: boolean }) {
    this.core = new LanCore(db, team, deviceName, {
      ...events,
      mdns: events.mdns ? windowMdns() : null,
      post: async (peer, path, body, timeoutMs = 15_000) => {
        const res = await netFetch(`http://${peer.host.includes(":") ? `[${peer.host}]` : peer.host}:${peer.port}${path}`, {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        return { status: res.status, body: await res.text() };
      },
    });
  }

  get peers(): Map<string, Peer> {
    return this.core.peers;
  }

  setTeam(team: Team) {
    this.core.setTeam(team);
  }

  async start(): Promise<void> {
    this.off = await shell.on<HttpEvent>("climbos://lan", (req) => {
      void this.core
        .handle(req.path, req.body)
        .catch(() => ({ status: 400, body: "" }))
        .then((out) => shell.httpReply(req.id, out.status, out.body));
    });
    this.port = await shell.lanListen();
    await this.core.startDiscovery(this.port);
  }

  teammates(): Peer[] {
    return this.core.teammates();
  }

  pullAll(): Promise<{ peers: number; applied: number }> {
    return this.core.pullAll();
  }

  async stop(): Promise<void> {
    await this.core.stopDiscovery();
    this.off?.();
    if (this.port) await shell.lanStop(this.port).catch(() => undefined);
  }
}
