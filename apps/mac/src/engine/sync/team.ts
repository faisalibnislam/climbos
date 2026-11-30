import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

// The team this computer belongs to: its id and the shared key that encrypts
// everything Macs send each other (docs/Plan.md 10.8). A new Mac gets the key
// by pairing: an owner shows a short code that works once, for 10 minutes.

export type Team = {
  teamId: string;
  /** 32 bytes, base64. Encrypts sync traffic; only paired Macs hold it. */
  teamKey: string;
  deviceId: string;
  /** Shared so every Mac can open connections the others sealed (the web app's CONNECTIONS_KEY) and verify unsubscribe links. */
  connectionsKey: string;
  unsubscribeSecret: string;
  /** The team's sync relay (always used alongside the local network). */
  relayUrl?: string;
};

export function loadTeam(file: string): Team | null {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Team) : null;
}

export function saveTeam(file: string, team: Team): void {
  writeFileSync(file, JSON.stringify(team), { mode: 0o600 });
}

export function newTeam(deviceId: string, connectionsKey: string, unsubscribeSecret: string, relayUrl?: string): Team {
  return { teamId: randomUUID(), teamKey: randomBytes(32).toString("base64"), deviceId, connectionsKey, unsubscribeSecret, ...(relayUrl ? { relayUrl } : {}) };
}

export function newDeviceId(): string {
  return randomBytes(8).toString("hex");
}

/** A short public tag for the team in network announcements (not the id itself). */
export function teamTag(teamId: string): string {
  return createHash("sha256").update(`climbos-team:${teamId}`).digest("hex").slice(0, 12);
}

const derive = (secret: Buffer | string, salt: string, info: string) => Buffer.from(hkdfSync("sha256", secret, salt, info, 32));

export function seal(key: Buffer, value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString("base64");
}

export function open<T>(key: Buffer, sealed: string): T {
  const buf = Buffer.from(sealed, "base64");
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8")) as T;
}

export const syncKey = (team: Team) => derive(Buffer.from(team.teamKey, "base64"), team.teamId, "climbos-sync-v1");

// ---------------------------------------------------------------- pairing codes

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I

export class PairingCodes {
  private current: { code: string; expires: number; attempts: number } | null = null;

  /** A new code (replacing any earlier one), shown as XXXX-XXXX. */
  create(ttlMs = 10 * 60_000): { code: string; expiresAt: number } {
    const raw = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    this.current = { code: raw, expires: Date.now() + ttlMs, attempts: 0 };
    return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt: this.current.expires };
  }

  /** Checks a joining Mac's proof; a code works once and allows 5 wrong tries. */
  check(nonce: string, deviceId: string, proof: string): string | null {
    const c = this.current;
    if (!c || Date.now() > c.expires || c.attempts >= 5) return null;
    c.attempts++;
    const want = pairingProof(c.code, nonce, deviceId);
    const ok = want.length === proof.length && timingSafeEqual(Buffer.from(want), Buffer.from(proof));
    if (!ok) return null;
    this.current = null;
    return c.code;
  }
}

export const normaliseCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function pairingProof(code: string, nonce: string, deviceId: string): string {
  return createHmac("sha256", normaliseCode(code)).update(`climbos-pair:${nonce}:${deviceId}`).digest("base64url");
}

/** The key that protects the team key on its way to a newly paired Mac. */
export const pairingKey = (code: string, nonce: string) => derive(normaliseCode(code), nonce, "climbos-pair-v1");
