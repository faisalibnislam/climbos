import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fromBase64, newTeam, open, pairingKey, relayToken, seal, syncKey, teamTag, toBase64, toBase64Url } from "./team-core";

// The Web Crypto versions must read and write exactly what the 1.0 engine's
// node:crypto code did, so 1.0 Macs, stage-3 windows and the relay's stored
// changes all understand each other. These are the 1.0 implementations.
const derive = (secret: Buffer | string, salt: string, info: string) => Buffer.from(hkdfSync("sha256", secret, salt, info, 32));
function oldSeal(key: Buffer, value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString("base64");
}
function oldOpen<T>(key: Buffer, sealed: string): T {
  const buf = Buffer.from(sealed, "base64");
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8")) as T;
}

describe("team encryption (Web Crypto) matches the 1.0 engine", () => {
  const team = newTeam("aaaa000000000001", "c", "u");
  const oldKey = derive(Buffer.from(team.teamKey, "base64"), team.teamId, "climbos-sync-v1");
  const value = { tbl: "public.notes", pk: { id: 1 }, op: "upsert", row: { id: 1, body: "héllo ✓", big: "x".repeat(100_000) } };

  it("opens what 1.0 sealed, and 1.0 opens what it seals", async () => {
    const key = await syncKey(team);
    expect(await open(key, oldSeal(oldKey, value))).toEqual(value);
    expect(oldOpen(oldKey, await seal(key, value))).toEqual(value);
  });

  it("rejects a tampered or foreign blob", async () => {
    const key = await syncKey(team);
    const sealed = fromBase64(await seal(key, value));
    sealed[40] = sealed[40]! ^ 1;
    await expect(open(key, toBase64(sealed))).rejects.toThrow();
    await expect(open(await syncKey(newTeam("b", "c", "u")), await seal(key, value))).rejects.toThrow();
  });

  it("derives the same relay token, team tag and pairing key", async () => {
    const token = derive(Buffer.from(team.teamKey, "base64"), team.teamId, "climbos-relay-auth-v1").toString("base64url");
    expect(await relayToken(team)).toBe(token);
    expect(await teamTag(team.teamId)).toBe(createHash("sha256").update(`climbos-team:${team.teamId}`).digest("hex").slice(0, 12));
    const pk = derive("ABCD2345", "nonce", "climbos-pair-v1");
    expect(await open(await pairingKey("abcd-2345", "nonce"), oldSeal(pk, { ok: 1 }))).toEqual({ ok: 1 });
  });

  it("base64 helpers match Node's", () => {
    const bytes = randomBytes(70_000);
    expect(toBase64(bytes)).toBe(bytes.toString("base64"));
    expect(toBase64Url(bytes)).toBe(bytes.toString("base64url"));
    expect(Buffer.from(fromBase64(bytes.toString("base64url"))).equals(bytes)).toBe(true);
  });
});
