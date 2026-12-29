// The page firewalls read climbOS's public keys from. Its signature is checked here the way Cloudflare's page says, apart from the code that makes it.
import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { directoryOf, newKey } from "../../../runner/src/sign";
import { proxy } from "@/proxy";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
const { GET } = await import("@/app/.well-known/http-message-signatures-directory/route"), { directory } = await import("./bot-directory");
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const key = newKey(), made = directoryOf([key], "climbos.app", 365);

test("publishes the keys at once, in the type both ask for, signed for climbos.app by the key itself", async () => {
  vi.stubEnv("WEB_BOT_AUTH_DIRECTORY", made);
  const r = GET(), body = (await r.json()) as { keys: { kid: string }[] };
  expect(r.status).toBe(200); expect(r.headers.get("content-type")).toBe("application/http-message-signatures-directory+json"); expect(Object.keys(body)).toEqual(["keys"]);
  const input = r.headers.get("signature-input")!, sig = r.headers.get("signature")!;
  expect(input).toContain(`keyid="${body.keys[0]!.kid}"`); expect(input).toContain('tag="http-message-signatures-directory"');
  expect(verify(null, Buffer.from(`"@authority";req: climbos.app\n"@signature-params": ${input.slice(input.indexOf("=") + 1)}`), createPublicKey({ key: body.keys[0] as JsonWebKey, format: "jwk" }), Buffer.from(sig.slice(sig.indexOf(":") + 1, -1), "base64"))).toBe(true);
  // What runs before every request lets it through as it is.
  expect(proxy(new NextRequest("http://localhost:3000/.well-known/http-message-signatures-directory", { headers: { host: "localhost:3000" } })).headers.get("location")).toBeNull();
});
test("isn't there without a key, and signatures that have ended are left out", () => {
  expect(GET().status).toBe(404); expect(directory(undefined)).toBeNull();
  expect(directory(made)!.signed).toHaveProperty("signature"); expect(directory(made, Date.now() + 366 * 86_400_000)).toMatchObject({ keys: [{ kty: "OKP" }], signed: {} });
});
test("a private key pasted by mistake is never published, nor written to the log", () => {
  const said: string[] = []; vi.spyOn(console, "error").mockImplementation((...a) => { said.push(a.join(" ")); });
  const d = JSON.parse(made) as { keys: object[] };
  for (const wrong of [JSON.stringify({ ...d, keys: [{ ...d.keys[0], d: "private-half" }] }), `WEB_BOT_AUTH_KEY=${key}`, key, "{}"]) { vi.stubEnv("WEB_BOT_AUTH_DIRECTORY", wrong); expect(GET().status).toBe(404); }
  expect(said).toHaveLength(4); expect(said.join()).not.toContain("private-half"); expect(said.join()).not.toContain(key);
});
