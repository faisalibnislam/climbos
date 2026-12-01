import type { ShellClient, ShellEvent } from "../shell";

// Finding teammates' Macs on the local network (mDNS / DNS-SD). In the app the
// Tauri shell does it in Rust with the mdns-sd crate (src-tauri/src/mdns.rs):
// the engine asks it to announce this Mac and to browse, and found/lost events
// stream back. Tests use memoryMdns(), an in-process stand-in.
//
// Service type and TXT records are unchanged from the bonjour-service days
// (_climbos._tcp, txt: device, team), so old and new builds see each other.

/** A service to announce. `type` is the bare name ("climbos" for _climbos._tcp). */
export type MdnsService = { name: string; type: string; port: number; txt: Record<string, string> };

/** A service found on the network. `fullname` identifies it in a later `lost`. */
export type FoundService = { fullname: string; name: string; host: string; addresses: string[]; port: number; txt: Record<string, string> };

export type BrowseHandlers = { found: (s: FoundService) => void; lost: (fullname: string) => void };

export interface MdnsTransport {
  /** Announces this service, replacing anything this transport announced before. */
  announce(service: MdnsService): Promise<void>;
  /** Withdraws the announcement (sends goodbye packets). */
  stopAnnounce(): Promise<void>;
  /** Browses for a service type; returns a function that stops browsing. */
  browse(type: string, handlers: BrowseHandlers): Promise<() => Promise<void>>;
}

/** The Tauri shell's mDNS (Rust), over the engine's stdio. */
export function shellMdns(shell: ShellClient): MdnsTransport {
  return {
    async announce(service) {
      await shell.request("mdns.announce", service, 10_000);
    },
    async stopAnnounce() {
      await shell.request("mdns.stop_announce", {}, 10_000);
    },
    async browse(type, handlers) {
      const off = shell.on("mdns", (e: ShellEvent) => {
        if (e.type !== type) return;
        if (e.kind === "found") {
          handlers.found({
            fullname: String(e.fullname ?? ""),
            name: String(e.name ?? ""),
            host: String(e.host ?? ""),
            addresses: Array.isArray(e.addresses) ? e.addresses.map(String) : [],
            port: Number(e.port ?? 0),
            txt: (e.txt && typeof e.txt === "object" ? e.txt : {}) as Record<string, string>,
          });
        } else if (e.kind === "lost") handlers.lost(String(e.fullname ?? ""));
      });
      try {
        await shell.request("mdns.browse", { type }, 10_000);
      } catch (err) {
        off();
        throw err;
      }
      return async () => {
        off();
        await shell.request("mdns.stop_browse", { type }, 10_000).catch(() => undefined);
      };
    },
  };
}

/**
 * An in-process "network" for tests: every transport made from it sees the
 * others' announcements (and its own, like real mDNS), with addresses of 127.0.0.1.
 */
export function memoryMdns() {
  type Entry = { owner: number; fullname: string; service: MdnsService };
  const announced = new Map<string, Entry>();
  const browsers = new Set<{ type: string; handlers: BrowseHandlers }>();
  let next = 0;

  const found = (e: Entry): FoundService => ({ fullname: e.fullname, name: e.service.name, host: "localhost.local.", addresses: ["127.0.0.1"], port: e.service.port, txt: { ...e.service.txt } });
  const tell = (e: Entry, kind: "found" | "lost") => {
    for (const b of browsers) {
      if (b.type !== e.service.type) continue;
      if (kind === "found") b.handlers.found(found(e));
      else b.handlers.lost(e.fullname);
    }
  };

  return {
    transport(): MdnsTransport {
      const me = ++next;
      const withdraw = () => {
        for (const e of [...announced.values()]) {
          if (e.owner !== me) continue;
          announced.delete(e.fullname);
          tell(e, "lost");
        }
      };
      return {
        async announce(service) {
          withdraw();
          const e = { owner: me, fullname: `${service.name}._${service.type}._tcp.local.`, service };
          announced.set(e.fullname, e);
          tell(e, "found");
        },
        async stopAnnounce() {
          withdraw();
        },
        async browse(type, handlers) {
          const b = { type, handlers };
          browsers.add(b);
          for (const e of announced.values()) if (e.service.type === type) handlers.found(found(e));
          return async () => void browsers.delete(b);
        },
      };
    },
  };
}
