// Opening and sealing connection secrets, in exactly the web app's format
// (apps/web/src/lib/secrets.ts): AES-256-GCM in base64url, keyed by
// CONNECTIONS_KEY (32 bytes, base64). Two versions:
//   "v1.<iv>.<tag>.<body>"  no associated data.
//   "v2.<iv>.<tag>.<body>"  associated data "climbos/<purpose>", so a value
//                           sealed for one purpose (say "connection:woocommerce")
//                           can't be opened as another.
// open() reads v1 values for any purpose, and v2 values only with the purpose
// they were sealed for. Never log either side.

import { createCipheriv, createDecipheriv, randomBytes } from "@climbos/platform/crypto";

export function parseKey(raw: string): Buffer {
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("CONNECTIONS_KEY must be 32 bytes, base64-encoded.");
  return k;
}

const PURPOSE = /^[a-z0-9:._-]{1,64}$/;
const aad = (purpose: string) => {
  if (!PURPOSE.test(purpose)) throw new Error("Invalid secret purpose.");
  return Buffer.from(`climbos/${purpose}`, "utf8");
};

/** Seals v1 without a purpose, v2 with one. */
export function seal(plain: string, key: Buffer, purpose?: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  if (purpose) c.setAAD(aad(purpose));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [purpose ? "v2" : "v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

export function open(sealed: string, key: Buffer, purpose?: string): string {
  const [v, iv, tag, body, extra] = sealed.split(".");
  if ((v !== "v1" && v !== "v2") || !iv || !tag || !body || extra !== undefined) throw new Error("Unrecognised secret format.");
  if (v === "v2" && !purpose) throw new Error("This secret was sealed for a purpose; say which.");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  if (v === "v2") d.setAAD(aad(purpose!));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
}
