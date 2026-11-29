// Shared publisher types and errors (kept apart from the publishers so the
// network modules can import them without an import cycle).

import { RULES, type Network } from "./rules";
import type { Media } from "./validate";

export interface FetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
  /**
   * The body as a stream (real fetch always has one). Media downloads read
   * it chunk by chunk so a file over the cap is stopped, not buffered.
   * Optional so small fakes in tests can leave it out.
   */
  body?: {
    getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(reason?: unknown): Promise<void> };
  } | null;
}

export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array },
) => Promise<FetchResponse>;

export interface PostInput {
  text: string;
  media?: Media[];
  /** BCP-47 language tags, e.g. ["en"]. */
  langs?: string[];
}

/** The id recorded when a network accepted a post (2xx) but didn't say which post it made. */
export const UNKNOWN_POST_ID = "unknown";

export interface PublishResult {
  network: Network;
  /** The network's id for the post (an at:// URI on Bluesky), or UNKNOWN_POST_ID. */
  id: string;
  /** A link people can open, when the network gives one. */
  url?: string;
  /**
   * The network accepted the post but sent back no id. It went out: record
   * it as published and never post it again.
   */
  idUnknown?: true;
}

export interface Publisher {
  network: Network;
  publish(post: PostInput): Promise<PublishResult>;
}

export class NotConnectedError extends Error {
  readonly network: Network;
  constructor(network: Network) {
    super(`Posting to ${RULES[network].label} is not connected yet.`);
    this.name = "NotConnectedError";
    this.network = network;
  }
}

export class PublishError extends Error {
  readonly network: Network;
  readonly status?: number;
  constructor(network: Network, message: string, status?: number) {
    super(message);
    this.name = "PublishError";
    this.network = network;
    this.status = status;
  }
}

