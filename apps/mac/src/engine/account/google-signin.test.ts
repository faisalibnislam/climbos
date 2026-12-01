import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthService } from "./convex";
import { fakeBrowser, startFakeConvex, type FakeConvex } from "./fake-convex";
import { browserCommand, pkcePair, signInWithGoogle, SignInError } from "./google-signin";

let fake: FakeConvex;
let service: AuthService;

beforeEach(async () => {
  fake = await startFakeConvex("owner@example.com");
  service = new AuthService(fake.url);
});

afterEach(async () => {
  await fake.close();
});

const base = { deviceId: "abcd1234abcd1234", deviceName: "Test Mac" };

describe("PKCE", () => {
  it("makes a 43-character base64url verifier and its S256 challenge", () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[\w-]{43}$/);
    expect(challenge).toMatch(/^[\w-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });
});

describe("Google sign-in round trip", () => {
  it("opens the service's start page, takes the ticket at the loopback address and redeems it", async () => {
    fake.nextGoogle = { email: "Owner@Example.com", name: "The Owner" };
    const browser = fakeBrowser();
    const steps: string[] = [];
    const r = await signInWithGoogle({ service, ...base, openBrowser: browser.open, onProgress: (d) => steps.push(d) });
    expect(r).toMatchObject({ status: "ok", email: "owner@example.com", name: "The Owner", role: "owner", team: null });
    if (r.status !== "ok") throw new Error("not ok");
    expect(r.session).toMatch(/^[\w-]+$/);
    // The start page got a loopback port, a state and a challenge the service accepts.
    expect(Number(fake.lastStart!.get("port"))).toBeGreaterThanOrEqual(1024);
    expect(fake.lastStart!.get("state")).toMatch(/^[\w-]{16,128}$/);
    expect(fake.lastStart!.get("challenge")).toMatch(/^[\w-]{43}$/);
    // The redeem carried this computer's id and name.
    expect(fake.calls.find((c) => c.path === "/session/redeem")?.body).toMatchObject({ deviceId: base.deviceId, deviceName: "Test Mac" });
    const page = await browser.page;
    expect(page.status).toBe(200);
    expect(page.html).toContain("You're signed in");
    expect(page.html).toContain("You can go back to climbOS.");
    expect(steps).toContain("Waiting for Google in your browser…");
  });

  it("refuses a browser that comes back with a different state", async () => {
    fake.nextGoogle = { email: "owner@example.com" };
    fake.forceState = "someone-elses-state-value";
    const browser = fakeBrowser();
    await expect(signInWithGoogle({ service, ...base, openBrowser: browser.open })).rejects.toMatchObject({ reason: "state" });
    expect((await browser.page).html).toContain("doesn't match");
    // Nothing was redeemed.
    expect(fake.calls.some((c) => c.path === "/session/redeem")).toBe(false);
  });

  it("returns not_invited for an account nobody invited, and tells the browser", async () => {
    fake.nextGoogle = { email: "stranger@example.com" };
    const browser = fakeBrowser();
    const r = await signInWithGoogle({ service, ...base, openBrowser: browser.open });
    expect(r).toEqual({ status: "not_invited", email: "stranger@example.com" });
    const page = await browser.page;
    expect(page.status).toBe(403);
    expect(page.html).toContain("You need an invite to sign in");
    expect(page.html).toContain("Ask your climbOS admin to invite stranger@example.com.");
  });

  it("passes Google's cancel through as a SignInError", async () => {
    fake.nextGoogle = { error: "cancelled" };
    const browser = fakeBrowser();
    await expect(signInWithGoogle({ service, ...base, openBrowser: browser.open })).rejects.toMatchObject({ reason: "cancelled" });
    expect((await browser.page).html).toContain("Sign-in cancelled");
  });

  it("times out when the browser never comes back, and can be cancelled", async () => {
    await expect(signInWithGoogle({ service, ...base, openBrowser: async () => {}, timeoutMs: 100 })).rejects.toMatchObject({ reason: "timeout" });
    const abort = new AbortController();
    const p = signInWithGoogle({ service, ...base, openBrowser: async () => {}, signal: abort.signal });
    setTimeout(() => abort.abort(), 50);
    await expect(p).rejects.toBeInstanceOf(SignInError);
    await expect(p).rejects.toMatchObject({ reason: "cancelled" });
  });

  it("says so when the browser can't be opened", async () => {
    await expect(
      signInWithGoogle({
        service,
        ...base,
        openBrowser: async () => {
          throw new Error("no browser");
        },
      }),
    ).rejects.toMatchObject({ reason: "browser" });
  });

  it("reports an unreachable service as offline", async () => {
    fake.nextGoogle = { email: "owner@example.com" };
    const browser = fakeBrowser();
    // The start page is on the fake; the redeem goes to a closed port.
    const offline = new AuthService(fake.url);
    Object.defineProperty(offline, "redeem", { value: () => new AuthService("http://127.0.0.1:9").redeem({ ticket: "t", verifier: "v", deviceId: "d", deviceName: "n" }) });
    await expect(signInWithGoogle({ service: offline, ...base, openBrowser: browser.open })).rejects.toMatchObject({ name: "OfflineError" });
    expect((await browser.page).status).toBe(502);
  });
});

describe("opening the browser", () => {
  it("uses open on macOS, start on Windows and xdg-open elsewhere", () => {
    const url = "https://auth.example/google/start?port=50000&state=abc&challenge=xyz";
    expect(browserCommand(url, "darwin")).toEqual({ cmd: "open", args: [url], verbatim: false });
    expect(browserCommand(url, "win32")).toEqual({ cmd: "cmd", args: ["/c", "start", '""', url.replace(/&/g, "^&")], verbatim: true });
    expect(browserCommand(url, "linux")).toEqual({ cmd: "xdg-open", args: [url], verbatim: false });
  });
});
