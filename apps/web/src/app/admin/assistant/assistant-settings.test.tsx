// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AssistantSettingsPanel, usd, type AssistantView } from "./assistant-settings";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const view = (over: Partial<AssistantView> = {}): AssistantView => ({
  checked: "2026-12-03",
  providers: [
    { provider: "google", label: "Google Gemini", models: [{ id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", note: "The most capable Flash" }], sharedKey: { last4: "1111" }, assistantKey: null },
    { provider: "anthropic", label: "Anthropic Claude", models: [{ id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "Cheapest and fastest" }], sharedKey: null, assistantKey: { last4: "2222", savedAt: null } },
    { provider: "openrouter", label: "OpenRouter", models: [{ id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5", note: "Through OpenRouter" }], sharedKey: null, assistantKey: null },
  ],
  main: { provider: "google", model: "gemini-3.8-flash" },
  backup: null,
  today: { assistantUsd: 0.0123, assistantSteps: 14, allCloudUsd: 0.4, dailyLimitUsd: 5 },
  ...over,
});

/** A fake engine: answers by path, records each call's path and body. */
function engine(answers: Record<string, (body: Record<string, unknown>) => { status?: number; json: unknown }>) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace("/__climbos/ai/assistant-admin/", "");
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ path, body });
      const a = answers[path]?.(body) ?? { status: 404, json: { error: "Not found." } };
      return new Response(JSON.stringify(a.json), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

describe("Admin › Assistant", () => {
  it("shows the models, the keys by their last four, and today's spending", async () => {
    engine({ view: () => ({ json: view() }) });
    render(<AssistantSettingsPanel />);
    expect(await screen.findByRole("heading", { name: "Main model" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Main model" }).textContent).toContain("Gemini 3.8 Flash");
    expect(screen.getByText("Uses the team key ••••1111 from Admin › API keys")).toBeTruthy();
    expect(screen.getByText(/Assistant-only key ••••2222/)).toBeTruthy();
    expect(screen.getByText("No key yet")).toBeTruthy();
    expect(screen.getByText(/The assistant: \$0\.0123 over 14 answers\. All cloud AI: \$0\.40 of the \$5\.00 daily limit/)).toBeTruthy();
    // No native browser controls: the selects are the app's own.
    expect(document.querySelector("select")).toBeNull();
  });

  it("saves a backup model as soon as it is chosen", async () => {
    const calls = engine({ view: () => ({ json: view() }), save: (b) => ({ json: view({ backup: b.backup as AssistantView["backup"] }) }) });
    const user = userEvent.setup();
    render(<AssistantSettingsPanel />);
    await user.click(await screen.findByRole("combobox", { name: "Backup model" }));
    await user.click(await screen.findByRole("option", { name: /Claude Haiku 5\.5 Cheapest/ }));
    await waitFor(() => expect(calls.some((c) => c.path === "save")).toBe(true));
    expect(calls.find((c) => c.path === "save")!.body).toEqual({ backup: { provider: "anthropic", model: "claude-haiku-5-5" } });
    expect(await screen.findByText("Saved")).toBeTruthy();
  });

  it("saves a pasted assistant-only key on Enter and removes one", async () => {
    const calls = engine({ view: () => ({ json: view() }), save: () => ({ json: view() }) });
    const user = userEvent.setup();
    render(<AssistantSettingsPanel />);
    const field = await screen.findByLabelText("Assistant-only Google Gemini key");
    expect(field.getAttribute("type")).toBe("password");
    await user.type(field, "AIza-assistant-only-000000002222{Enter}");
    await waitFor(() => expect(calls.filter((c) => c.path === "save")).toHaveLength(1));
    expect(calls[1]!.body).toEqual({ key: { provider: "google", value: "AIza-assistant-only-000000002222" } });
    await user.click(screen.getByRole("button", { name: "Remove assistant-only key" }));
    await waitFor(() => expect(calls.filter((c) => c.path === "save")).toHaveLength(2));
    expect(calls[2]!.body).toEqual({ removeKey: "anthropic" });
  });

  it("tests the main model and shows OK with the cost, or the provider's exact error", async () => {
    let ok = true;
    engine({
      view: () => ({ json: view({ backup: { provider: "anthropic", model: "claude-haiku-5-5" } }) }),
      test: (b) => ({ json: ok ? { ok: true, costUsd: 0.0004, reply: "OK", toolRoundTrip: true, model: "Gemini 3.8 Flash (Google Gemini)", keySource: "shared" } : { ok: false, error: `anthropic answered 401: invalid x-api-key (${String(b.which)})` } }),
    });
    const user = userEvent.setup();
    render(<AssistantSettingsPanel />);
    const main = (await screen.findByRole("heading", { name: "Main model" })).closest("section")!;
    await user.click(within(main as HTMLElement).getByRole("button", { name: "Test" }));
    expect(await within(main as HTMLElement).findByText("OK")).toBeTruthy();
    expect(within(main as HTMLElement).getByText(/Cost \$0\.0004 · tool round-trip passed/)).toBeTruthy();
    ok = false;
    const backup = screen.getByRole("heading", { name: "Backup model" }).closest("section")!;
    await user.click(within(backup as HTMLElement).getByRole("button", { name: "Test" }));
    expect((await within(backup as HTMLElement).findByRole("alert")).textContent).toBe("anthropic answered 401: invalid x-api-key (backup)");
  });

  it("says why when the engine refuses (a Member)", async () => {
    engine({ view: () => ({ status: 403, json: { error: "Only an Owner or Admin can change the assistant." } }) });
    render(<AssistantSettingsPanel />);
    expect((await screen.findByRole("alert")).textContent).toBe("Only an Owner or Admin can change the assistant.");
  });

  it("writes costs as dollars", () => {
    expect([usd(0), usd(0.0004), usd(0.4), usd(5), usd(250)]).toEqual(["$0", "$0.0004", "$0.40", "$5.00", "$250"]);
  });
});
