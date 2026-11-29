// Small HTTP helpers shared by the publishers and the OAuth flows. The
// package has no DOM or Node types, so encoding is done by hand here.

import type { Network } from "./rules";
import type { FetchLike, FetchResponse } from "./types";
import { PublishError } from "./types";

declare function setTimeout(callback: () => void, ms: number): unknown;

export const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** application/x-www-form-urlencoded body. Undefined values are left out. */
export function form(params: Record<string, string | number | boolean | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
}

export function query(params: Record<string, string | number | boolean | undefined>): string {
  const q = form(params);
  return q ? `?${q}` : "";
}

export function utf8Bytes(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return Uint8Array.from(out);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function base64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    out += b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    out += c === undefined ? "=" : B64[c & 63]!;
  }
  return out;
}

/** A multipart/form-data body with text fields and one file. */
export function multipart(
  fields: Record<string, string>,
  file: { name: string; filename: string; type: string; bytes: Uint8Array },
  boundary = "climbos-boundary-7d1f3a9c",
): { body: Uint8Array; contentType: string } {
  const parts: Uint8Array[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(utf8Bytes(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(
    utf8Bytes(`--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.type}\r\n\r\n`),
    file.bytes,
    utf8Bytes(`\r\n--${boundary}--\r\n`),
  );
  const total = parts.reduce((n, p) => n + p.length, 0);
  const body = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    body.set(p, at);
    at += p.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** The most useful error text a network sent back, without echoing tokens. */
export async function errorDetail(res: FetchResponse): Promise<string> {
  try {
    const body = (await res.json()) as Record<string, unknown>;
    const e = body.error as Record<string, unknown> | string | undefined;
    if (typeof e === "object" && e && typeof e.message === "string") return e.message;
    if (typeof body.message === "string") return body.message;
    if (typeof body.detail === "string") return body.detail;
    if (typeof body.error_description === "string") return body.error_description;
    if (typeof e === "string") return e;
    const errors = body.errors as { message?: string }[] | undefined;
    if (Array.isArray(errors) && errors[0]?.message) return errors[0].message;
  } catch {
    // No JSON body.
  }
  return "";
}

/** Takes tokens a network quoted back out of its error text (Meta's "EAA..." tokens, access_token= parameters, bearer tokens). */
export function scrubTokens(s: string): string {
  return s
    .replace(/\bEAA[A-Za-z0-9]{16,}/g, "[redacted]")
    .replace(/(access_token=)[^&\s"']+/gi, "$1[redacted]")
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, "$1[redacted]");
}

/** Throws a PublishError for a failed response, with a plain-English reason. */
export async function check(network: Network, label: string, res: FetchResponse): Promise<FetchResponse> {
  if (res.ok) return res;
  const detail = scrubTokens(await errorDetail(res)).slice(0, 300);
  const why =
    res.status === 401
      ? `${label} didn't accept the connection. Reconnect the account.`
      : `${label} said no (${res.status})${detail ? `: ${detail}` : "."}`;
  throw new PublishError(network, why, res.status);
}

export async function json<T>(network: Network, label: string, res: FetchResponse): Promise<T> {
  await check(network, label, res);
  return (await res.json()) as T;
}

/**
 * The largest media file climbOS will move for one post, whatever a network
 * allows. Kept well below the worker's memory: chunked uploads (X, LinkedIn
 * video) hold one chunk at a time, but a host that ignores Range requests and
 * the single-request uploads (Bluesky, images) hold the whole file.
 */
export const MAX_DOWNLOAD_BYTES = 150_000_000;

const mb = (n: number) => Math.round(n / 1_000_000);

/** "X videos must be 150 MB or smaller." */
export function tooLarge(network: Network, label: string, what: string, cap: number): PublishError {
  return new PublishError(network, `${label} ${what}s must be ${mb(cap)} MB or smaller.`);
}

const contentLength = (res: FetchResponse): number | undefined => {
  const raw = res.headers.get("content-length");
  if (raw == null || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

/** Drops a response body we won't read, so the connection is freed. */
async function discard(res: FetchResponse): Promise<void> {
  try {
    await res.body?.getReader().cancel();
  } catch {
    // Nothing to free.
  }
}

/**
 * Reads a body, never holding more than `cap` bytes: a declared length over
 * the cap is refused before reading, and a stream is stopped as soon as it
 * passes the cap. Without a stream (small test fakes) the body is read whole
 * and then checked; real fetch always has one.
 */
export async function readCapped(res: FetchResponse, cap: number, tooBig: () => PublishError): Promise<Uint8Array> {
  const declared = contentLength(res);
  if (declared !== undefined && declared > cap) {
    await discard(res);
    throw tooBig();
  }
  const reader = res.body?.getReader();
  if (reader) {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => {});
        throw tooBig();
      }
      chunks.push(value);
    }
    if (chunks.length === 1) return chunks[0]!;
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.byteLength;
    }
    return out;
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > cap) throw tooBig();
  return bytes;
}

const fileType = (res: FetchResponse, fallback: string) => res.headers.get("content-type")?.split(";")[0]?.trim() || fallback;
const shortUrl = (url: string) => url.split("?")[0];

/** Downloads a whole media file (images, and uploads that take one request), capped at MAX_DOWNLOAD_BYTES. */
export async function download(
  network: Network,
  label: string,
  f: FetchLike,
  url: string,
  maxBytes: number,
  what = "file",
  fallbackType = "image/jpeg",
) {
  const cap = Math.min(maxBytes, MAX_DOWNLOAD_BYTES);
  const res = await f(url, { method: "GET" });
  if (!res.ok) throw new PublishError(network, `Couldn't download ${shortUrl(url)} (${res.status}).`, res.status);
  const bytes = await readCapped(res, cap, () => tooLarge(network, label, what, cap));
  return { bytes, type: fileType(res, fallbackType) };
}

/** A media file read in byte ranges, so a chunked upload holds one chunk at a time. */
export interface MediaSource {
  /** The file's size in bytes. */
  total: number;
  /** Its content type, from the host. */
  type: string;
  /** False when the host ignored Range and the whole (capped) file is in memory. */
  ranged: boolean;
  /** Bytes start..end, both inclusive. */
  read(start: number, end: number): Promise<Uint8Array>;
}

/**
 * Opens a media file for a chunked upload. Asks for the first byte with a
 * Range request to learn the size (Content-Range) without downloading the
 * file; a file over the cap is refused there. A host that ignores Range
 * answers with the whole file, which is then read capped at the same limit.
 */
export async function openMedia(
  network: Network,
  label: string,
  f: FetchLike,
  url: string,
  maxBytes: number,
  what = "file",
  fallbackType = "application/octet-stream",
): Promise<MediaSource> {
  const cap = Math.min(maxBytes, MAX_DOWNLOAD_BYTES);
  const big = () => tooLarge(network, label, what, cap);
  const failed = (status: number) => new PublishError(network, `Couldn't download ${shortUrl(url)} (${status}).`, status);
  const res = await f(url, { method: "GET", headers: { range: "bytes=0-0" } });
  if (!res.ok) throw failed(res.status);
  const type = fileType(res, fallbackType);
  const total = res.status === 206 ? Number(/\/(\d+)\s*$/.exec(res.headers.get("content-range") ?? "")?.[1] ?? NaN) : NaN;

  if (res.status === 206 && Number.isSafeInteger(total) && total > 0) {
    await discard(res);
    if (total > cap) throw big();
    return {
      total,
      type,
      ranged: true,
      async read(start, end) {
        if (start < 0 || end < start || end >= total) throw new PublishError(network, `${label} asked for a part of the file that isn't there.`);
        const want = end - start + 1;
        const part = await f(url, { method: "GET", headers: { range: `bytes=${start}-${end}` } });
        if (!part.ok) throw failed(part.status);
        const whole = part.status === 200 && start === 0 && end === total - 1;
        if (part.status !== 206 && !whole) {
          await discard(part);
          throw new PublishError(network, `The host of ${shortUrl(url)} stopped answering partial downloads. Try again later.`);
        }
        const bytes = await readCapped(part, want, big);
        if (bytes.byteLength !== want) throw new PublishError(network, `Downloading ${shortUrl(url)} came back short. Try again later.`);
        return bytes;
      },
    };
  }

  // The host sent the whole file (it ignores Range) or a size we can't read: hold it, capped.
  if (res.status === 206) {
    await discard(res);
    const again = await f(url, { method: "GET" });
    if (!again.ok) throw failed(again.status);
    return wholeSource(network, label, await readCapped(again, cap, big), type);
  }
  return wholeSource(network, label, await readCapped(res, cap, big), type);
}

function wholeSource(network: Network, label: string, bytes: Uint8Array, type: string): MediaSource {
  return {
    total: bytes.byteLength,
    type,
    ranged: false,
    async read(start, end) {
      if (start < 0 || end < start || end >= bytes.byteLength) throw new PublishError(network, `${label} asked for a part of the file that isn't there.`);
      return bytes.subarray(start, end + 1);
    },
  };
}
