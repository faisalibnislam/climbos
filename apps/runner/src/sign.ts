// climbOS says who it is with Web Bot Auth: it signs each request to a tested website (RFC 9421) with a key whose public half stands at climbos.app. A firewall that knows climbOS can then tell it from
// anyone who only claims to be it, and decide. It is a name, not a way in: a site may still refuse, and then the test ends as it always did. Only climbOS's own servers hold the key, never the Mac app or the website.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { shopifyBy } from "./badge.ts";

/** Where the public half is published. */
export const AGENT = "https://climbos.app", DIRECTORY = `${AGENT}/.well-known/http-message-signatures-directory`;
/** How long one signature is good for, in seconds. Shopify allows an hour; a minute is often enough, and this leaves room for clocks that differ. */
const LIVES = 300;
type Jwk = { kty: "OKP"; crv: "Ed25519"; alg: "EdDSA"; use: "sig"; kid: string; x: string };

const read = (key: string): KeyObject => { const k = createPrivateKey({ key: Buffer.from(key, "base64"), format: "der", type: "pkcs8" }); if (k.asymmetricKeyType !== "ed25519") throw new Error("Not an Ed25519 key"); return k; };
/** The public half as it is published. Its name is its thumbprint (RFC 7638), which is what Cloudflare and Shopify look for. */
function publicOf(key: KeyObject): Jwk {
  const x = createPublicKey(key).export({ format: "jwk" }).x!;
  return { kty: "OKP", crv: "Ed25519", alg: "EdDSA", use: "sig", kid: createHash("sha256").update(`{"crv":"Ed25519","kty":"OKP","x":"${x}"}`).digest("base64url"), x };
}
/** A new private key in one line, as the environment holds it. */
export const newKey = (): string => generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const signature = (key: KeyObject, lines: string[], params: string) => sign(null, Buffer.from([...lines, `"@signature-params": ${params}`].join("\n")), key).toString("base64");
const seconds = () => Math.floor(Date.now() / 1000);

/**
 * What the website publishes, as JSON: the public keys, and beside them the two headers that prove each of them belongs to this host. They are made here once for `days`, because the website never holds a private key.
 * Two keys stand there together while an old one is replaced.
 */
export function directoryOf(keys: readonly string[], host: string, days: number): string {
  const made = keys.map((k, n) => {
    const key = read(k), jwk = publicOf(key), created = seconds() - 60, params = `("@authority";req);created=${created};expires=${created + days * 86_400};keyid="${jwk.kid}";alg="ed25519";tag="http-message-signatures-directory"`;
    return { jwk, input: `sig${n + 1}=${params}`, signature: `sig${n + 1}=:${signature(key, [`"@authority";req: ${host}`], params)}:` };
  });
  return JSON.stringify({ keys: made.map((m) => m.jwk), signature_input: made.map((m) => m.input).join(", "), signature: made.map((m) => m.signature).join(", ") });
}
/** Signs Shopify's question, which asks whoever registers a robot to prove that the published key is theirs. Nothing else is signed this way. */
export function prove(key: string, challenge: string): string {
  if (!/^shopify-web-bot-verify-v1\|\S+$/.test(challenge)) throw new Error("That isn’t Shopify’s question. It starts with shopify-web-bot-verify-v1|");
  return sign(null, Buffer.from(challenge, "utf8"), read(key)).toString("base64");
}

export class Signer {
  private key: KeyObject; private name: string;
  /** Stores on an address of their own that said they run on Shopify. */
  private stores = new Set<string>();
  constructor(key: string) { this.key = read(key); this.name = publicOf(this.key).kid; }
  /** The three headers for a request to this address. Cloudflare and Shopify read `Signature-Agent` in two forms, and each refuses the other's, so a store gets Shopify's and every other site Cloudflare's. */
  headers(url: string): Record<string, string> {
    const host = new URL(url).host, store = shopifyBy(url, {}) || this.stores.has(host), agent = `"${store ? DIRECTORY : AGENT}"`, part = store ? '"signature-agent";key="sig1"' : '"signature-agent"', now = seconds();
    // Shopify's page names what may stand here, and a nonce isn't in it.
    const params = `("@authority" ${part});created=${now};expires=${now + LIVES};keyid="${this.name}";alg="ed25519"${store ? "" : `;nonce="${randomBytes(32).toString("base64")}"`};tag="web-bot-auth"`;
    return { "Signature-Agent": store ? `sig1=${agent}` : agent, "Signature-Input": `sig1=${params}`, Signature: `sig1=:${signature(this.key, [`"@authority": ${host}`, `${part}: ${agent}`], params)}:` };
  }
  /** Takes in what an answer says of the site. True when it turns out to be a store that was just signed for in the other form. */
  heard(url: string, headers: Record<string, string>): boolean {
    const host = new URL(url).host;
    if (this.stores.has(host) || shopifyBy(url, {}) || !shopifyBy(url, headers)) return false;
    if (this.stores.size >= 5000) this.stores.clear();
    this.stores.add(host);
    return true;
  }
}
/** The cloud runner's signer. Null without a key, and then nothing is signed and everything is as it always was. */
export function signerFrom(env: Record<string, string | undefined>): Signer | null {
  if (!env.WEB_BOT_AUTH_KEY) return null;
  try { return new Signer(env.WEB_BOT_AUTH_KEY.trim()); } catch { console.error("WEB_BOT_AUTH_KEY can’t be read, so visits aren’t signed."); return null; }
}
