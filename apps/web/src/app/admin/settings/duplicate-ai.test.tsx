// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { assistLine } from "../directory/duplicates";
import { DuplicateAiSetting, partLine, type DupAiView } from "./duplicate-ai";

// Admin › Local AI models › Duplicate check with local AI (Mac app only), against fixtures for the RPCs; and the
// verdict line on a duplicate card.

const calls: { name: string; args: Record<string, unknown> }[] = [];
let answers: Record<string, (args: Record<string, unknown>) => unknown> = {};

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/models", useRouter: () => ({ refresh: () => {} }) }));
vi.mock("../directory/local-file", () => ({
  localRpc: async (name: string, args: Record<string, unknown> = {}) => {
    calls.push({ name, args });
    const f = answers[name];
    if (!f) throw new Error(`no fixture for ${name}`);
    return f(args);
  },
}));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const part = (passed: boolean, why: string) => ({ checked: true, passed, current: true, why });
const view = (over: Partial<DupAiView> = {}): DupAiView => ({
  on: true,
  can_manage: true,
  waiting: null,
  installed: { e5: true, gliner: true, qwen: [{ name: "qwen3-1.7b", label: "Qwen3 1.7B" }] },
  parts: { titles: part(true, "passed: 12 of 12 title pairs right (100%)"), names: part(false, "failed: 1 real names called junk; 13 of 14 right (93%)"), pairs: part(true, "Qwen3 1.7B passed: 11 of 12 pairs right (92%)") },
  active: { titles: true, names: false, pairs: "Qwen3 1.7B", groups: true },
  pairs: { open: 3, looked: 40, same: 25, different: 10, not_sure: 5 },
  job: null,
  ...over,
});

beforeEach(() => {
  calls.length = 0;
  answers = {};
});
afterEach(cleanup);

describe("DuplicateAiSetting", () => {
  it("shows each part's quality check and the pairs, and saves the switch", async () => {
    let on = true;
    answers.climbos_directory_dup_ai = () => view({ on });
    answers.climbos_directory_dup_ai_set = (a) => {
      on = a.on as boolean;
      return view({ on });
    };
    render(<DuplicateAiSetting />);
    expect(await screen.findByText("Duplicate check with local AI")).toBeTruthy();
    expect(screen.getByText("Same job title (e5): on, passed: 12 of 12 title pairs right (100%)")).toBeTruthy();
    expect(screen.getByText("Names that aren't people (GLiNER): off, its quality check failed: 1 real names called junk; 13 of 14 right (93%)")).toBeTruthy();
    expect(screen.getByText("3 pairs wait for local AI · 40 looked at: 25 same, 10 different, 5 not sure")).toBeTruthy();
    await userEvent.click(screen.getByRole("switch", { name: "Duplicate check with local AI" }));
    await waitFor(() => expect(calls.some((c) => c.name === "climbos_directory_dup_ai_set" && c.args.on === false)).toBe(true));
    await waitFor(() => expect(screen.queryByText(/pairs wait for local AI/)).toBeNull());
  });

  it("shows a bar with what is happening and what is slow while the job runs, else why it waits", async () => {
    answers.climbos_directory_dup_ai = () =>
      view({ job: { id: "j", status: "running", result: null, progress: { stage: "Checking pairs with local AI", detail: "12 of 40 pairs looked at", percent: 30, slow: "Qwen3 1.7B reads both records of each pair: about 3.1 s a pair" } } });
    render(<DuplicateAiSetting />);
    expect(await screen.findByRole("progressbar", { name: "Checking pairs with local AI" })).toBeTruthy();
    expect(screen.getByText("Checking pairs with local AI · 12 of 40 pairs looked at")).toBeTruthy();
    expect(screen.getByText("Qwen3 1.7B reads both records of each pair: about 3.1 s a pair")).toBeTruthy();
    cleanup();
    answers.climbos_directory_dup_ai = () => view({ waiting: "Waits for the Mac to be plugged in" });
    render(<DuplicateAiSetting />);
    expect(await screen.findByText("Waits for the Mac to be plugged in")).toBeTruthy();
  });

  it("can't be switched by a Member", async () => {
    answers.climbos_directory_dup_ai = () => view({ can_manage: false });
    render(<DuplicateAiSetting />);
    const sw = await screen.findByRole("switch", { name: "Duplicate check with local AI" });
    expect(sw.getAttribute("aria-disabled") === "true" || sw.hasAttribute("disabled") || sw.getAttribute("data-disabled") !== null).toBe(true);
  });
});

describe("partLine and assistLine", () => {
  it("says what each part needs", () => {
    expect(partLine("Pairs", "Qwen", false, part(true, "x"), true)).toBe("Pairs: download Qwen first");
    expect(partLine("Pairs", "Qwen", true, { checked: false, passed: false, current: false }, true)).toBe("Pairs: quality check waits for an idle Mac");
    expect(partLine("Pairs", "Qwen", true, { ...part(true, "x"), current: false }, true)).toBe("Pairs: quality check waits for an idle Mac");
  });

  it("shows local AI's verdict and reason on a duplicate card", () => {
    expect(assistLine({ verdict: "same", explanation: "Same phone and job title", reason: null, not_sure: false })).toBe("Local AI: the same person · Same phone and job title");
    expect(assistLine({ verdict: "different", explanation: "Different roles in different cities", reason: null, not_sure: false })).toBe("Local AI: different people · Different roles in different cities");
    expect(assistLine({ verdict: "not_sure", explanation: null, reason: null, not_sure: true })).toBe("Local AI: not sure");
    expect(assistLine({ explanation: "Both pages list the same role", reason: "Same team page", not_sure: false })).toBe("Local AI: Both pages list the same role");
    expect(assistLine(null)).toBeNull();
  });
});
