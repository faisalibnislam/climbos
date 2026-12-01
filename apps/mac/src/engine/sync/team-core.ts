// The team and its encryption, in plain Web Crypto so the same code runs in
// the Node engine and in the app's background window (docs/mac-architecture-plan.md
// stage 3). The wire formats are the ones the Node engine has always used
// (AES-256-GCM as iv | tag | ciphertext in base64, HKDF-SHA-256 keys), so
// Macs on either build, and the relay's stored changes, read each other.
//
// Node-only pieces (team.json on disk, the old pairing codes) are in team.ts.

export type Team = {
  teamId: string;
  /** 32 bytes, base64. Encrypts sync traffic; only the team's Macs hold it. */
  teamKey: string;
  deviceId: string;
  /** Shared so every Mac can open connections the others sealed (the web app's CONNECTIONS_KEY) and verify unsubscribe links. */
  connectionsKey: string;
  unsubscribeSecret: string;
  /** The team's sync relay (always used alongside the local network). */
  relayUrl?: string;
};

const subtle = () => globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

// ---------------------------------------------------------------- bytes

/** Standard base64 (with padding). */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const s = atob(text.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, ""));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** base64url without padding (what Node's "base64url" encoding writes). */
export const toBase64Url = (bytes: Uint8Array) => toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const randomBytes = (n: number): Uint8Array<ArrayBuffer> => globalThis.crypto.getRandomValues(new Uint8Array(n));

export const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256(data: string | Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest("SHA-256", typeof data === "string" ? te.encode(data) : (data as Uint8Array<ArrayBuffer>)));
}

export async function hmacSha256(key: string | Uint8Array, data: string): Promise<Uint8Array> {
  const k = await subtle().importKey("raw", (typeof key === "string" ? te.encode(key) : key) as Uint8Array<ArrayBuffer>, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle().sign("HMAC", k, te.encode(data)));
}

/** Compares without leaking where two values differ. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

/** HKDF-SHA-256 to 32 bytes; salt and info as UTF-8 (like Node's hkdfSync with strings). */
export async function hkdf32(secret: string | Uint8Array, salt: string, info: string): Promise<Uint8Array> {
  const k = await subtle().importKey("raw", (typeof secret === "string" ? te.encode(secret) : secret) as Uint8Array<ArrayBuffer>, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: te.encode(salt), info: te.encode(info) }, k, 256));
}

// ---------------------------------------------------------------- the team

export function newTeam(deviceId: string, connectionsKey: string, unsubscribeSecret: string, relayUrl?: string): Team {
  return { teamId: globalThis.crypto.randomUUID(), teamKey: toBase64(randomBytes(32)), deviceId, connectionsKey, unsubscribeSecret, ...(relayUrl ? { relayUrl } : {}) };
}

export function newDeviceId(): string {
  return hex(randomBytes(8));
}

/** A short public tag for the team in network announcements and relay addresses (not the id itself). */
export async function teamTag(teamId: string): Promise<string> {
  return hex(await sha256(`climbos-team:${teamId}`)).slice(0, 12);
}

/** An AES-256-GCM key for seal/open. */
export type SealKey = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>;

async function aesKey(raw: Uint8Array): Promise<SealKey> {
  return subtle().importKey("raw", raw as Uint8Array<ArrayBuffer>, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(key: SealKey, value: unknown): Promise<string> {
  const iv = randomBytes(12);
  const out = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv }, key, te.encode(JSON.stringify(value))));
  // Web Crypto puts the 16-byte tag last; the wire format has it right after the iv.
  const data = out.subarray(0, out.length - 16);
  const tag = out.subarray(out.length - 16);
  const sealed = new Uint8Array(12 + 16 + data.length);
  sealed.set(iv, 0);
  sealed.set(tag, 12);
  sealed.set(data, 28);
  return toBase64(sealed);
}

export async function open<T>(key: SealKey, sealed: string): Promise<T> {
  const buf = fromBase64(sealed);
  if (buf.length < 28) throw new Error("Unsupported state or unable to authenticate data");
  const joined = new Uint8Array(buf.length - 12);
  joined.set(buf.subarray(28), 0);
  joined.set(buf.subarray(12, 28), buf.length - 28);
  const plain = await subtle().decrypt({ name: "AES-GCM", iv: buf.subarray(0, 12) }, key, joined);
  return JSON.parse(td.decode(plain)) as T;
}

const keys = new Map<string, Promise<SealKey>>();

/** The key that encrypts sync traffic (cached per team). */
export function syncKey(team: Pick<Team, "teamId" | "teamKey">): Promise<SealKey> {
  const id = `${team.teamId}:${team.teamKey}`;
  let k = keys.get(id);
  if (!k) {
    k = hkdf32(fromBase64(team.teamKey), team.teamId, "climbos-sync-v1").then(aesKey);
    keys.set(id, k);
  }
  return k;
}

/** The relay's bearer token for the team (apps/relay checks it against the same derivation). */
export async function relayToken(team: Pick<Team, "teamId" | "teamKey">): Promise<string> {
  return toBase64Url(await hkdf32(fromBase64(team.teamKey), team.teamId, "climbos-relay-auth-v1"));
}

export const normaliseCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The key that protects the team key on its way to a newly paired Mac (old pairing codes). */
export async function pairingKey(code: string, nonce: string): Promise<SealKey> {
  return aesKey(await hkdf32(normaliseCode(code), nonce, "climbos-pair-v1"));
}
