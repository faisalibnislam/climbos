// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
// Shared by pinned-fetch.node.ts (Node) and pinned-fetch.ts (the background window).

export class BlockedAddressError extends Error {
  override name = "BlockedAddressError";
}

export class PinnedAddressError extends Error {
  override name = "PinnedAddressError";
}

/** One webhook POST to an address that was already checked (packages/webhooks). */
export type PinnedPost = {
  url: URL;
  /** The checked address to connect to. */
  address: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  maxBodyBytes: number;
};

export type PinnedPostResponse = { status: number };

/** Sends the request; rejects with a TimeoutError or a connection error. */
export type PostTransport = (req: PinnedPost) => Promise<PinnedPostResponse>;
