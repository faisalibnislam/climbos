import type { PGlite } from "@electric-sql/pglite";
import type { FoundService, MdnsTransport } from "./mdns";
import { applyChanges, changesSince, myVector, type Change } from "./store";
import { hex, open, randomBytes, seal, syncKey, teamTag, type Team } from "./team-core";

// Sync over the local network (docs/Plan.md 10.8), without the transport:
// each Mac announces itself over mDNS (_climbos._tcp), serves its change log
// to Macs of the same team, and pulls theirs. Everything on the wire is
// encrypted with the team key, so other computers on the network can't read
// or inject changes. The HTTP server and client are injected: node:http in
// the Node engine (lan.ts), and in the background window the shell's small
// Rust server plus the HTTP plugin (src/window/lan.ts), so both speak the
// same protocol and find each other.

export type Peer = { deviceId: string; host: string; port: number; team: string };

export type LanEvents = {
  /** A pull from a peer applied changes (progress for the indicator). */
  onApplied?: (peer: string, applied: number, received: number) => void;
  log?: (msg: string) => void;
  /** Sync is paused on this Mac (the sync center): teammates' pulls are turned away until it resumes. */
  paused?: () => boolean;
};

/** POSTs a text body to a teammate; resolves with the status and text answer. */
export type LanPost = (peer: { host: string; port: number }, path: string, body: string, timeoutMs?: number) => Promise<{ status: number; body: string }>;

/** Answers requests other than /sync/pull (the Node engine's old pairing). */
export type LanExtraHandler = (path: string, body: string) => Promise<{ status: number; body: string } | null>;

export type LanCoreOptions = LanEvents & {
  /** Announces this Mac and finds the others (the app's shell; tests use memoryMdns). Without one, nobody is found. */
  mdns?: MdnsTransport | null;
  post: LanPost;
  extra?: LanExtraHandler;
};

export const LAN_SERVICE = "climbos";

type PullRequest = { from: string; vector: Record<string, string> };
type PullResponse = { changes: Change[]; more: boolean };

export class LanCore {
  private stopBrowse: (() => Promise<void>) | null = null;
  /** Announcements go out one at a time, in order. */
  private announcing: Promise<void> = Promise.resolve();
  /** mDNS full name → device, so a "lost" removes the right peer. */
  private readonly names = new Map<string, string>();
  readonly peers = new Map<string, Peer>();
  /** The team's public tag (computed when the team is set). */
  private tag: string | null = null;
  private tagReady: Promise<void> = Promise.resolve();
  private listeningPort = 0;

  constructor(
    private readonly db: PGlite,
    private team: Team | null,
    private readonly deviceName: string,
    private readonly opts: LanCoreOptions,
  ) {
    this.computeTag();
  }

  private computeTag() {
    const team = this.team;
    this.tagReady = team ? teamTag(team.teamId).then((t) => void (this.tag = this.team === team ? t : this.tag)) : Promise.resolve(void (this.tag = null));
  }

  setTeam(team: Team) {
    this.team = team;
    this.computeTag();
    this.republish();
  }

  get port(): number {
    return this.listeningPort;
  }

  /** Starts discovery once the server listens on `port`. */
  async startDiscovery(port: number): Promise<void> {
    this.listeningPort = port;
    const mdns = this.opts.mdns;
    if (!mdns) {
      this.opts.log?.("local network discovery is off (no mDNS); syncing through the cloud only");
      return;
    }
    this.republish();
    try {
      this.stopBrowse = await mdns.browse(LAN_SERVICE, {
        found: (s) => this.seen(s),
        lost: (fullname) => {
          const id = this.names.get(fullname);
          this.names.delete(fullname);
          if (id && ![...this.names.values()].includes(id) && this.peers.delete(id)) this.opts.log?.(`Mac ${id} left the network`);
        },
      });
    } catch (e) {
      this.opts.log?.(`couldn't look for other Macs on this network: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private republish() {
    const mdns = this.opts.mdns;
    if (!mdns || !this.listeningPort) return;
    this.announcing = this.announcing
      .then(() => this.tagReady)
      .then(() =>
        mdns.announce({
          name: `climbOS ${this.deviceName} ${hex(randomBytes(2))}`,
          type: LAN_SERVICE,
          port: this.listeningPort,
          txt: { device: this.team?.deviceId ?? "", team: this.team ? (this.tag ?? "") : "" },
        }),
      )
      .catch((e: unknown) => this.opts.log?.(`couldn't announce this Mac on the network: ${e instanceof Error ? e.message : String(e)}`));
  }

  private seen(s: FoundService) {
    const device = s.txt?.device;
    if (!device || device === this.team?.deviceId) return;
    const host = s.addresses.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? s.addresses[0] ?? s.host;
    if (!host || !s.port) return;
    this.names.set(s.fullname, device);
    if (!this.peers.has(device)) this.opts.log?.(`found Mac ${device} at ${host}:${s.port}`);
    this.peers.set(device, { deviceId: device, host, port: s.port, team: String(s.txt?.team ?? "") });
  }

  /** Teammates currently visible on this network. */
  teammates(): Peer[] {
    if (!this.team || !this.tag) return [];
    return [...this.peers.values()].filter((p) => p.team === this.tag);
  }

  /** Answers one request from a teammate (the server's whole job). */
  async handle(path: string, body: string): Promise<{ status: number; body: string }> {
    if (path === "/sync/pull" && this.team) {
      if (this.opts.paused?.()) return { status: 503, body: "" };
      const key = await syncKey(this.team);
      const ask = await open<PullRequest>(key, body);
      const mine = ask.vector[this.team.deviceId];
      if (mine) await this.db.query("insert into climbos_sync.acks (peer, hlc) values ($1, $2) on conflict (peer) do update set hlc = greatest(climbos_sync.acks.hlc, excluded.hlc), at = now()", [ask.from, mine]);
      await this.db.query("insert into climbos_sync.seen (device_id) values ($1) on conflict (device_id) do update set at = now()", [ask.from]);
      const out = await changesSince(this.db, ask.vector);
      return { status: 200, body: await seal(key, out satisfies PullResponse) };
    }
    const extra = await this.opts.extra?.(path, body);
    return extra ?? { status: 404, body: "" };
  }

  /** Pulls everything new from every teammate on the network. Returns how many changes were applied. */
  async pullAll(): Promise<{ peers: number; applied: number }> {
    if (!this.team) return { peers: 0, applied: 0 };
    await this.tagReady;
    const key = await syncKey(this.team);
    let applied = 0;
    const peers = this.teammates();
    for (const p of peers) {
      try {
        for (let round = 0; round < 1000; round++) {
          const res = await this.opts.post(p, "/sync/pull", await seal(key, { from: this.team.deviceId, vector: await myVector(this.db) } satisfies PullRequest));
          if (res.status !== 200) break;
          const { changes, more } = await open<PullResponse>(key, res.body);
          const n = await applyChanges(this.db, changes);
          applied += n;
          this.opts.onApplied?.(p.deviceId, n, changes.length);
          if (!more) break;
        }
      } catch (e) {
        this.opts.log?.(`sync with ${p.deviceId} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { peers: peers.length, applied };
  }

  /** Stops discovery and withdraws the announcement. */
  async stopDiscovery(): Promise<void> {
    const stopBrowse = this.stopBrowse;
    this.stopBrowse = null;
    await stopBrowse?.().catch(() => undefined);
    await this.announcing;
    if (this.opts.mdns && this.listeningPort) await this.opts.mdns.stopAnnounce().catch(() => undefined);
  }
}
