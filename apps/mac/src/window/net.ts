import { fetch as pluginFetch } from "@tauri-apps/plugin-http";
import type { BrowseHandlers, MdnsTransport } from "../engine/sync/mdns";
import { shell } from "./shell";

// The network for the background window: Tauri's HTTP plugin (the relay at
// sync.climbos.app, the sign-in service, teammates' Macs on the local network;
// a webview's own fetch would be held to the page's origin rules), and stage 1's
// Rust mDNS with its events.

/** fetch through the HTTP plugin (Rust's reqwest), with the same interface as fetch. */
export const netFetch: typeof fetch = (input, init) => pluginFetch(input, init);

type MdnsEvent = { topic: "mdns"; kind: "found" | "lost"; type: string; fullname?: string; name?: string; host?: string; addresses?: string[]; port?: number; txt?: Record<string, string> };

/** The shell's mDNS (src-tauri/src/mdns.rs) for the window. */
export function windowMdns(): MdnsTransport {
  return {
    async announce(service) {
      await shell.mdns("announce", service);
    },
    async stopAnnounce() {
      await shell.mdns("stop_announce", {});
    },
    async browse(type, handlers: BrowseHandlers) {
      const off = await shell.on<MdnsEvent>("climbos://mdns", (e) => {
        if (e.type !== type) return;
        if (e.kind === "found") {
          handlers.found({ fullname: e.fullname ?? "", name: e.name ?? "", host: e.host ?? "", addresses: e.addresses ?? [], port: e.port ?? 0, txt: e.txt ?? {} });
        } else handlers.lost(e.fullname ?? "");
      });
      try {
        await shell.mdns("browse", { type });
      } catch (err) {
        off();
        throw err;
      }
      return async () => {
        off();
        await shell.mdns("stop_browse", { type }).catch(() => undefined);
      };
    },
  };
}
