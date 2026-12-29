// The public keys climbOS's signed visits are checked with. They come from the environment as apps/runner/ops/web-bot-auth.ts wrote them, already signed, because this server never holds a private key.
import "server-only";
import { z } from "zod";

const part = z.string().regex(/^[\w-]{43}$/);
/** Only what may be published. Anything else in a key, such as the private half pasted by mistake, makes the whole of it unusable instead of public. */
const shape = z.object({
  keys: z.array(z.strictObject({ kty: z.literal("OKP"), crv: z.literal("Ed25519"), alg: z.literal("EdDSA"), use: z.literal("sig"), kid: part, x: part })).min(1).max(20),
  signature_input: z.string().regex(/^[\x20-\x7e]{1,8000}$/), signature: z.string().regex(/^[\x20-\x7e]{1,8000}$/),
});
/** What to publish, or null when there is nothing or it can't be read. Signatures that have ended are left out: Shopify still takes the keys then, and Cloudflare wouldn't take either. */
export function directory(value: string | undefined, now = Date.now()): { keys: z.infer<typeof shape>["keys"]; signed: Record<string, string> } | null {
  if (!value) return null;
  let raw: unknown;
  try { raw = JSON.parse(value); } catch { raw = null; }
  const d = shape.safeParse(raw);
  // Never the value itself: a private key could be in it.
  if (!d.success) { console.error("WEB_BOT_AUTH_DIRECTORY can’t be read, so no keys are published."); return null; }
  const { keys, signature_input, signature } = d.data, ends = [...signature_input.matchAll(/;expires=(\d+)/g)].map((m) => Number(m[1]) * 1000);
  return { keys, signed: ends.length === keys.length && ends.every((e) => e > now) ? { "signature-input": signature_input, signature } : {} };
}
