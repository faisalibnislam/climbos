// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// A fetch whose connections can only reach addresses that passed the SSRF
// check. The check runs inside the DNS lookup undici uses to open the socket,
// so the address that was checked is the address that is connected to: a
// second, different DNS answer (DNS rebinding) never gets a connection.
// IP-literal URLs skip DNS; assertPublicUrl refuses private literals first.
// Same helper as packages/seo/src/pinned-fetch.ts.

import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

export class BlockedAddressError extends Error {
  override name = "BlockedAddressError";
}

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
