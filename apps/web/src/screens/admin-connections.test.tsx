// Admin → Connections: a switch for each provider that only works once its keys are there, the addresses to register, and no key anywhere.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const at = vi.hoisted(() => ({ data: undefined as unknown, failed: undefined as unknown, switches: new Map<string, (on: boolean) => void>(), refreshed: [] as string[], work: null as Promise<void> | null }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), useSearchParams: () => new URLSearchParams() }));
// `call` is the real one: it is what asks for the authenticator code.
vi.mock("@/lib/call", async (original) => ({
  ...(await original<object>()), refresh: (...fns: string[]) => { at.refreshed.push(...fns); },
  useData: (fn: string, args: unknown) => ({ data: args && fn === "connections.switches" ? at.data : undefined, error: at.failed }),
  useAct: () => ({ busy: false, error: null, setError() {}, act: (work: () => Promise<void>) => (at.work = work()) }),
}));
vi.mock("./app", async (original) => ({ ...(await original<object>()), useApp: () => ({ team: "t1", role: "owner", me: { id: "u1", staff: true, platformOwner: true, teams: [] } }) }));
vi.mock("@/ui/kit", async (original) => {
  const kit = await original<typeof import("@/ui/kit")>();
  return { ...kit, Switch: (p: React.ComponentProps<typeof kit.Switch>) => { if (!p.disabled) at.switches.set(p.label, p.onChange); return <i data-switch={p.label} data-on={p.on} data-off={p.disabled ? "yes" : "no"} />; } };
});
const { AdminConnections } = await import("./admin-connections"), { Admin } = await import("./admin"), { proof } = await import("@/lib/call");

const NONE = { gmail: false, googleAds: false, meta: false };
const state = (o: object = {}) => ({ keys: { google: true, meta: false }, on: { ...NONE, googleAds: true }, redirect: { google: "https://climbos.test/link/google/back", meta: "https://climbos.test/link/meta/back" }, fake: false, live: { gmail: 0, googleAds: 1, meta: 4 }, errors: [], ...o });
const draw = (o?: object) => { at.data = o && state(o); at.switches.clear(); const html = renderToStaticMarkup(<AdminConnections />); expect(html).not.toMatch(/ title="/); return html; };
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
beforeEach(() => { at.failed = undefined; at.refreshed.length = 0; at.work = null; proof.ask = null; vi.unstubAllGlobals(); });

describe("the switches", () => {
  test("one works only when its keys are there", () => {
    const html = draw({});
    expect([...at.switches.keys()]).toEqual(["Gmail connections", "Google Ads connections"]);
    expect(html).toContain('data-switch="Google Ads connections" data-on="true"');
    expect(html).toContain('data-switch="Meta connections" data-on="false" data-off="yes"');
    expect(text(html).match(/Add its keys to the cloud’s settings first\./g)).toHaveLength(1);
    draw({ keys: { google: true, meta: true } });
    expect(at.switches.size).toBe(3);
  });
  test("one that is on without its keys can be switched off, and not on again", () => {
    expect(text(draw({ on: { ...NONE, meta: true } }))).toContain("4 accounts connected. Its keys are missing, so nobody can use it.");
    expect(at.switches.has("Meta connections")).toBe(true);
    draw({ on: NONE });
    expect(at.switches.has("Meta connections")).toBe(false);
  });
  test("each says how many accounts are connected, and its own last errors as a code and a time", () => {
    const s = text(draw({ errors: [{ provider: "meta", code: "190", at: Date.UTC(2026, 11, 20, 12) }, { provider: "gmail", code: "offline", at: Date.UTC(2026, 11, 19, 12) }] }));
    expect(s).toMatch(/Gmail 0 accounts connected.*offline .*2026.*Google Ads 1 account connected.*Meta 4 accounts connected.*190 .*2026/);
    for (const code of ["offline", "190"]) expect(s.split(` ${code} `)).toHaveLength(2);
  });
  test("turning one on asks for the authenticator code, then does it", async () => {
    const fetched = vi.fn().mockResolvedValueOnce(Response.json({ error: { code: "prove", message: "x" } })).mockResolvedValueOnce(Response.json({ value: null })), asked = vi.fn(async () => true);
    vi.stubGlobal("fetch", fetched); proof.ask = asked;
    draw({});
    at.switches.get("Gmail connections")!(true);
    await at.work;
    expect(asked).toHaveBeenCalledOnce();
    expect(fetched.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual(Array(2).fill({ fn: "connections.setSwitch", args: { provider: "gmail", on: true } }));
    expect(at.refreshed).toContain("connections.switches");
  });
  test("closing the code's window changes nothing", async () => {
    const fetched = vi.fn().mockResolvedValue(Response.json({ error: { code: "prove", message: "x" } }));
    vi.stubGlobal("fetch", fetched); proof.ask = async () => false;
    draw({});
    at.switches.get("Google Ads connections")!(false);
    await expect(at.work).rejects.toMatchObject({ code: "cancelled" });
    expect(fetched).toHaveBeenCalledOnce();
    expect(at.refreshed).toEqual([]);
  });
});

describe("what staff set up", () => {
  test("the two addresses to register can be copied", () => {
    const s = text(draw({}));
    expect(s).toContain("https://climbos.test/link/google/back");
    expect(s).toContain("https://climbos.test/link/meta/back");
    expect(s).toContain("Paste this at Google as an authorized redirect address.");
    expect(s.match(/Copy/g)).toHaveLength(2);
  });
  test("says whether the keys are there, and never what they are", () => {
    const html = draw({ keys: { google: true, meta: false, id: "client-id-123", secret: "GOCSPX-secret" } });
    expect(text(html)).toContain("Google keys: found");
    expect(text(html)).toContain("Meta keys: missing");
    expect(html).not.toMatch(/client-id-123|GOCSPX/);
  });
  test("pretend accounts are announced only when they are on", () => {
    expect(text(draw({ fake: true }))).toContain("Pretend accounts are on. Never on the live site.");
    expect(text(draw({}))).not.toContain("Pretend");
  });
  test("says that it is loading, or why it can't", () => {
    expect(text(draw())).toBe("Loading connections");
    at.failed = { message: "You’re offline." };
    expect(text(draw())).toBe("You’re offline.");
  });
  test("Admin has a page for it", () => {
    expect(text(renderToStaticMarkup(<Admin />))).toMatch(/System Tests Connections API and MCP/);
  });
});
