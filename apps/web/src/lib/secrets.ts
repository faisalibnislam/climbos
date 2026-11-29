import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// AES-256-GCM for connection tokens. The key lives only in the server
// environment (CONNECTIONS_KEY, 32 bytes base64); the database holds ciphertext.
function key(): Buffer {
  const raw = process.env.CONNECTIONS_KEY;
  if (!raw) throw new Error("CONNECTIONS_KEY is not set. Generate one with: openssl rand -base64 32");
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("CONNECTIONS_KEY must be 32 bytes, base64-encoded.");
  return k;
}

// Format: "v1.<iv>.<tag>.<body>" (no associated data; the worker reads and writes
// this one too, see apps/worker/src/secrets.ts) or "v2.<iv>.<tag>.<body>", whose
// AES-GCM associated data is a purpose label ("connection:woocommerce",
// "cookie:bluesky-oauth"), so a value sealed for one purpose can't be opened as
// another. open() still reads v1 values for any purpose, so existing rows keep
// working. The worker opens v2 values too (same associated data,
// "climbos/<purpose>"), so a purpose it needs must be shared with it, as
// WOO_SECRET_PURPOSE is through @climbos/commerce.
/** The purpose WooCommerce key pairs (and their store address) are sealed for. */
export { WOO_SECRET_PURPOSE } from "@climbos/commerce/providers";

const PURPOSE = /^[a-z0-9:._-]{1,64}$/;
const aad = (purpose: string) => {
  if (!PURPOSE.test(purpose)) throw new Error("Invalid secret purpose.");
  return Buffer.from(`climbos/${purpose}`, "utf8");
};

export function seal(plain: string, purpose?: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  if (purpose) c.setAAD(aad(purpose));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [purpose ? "v2" : "v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

export function open(sealed: string, purpose?: string): string {
  const [v, iv, tag, body, extra] = sealed.split(".");
  if ((v !== "v1" && v !== "v2") || !iv || !tag || !body || extra !== undefined) throw new Error("Unrecognised secret format.");
  if (v === "v2" && !purpose) throw new Error("This secret was sealed for a purpose; say which.");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  if (v === "v2") d.setAAD(aad(purpose!));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
}
