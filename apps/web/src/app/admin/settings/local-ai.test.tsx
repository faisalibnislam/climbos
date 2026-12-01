// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LocalAiSection, type AiView } from "./local-ai";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
afterEach(cleanup);

const view = (over: Partial<AiView> = {}): AiView => ({
  mode: "balanced",
  modes: [
    { mode: "balanced", label: "Balanced", description: "The smallest model that passed each feature's quality check." },
    { mode: "faster", label: "Faster", description: "The quickest model that passed." },
    { mode: "quality", label: "Higher quality", description: "A bigger model where it scored clearly better." },
  ],
  tier: "32gb",
  llms: [
    { name: "qwen3.5-4b", label: "Qwen3.5 4B", tier: "16gb", bytes: 2.74e9, params: 4, activeParams: 4, installed: true, withinTier: true },
    { name: "qwen3.6-35b-a3b", label: "Qwen3.6 35B-A3B", tier: "32gb", bytes: 20.5e9, params: 35, activeParams: 3, installed: false, withinTier: true },
  ],
  gate: { generatedAt: "2026-12-01", machine: "Apple M5 Pro, 48 GB", baseline: "fixture", bar: { passRate: 0.9, score: 0.8, meaningfulGain: 0.05 } },
  features: [
    {
      feature: "outreach_label",
      label: "Label a reply",
      kind: "interactive",
      state: "local",
      model: "qwen3.5-4b",
      why: "qwen3.5-4b: the smallest model that passed (score 0.94)",
      models: [{ name: "qwen3.5-4b", score: 0.94, passRate: 1, firstTokenMs: 300, totalMs: 900, memoryMb: 3300, bytes: 2.74e9, approved: true, why: "passed" }],
    },
    { feature: "advisor_ask", label: "Ask climbOS", kind: "interactive", state: "cloud", model: null, why: "No local model has passed this feature's quality check yet", models: [] },
  ],
  fallbacks: [{ at: "2026-12-01T10:00:00Z", feature: "advisor_ask", reason: "not_approved", label: "No local model has passed this feature's quality check yet", detail: null, tier: "32gb" }],
  summary: { month: "2026-12", localRuns: 30, cloudRuns: 10, fallbacks: { not_approved: 10 }, localShare: 0.75, savedUsd: 0.42 },
  chain: { order: ["anthropic", "openai", "google"], off: [] },
  providers: [
    { provider: "anthropic", label: "Anthropic (Claude)", on: true, keySet: true, lastSuccess: "2026-12-01T09:00:00Z", lastFailure: null, monthRuns: 8, monthUsd: 0.31 },
    { provider: "openai", label: "OpenAI", on: true, keySet: false, lastSuccess: null, lastFailure: { at: "2026-12-01T08:00:00Z", reason: "rate_limit" }, monthRuns: 2, monthUsd: 0.05 },
    { provider: "google", label: "Google Gemini", on: true, keySet: false, lastSuccess: null, lastFailure: null, monthRuns: 0, monthUsd: 0 },
  ],
  spending: {
    limits: { total: 10, daily: null, anthropic: null, openai: null, google: null },
    month: { total: 0.36, byProvider: { anthropic: 0.31, openai: 0.05 }, byFeature: { advisor_ask: 0.36 }, byDay: [{ day: "2026-12-01", usd: 0.36 }] },
    remaining: 9.64,
    team: { spent: 0.36, cap: 10 },
  },
  ...over,
});

describe("Local AI models: the AI router", () => {
  it("shows each feature's state, model and scores, the summary and the fallback log", () => {
    render(<LocalAiSection ai={view()} canManage save={async () => undefined} />);
    expect(screen.getByText(/1 of 2 AI features run on this Mac/)).toBeTruthy();
    expect(screen.getByText(/30 runs were local and 10 went to the cloud \(75% local\)/)).toBeTruthy();
    const table = screen.getByRole("table");
    expect(within(table).getByText("Local")).toBeTruthy();
    expect(within(table).getByText("Cloud-backed")).toBeTruthy();
    expect(within(table).getByText(/qwen3.5-4b: 0.94 · 0.9 s · 3.2 GB \(approved\)/)).toBeTruthy();
    expect(screen.getByText(/Ask climbOS: No local model has passed/)).toBeTruthy();
    expect(screen.getByText(/35B, 3B active/)).toBeTruthy();
  });

  it("shows the spend view: spent, left, by provider, by feature and by day", () => {
    render(<LocalAiSection ai={view()} canManage save={async () => undefined} />);
    expect(screen.getByText(/\$0.360 of \$10.00 spent this month by the team, \$9.64 left/)).toBeTruthy();
    expect(screen.getByText(/By provider: anthropic \$0.310 · openai \$0.050/)).toBeTruthy();
    expect(screen.getByText(/By feature: advisor ask \$0.360/)).toBeTruthy();
    expect(screen.getByRole("img", { name: /Spend by day: 2026-12-01 \$0.360/ })).toBeTruthy();
    expect(screen.getByText(/No key \(Admin › API keys\).*last failed.*rate limit/)).toBeTruthy();
  });

  it("changes the mode, reorders the chain, switches a provider off and autosaves a limit", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const save = vi.fn(async () => undefined);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<LocalAiSection ai={view()} canManage save={save} />);
    await user.click(screen.getByRole("radio", { name: "Faster" }));
    expect(save).toHaveBeenLastCalledWith({ mode: "faster" }, "mode");
    await user.click(screen.getByRole("button", { name: "Move Google Gemini up" }));
    expect(save).toHaveBeenLastCalledWith({ chain: { order: ["anthropic", "google", "openai"], off: [] } }, "move:google");
    await user.click(screen.getByRole("switch", { name: "Use OpenAI" }));
    expect(save).toHaveBeenLastCalledWith({ chain: { order: ["anthropic", "openai", "google"], off: ["openai"] } }, "on:openai");
    const total = screen.getByRole("textbox", { name: /All cloud AI, a month in dollars/ });
    await user.clear(total);
    await user.type(total, "25");
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(save).toHaveBeenLastCalledWith({ limits: { total: 25 } }, "limit:total");
    vi.useRealTimers();
  });

  it("Members see everything but can change nothing", () => {
    render(<LocalAiSection ai={view()} canManage={false} save={async () => undefined} />);
    expect((screen.getByRole("button", { name: "Move OpenAI up" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("switch", { name: "Use OpenAI" }).getAttribute("aria-disabled") ?? (screen.getByRole("switch", { name: "Use OpenAI" }) as HTMLButtonElement).disabled.toString()).toMatch(/true/);
  });
});
