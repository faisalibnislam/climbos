// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";
import { ago, ModelManagerPanel, type ManagerView } from "./model-manager";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

const view = (over: Partial<ManagerView> = {}): ManagerView => ({
  tier: "24gb",
  totalMemory: 24 * 2 ** 30,
  disk: { modelsBytes: 8.6e9, freeBytes: 212e9, minFreeBytes: 10e9 },
  loadedLlm: "qwen3.5-4b",
  policy: { autoUpdate: true, pauseOnMetered: true, pauseOnBattery: true, overrides: {} },
  canManage: true,
  work: null,
  lastCheck: { at: new Date(Date.now() - 2 * 3600_000).toISOString(), ok: true, error: null, found: 1 },
  nextCheck: new Date(Date.now() + 22 * 3600_000).toISOString(),
  models: [
    {
      name: "qwen3.5-4b",
      label: "Qwen3.5 4B",
      role: "llm",
      purpose: "The AI features on Macs with 16 GB or more.",
      licence: "Apache-2.0",
      version: "unsloth/Qwen3.5-4B-GGUF@e87f1764",
      repo: "unsloth/Qwen3.5-4B-GGUF",
      bytes: 2.74e9,
      memory: 3.7e9,
      minTier: "16gb",
      forThisMac: true,
      status: "update_available",
      statusWhy: "unsloth/Qwen3.5-4B-GGUF@cccccccc: Its quality check is running on this Mac",
      lastUsed: new Date(Date.now() - 5 * 60_000).toISOString(),
      loaded: true,
      inUse: false,
      uses: [{ feature: "outreach_label", label: "Label a reply", why: "qwen3.5-4b: the smallest model that passed (score 1.00)", score: 1 }],
      rollback: { to: "unsloth/Qwen3.5-4B-GGUF@aaaaaaaa", until: "2026-12-09T10:00:00Z" },
    },
    {
      name: "qwen3.6-35b-a3b",
      label: "Qwen3.6 35B-A3B",
      role: "llm",
      purpose: "The hardest AI features on Macs with 32 GB or more.",
      licence: "Apache-2.0",
      version: "ggml-org/Qwen3.6-35B-A3B-GGUF@52f9f9b8",
      repo: "ggml-org/Qwen3.6-35B-A3B-GGUF",
      bytes: 20.5e9,
      memory: 22e9,
      minTier: "32gb",
      forThisMac: false,
      status: "not_downloaded",
      statusWhy: null,
      lastUsed: null,
      loaded: false,
      inUse: false,
      uses: [],
      rollback: null,
    },
  ],
  features: [
    {
      feature: "outreach_label",
      label: "Label a reply",
      kind: "interactive",
      model: "qwen3.5-4b",
      why: "qwen3.5-4b: the smallest model that passed (score 1.00)",
      balanced: "qwen3.5-4b",
      override: null,
      options: [
        { name: "qwen3.5-4b", label: "Qwen3.5 4B", score: 1, bytes: 2.74e9, bigger: false, fits: true },
        { name: "qwen3.5-9b", label: "Qwen3.5 9B", score: 1, bytes: 5.68e9, bigger: true, fits: true },
      ],
    },
    { feature: "advisor_ask", label: "Ask climbOS", kind: "interactive", model: null, why: "No local model has passed this feature's quality check yet", balanced: null, override: null, options: [] },
  ],
  candidates: [
    { key: "qwen3.5-4b@c", kind: "update", name: "qwen3.5-4b", label: "Qwen3.5 4B (unsloth/Qwen3.5-4B-GGUF@cccccccc)", role: "llm", family: "Qwen3.5", repo: "unsloth/Qwen3.5-4B-GGUF", licence: "apache-2.0", bytes: 2.7e9, minTier: "16gb", status: "gating", why: "Its quality check is running on this Mac", foundAt: new Date().toISOString(), updatedAt: new Date().toISOString(), version: "unsloth/Qwen3.5-4B-GGUF@cccccccc" },
    { key: "gemma@1", kind: "new_model", name: "gemma-4-e4b-it", label: "gemma 4 E4B", role: "llm", family: "Gemma", repo: "unsloth/gemma-4-E4B-it-GGUF", licence: "gemma", bytes: 2.5e9, minTier: "16gb", status: "held", why: "Licence gemma isn't on the allowed list (Apache-2.0, MIT); an Owner decides", foundAt: new Date().toISOString(), updatedAt: new Date().toISOString(), version: "unsloth/gemma-4-E4B-it-GGUF@11111111" },
  ],
  history: [{ id: "h1", at: "2026-12-02T09:00:00Z", kind: "update", model: "qwen3.5-4b", from: "unsloth/Qwen3.5-4B-GGUF@aaaaaaaa", to: "unsloth/Qwen3.5-4B-GGUF@e87f1764", reason: "Passed every feature at least as well as the current version (auto-update)", by: "auto" }],
  team: [
    { deviceId: "a", name: "Studio Mac", thisMac: true, updatedAt: "2026-12-02", report: { tier: "24gb", mode: "balanced", autoUpdate: true, diskUsedMb: 8600, diskFreeGb: 210, models: [{ name: "qwen3.5-4b", version: "x", status: "update_available" }], features: { outreach_label: "qwen3.5-4b", advisor_ask: null }, lastCheck: "2026-12-02", switches: 1 } },
    { deviceId: "b", name: "Laptop", thisMac: false, updatedAt: null, report: null },
  ],
  ...over,
});

const draw = (m: ManagerView, post = vi.fn(async () => ({}) as Record<string, unknown>), download: Parameters<typeof ModelManagerPanel>[0]["download"] = null) =>
  render(
    <ConfirmProvider>
      <ModelManagerPanel m={m} download={download} post={post} busy={null} />
    </ConfirmProvider>,
  );

describe("Admin › Local AI models: the model manager", () => {
  it("shows each model's status, version, size, memory, licence, last use and what it runs here and why", () => {
    draw(view());
    expect(screen.getByText("1 model on this Mac uses 8.6 GB")).toBeTruthy();
    expect(screen.getByText(/212\.0 GB free, at least 10\.0 GB kept free · 24 GB tier · Qwen3\.5 4B loaded/)).toBeTruthy();
    expect(screen.getByText(/Checked for updates 2 h ago, 1 new · next check in 22 h/)).toBeTruthy();
    const row = screen.getByRole("listitem", { name: "Qwen3.5 4B" });
    expect(within(row).getByText("Update available")).toBeTruthy();
    expect(within(row).getByText(/2\.7 GB on disk · about 3\.7 GB memory · Apache-2\.0 · 16 GB Macs and up · last used 5 min ago/)).toBeTruthy();
    expect(within(row).getByText("unsloth/Qwen3.5-4B-GGUF@e87f1764")).toBeTruthy();
    expect(within(row).getByText(/score 1\.00 · qwen3\.5-4b: the smallest model that passed/)).toBeTruthy();
    expect(within(row).getByText(/kept for one-click rollback until 9 Dec/)).toBeTruthy();
    const big = screen.getByRole("listitem", { name: "Qwen3.6 35B-A3B" });
    expect(within(big).getByText("Not downloaded")).toBeTruthy();
    expect(within(big).getByText("Too large for this Mac")).toBeTruthy();
    // Candidates with their reasons, the switch history and every team Mac.
    expect(screen.getByText("Quality check")).toBeTruthy();
    expect(screen.getByText(/Licence gemma isn't on the allowed list/)).toBeTruthy();
    expect(screen.getByText(/Passed every feature at least as well as the current version \(auto-update\)/)).toBeTruthy();
    expect(screen.getByText(/24 GB · 1 model, 8\.6 GB · 1 of 2 AI features local · auto-update on · checked 2026-12-02 · 1 update waiting/)).toBeTruthy();
    expect(screen.getByText(/Hasn't reported its models yet/)).toBeTruthy();
  });

  it("shows the work running now with a bar, what's happening and what's slow", () => {
    draw(view({ work: { kind: "gate", name: "qwen3.5-4b", label: "Qwen3.5 4B", done: 12, total: 64, startedAt: Date.now() - 60_000, what: "Example 12 of 63: outreach draft", slow: "The last example took 34 s" } }));
    const bar = screen.getByRole("progressbar", { name: "Example 12 of 63: outreach draft" });
    expect(bar.getAttribute("aria-valuenow")).toBe("19");
    expect(screen.getByText(/Example 12 of 63: outreach draft \(12 of 64\)/)).toBeTruthy();
    expect(screen.getByText("The last example took 34 s")).toBeTruthy();
  });

  it("a download shows its speed and a Stop button", async () => {
    const post = vi.fn(async () => ({}));
    draw(view(), post, { name: "Qwen3.5 9B", received: 1e9, total: 5.68e9, startedAt: Date.now() - 100_000 });
    expect(screen.getByText(/Downloading Qwen3\.5 9B: 1\.0 GB of 5\.7 GB, 10 MB\/s, about 8 min left/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(post).toHaveBeenCalledWith("cancel", {}, "cancel");
  });

  it("autosaves the team's update policy", async () => {
    const post = vi.fn(async () => ({}));
    draw(view(), post);
    await userEvent.click(screen.getByRole("switch", { name: /Update models automatically/ }));
    expect(post).toHaveBeenCalledWith("policy", { autoUpdate: false }, "policy:autoUpdate");
    await userEvent.click(screen.getByRole("switch", { name: /Pause downloads on a metered network/ }));
    expect(post).toHaveBeenCalledWith("policy", { pauseOnMetered: false }, "policy:pauseOnMetered");
  });

  it("an Admin picks a feature's model from the app's own list and sees a warning when it's bigger than Balanced's", async () => {
    const post = vi.fn(async () => ({ warning: "qwen3.5-9b is bigger than Balanced's qwen3.5-4b (5.7 GB against 2.7 GB): more memory and slower for +0.00 score" }));
    draw(view(), post);
    expect(document.querySelector("select")).toBeNull();
    await userEvent.click(screen.getByRole("combobox", { name: "Model for Label a reply" }));
    await userEvent.click(await screen.findByRole("option", { name: /Qwen3\.5 9B/ }));
    expect(post).toHaveBeenCalledWith("override", { feature: "outreach_label", model: "qwen3.5-9b" }, "override:outreach_label");
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/bigger than Balanced's qwen3\.5-4b/));
  });

  it("asks before Remove and Roll back, in the app's own dialog", async () => {
    const post = vi.fn(async () => ({}));
    draw(view(), post);
    const row = screen.getByRole("listitem", { name: "Qwen3.5 4B" });
    await userEvent.click(within(row).getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/Frees 2\.7 GB\. One feature then runs on another model or the cloud/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("remove", { name: "qwen3.5-4b" }, "remove:qwen3.5-4b"));
    await userEvent.click(within(row).getByRole("button", { name: "Roll back" }));
    const d2 = await screen.findByRole("alertdialog");
    await userEvent.click(within(d2).getByRole("button", { name: "Roll back" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("rollback", { name: "qwen3.5-4b" }, "rollback:qwen3.5-4b"));
    await userEvent.click(within(row).getByRole("button", { name: "Re-run quality check" }));
    expect(post).toHaveBeenCalledWith("gate", { name: "qwen3.5-4b" }, "gate:qwen3.5-4b");
  });

  it("Members see the catalogue but no actions, overrides or team Macs", () => {
    draw(view({ canManage: false, team: null }));
    expect(screen.queryByRole("button", { name: /Check now|Remove|Download|Re-check|Roll back/ })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("Team Macs")).toBeNull();
    for (const s of screen.getAllByRole("switch")) expect(s.getAttribute("aria-disabled") === "true" || s.hasAttribute("disabled") || s.getAttribute("data-disabled") !== null).toBe(true);
  });

  it("a passed candidate waits for an Admin's Switch when auto-update is off", async () => {
    const post = vi.fn(async () => ({}));
    const m = view({ policy: { autoUpdate: false, pauseOnMetered: true, pauseOnBattery: true, overrides: {} }, nextCheck: null });
    m.candidates[0]!.status = "passed";
    draw(m, post);
    expect(screen.getByText(/automatic updates are off/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(post).toHaveBeenCalledWith("switch", { key: "qwen3.5-4b@c" }, "switch:qwen3.5-4b@c");
  });

  it("says how long ago in words", () => {
    const now = Date.parse("2026-12-02T12:00:00Z");
    expect(ago(null, now)).toBe("never");
    expect(ago("2026-12-02T11:59:30Z", now)).toBe("just now");
    expect(ago("2026-11-29T12:00:00Z", now)).toBe("3 days ago");
  });
});
