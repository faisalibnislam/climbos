// The interface's bridge to climbOS for Mac (bridge.ts): only on climbos:// in the main frame, envelopes, large
// options and answers through the scheme, events (also those that arrive before anyone listens), and errors.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBridge, DesktopError, LIMIT } from "./bridge";

type Win = Parameters<typeof createBridge>[0] & object;

function fakeWindow(opts: { protocol?: string; framed?: boolean; boot?: boolean; reply?: (args: Record<string, unknown>) => unknown } = {}) {
  const calls: Record<string, unknown>[] = [];
  const win = {
    location: { protocol: opts.protocol ?? "climbos:" },
    __CLIMBOS_DESKTOP__: opts.boot === false ? undefined : { platform: "mac", version: "1.5.0", capabilities: ["share", "tray"], window: "main" },
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string, args: Record<string, unknown>) => {
        expect(cmd).toBe("desktop_call");
        calls.push(args);
        return opts.reply ? opts.reply(args) : { ok: true, value: { echo: args.options } };
      },
    },
    __climbosDesktopQueue: [["Menu", "command", { id: "go.leads" }]] as [string, string, unknown][],
  } as unknown as Win & { top: unknown; __climbosDesktopEmit?: (p: string, e: string, d: unknown) => void };
  (win as { top: unknown }).top = opts.framed ? {} : win;
  return { win, calls };
}

afterEach(() => vi.unstubAllGlobals());

describe("the desktop bridge", () => {
  it("is there only for the interface's main frame on climbos://", () => {
    expect(createBridge(fakeWindow().win).available).toBe(true);
    expect(createBridge(fakeWindow({ protocol: "https:" }).win).available).toBe(false);
    expect(createBridge(fakeWindow({ framed: true }).win).available).toBe(false);
    expect(createBridge(fakeWindow({ boot: false }).win).available).toBe(false);
    expect(createBridge(undefined).available).toBe(false);
  });

  it("lists what the app offers", () => {
    const b = createBridge(fakeWindow().win);
    expect(b.has("share")).toBe(true);
    expect(b.has("quickAdd")).toBe(false);
    expect(createBridge(fakeWindow({ protocol: "https:" }).win).has("share")).toBe(false);
  });

  it("sends {plugin, method, options} and resolves with the value", async () => {
    const { win, calls } = fakeWindow();
    const b = createBridge(win);
    await expect(b.call("Window", "setTheme", { theme: "dark" })).resolves.toEqual({ echo: { theme: "dark" } });
    expect(calls).toEqual([{ plugin: "Window", method: "setTheme", options: { theme: "dark" } }]);
  });

  it("rejects with the app's code and words", async () => {
    const b = createBridge(fakeWindow({ reply: () => ({ ok: false, error: { code: "invalid_argument", message: "That isn't a height." } }) }).win);
    const e = await b.call("QuickAdd", "resize", { height: "tall" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(DesktopError);
    expect(e).toMatchObject({ code: "invalid_argument", message: "That isn't a height." });
    await expect(b.quietly("QuickAdd", "resize")).resolves.toBeNull();
    // Off the app, calls say so.
    await expect(createBridge(fakeWindow({ protocol: "https:" }).win).call("Host", "hello")).rejects.toMatchObject({ code: "unavailable" });
  });

  it("sends large options and reads large answers through the scheme", async () => {
    const fetched: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      fetched.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
      return { ok: true, json: async () => ({ rows: 3 }) };
    });
    const { win, calls } = fakeWindow({ reply: (args) => (args.bodyId ? { ok: true, bodyId: "r1abcdefgh" } : { ok: true, value: {} }) });
    const b = createBridge(win);
    const big = { fileText: "x".repeat(LIMIT + 1) };
    await expect(b.call("Share", "show", big)).resolves.toEqual({ rows: 3 });
    expect(fetched[0]!.method).toBe("POST");
    expect(fetched[0]!.url).toMatch(/^\/__climbos\/bridge\/c1/);
    expect(JSON.parse(fetched[0]!.body!)).toEqual(big);
    expect(calls[0]).toEqual({ plugin: "Share", method: "show", bodyId: fetched[0]!.url.split("/").pop() });
    expect(fetched[1]).toEqual({ url: "/__climbos/bridge/r1abcdefgh", method: "GET", body: undefined });
  });

  it("hands events to listeners, keeping early ones for the first listener", async () => {
    const { win } = fakeWindow();
    const b = createBridge(win);
    // The boot script's queue had a menu command before the page listened.
    const got: unknown[] = [];
    b.on("Menu", "command", (d) => got.push(d));
    await Promise.resolve();
    expect(got).toEqual([{ id: "go.leads" }]);
    // Live events.
    win.__climbosDesktopEmit!("Menu", "command", { id: "go.back" });
    expect(got).toEqual([{ id: "go.leads" }, { id: "go.back" }]);
    // An event with no listener waits for one; a listener that stops hears nothing more.
    win.__climbosDesktopEmit!("QuickAdd", "shown", { workspace: "acme" });
    const shown: unknown[] = [];
    const off = b.on("QuickAdd", "shown", (d) => shown.push(d));
    await Promise.resolve();
    expect(shown).toEqual([{ workspace: "acme" }]);
    off();
    win.__climbosDesktopEmit!("QuickAdd", "shown", { workspace: "beta" });
    expect(shown).toHaveLength(1);
  });
});
