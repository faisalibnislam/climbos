import { randomBytes } from "node:crypto";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PGlite } from "@electric-sql/pglite";
import { Bonjour, type Browser, type Service } from "bonjour-service";
import { applyChanges, changesSince, myVector, type Change } from "./store";
import { open, pairingKey, pairingProof, seal, syncKey, teamTag, type PairingCodes, type Team } from "./team";

// Sync over the local network (docs/Plan.md 10.8): each Mac announces itself
// with Bonjour (_climbos._tcp), serves its change log to Macs of the same
// team, and pulls theirs. Everything on the wire is encrypted with the team
// key, so other computers on the network can't read or inject changes.

export type Peer = { deviceId: string; host: string; port: number; team: string };

export type LanEvents = {
  /** A pull from a peer applied changes (progress for the indicator). */
  onApplied?: (peer: string, applied: number, received: number) => void;
  log?: (msg: string) => void;
};

const SERVICE = "climbos";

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

function post(peer: { host: string; port: number }, path: string, body: string, timeoutMs = 15_000): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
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
}

type PullRequest = { from: string; vector: Record<string, string> };
type PullResponse = { changes: Change[]; more: boolean };

export class LanSync {
  private server: Server | null = null;
  private bonjour: Bonjour | null = null;
  private service: Service | null = null;
  private browser: Browser | null = null;
  readonly peers = new Map<string, Peer>();

  constructor(
    private readonly db: PGlite,
    private team: Team | null,
    private readonly codes: PairingCodes,
    private readonly deviceName: string,
    private readonly events: LanEvents = {},
  ) {}

  setTeam(team: Team) {
    this.team = team;
    this.republish();
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req)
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
    this.bonjour = new Bonjour();
    this.republish();
    this.browser = this.bonjour.find({ type: SERVICE }, (s) => this.seen(s));
    this.browser.on("down", (s: Service) => {
      const id = s.txt?.device as string | undefined;
      if (id) this.peers.delete(id);
    });
  }

  get port(): number {
    return (this.server?.address() as AddressInfo | null)?.port ?? 0;
  }

  private republish() {
    if (!this.bonjour || !this.server) return;
    this.service?.stop?.();
    this.service = this.bonjour.publish({
      name: `climbOS ${this.deviceName} ${randomBytes(2).toString("hex")}`,
      type: SERVICE,
      port: this.port,
      txt: { device: this.team?.deviceId ?? "", team: this.team ? teamTag(this.team.teamId) : "" },
    });
  }

  private seen(s: Service) {
    const device = s.txt?.device as string | undefined;
    if (!device || device === this.team?.deviceId) return;
    const host = s.addresses?.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? s.referer?.address ?? s.host;
    this.peers.set(device, { deviceId: device, host, port: s.port, team: String(s.txt?.team ?? "") });
  }

  /** Teammates currently visible on this network. */
  teammates(): Peer[] {
    if (!this.team) return [];
    const tag = teamTag(this.team.teamId);
    return [...this.peers.values()].filter((p) => p.team === tag);
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body: string }> {
    const body = await readBody(req);
    if (req.url === "/sync/pull" && this.team) {
      const key = syncKey(this.team);
      const ask = open<PullRequest>(key, body);
      const mine = ask.vector[this.team.deviceId];
      if (mine) await this.db.query("insert into climbos_sync.acks (peer, hlc) values ($1, $2) on conflict (peer) do update set hlc = greatest(climbos_sync.acks.hlc, excluded.hlc), at = now()", [ask.from, mine]);
      await this.db.query("insert into climbos_sync.seen (device_id) values ($1) on conflict (device_id) do update set at = now()", [ask.from]);
      const out = await changesSince(this.db, ask.vector);
      return { status: 200, body: seal(key, out satisfies PullResponse) };
    }
    if (req.url === "/pair" && this.team) {
      const ask = JSON.parse(body) as { nonce: string; deviceId: string; proof: string; name: string };
      const code = this.codes.check(ask.nonce, ask.deviceId, ask.proof);
      if (!code) return { status: 403, body: "" };
      await this.db.query("insert into climbos_team.devices (device_id, name, is_sender) values ($1, $2, false) on conflict (device_id) do update set name = excluded.name", [ask.deviceId, ask.name]);
      const { deviceId: _mine, ...shared } = this.team;
      return { status: 200, body: seal(pairingKey(code, ask.nonce), shared) };
    }
    return { status: 404, body: "" };
  }

  /** Pulls everything new from every teammate on the network. Returns how many changes were applied. */
  async pullAll(): Promise<{ peers: number; applied: number }> {
    if (!this.team) return { peers: 0, applied: 0 };
    const key = syncKey(this.team);
    let applied = 0;
    const peers = this.teammates();
    for (const p of peers) {
      try {
        for (let round = 0; round < 1000; round++) {
          const res = await post(p, "/sync/pull", seal(key, { from: this.team.deviceId, vector: await myVector(this.db) } satisfies PullRequest));
          if (res.status !== 200) break;
          const { changes, more } = open<PullResponse>(key, res.body);
          const n = await applyChanges(this.db, changes);
          applied += n;
          this.events.onApplied?.(p.deviceId, n, changes.length);
          if (!more) break;
        }
      } catch (e) {
        this.events.log?.(`sync with ${p.deviceId} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { peers: peers.length, applied };
  }

  /** Joins the team of a Mac on this network that is showing `code`. Returns the team's shared settings. */
  async pair(code: string, deviceId: string, waitMs = 10_000): Promise<Omit<Team, "deviceId">> {
    const t0 = Date.now();
    let lastError = "No climbOS Mac found on this network. Make sure it's open and on the same Wi-Fi.";
    while (Date.now() - t0 < waitMs) {
      for (const p of this.peers.values()) {
        const nonce = randomBytes(16).toString("base64url");
        try {
          const res = await post(p, "/pair", JSON.stringify({ nonce, deviceId, proof: pairingProof(code, nonce, deviceId), name: this.deviceName }));
          if (res.status === 200) return open<Omit<Team, "deviceId">>(pairingKey(code, nonce), res.body);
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
    this.browser?.stop();
    await new Promise<void>((r) => (this.bonjour ? this.bonjour.unpublishAll(() => r()) : r()));
    this.bonjour?.destroy();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
