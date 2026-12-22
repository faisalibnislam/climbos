// Web Crypto helpers. Convex's default runtime has no node:crypto.
import { ConvexError } from "convex/values";

const enc = new TextEncoder();
const dec = new TextDecoder();

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** A problem to show the person, with a code for programs. */
export function fail(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

export function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} isn't set`);
  return value;
}

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));
export const randomToken = (n = 32) => b64url(bytes(n));

export async function sha256(s: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
}

async function hmacBytes(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>, hash: "SHA-256" | "SHA-1"): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}
/** For short codes: the key stops anyone who reads the table from trying every code. */
export async function hmac(s: string): Promise<string> {
  return b64url(await hmacBytes(fromB64(env("SEAL_KEY")), enc.encode(s), "SHA-256"));
}

/** Compares without giving away where two strings differ. */
export function same(a: string, b: string): boolean {
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ (y[i] ?? 0);
  return diff === 0;
}

/** A website as its tests and its project store it: lower case, without "www.". */
export const normHost = (host: string) => host.trim().toLowerCase().replace(/^www\./, "");
/** What one connection counts as for a limit. A home or office gets a whole IPv6 /64, so its addresses count as one. */
export function netOf(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip.replace(/^::ffff:/i, "");
  const [head = "", tail] = ip.toLowerCase().split("::"), a = head.split(":").filter(Boolean), b = (tail ?? "").split(":").filter(Boolean);
  const all = tail === undefined ? a : [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return `${all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
export const normEmail = (e: string) => e.trim().toLowerCase();
export const isEmail = (e: string) => e.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(e);

async function sealKey(): Promise<CryptoKey> {
  const key = fromB64(env("SEAL_KEY"));
  if (key.length !== 32) throw new Error("SEAL_KEY must be 32 bytes, base64");
  return crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
}
/** AES-256-GCM. `bound` ties the text to its owner, so a row can't be copied to another one. */
export async function seal(plain: string, bound: string): Promise<string> {
  const iv = bytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(bound) }, await sealKey(), enc.encode(plain));
  return `${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
}
export async function unseal(sealed: string, bound: string): Promise<string> {
  const [iv, ct] = sealed.split(".");
  if (!iv || !ct) throw new Error("Malformed secret");
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv), additionalData: enc.encode(bound) }, await sealKey(), fromB64(ct)));
}

// Authenticator codes: RFC 6238, SHA-1, 30 seconds, 6 digits, which every authenticator app supports.

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(data: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const b of data) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  return bits ? out + BASE32[(value << (5 - bits)) & 31] : out;
}
function fromBase32(s: string): Uint8Array<ArrayBuffer> {
  const out: number[] = [];
  let bits = 0, value = 0;
  for (const c of s) {
    value = (value << 5) | BASE32.indexOf(c);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
    value &= (1 << bits) - 1;
  }
  return new Uint8Array(out);
}
export async function totpAt(secret: string, step: number): Promise<string> {
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, BigInt(step));
  const mac = await hmacBytes(fromBase32(secret), counter, "SHA-1");
  const at = mac[19]! & 15;
  const n = ((mac[at]! & 127) << 24) | (mac[at + 1]! << 16) | (mac[at + 2]! << 8) | mac[at + 3]!;
  return String(n % 1_000_000).padStart(6, "0");
}
/** The 30-second step a code belongs to, one step either way, or null. Steps up to `after` were used already. */
export async function totpStep(secret: string, code: string, now: number, after = -1): Promise<number | null> {
  const current = Math.floor(now / 30_000);
  let found: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    if (same(await totpAt(secret, step), code) && step > after) found = step;
  }
  return found;
}

/** A 6-digit code with no bias. */
export function sixDigits(): string {
  for (;;) {
    const n = new DataView(bytes(4).buffer).getUint32(0);
    if (n < 4_294_000_000) return String(n % 1_000_000).padStart(6, "0");
  }
}
/** Ten characters without look-alikes, shown as xxxxx-xxxxx. 50 bits. */
export function recoveryCode(): string {
  const letters = "abcdefghijkmnpqrstuvwxyz23456789"; // 32: no l, o, 0 or 1
  const s = [...bytes(10)].map((b) => letters[b & 31]!).join("");
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
export const plainRecovery = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Standard Webhooks: base64 HMAC-SHA256 of "id.timestamp.body". */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const mac = await hmacBytes(fromB64(secret.replace(/^whsec_/, "")), enc.encode(`${id}.${timestamp}.${body}`), "SHA-256");
  return `v1,${btoa(String.fromCharCode(...mac))}`;
}

/** The text between limits, or a clear refusal. */
export function text(value: string, name: string, max: number, min = 1): string {
  const t = value.trim();
  if (t.length < min) fail("invalid", `${name} is missing.`);
  if (t.length > max) fail("invalid", `${name} is too long. Use ${max} characters or fewer.`);
  return t;
}

// Passwords: PBKDF2 with the number of rounds OWASP recommends, then HMAC with a key that isn't in the database.
const ROUNDS = 600_000;
async function stretch(password: string, salt: Uint8Array<ArrayBuffer>, rounds: number) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  return await hmac(`password:${b64url(new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, key, 256)))}`);
}
export async function hashPassword(password: string) { const salt = bytes(16); return `${ROUNDS}.${b64url(salt)}.${await stretch(password, salt, ROUNDS)}`; }
/** Does the same work when there is nothing to compare with, so the time taken says nothing. */
export async function checkPassword(password: string, kept: string | null) {
  const [rounds, salt, hash] = kept?.split(".") ?? [];
  const now = await stretch(password, salt ? fromB64(salt) : bytes(16), Number(rounds) || ROUNDS);
  return Boolean(hash) && same(now, hash!);
}
