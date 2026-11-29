// Opening and sealing connection secrets, in exactly the web app's format
// (apps/web/src/lib/secrets.ts): AES-256-GCM, "v1.<iv>.<tag>.<body>" in
// base64url, keyed by CONNECTIONS_KEY (32 bytes, base64). Never log either side.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function parseKey(raw: string): Buffer {
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("CONNECTIONS_KEY must be 32 bytes, base64-encoded.");
  return k;
}

export function seal(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

export function open(sealed: string, key: Buffer): string {
  const [v, iv, tag, body] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !body) throw new Error("Unrecognised secret format.");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
}
