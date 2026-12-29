// Makes the keys climbOS signs its visits with, and answers Shopify's question about them. Run it on a trusted Mac, see docs/ops/web-bot-auth.md:
//   node --import tsx ops/web-bot-auth.ts make --out <new folder>                                      a new key: runner.env is the secret, website.json is public
//   node --import tsx ops/web-bot-auth.ts publish --key <runner.env> [--also <other runner.env>] --out <file>   website.json made anew, before its year is over or with a second key
//   node --import tsx ops/web-bot-auth.ts prove --key <runner.env> --challenge '<text>' --out <file>    Shopify's question, signed
// The private key goes into its file and is never printed.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { directoryOf, newKey, prove } from "../src/sign.ts";

/** A year, less a little, so that it is renewed in the same month. */
const DAYS = 365;
const { positionals: [what], values: v } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, key: { type: "string" }, also: { type: "string" }, challenge: { type: "string" }, host: { type: "string", default: "climbos.app" } } });
const stop = (why: string): never => { console.error(why); process.exit(1); };
const need = (name: "out" | "key" | "challenge") => v[name] || stop(`--${name} is missing.`);
/** Where the file goes: never inside a repository, where a secret is a commit away from everyone, and never over another file. */
function place(path: string) {
  const at = resolve(path);
  for (let d = at; ; d = dirname(d)) { if (existsSync(join(d, ".git"))) stop(`${at} is inside a git repository. Choose a folder outside of it.`); if (d === dirname(d)) break; }
  if (existsSync(at)) stop(`${at} is there already, and nothing is written over.`);
  return at;
}
const write = (at: string, text: string) => { writeFileSync(at, text, { mode: 0o600, flag: "wx" }); chmodSync(at, 0o600); };
const secretIn = (file: string) => /^WEB_BOT_AUTH_KEY=(\S+)\s*$/m.exec(readFileSync(resolve(file), "utf8"))?.[1] ?? stop(`${file} holds no WEB_BOT_AUTH_KEY.`);
const until = () => new Date(Date.now() + DAYS * 86_400_000).toISOString().slice(0, 10);

if (what === "make") {
  const at = place(need("out")), key = newKey();
  mkdirSync(at, { recursive: true, mode: 0o700 });
  write(join(at, "runner.env"), `WEB_BOT_AUTH_KEY=${key}\n`); write(join(at, "website.json"), directoryOf([key], v.host, DAYS));
  console.log(`Made:\n  ${join(at, "runner.env")}  the private key, for the cloud runner only\n  ${join(at, "website.json")}  public, for the website. Make it anew before ${until()}`);
} else if (what === "publish") {
  const at = place(need("out"));
  write(at, directoryOf([secretIn(need("key")), ...(v.also ? [secretIn(v.also)] : [])], v.host, DAYS));
  console.log(`Made ${at}, for the website. Make it anew before ${until()}`);
} else if (what === "prove") {
  const at = place(need("out"));
  try { write(at, prove(secretIn(need("key")), need("challenge"))); } catch (e) { stop(e instanceof Error ? e.message : "That can’t be signed."); }
  console.log(`Shopify’s answer is in ${at}. Paste it into the Signature field.`);
} else stop("Say make, publish or prove. The top of this file shows how.");
