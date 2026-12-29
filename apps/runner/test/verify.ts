// Two firewalls that let in only visits signed by a robot they know, each as strict as its maker's page says, written apart from the code that signs:
// https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/ and https://shopify.dev/docs/api/usage/web-bot-auth
import { createHash, createPublicKey, verify, type JsonWebKey } from "node:crypto";

export type Directory = { keys: { kty: string; crv: string; x: string; kid?: string }[] };
const thumb = (k: Directory["keys"][number]) => createHash("sha256").update(`{"crv":"${k.crv}","kty":"${k.kty}","x":"${k.x}"}`).digest("base64url");
/** `null` when the request is signed as `like` asks, or what is wrong with it. `at` is where the keys are published. */
export function wrong(headers: Record<string, string | undefined>, authority: string, directory: Directory, like: "cloudflare" | "shopify", at = "https://climbos.app", now = Date.now() / 1000): string | null {
  const agent = headers["signature-agent"], input = headers["signature-input"], signature = headers.signature, full = `${at}/.well-known/http-message-signatures-directory`;
  if (!agent || !input || !signature) return "not signed";
  const parts = /^([a-z][\w-]*)=(\((.*?)\)((?:;[a-z]+=(?:"[^"]*"|\d+))*))$/.exec(input), sig = /^([a-z][\w-]*)=:([A-Za-z0-9+/=]+):$/.exec(signature);
  if (!parts || !sig || parts[1] !== sig[1]) return "labels or form";
  const label = parts[1]!, covered = parts[3]!.split(" "), p = Object.fromEntries([...parts[4]!.matchAll(/;([a-z]+)=(?:"([^"]*)"|(\d+))/g)].map((m) => [m[1]!, m[2] ?? Number(m[3])]));
  let named: string, value: string;
  if (like === "cloudflare") {
    if (!/^"https:\/\/[^"]+"$/.test(agent)) return "Signature-Agent has to be a string in quotes, not a dictionary";
    if (input.includes(";key=")) return "the key parameter isn't supported";
    if (new URL(JSON.parse(agent) as string).origin !== at) return "another directory";
    named = '"signature-agent"'; value = agent;
  } else {
    if (agent !== `${label}="${full}"`) return "Signature-Agent has to be a dictionary with the full address";
    named = `"signature-agent";key="${label}"`; value = `"${full}"`;
  }
  if (covered.join(" ") !== `"@authority" ${named}`) return `covers ${covered.join(" ")}`;
  if (p.tag !== "web-bot-auth" || (p.alg !== undefined && p.alg !== "ed25519")) return "tag or alg";
  if (typeof p.created !== "number" || typeof p.expires !== "number" || p.created > now + 1 || p.expires <= now || p.expires - p.created > 3600 || p.expires <= p.created) return "times";
  const key = directory.keys.find((k) => thumb(k) === p.keyid);
  if (!key) return "unknown key";
  const base = `"@authority": ${authority}\n${named}: ${value}\n"@signature-params": ${parts[2]}`;
  return verify(null, Buffer.from(base), createPublicKey({ key: key as JsonWebKey, format: "jwk" }), Buffer.from(sig[2]!, "base64")) ? null : "signature";
}
