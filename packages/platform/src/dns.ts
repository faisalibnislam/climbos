// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// node:dns/promises for the Mac app's background window: the calls the
// packages make, answered by the shell (backend.ts; Rust, see
// src-tauri/src/net.rs). Errors carry Node's codes (ENOTFOUND, ENODATA,
// ETIMEOUT, ESERVFAIL), which callers check. Node resolves this module to
// dns.node.ts (the built-in).

import { netBackend, type LookupAddress, type MxRecord } from "./backend";
import { isIP } from "./net";

export type { LookupAddress, MxRecord };
type LookupOptions = { all?: boolean; verbatim?: boolean; family?: number | "IPv4" | "IPv6" };

const familyOf = (f: LookupOptions["family"]): 0 | 4 | 6 => (f === 4 || f === "IPv4" ? 4 : f === 6 || f === "IPv6" ? 6 : 0);

export function lookup(host: string, opts: LookupOptions & { all: true }): Promise<LookupAddress[]>;
export function lookup(host: string, opts?: LookupOptions): Promise<LookupAddress>;
export async function lookup(host: string, opts: LookupOptions = {}): Promise<LookupAddress | LookupAddress[]> {
  const literal = isIP(host);
  const found: LookupAddress[] = literal ? [{ address: host, family: literal }] : await netBackend().lookup(host, familyOf(opts.family));
  if (found.length === 0) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND", hostname: host });
  return opts.all ? found : found[0]!;
}

export class Resolver {
  private readonly timeoutMs: number;
  private readonly tries: number;
  constructor(opts: { timeout?: number; tries?: number } = {}) {
    this.timeoutMs = opts.timeout && opts.timeout > 0 ? opts.timeout : 5_000;
    this.tries = opts.tries && opts.tries > 0 ? opts.tries : 4;
  }
  private async q<T>(name: string, type: "MX" | "TXT" | "CNAME" | "A" | "AAAA"): Promise<T[]> {
    return (await netBackend().resolve(name, type, { timeoutMs: this.timeoutMs, tries: this.tries })) as T[];
  }
  resolveMx(name: string): Promise<MxRecord[]> {
    return this.q<MxRecord>(name, "MX");
  }
  resolveTxt(name: string): Promise<string[][]> {
    return this.q<string[]>(name, "TXT");
  }
  resolveCname(name: string): Promise<string[]> {
    return this.q<string>(name, "CNAME");
  }
  resolve4(name: string): Promise<string[]> {
    return this.q<string>(name, "A");
  }
  resolve6(name: string): Promise<string[]> {
    return this.q<string>(name, "AAAA");
  }
}

const shared = new Resolver();
export const resolveMx = (name: string) => shared.resolveMx(name);
export const resolveTxt = (name: string) => shared.resolveTxt(name);
export const resolveCname = (name: string) => shared.resolveCname(name);
export const resolve4 = (name: string) => shared.resolve4(name);
export const resolve6 = (name: string) => shared.resolve6(name);

/** `import { promises as dns } from "node:dns"`. */
export const promises = { lookup, Resolver, resolveMx, resolveTxt, resolveCname, resolve4, resolve6 };
