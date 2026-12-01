// Small helpers on Web Crypto (Convex's default runtime has no node:crypto).

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(s: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
}

export const normEmail = (e: string) => e.trim().toLowerCase();

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function bundleKey(): Promise<CryptoKey> {
  const raw = process.env.TEAM_BUNDLE_KEY;
  if (!raw) throw new Error("TEAM_BUNDLE_KEY isn't set");
  const key = fromB64(raw);
  if (key.length !== 32) throw new Error("TEAM_BUNDLE_KEY must be 32 bytes, base64");
  return crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** AES-256-GCM, "iv.ciphertext" in base64url. */
export async function seal(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await bundleKey(), enc.encode(plain)));
  return `${b64url(iv)}.${b64url(ct)}`;
}

export async function open(sealed: string): Promise<string> {
  const [iv, ct] = sealed.split(".");
  if (!iv || !ct) throw new Error("Malformed bundle");
  return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, await bundleKey(), fromB64(ct)));
}
