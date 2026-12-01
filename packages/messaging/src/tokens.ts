import { createHash, createHmac, timingSafeEqual } from "@climbos/platform/crypto";

/** A stable key for one send, so a retry can't send twice. 64 hex characters. */
export function idempotencyKey(parts: {
  workspaceId: string;
  journeyId: string;
  contactId: string;
  stepId: string;
}): string {
  // JSON of a fixed-order array: no delimiter can make two different inputs collide.
  const input = JSON.stringify(["climbos.send.v1", parts.workspaceId, parts.journeyId, parts.contactId, parts.stepId]);
  return createHash("sha256").update(input).digest("hex");
}

const VERSION = "v1";
const MIN_SECRET_LENGTH = 32;

function checkSecret(secret: string): void {
  if (typeof secret !== "string" || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`The unsubscribe secret must be at least ${MIN_SECRET_LENGTH} characters.`);
  }
}

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

/** A URL-safe, signed token that names one contact in one workspace. It doesn't expire. */
export function unsubscribeToken(secret: string, workspaceId: string, contactId: string): string {
  checkSecret(secret);
  if (!workspaceId || !contactId) throw new Error("workspaceId and contactId are required.");
  const payload = `${VERSION}.${b64(workspaceId)}.${b64(contactId)}`;
  return `${payload}.${sign(secret, payload)}`;
}

/** Returns the ids the token names, or null when it was changed or signed with another secret. */
export function verifyUnsubscribeToken(
  secret: string,
  token: string,
): { workspaceId: string; contactId: string } | null {
  checkSecret(secret);
  if (typeof token !== "string" || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [version, ws, contact, sig] = parts as [string, string, string, string];
  if (version !== VERSION) return null;

  const expected = Buffer.from(sign(secret, `${version}.${ws}.${contact}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;

  const workspaceId = unb64(ws);
  const contactId = unb64(contact);
  if (!workspaceId || !contactId) return null;
  return { workspaceId, contactId };
}

function b64(s: string): string {
  return Buffer.from(s, "utf8").toString("base64url");
}

function unb64(s: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  const out = Buffer.from(s, "base64url").toString("utf8");
  return b64(out) === s ? out : null;
}
