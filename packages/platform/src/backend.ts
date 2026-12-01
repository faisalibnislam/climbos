// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
//
// What the shims can't do in a web view (DNS, a fetch that connects only to a
// checked address) is answered by whoever hosts them: the Mac app's background
// window sets these once at start-up to its shell's Rust commands
// (apps/mac/src/window/platform-net.ts). Node never uses them: it resolves
// dns.ts and pinned-fetch.ts to its own built-ins.

export type LookupAddress = { address: string; family: 4 | 6 };
export type MxRecord = { exchange: string; priority: number };

export type DnsBackend = {
  /** The system resolver (getaddrinfo), like Node's dns.lookup: hosts file, VPN and split DNS included. */
  lookup(host: string, family: 0 | 4 | 6): Promise<LookupAddress[]>;
  /** DNS queries, like Node's dns.resolve*: the resolvers in /etc/resolv.conf. */
  resolve(name: string, type: "MX" | "TXT" | "CNAME" | "A" | "AAAA", opts: { timeoutMs: number; tries: number }): Promise<unknown[]>;
};

export type PinnedRequest = {
  url: string;
  /** The checked address to connect to; the name is kept for TLS and the Host header. */
  address: string;
  method: string;
  headers: [string, string][];
  body: Uint8Array | null;
  timeoutMs: number;
  maxBytes: number;
  /** Refuse the connection if `address` is private, loopback or link-local (a second check, in Rust). */
  refusePrivate: boolean;
};

export type PinnedResponse = { status: number; statusText: string; headers: [string, string][]; body: Uint8Array; url: string };

export type NetBackend = DnsBackend & {
  fetchPinned(req: PinnedRequest, signal?: AbortSignal): Promise<PinnedResponse>;
  /** A TLS handshake with a public host, reading its certificate (tls.ts); optional for hosts without one. */
  tlsPeer?(host: string, port: number, timeoutMs: number): Promise<import("./tls-types").PeerCertificateResult>;
  /** One SMTP send or sign-in check (mail.ts); errors are JSON with nodemailer's fields. */
  mailSmtp?(req: Record<string, unknown>): Promise<unknown>;
  /** One IMAP operation on a session the shell keeps (mail.ts). */
  mailImap?(req: Record<string, unknown>): Promise<unknown>;
};

let backend: NetBackend | null = null;

export function setNetBackend(b: NetBackend | null): void {
  backend = b;
}

export function netBackend(): NetBackend {
  if (!backend) throw Object.assign(new Error("No network backend: the background window sets one at start-up (platform-net.ts)."), { code: "ENOTSUP" });
  return backend;
}
