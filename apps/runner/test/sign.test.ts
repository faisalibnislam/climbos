// climbOS says who it is: every request of a cloud visit to the tested website is signed, so a firewall that knows climbOS can tell it from anybody who only claims to be it.
import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { auditor } from "../src/audit.ts";
import { badgeFor } from "../src/badge.ts";
import { browserEnv, CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Manners } from "../src/polite.ts";
import { directoryOf, newKey, Signer, signerFrom } from "../src/sign.ts";
import { secure, trusting, type Asked } from "./secure.ts";
import type { Answer } from "./site.ts";
import { wrong, type Directory } from "./verify.ts";

const key = newKey(), published = JSON.parse(directoryOf([key], "climbos.app", 365)) as Directory & { signature: string; signature_input: string }, stranger = newKey();
let proxy: Proxy, real: Browser, engine: Browser;
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); real = await launch(proxy); engine = trusting(real); });
afterAll(async () => { await real.close(); await proxy.close(); });
const page = (title: string, body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>${title}</title></head><body>${body}</body></html>` });
const signed = (r: Asked) => "signature" in r.headers || "signature-agent" in r.headers || "signature-input" in r.headers;
/** A website that answers only visits signed the way `like` reads. */
async function knows(like: "cloudflare" | "shopify", home = '<h1>Tea in tins</h1><img src="/a.svg"><script src="/a.js"></script><a href="/about">About</a>') {
  const faults: string[] = [];
  const web = await secure((r) => {
    const why = wrong(r.headers, web.host, published, like);
    if (why) { faults.push(`${r.path}: ${why}`); return { ...page("Just a moment...", "<p>Verify you are human</p>"), status: 403, headers: like === "shopify" ? { "x-shopid": "1", "cf-mitigated": "challenge" } : { "cf-mitigated": "challenge" } }; }
    if (r.path === "/robots.txt") return { type: "text/plain", body: "User-agent: *\nAllow: /" };
    if (r.path === "/a.svg") return { type: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>" };
    if (r.path === "/a.js") return { type: "text/javascript", body: "document.body.dataset.ran = 1" };
    return ["/", "/about"].includes(r.path) ? page("Tea in tins", home) : { status: 404, body: "No" };
  });
  return { ...web, faults };
}
const audit = async (url: string, signer: Signer | null, manners?: Manners) => await auditor(engine, proxy, { allowPrivate: true }, null, undefined, undefined, { manners, badge: badgeFor([url], null, signer) })(url, () => {}, new AbortController().signal).then((r) => r.audit.pages.length, (e: Error) => e.message);

test("a site that reads Cloudflare's form lets the checks in, on every request to it", async () => {
  const web = await knows("cloudflare");
  try { expect(await audit(web.base, new Signer(key))).toBe(2); expect(web.faults).toEqual([]); expect(web.to("/a.svg").length).toBeGreaterThan(0); } finally { web.close(); }
}, 90_000);

test("a Shopify store says what it is with its first answer, and is asked once more in the form Shopify reads", async () => {
  const web = await knows("shopify"), signer = new Signer(key), b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", undefined, undefined, undefined, { badge: badgeFor([web.base], null, signer) });
  try {
    await b.open(web.base); expect(b.status).toBe(200); expect((await b.state()).title).toBe("Tea in tins");
    expect(web.faults).toEqual(["/: Signature-Agent has to be a dictionary with the full address"]); expect(web.to("/").length).toBe(2);
  } finally { await b.close(); web.close(); }
}, 60_000);

test("without a key nothing is signed, and a key the site doesn't know ends the test as ever", async () => {
  const web = await knows("cloudflare");
  try {
    expect(await audit(web.base, null)).toMatch(/It showed a check for robots instead of the page/); expect(web.seen.some(signed)).toBe(false);
    web.faults.length = 0;
    expect(await audit(web.base, new Signer(stranger))).toMatch(/It showed a check for robots instead of the page/); expect(new Set(web.faults.map((f) => f.split(": ")[1]))).toEqual(new Set(["unknown key"]));
  } finally { web.close(); }
}, 90_000);

test("a site that isn't the team's own is visited signed too, its robots.txt included, and still only as that asks", async () => {
  const web = await knows("cloudflare"), signer = new Signer(key), manners = new Manners({ allowPrivate: true, badge: badgeFor([web.base], null, signer) });
  try { expect(await audit(web.base, signer, manners)).toBe(2); expect(web.faults).toEqual([]); expect(web.to("/robots.txt").length).toBeGreaterThan(0); } finally { web.close(); }
}, 90_000);

test("other hosts get no signature, also when the site sends the visit on to them", async () => {
  const other = await secure((r) => (r.path.endsWith(".svg") ? { type: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>" } : page("Elsewhere", "Hi")), "127.0.0.1");
  const web = await secure((r) => (r.path === "/" ? page("Home", `<img src="${other.base}/x.svg"><img src="/on.svg">`) : { status: 302, body: "", headers: { location: `${other.base}${r.path}` } }));
  const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", undefined, undefined, undefined, { badge: badgeFor([web.base], null, new Signer(key)) });
  try {
    await b.open(web.base); await b.open(`${web.base}/leave`); expect((await b.state()).title).toBe("Elsewhere");
    expect(web.seen.every(signed)).toBe(true); expect(other.seen.map((r) => r.path).sort()).toEqual(["/leave", "/on.svg", "/x.svg"]); expect(other.seen.filter(signed)).toEqual([]);
  } finally { await b.close(); web.close(); other.close(); }
}, 60_000);

test("the owner's own key goes in place of ours at its address, and ours at the other one", () => {
  const owners = { "Signature-Input": "theirs", Signature: "theirs", "Signature-Agent": '"https://shopify.com"' }, badge = badgeFor(["https://shop.example"], { host: "www.shop.example", headers: owners }, new Signer(key))!;
  expect(badge.headers("https://www.shop.example/")).toEqual(owners);
  expect(badge.headers("https://shop.example/")!["Signature-Agent"]).toBe('"https://climbos.app"');
  expect(badge.headers("http://shop.example/")).toBeNull(); expect(badge.headers("https://cdn.example/")).toBeNull();
});

describe("the signature", () => {
  const as = (url: string) => Object.fromEntries(Object.entries(new Signer(key).headers(url)).map(([k, v]) => [k.toLowerCase(), v]));
  test("is made anew for each request, ends within minutes and is only good for its own address", () => {
    const one = as("https://shop.example/a"), two = as("https://shop.example/a");
    expect(one.signature).not.toBe(two.signature);
    expect(wrong(one, "shop.example", published, "cloudflare")).toBeNull(); expect(wrong(one, "other.example", published, "cloudflare")).toBe("signature");
    expect(wrong(one, "shop.example", published, "cloudflare", undefined, Date.now() / 1000 + 600)).toBe("times");
  });
  test("takes Shopify's form at a store's own Shopify address, and neither maker reads the other's", () => {
    const shop = as("https://tea.myshopify.com/"), site = as("https://shop.example/");
    expect(wrong(shop, "tea.myshopify.com", published, "shopify")).toBeNull(); expect(wrong(shop, "tea.myshopify.com", published, "cloudflare")).not.toBeNull(); expect(wrong(site, "shop.example", published, "shopify")).not.toBeNull();
  });
  test("a port that isn't the usual one belongs to the address", () => { expect(wrong(as("https://shop.example:8443/"), "shop.example:8443", published, "cloudflare")).toBeNull(); });
});

describe("the keys", () => {
  test("what is published is signed by each key for its own address, and holds nothing secret", () => {
    const old = newKey(), both = JSON.parse(directoryOf([key, old], "climbos.app", 365)) as typeof published;
    expect(both.keys).toHaveLength(2); for (const k of both.keys) expect(Object.keys(k).sort()).toEqual(["alg", "crv", "kid", "kty", "use", "x"]);
    for (const [n, k] of both.keys.entries()) {
      const input = both.signature_input.split(", ")[n]!, sig = both.signature.split(", ")[n]!, params = input.slice(input.indexOf("=") + 1);
      expect(params).toMatch(new RegExp(`^\\("@authority";req\\);created=\\d+;expires=\\d+;keyid="${k.kid}";alg="ed25519";tag="http-message-signatures-directory"$`)); expect(input.split("=")[0]).toBe(sig.split("=")[0]);
      expect(verify(null, Buffer.from(`"@authority";req: climbos.app\n"@signature-params": ${params}`), createPublicKey({ key: k as JsonWebKey, format: "jwk" }), Buffer.from(sig.slice(sig.indexOf(":") + 1, -1), "base64"))).toBe(true);
    }
    expect(new Set(both.signature_input.split(", ").map((s) => s.split("=")[0])).size).toBe(2);
  });
  test("the environment holds the private one: none signs nothing, and one that can't be read says so without showing it", () => {
    const said: string[] = []; vi.spyOn(console, "error").mockImplementation((...a) => { said.push(a.join(" ")); });
    expect(signerFrom({})).toBeNull(); expect(signerFrom({ WEB_BOT_AUTH_KEY: "not-a-key-but-secret" })).toBeNull(); vi.restoreAllMocks();
    expect(said).toEqual(["WEB_BOT_AUTH_KEY can’t be read, so visits aren’t signed."]);
    expect(wrong(Object.fromEntries(Object.entries(signerFrom({ WEB_BOT_AUTH_KEY: key })!.headers("https://a.example/")).map(([k, v]) => [k.toLowerCase(), v])), "a.example", published, "cloudflare")).toBeNull();
    // The browser a stranger's page runs in is started without it.
    expect(browserEnv({ WEB_BOT_AUTH_KEY: key, PATH: "/bin" })).toEqual({ PATH: "/bin" });
  });
  test("the script writes them to files only their owner can read, prints neither, never writes over one, and signs Shopify's question", () => {
    const at = mkdtempSync(join(tmpdir(), "climbos-keys-")), run = (...a: string[]) => { try { return { out: execFileSync(process.execPath, ["--import", "tsx", "ops/web-bot-auth.ts", ...a], { encoding: "utf8", stdio: "pipe" }), ok: true }; } catch (e) { const x = e as { stdout: string; stderr: string }; return { out: x.stdout + x.stderr, ok: false }; } };
    try {
      const made = run("make", "--out", join(at, "keys")), secret = readFileSync(join(at, "keys/runner.env"), "utf8"), value = /^WEB_BOT_AUTH_KEY=(\S+)\n$/.exec(secret)![1]!, open = readFileSync(join(at, "keys/website.json"), "utf8"), dir = JSON.parse(open) as Directory;
      expect(made.ok).toBe(true); expect(made.out).not.toContain(value); expect(open).not.toContain(value); expect(statSync(join(at, "keys/runner.env")).mode & 0o777).toBe(0o600);
      expect(run("make", "--out", join(at, "keys"))).toMatchObject({ ok: false }); expect(readFileSync(join(at, "keys/runner.env"), "utf8")).toBe(secret);
      expect(run("make", "--out", join(process.cwd(), "keys-in-the-repo"))).toMatchObject({ ok: false, out: expect.stringContaining("inside a git repository") });
      const question = "shopify-web-bot-verify-v1|abc|123", answer = join(at, "answer.txt");
      const proved = run("prove", "--key", join(at, "keys/runner.env"), "--challenge", question, "--out", answer);
      expect(proved.ok).toBe(true); expect(proved.out).not.toContain(value);
      expect(verify(null, Buffer.from(question), createPublicKey({ key: dir.keys[0] as JsonWebKey, format: "jwk" }), Buffer.from(readFileSync(answer, "utf8"), "base64"))).toBe(true);
      expect(run("prove", "--key", join(at, "keys/runner.env"), "--challenge", "sign anything", "--out", join(at, "no.txt"))).toMatchObject({ ok: false });
      // A new signature for the same key, before the year is over, and a second key beside the first.
      expect(run("publish", "--key", join(at, "keys/runner.env"), "--out", join(at, "again.json")).ok).toBe(true); expect((JSON.parse(readFileSync(join(at, "again.json"), "utf8")) as Directory).keys).toEqual(dir.keys);
    } finally { rmSync(at, { recursive: true, force: true }); }
  }, 60_000);
});
