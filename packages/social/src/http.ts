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

/** Throws a PublishError for a failed response, with a plain-English reason. */
export async function check(network: Network, label: string, res: FetchResponse): Promise<FetchResponse> {
  if (res.ok) return res;
  const detail = (await errorDetail(res)).slice(0, 300);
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

/** climbOS never holds more than this in memory for one upload, whatever a network allows. */
export const MAX_DOWNLOAD_BYTES = 1_000_000_000;

/** Downloads a media file for upload. */
export async function download(network: Network, label: string, f: FetchLike, url: string, maxBytes: number) {
  const cap = Math.min(maxBytes, MAX_DOWNLOAD_BYTES);
  const tooBig = () => new PublishError(network, `${label} files must be ${Math.round(cap / 1_000_000)} MB or smaller.`);
  const res = await f(url, { method: "GET" });
  if (!res.ok) throw new PublishError(network, `Couldn't download ${url.split("?")[0]} (${res.status}).`, res.status);
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > cap) throw tooBig();
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > cap) throw tooBig();
  return { bytes, type: res.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg" };
}
