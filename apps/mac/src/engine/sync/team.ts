import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { normaliseCode, type Team } from "./team-core";

// The team this computer belongs to: its id and the shared key that encrypts
// everything Macs send each other (docs/Plan.md 10.8). The encryption and the
// team itself are in team-core.ts (Web Crypto, shared with the background
// window); this file adds what only the Node engine does: team.json on disk
// and the old pairing codes (people now join by signing in with Google).

export * from "./team-core";

export function loadTeam(file: string): Team | null {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Team) : null;
}

export function saveTeam(file: string, team: Team): void {
  writeFileSync(file, JSON.stringify(team), { mode: 0o600 });
}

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

export function pairingProof(code: string, nonce: string, deviceId: string): string {
  return createHmac("sha256", normaliseCode(code)).update(`climbos-pair:${nonce}:${deviceId}`).digest("base64url");
}
