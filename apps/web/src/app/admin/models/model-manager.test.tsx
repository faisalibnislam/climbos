// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";
import { ago, ModelManagerPanel, type DownloadRow, type ManagerView } from "./model-manager";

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
  chip: "Apple M4 Pro",
  mode: "balanced",
  recommended: { models: ["qwen3.5-4b", "e5-small"], missing: ["e5-small"], missingBytes: 135e6, ready: 1, features: 2, cloudOnly: 1, auto: { on: true, why: "Waits for power (downloads pause on battery)" } },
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
      group: "recommended",
      powers: "For reply labels and reply drafts.",
      previous: { version: "unsloth/Qwen3.5-4B-GGUF@aaaaaaaa", bytes: 2.7e9 },
    },
    {
      name: "e5-small",
      label: "Multilingual E5 small",
      role: "embed",
      purpose: "Meaning of titles, industries, news and company names.",
      licence: "MIT",
      version: "intfloat/multilingual-e5-small@abc12345",
      repo: "intfloat/multilingual-e5-small",
      bytes: 135e6,
      memory: 300e6,
      minTier: "8gb",
      forThisMac: true,
      status: "not_downloaded",
      statusWhy: null,
      lastUsed: null,
      loaded: false,
      inUse: false,
      uses: [],
      rollback: null,
      group: "recommended",
      powers: "Search by meaning, similar companies, titles and industries.",
    },
    {
      name: "qwen3.5-9b",
      label: "Qwen3.5 9B",
      role: "llm",
      purpose: "Longer writing.",
      licence: "Apache-2.0",
      version: "unsloth/Qwen3.5-9B-GGUF@99999999",
      repo: "unsloth/Qwen3.5-9B-GGUF",
      bytes: 5.68e9,
      memory: 7e9,
      minTier: "24gb",
      forThisMac: true,
      status: "not_downloaded",
      statusWhy: null,
      lastUsed: null,
      loaded: false,
      inUse: false,
      uses: [],
      rollback: null,
      group: "optional",
      powers: "Higher quality mode uses it for Make it happen drafts.",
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
      group: "too_big",
      powers: "Needs a Mac with 32 GB of memory or more; this one is in the 24 GB tier.",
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

const draw = (m: ManagerView, post = vi.fn(async () => ({}) as Record<string, unknown>), downloads: DownloadRow[] = []) =>
  render(
    <ConfirmProvider>
      <ModelManagerPanel m={m} downloads={downloads} post={post} busy={null} />
    </ConfirmProvider>,
  );

const openDetails = async (row: HTMLElement) => userEvent.click(within(row).getByRole("button", { name: "Details" }));

describe("Admin › Local AI models: the model manager", () => {
  it("opens with this Mac, how ready local AI is, the disk, and one Download recommended button", async () => {
    const post = vi.fn(async () => ({}));
    draw(view(), post);
    expect(screen.getByRole("heading", { name: "This Mac: Apple M4 Pro, 24 GB · Balanced" })).toBeTruthy();
    expect(screen.getByText("Local AI is ready for 1 of 2 features · 1 more use cloud AI until a local model passes its check")).toBeTruthy();
    expect(screen.getByText(/8\.6 GB of models on this Mac · 212\.0 GB free, at least 10\.0 GB kept free/)).toBeTruthy();
    expect(screen.getByText(/They download by themselves in the background, one at a time\. Waits for power/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Download recommended (1 model, 135 MB)" }));
    expect(post).toHaveBeenCalledWith("install-recommended", {}, "recommended");
  });

  it("says when everything recommended is in place, and when local AI isn't set up", () => {
    draw(view({ recommended: { models: ["qwen3.5-4b"], missing: [], missingBytes: 0, ready: 2, features: 2, cloudOnly: 0, auto: { on: true, why: null } } }));
    expect(screen.getByText("Everything this Mac needs is downloaded")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Download recommended/ })).toBeNull();
    cleanup();
    draw(view({ recommended: { models: ["qwen3.5-4b", "e5-small"], missing: ["qwen3.5-4b", "e5-small"], missingBytes: 2.875e9, ready: 0, features: 2, cloudOnly: 1, auto: { on: false, why: null } } }));
    expect(screen.getByText(/^Local AI is not set up yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download recommended (2 models, 2.9 GB)" })).toBeTruthy();
    expect(screen.getByText("Automatic downloads are off (Settings below).")).toBeTruthy();
  });

  it("groups the models: recommended cards first, optional and too big collapsed, with short cards and the rest under Details", async () => {
    draw(view());
    const recommended = screen.getByRole("region", { name: "Recommended for this Mac" });
    const card = within(recommended).getByRole("listitem", { name: "Qwen3.5 4B" });
    expect(within(card).getByText("Update available")).toBeTruthy();
    expect(within(card).getByText("For reply labels and reply drafts.")).toBeTruthy();
    // No raw ids or versions in the card's own text; they're under Details.
    expect(within(card).queryByRole("button", { name: "Re-check" })).toBeNull();
    await openDetails(card);
    expect(within(card).getByText(/Language model · about 3\.7 GB memory while it runs · Apache-2\.0 · 16 GB Macs and up · last used 5 min ago/)).toBeTruthy();
    expect(within(card).getByText("unsloth/Qwen3.5-4B-GGUF@e87f1764")).toBeTruthy();
    expect(within(card).getByText(/quality score 1\.00/)).toBeTruthy();
    expect(within(card).getByText("Previous version kept for rollback until 9 Dec · 2.7 GB")).toBeTruthy();
    expect(within(recommended).getByRole("listitem", { name: "Multilingual E5 small" })).toBeTruthy();
    // Collapsed: the optional and too-big sections.
    expect(screen.queryByRole("listitem", { name: "Qwen3.5 9B" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Optional, higher quality (1)" }));
    expect(within(screen.getByRole("listitem", { name: "Qwen3.5 9B" })).getByText("Higher quality mode uses it for Make it happen drafts.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Not for this Mac (1)" }));
    expect(within(screen.getByRole("listitem", { name: "Qwen3.6 35B-A3B" })).getByText(/Needs a Mac with 32 GB of memory or more/)).toBeTruthy();
    expect(within(screen.getByRole("listitem", { name: "Qwen3.6 35B-A3B" })).queryByRole("button", { name: "Download" })).toBeNull();
    // Team Macs in one line each.
    expect(screen.getByText(/ready for 1 of 2 features · 24 GB tier · 8\.6 GB of models · 1 update waiting/)).toBeTruthy();
    expect(screen.getByText(/hasn't reported yet/)).toBeTruthy();
  });

  it("shows every download live: bytes, speed, time left, its place in line, and background work paused for someone's", async () => {
    const post = vi.fn(async () => ({}));
    draw(view({ recommended: { models: ["qwen3.5-4b", "e5-small"], missing: [], missingBytes: 0, ready: 1, features: 2, cloudOnly: 1, auto: { on: true, why: null } } }), post, [
      { name: "parakeet-tdt-v3", label: "Parakeet TDT 0.6B v3 (speech)", received: 120e6, total: 670e6, startedAt: Date.now() - 30_000, priority: "person", state: "running", position: null, pausedFor: null, bytesPerSecond: 4e6, secondsLeft: 138, slow: false },
      { name: "e5-small", label: "Multilingual E5 small", received: 0, total: 135e6, startedAt: 0, priority: "person", state: "queued", position: 1, pausedFor: null },
      { name: "smollm3-3b", label: "SmolLM3 3B", received: 400e6, total: 1.9e9, startedAt: 0, staging: true, priority: "background", state: "paused", position: null, pausedFor: "Parakeet TDT 0.6B v3 (speech)" },
    ]);
    const list = screen.getByRole("list", { name: "Downloads" });
    expect(within(list).getByRole("progressbar", { name: "Downloading Parakeet TDT 0.6B v3 (speech)" }).getAttribute("aria-valuenow")).toBe("18");
    expect(within(list).getByText("Downloading Parakeet TDT 0.6B v3 (speech) · 120 of 670 MB · 4 MB/s · about 2 min left")).toBeTruthy();
    expect(within(list).getByText("Multilingual E5 small: waiting, 1st in line · 135 MB")).toBeTruthy();
    expect(within(list).getByText(/SmolLM3 3B \(to check before a switch\): paused at 0\.4 of 1\.9 GB/)).toBeTruthy();
    expect(within(list).getByText("Paused for Parakeet TDT 0.6B v3 (speech), which someone asked for; it resumes where it stopped after that.")).toBeTruthy();
    expect(screen.getByText("Downloading what this Mac needs: 1 model to go")).toBeTruthy();
    // The waiting model's card says so too.
    expect(within(screen.getByRole("listitem", { name: "Multilingual E5 small" })).getByText("Waiting")).toBeTruthy();
    await userEvent.click(within(list).getByRole("button", { name: "Take out of line" }));
    expect(post).toHaveBeenCalledWith("cancel", { name: "e5-small" }, "cancel:e5-small");
    await userEvent.click(within(list).getByRole("button", { name: "Stop" }));
    expect(post).toHaveBeenCalledWith("cancel", { name: "parakeet-tdt-v3" }, "cancel:parakeet-tdt-v3");
  });

  it("notes a slow connection, and shows the manager's other work with its bar", () => {
    draw(view({ work: { kind: "gate", name: "qwen3.5-4b", label: "Qwen3.5 4B", done: 12, total: 64, startedAt: Date.now() - 60_000, what: "Example 12 of 63: outreach draft", slow: "The last example took 34 s" } }), undefined, [
      { name: "qwen3.5-9b", label: "Qwen3.5 9B", received: 1e9, total: 5.68e9, startedAt: Date.now() - 100_000, state: "running", bytesPerSecond: 300_000, secondsLeft: 15_600, slow: true },
    ]);
    expect(screen.getByText(/^Slow connection/)).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Example 12 of 63: outreach draft" }).getAttribute("aria-valuenow")).toBe("19");
    expect(screen.getByText("The last example took 34 s")).toBeTruthy();
  });

  it("autosaves the team's settings, the automatic download among them", async () => {
    const post = vi.fn(async () => ({}));
    draw(view(), post);
    await userEvent.click(screen.getByRole("switch", { name: /Download recommended models by themselves/ }));
    expect(post).toHaveBeenCalledWith("policy", { autoDownload: false }, "policy:autoDownload");
    await userEvent.click(screen.getByRole("switch", { name: /Update models automatically/ }));
    expect(post).toHaveBeenCalledWith("policy", { autoUpdate: false }, "policy:autoUpdate");
    await userEvent.click(screen.getByRole("switch", { name: /Pause downloads on a metered network/ }));
    expect(post).toHaveBeenCalledWith("policy", { pauseOnMetered: false }, "policy:pauseOnMetered");
  });

  it("an Admin picks a feature's model from the app's own list and sees a warning when it's bigger than Balanced's", async () => {
    const post = vi.fn(async () => ({ warning: "Qwen3.5 9B is bigger than Balanced's Qwen3.5 4B (5.7 GB against 2.7 GB): more memory and slower for +0.00 score" }));
    draw(view(), post);
    expect(document.querySelector("select")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Model per feature" }));
    expect(screen.getByText("On Qwen3.5 4B")).toBeTruthy();
    await userEvent.click(screen.getByRole("combobox", { name: "Model for Label a reply" }));
    await userEvent.click(await screen.findByRole("option", { name: /Qwen3\.5 9B/ }));
    expect(post).toHaveBeenCalledWith("override", { feature: "outreach_label", model: "qwen3.5-9b" }, "override:outreach_label");
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/bigger than Balanced's Qwen3\.5 4B/));
  });

  it("asks before Remove and Roll back, in the app's own dialog", async () => {
    const post = vi.fn(async () => ({}));
    draw(view(), post);
    const row = screen.getByRole("listitem", { name: "Qwen3.5 4B" });
    await userEvent.click(within(row).getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/Frees 5\.4 GB\. Label a reply will use cloud AI until it's downloaded again\. Automatic downloads skip it/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("remove", { name: "qwen3.5-4b" }, "remove:qwen3.5-4b"));
    await userEvent.click(within(row).getByRole("button", { name: "Remove previous version" }));
    const d0 = await screen.findByRole("alertdialog");
    expect(d0.textContent).toMatch(/Frees 2\.7 GB\. Roll back is no longer possible afterwards/);
    await userEvent.click(within(d0).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("remove-previous", { name: "qwen3.5-4b" }, "remove-previous:qwen3.5-4b"));
    await userEvent.click(within(row).getByRole("button", { name: "Roll back" }));
    const d2 = await screen.findByRole("alertdialog");
    await userEvent.click(within(d2).getByRole("button", { name: "Roll back" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("rollback", { name: "qwen3.5-4b" }, "rollback:qwen3.5-4b"));
    await openDetails(row);
    await userEvent.click(within(row).getByRole("button", { name: "Re-run quality check" }));
    expect(post).toHaveBeenCalledWith("gate", { name: "qwen3.5-4b" }, "gate:qwen3.5-4b");
  });

  it("Members see the page but no actions, overrides or team Macs", () => {
    draw(view({ canManage: false, team: null }));
    expect(screen.queryByRole("button", { name: /Check now|Remove|^Download|Re-check|Roll back/ })).toBeNull();
    expect(screen.getByText("An Owner or Admin can download the recommended models.")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("Team Macs")).toBeNull();
    for (const s of screen.getAllByRole("switch")) expect(s.getAttribute("aria-disabled") === "true" || s.hasAttribute("disabled") || s.getAttribute("data-disabled") !== null).toBe(true);
  });

  it("a passed candidate waits under Ready to switch, with its gain, for an Admin's Switch", async () => {
    const post = vi.fn(async () => ({}));
    const m = view({ policy: { autoUpdate: false, pauseOnMetered: true, pauseOnBattery: true, overrides: {} }, nextCheck: null });
    m.candidates[0] = { ...m.candidates[0]!, status: "passed", plan: { why: "Switches the weekly brief (+0.13) and likely needs (+0.07) to it" } };
    draw(m, post);
    expect(screen.getByText(/automatic updates are off/)).toBeTruthy();
    expect(screen.getByText("Ready to switch")).toBeTruthy();
    expect(screen.getByText("Switches the weekly brief (+0.13) and likely needs (+0.07) to it")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    expect(post).toHaveBeenCalledWith("switch", { key: "qwen3.5-4b@c" }, "switch:qwen3.5-4b@c");
    // The others and the switch history are one click away.
    await userEvent.click(screen.getByRole("button", { name: "Other new versions and models (1)" }));
    expect(screen.getByText(/Licence gemma isn't on the allowed list/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Switch history (1)" })).toBeTruthy();
  });

  it("shows what the disk holds in parts that add up, lists unfinished files, and cleans them up after a confirm", async () => {
    const post = vi.fn(async () => ({}));
    draw(
      view({
        disk: { modelsBytes: 5.2e9, freeBytes: 212e9, minFreeBytes: 10e9 },
        storage: {
          modelsBytes: 2.74e9,
          models: 1,
          trialsBytes: 0,
          previousBytes: 0.46e9,
          unfinishedBytes: 2e9,
          unfinished: [
            { path: "/m/staging/gemma/x.part", label: "gemma 4 12B", why: "Stopped trial download", bytes: 1.5e9, active: false },
            { path: "/m/junk.bin", label: "junk.bin", why: "Not a model climbOS knows", bytes: 0.5e9, active: false },
          ],
        },
      }),
      post,
    );
    expect(screen.getByText(/^1 model uses 2\.7 GB · trials and previous versions 460 MB · unfinished downloads 2\.0 GB · 212\.0 GB free/)).toBeTruthy();
    const section = screen.getByRole("region", { name: "Unfinished downloads and leftovers (2.0 GB)" });
    expect(within(section).getByText(/gemma 4 12B/).parentElement!.textContent).toBe("gemma 4 12B · Stopped trial download · 1.5 GB");
    await userEvent.click(within(section).getByRole("button", { name: "Clean up" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/Clean up 2\.0 GB\?/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Clean up" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("cleanup", {}, "cleanup"));
  });

  it("Remove unused lists the models and the space in the app's confirm", async () => {
    const post = vi.fn(async () => ({}));
    const m = view({ unused: { names: ["qwen3.5-9b"], bytes: 5.68e9 } });
    m.models.find((x) => x.name === "qwen3.5-9b")!.status = "ready";
    draw(m, post);
    await userEvent.click(screen.getByRole("button", { name: "Remove unused (1 model, 5.7 GB)" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/Qwen3\.5 9B \(5\.7 GB\)\. No feature uses it on this Mac in Balanced mode\. Frees 5\.7 GB/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("remove-unused", {}, "remove-unused"));
  });

  it("a stopped download says why in plain words with Retry and Remove, and a removed model says who removed it", async () => {
    const post = vi.fn(async () => ({}));
    const m = view();
    Object.assign(m.models.find((x) => x.name === "e5-small")!, { stopped: "Download stopped: the connection dropped." });
    Object.assign(m.models.find((x) => x.name === "qwen3.5-9b")!, { removed: { by: "Ana", at: "2026-12-02T10:00:00Z" } });
    draw(m, post);
    const e5 = screen.getByRole("listitem", { name: "Multilingual E5 small" });
    expect(within(e5).getByText("Stopped")).toBeTruthy();
    expect(within(e5).getByText("Download stopped: the connection dropped.")).toBeTruthy();
    await userEvent.click(within(e5).getByRole("button", { name: "Retry" }));
    expect(post).toHaveBeenCalledWith("install", { name: "e5-small" }, "install:e5-small");
    expect(within(e5).getByRole("button", { name: "Remove" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Optional, higher quality (1)" }));
    const q9 = screen.getByRole("listitem", { name: "Qwen3.5 9B" });
    expect(within(q9).getByText("Removed")).toBeTruthy();
    expect(within(q9).getByText(/Removed by Ana/)).toBeTruthy();
  });

  it("shows a trial's live download and why it stopped, with Retry and Remove", async () => {
    const post = vi.fn(async () => ({}));
    const m = view();
    m.candidates = [
      { key: "smol@1", kind: "new_model", name: "smollm3-3b", label: "SmolLM3 3B", role: "llm", family: "SmolLM", repo: "x/y", licence: "apache-2.0", bytes: 1.9e9, minTier: "16gb", status: "downloading", why: "Downloading 1.9 GB to staging", foundAt: new Date().toISOString(), updatedAt: new Date().toISOString(), version: "x/y@1" },
      { key: "gemma@2", kind: "new_model", name: "gemma-4-12b", label: "Gemma 4 12B", role: "llm", family: "Gemma", repo: "x/g", licence: "apache-2.0", bytes: 7e9, minTier: "24gb", status: "stopped", why: "Download stopped: the connection dropped", foundAt: new Date().toISOString(), updatedAt: new Date().toISOString(), version: "x/g@2" },
    ];
    draw(m, post, [{ name: "smollm3-3b", label: "SmolLM3 3B", received: 0.5e9, total: 1.9e9, startedAt: Date.now() - 20_000, staging: true, priority: "background", state: "running", bytesPerSecond: 25e6, secondsLeft: 56 }]);
    const updates = screen.getByRole("region", { name: "Ready to switch and updates" });
    const smol = within(updates).getByRole("listitem", { name: "SmolLM3 3B" });
    expect(within(smol).getByRole("progressbar", { name: "Downloading SmolLM3 3B" })).toBeTruthy();
    expect(within(smol).getByText("Downloading SmolLM3 3B to check before a switch · 0.5 of 1.9 GB · 25 MB/s · about 56 s left")).toBeTruthy();
    const gemma = within(updates).getByRole("listitem", { name: "Gemma 4 12B" });
    expect(within(gemma).getByText("Download stopped: the connection dropped")).toBeTruthy();
    await userEvent.click(within(gemma).getByRole("button", { name: "Retry" }));
    expect(post).toHaveBeenCalledWith("retry-candidate", { key: "gemma@2" }, "retry:gemma@2");
    await userEvent.click(within(gemma).getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/It isn't tried again on this Mac/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("remove-candidate", { key: "gemma@2" }, "remove-candidate:gemma@2"));
  });

  it("says how long ago in words", () => {
    const now = Date.parse("2026-12-02T12:00:00Z");
    expect(ago(null, now)).toBe("never");
    expect(ago("2026-12-02T11:59:30Z", now)).toBe("just now");
    expect(ago("2026-11-29T12:00:00Z", now)).toBe("3 days ago");
  });
});
