import { randomBytes } from "node:crypto";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PGlite } from "@electric-sql/pglite";
import { LanCore, type LanEvents, type LanPost, type Peer } from "./lan-core";
import type { MdnsTransport } from "./mdns";
import { open, pairingKey, pairingProof, seal, type PairingCodes, type Team } from "./team";

// Sync over the local network in the Node engine: lan-core.ts does the work
// (discovery, the encrypted pull protocol); this adds a node:http server and
// client, and the old pairing codes. The background window runs the same core
// over the shell's Rust server and the HTTP plugin (src/window/lan.ts).

export type { Peer, LanEvents };

export type LanOptions = LanEvents & {
  /** Announces this Mac and finds the others (the app's shell; tests use memoryMdns). Without one, nobody is found. */
  mdns?: MdnsTransport | null;
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let s = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      s += c;
      if (s.length > 64 * 1024 * 1024) req.destroy(new Error("Too large"));
    });
    req.on("end", () => resolve(s));
    req.on("error", reject);
  });
}

export const nodePost: LanPost = (peer, path, body, timeoutMs = 15_000) =>
  new Promise((resolve, reject) => {
    const r = request({ host: peer.host, port: peer.port, path, method: "POST", headers: { "content-type": "text/plain" }, timeout: timeoutMs }, (res) => {
      let s = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (s += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: s }));
    });
    r.on("timeout", () => r.destroy(new Error("The other Mac didn't answer")));
    r.on("error", reject);
    r.end(body);
  });

export class LanSync {
  private server: Server | null = null;
  private readonly core: LanCore;

  constructor(
    private readonly db: PGlite,
    private team: Team | null,
    private readonly codes: PairingCodes,
    private readonly deviceName: string,
    events: LanOptions = {},
  ) {
    this.core = new LanCore(db, team, deviceName, { ...events, post: nodePost, extra: (path, body) => this.pairRequest(path, body) });
  }

  get peers(): Map<string, Peer> {
    return this.core.peers;
  }

  setTeam(team: Team) {
    this.team = team;
    this.core.setTeam(team);
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void readBody(req)
        .then((body) => this.core.handle(req.url ?? "/", body))
        .then(({ status, body }) => {
          res.writeHead(status, { "content-type": "text/plain" });
          res.end(body);
        })
        .catch(() => {
          res.writeHead(400);
          res.end();
        });
    });
    await new Promise<void>((r) => this.server!.listen(0, "0.0.0.0", r));
    await this.core.startDiscovery(this.port);
  }

  get port(): number {
    return (this.server?.address() as AddressInfo | null)?.port ?? 0;
  }

  teammates(): Peer[] {
    return this.core.teammates();
  }

  pullAll(): Promise<{ peers: number; applied: number }> {
    return this.core.pullAll();
  }

  /** The old pairing codes (people now join by signing in with Google). */
  private async pairRequest(path: string, body: string): Promise<{ status: number; body: string } | null> {
    if (path !== "/pair" || !this.team) return null;
    const ask = JSON.parse(body) as { nonce: string; deviceId: string; proof: string; name: string };
    const code = this.codes.check(ask.nonce, ask.deviceId, ask.proof);
    if (!code) return { status: 403, body: "" };
    await this.db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, $2, false) on conflict (device_id) do update set name = excluded.name", [ask.deviceId, ask.name]);
    const { deviceId: _mine, ...shared } = this.team;
    return { status: 200, body: await seal(await pairingKey(code, ask.nonce), shared) };
  }

  /** Joins the team of a Mac on this network that is showing `code`. Returns the team's shared settings. */
  async pair(code: string, deviceId: string, waitMs = 10_000): Promise<Omit<Team, "deviceId">> {
    const t0 = Date.now();
    let lastError = "No climbOS Mac found on this network. Make sure it's open and on the same Wi-Fi.";
    while (Date.now() - t0 < waitMs) {
      for (const p of this.core.peers.values()) {
        const nonce = randomBytes(16).toString("base64url");
        try {
          const res = await nodePost(p, "/pair", JSON.stringify({ nonce, deviceId, proof: pairingProof(code, nonce, deviceId), name: this.deviceName }));
          if (res.status === 200) return open<Omit<Team, "deviceId">>(await pairingKey(code, nonce), res.body);
          lastError = "That code didn't work. Check it, or ask for a new one.";
        } catch {
          // Try the next Mac.
        }
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(lastError);
  }

  async stop(): Promise<void> {
    await this.core.stopDiscovery();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
