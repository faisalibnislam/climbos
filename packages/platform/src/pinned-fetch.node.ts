// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// Fetches that can only reach addresses that passed the SSRF check, where Node
// runs: the check runs inside the DNS lookup undici (or node:https) uses to open
// the socket, so the address that was checked is the address that is connected
// to: a second, different DNS answer (DNS rebinding) never gets a connection.
// IP-literal URLs skip DNS; callers refuse private literals first. Moved here
// from packages/leads, packages/seo and packages/webhooks (they re-export it);
// the background window gets pinned-fetch.ts, the same through the shell.

import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { BlockedAddressError, PinnedAddressError, type PinnedPost, type PinnedPostResponse, type PostTransport } from "./pinned-types";

export { BlockedAddressError, PinnedAddressError, type PinnedPost, type PinnedPostResponse, type PostTransport };

type LookupOptions = { all?: boolean; family?: number | string };
type LookupCallback = (err: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void;
/**
 * A `lookup` for net/tls connect that resolves the name, refuses it unless
 * every address is allowed (and fails closed when DNS fails), and hands back
 * only the checked addresses.
 */
export function guardedLookup(allowed: (ip: string) => boolean): LookupFunction {
  return ((hostname: string, options: LookupOptions | number | LookupCallback, callback?: LookupCallback) => {
    const cb = (typeof options === "function" ? options : callback) as LookupCallback;
    const opts: LookupOptions = typeof options === "object" && options !== null ? options : {};
    const family = opts.family === "IPv4" ? 4 : opts.family === "IPv6" ? 6 : typeof opts.family === "number" ? opts.family : 0;
    dnsLookup(hostname, { all: true, verbatim: true, family }, (err, addresses) => {
      if (err) return cb(err);
      if (addresses.length === 0 || addresses.some((a) => !allowed(a.address))) {
        return cb(new BlockedAddressError(`${hostname} resolves to a private or internal address`));
      }
      if (opts.all) cb(null, addresses);
      else cb(null, addresses[0]!.address, addresses[0]!.family);
    });
  }) as LookupFunction;
}

/** A fetch that only ever connects to addresses `allowed` accepts. */
export function pinnedFetch(allowed: (ip: string) => boolean): typeof fetch {
  const dispatcher = new Agent({ connect: { lookup: guardedLookup(allowed) } });
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    undiciFetch(input as never, { ...(init as object), dispatcher } as never)) as unknown as typeof fetch;
}

/**
 * A lookup that answers with `address` only, after checking it again with
 * `allowed`. Exported for tests.
 */
export function pinnedLookup(address: string, allowed: (ip: string) => boolean): LookupFunction {
  const family = isIP(address);
  return ((_hostname: string, options: { all?: boolean } | number | undefined, callback?: unknown) => {
    const cb = (typeof options === "function" ? options : callback) as (
      err: Error | null,
      address?: string | { address: string; family: number }[],
      family?: number,
    ) => void;
    const all = typeof options === "object" && options !== null && options.all === true;
    if (family === 0 || !allowed(address)) {
      cb(new PinnedAddressError("The webhook address isn't allowed."));
      return;
    }
    if (all) cb(null, [{ address, family }]);
    else cb(null, address, family);
  }) as LookupFunction;
}

/** The real transport: node:https, pinned to the checked address. */
export function pinnedHttpsTransport(allowed: (ip: string) => boolean): PostTransport {
  return (req) =>
    new Promise<PinnedPostResponse>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const r = request(
        {
          protocol: "https:",
          hostname: req.url.hostname.replace(/^\[|\]$/g, ""),
          port: req.url.port || 443,
          path: `${req.url.pathname}${req.url.search}`,
          method: "POST",
          headers: { ...req.headers, "content-length": String(Buffer.byteLength(req.body)) },
          lookup: pinnedLookup(req.address, allowed),
          // No shared pool: every delivery connects to its own checked address.
          agent: false,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          let read = 0;
          res.on("data", (chunk: Buffer) => {
            read += chunk.length;
            if (read >= req.maxBodyBytes) {
              // Enough: the answer's content is ignored anyway.
              res.destroy();
              finish(() => resolve({ status }));
            }
          });
          res.on("end", () => finish(() => resolve({ status })));
          res.on("close", () => finish(() => resolve({ status })));
          res.on("error", () => finish(() => resolve({ status })));
        },
      );
      const timer = setTimeout(() => {
        const e = new Error("The endpoint didn't answer in time.");
        e.name = "TimeoutError";
        r.destroy(e);
        finish(() => reject(e));
      }, req.timeoutMs);
      r.on("error", (e) => finish(() => reject(e)));
      r.end(req.body);
    });
}

/** A fetch that waits up to `connectTimeoutMs` for the connection (Node's default gives up after 10 s). */
export function patientFetch(connectTimeoutMs: number): typeof fetch {
  const dispatcher = new Agent({ connect: { timeout: connectTimeoutMs } });
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => undiciFetch(input as never, { ...(init as object), dispatcher } as never)) as unknown as typeof fetch;
}
