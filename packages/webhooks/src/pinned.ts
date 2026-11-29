// Sends one webhook POST over HTTPS to an address that was already checked,
// so a second DNS answer (DNS rebinding) can't send it somewhere private.
// node:https with a `lookup` that only ever returns the pinned address: the
// TLS certificate is still checked against the host name in the URL.
// Redirects are never followed, and at most maxBodyBytes of the answer is read.

import { request } from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";

export type PinnedRequest = {
  url: URL;
  /** The checked address to connect to. */
  address: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  maxBodyBytes: number;
};

export type PinnedResponse = { status: number };

/** Sends the request; rejects with a TimeoutError or a connection error. */
export type Transport = (req: PinnedRequest) => Promise<PinnedResponse>;

export class PinnedAddressError extends Error {
  override name = "PinnedAddressError";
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
export function pinnedHttpsTransport(allowed: (ip: string) => boolean): Transport {
  return (req) =>
    new Promise<PinnedResponse>((resolve, reject) => {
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
