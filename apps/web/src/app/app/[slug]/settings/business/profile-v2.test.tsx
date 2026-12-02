// @vitest-environment jsdom
// Settings › Business profile v2: fields save themselves (lists, toggles,
// buyer titles, triggers with words), suggestions show their source and are
// accepted, edited or dismissed, Accept all and Suggest again (with pasted
// text) call the right actions, no native browser dialogs, and the re-rank
// status appears after a change. Fixture data only.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanProfile } from "@climbos/leads/business-profile";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ slug: "fixture-ws" }),
  usePathname: () => "/app/fixture-ws/settings/business",
}));
const saveProfileField = vi.fn(async () => ({ ok: true as const }));
const decideSuggestion = vi.fn(async () => ({ ok: true as const }));
const acceptAllSuggestions = vi.fn(async () => ({ ok: true as const, applied: 2, skipped: 1 }));
const requestProfileSuggestions = vi.fn(async () => ({ requestId: "req-1" }));
const latestProfileRerank = vi.fn(async () => "rerank-1");
vi.mock("@/app/business-profile-actions", () => ({
  saveProfileField: (...a: unknown[]) => saveProfileField(...(a as [])),
  decideSuggestion: (...a: unknown[]) => decideSuggestion(...(a as [])),
  acceptAllSuggestions: (...a: unknown[]) => acceptAllSuggestions(...(a as [])),
  requestProfileSuggestions: (...a: unknown[]) => requestProfileSuggestions(...(a as [])),
  latestProfileRerank: (...a: unknown[]) => latestProfileRerank(...(a as [])),
}));
const jobs = new Map<string, unknown>();
vi.mock("@/lib/use-job-request", () => ({ useJobRequest: (id: string | null) => (id ? (jobs.get(id) ?? { state: "waiting", status: "running", retrying: false, progress: { stage: "Re-scoring fit against who buys", percent: 40 } }) : { state: "idle" }) }));

import { ProfileSuggestions, ProfileV2Editor, RerankStatus, type SuggestionRow } from "./profile-v2";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
beforeEach(() => {
  vi.clearAllMocks();
  window.alert = vi.fn();
  window.confirm = vi.fn();
  window.prompt = vi.fn();
});
afterEach(cleanup);

const PROFILE = cleanProfile({
  oneLiner: "Fixture route planning",
  icp: { industries: ["logistics"], sizes: ["51-200"], roles: [{ title: "Operations Director" }] },
  pains: ["spreadsheets for routes"],
  triggers: [{ kind: "hiring", words: ["dispatcher"] }],
});

describe("profile editor", () => {
  it("saves a list field and a toggle field on their own", async () => {
    render(<ProfileV2Editor slug="fixture-ws" profile={PROFILE} readOnly={false} />);
    const industries = screen.getByLabelText("Industries") as HTMLInputElement;
    expect(industries.value).toBe("logistics");
    await userEvent.clear(industries);
    await userEvent.type(industries, "logistics, couriers");
    fireEvent.blur(industries);
    await waitFor(() => expect(saveProfileField).toHaveBeenCalledWith("fixture-ws", "icp.industries", "logistics, couriers"));
    const sizes = screen.getAllByRole("group", { name: "Company sizes" })[0]!;
    const band = Array.from(sizes.querySelectorAll("button")).find((b) => b.textContent === "201–500")!;
    expect(band.getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(band);
    expect(band.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(saveProfileField).toHaveBeenCalledWith("fixture-ws", "icp.sizes", JSON.stringify(["51-200", "201-500"])));
  });

  it("saves triggers with their words, and shows one-line subtitles", async () => {
    render(<ProfileV2Editor slug="fixture-ws" profile={PROFILE} readOnly={false} />);
    const group = screen.getByRole("group", { name: "Buying triggers" });
    await userEvent.click(Array.from(group.querySelectorAll("button")).find((b) => b.textContent === "Raised money")!);
    await waitFor(() => expect(saveProfileField).toHaveBeenCalledWith("fixture-ws", "triggers", JSON.stringify([{ kind: "funding", words: [] }, { kind: "hiring", words: ["dispatcher"] }])));
    const words = screen.getByLabelText("Hiring: only when it mentions") as HTMLInputElement;
    expect(words.value).toBe("dispatcher");
    await userEvent.type(words, ", operations");
    fireEvent.blur(words);
    await waitFor(() => expect(saveProfileField).toHaveBeenLastCalledWith("fixture-ws", "triggers", JSON.stringify([{ kind: "funding", words: [] }, { kind: "hiring", words: ["dispatcher", "operations"] }])));
    for (const p of screen.getByTestId("profile-v2").querySelectorAll("h2 + p")) expect(p.className).toMatch(/truncate/);
  });

  it("shows an accepted suggestion at once, and the next edit keeps it (docs/action-results.md)", async () => {
    // Accepting a suggestion (or the assistant's update_business_field) changes the stored profile; the page reloads
    // and passes the new profile. Before, every field kept the value it opened with until a reload, and the next
    // edit saved the old list back over the accepted one.
    const { rerender } = render(<ProfileV2Editor slug="fixture-ws" profile={PROFILE} readOnly={false} />);
    const after = cleanProfile({ ...PROFILE, icp: { ...PROFILE.icp, industries: ["logistics", "couriers"], sizes: ["51-200", "201-500"] }, triggers: [{ kind: "funding", words: [] }, { kind: "hiring", words: ["dispatcher"] }], requireBuyerFit: false });
    rerender(<ProfileV2Editor slug="fixture-ws" profile={after} readOnly={false} />);
    const industries = screen.getByLabelText("Industries") as HTMLInputElement;
    await waitFor(() => expect(industries.value).toBe("logistics, couriers"));
    const sizes = screen.getAllByRole("group", { name: "Company sizes" })[0]!;
    expect(Array.from(sizes.querySelectorAll("button")).find((b) => b.textContent === "201–500")!.getAttribute("aria-pressed")).toBe("true");
    const group = screen.getByRole("group", { name: "Buying triggers" });
    expect(Array.from(group.querySelectorAll("button")).find((b) => b.textContent === "Raised money")!.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("switch", { name: /Opportunities match your buyers/ }).getAttribute("aria-checked")).toBe("false");
    // The next edit starts from the accepted values.
    await userEvent.type(industries, ", freight");
    fireEvent.blur(industries);
    await waitFor(() => expect(saveProfileField).toHaveBeenCalledWith("fixture-ws", "icp.industries", "logistics, couriers, freight"));
    const band = Array.from(sizes.querySelectorAll("button")).find((b) => b.textContent === "11–50")!;
    await userEvent.click(band);
    await waitFor(() => expect(saveProfileField).toHaveBeenCalledWith("fixture-ws", "icp.sizes", JSON.stringify(["11-50", "51-200", "201-500"])));
  });

  it("is read-only for viewers", () => {
    render(<ProfileV2Editor slug="fixture-ws" profile={PROFILE} readOnly />);
    expect((screen.getByLabelText("Industries") as HTMLInputElement).disabled).toBe(true);
    for (const b of screen.getByRole("group", { name: "Buying triggers" }).querySelectorAll("button")) expect((b as HTMLButtonElement).disabled).toBe(true);
  });
});

const SUGGESTIONS: SuggestionRow[] = [
  { id: "s1", field: "icp.industries", value: ["freight forwarders"], source_url: "https://fixture-routes.example.test/about", source_snippet: "We work with freight forwarders across Canada", method: "gliner", confidence: 0.7 },
  { id: "s2", field: "oneLiner", value: "Route planning for fleets", source_url: "pasted", source_snippet: "Route planning for fleets", method: "rules", confidence: 0.6 },
  { id: "s3", field: "offers", value: { name: "Route Optimiser", problems: [], priceBand: "$49 per month" }, source_url: "https://fixture-routes.example.test/services", source_snippet: "Route Optimiser", method: "cloud", confidence: 0.7 },
];

describe("suggestions", () => {
  it("shows each suggestion with its source snippet, link and method", () => {
    render(<ProfileSuggestions slug="fixture-ws" suggestions={SUGGESTIONS} hasWebsite readOnly={false} runningId={null} />);
    const items = screen.getAllByTestId("suggestion");
    expect(items).toHaveLength(3);
    expect(items[0]!.textContent).toContain("Industries: freight forwarders");
    expect(items[0]!.textContent).toContain("“We work with freight forwarders across Canada”");
    expect(items[0]!.querySelector("a")!.getAttribute("href")).toBe("https://fixture-routes.example.test/about");
    expect(items[0]!.textContent).toContain("Local AI");
    expect(items[1]!.textContent).toContain("Text you pasted");
    expect(items[2]!.textContent).toContain("Cloud AI");
  });

  it("accepts, edits and dismisses", async () => {
    render(<ProfileSuggestions slug="fixture-ws" suggestions={SUGGESTIONS} hasWebsite readOnly={false} runningId={null} />);
    const [first, second, third] = screen.getAllByTestId("suggestion");
    await userEvent.click(first!.querySelector("button")!);
    await waitFor(() => expect(decideSuggestion).toHaveBeenCalledWith("fixture-ws", "s1", "accept", undefined));
    await userEvent.click(Array.from(second!.querySelectorAll("button")).find((b) => b.textContent === "Edit")!);
    const input = screen.getByLabelText("Edit One-line description") as HTMLInputElement;
    await userEvent.clear(input);
    await userEvent.type(input, "Route planning for regional fleets");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(decideSuggestion).toHaveBeenCalledWith("fixture-ws", "s2", "edit", "Route planning for regional fleets"));
    await userEvent.click(Array.from(third!.querySelectorAll("button")).find((b) => b.textContent === "Dismiss")!);
    await waitFor(() => expect(decideSuggestion).toHaveBeenCalledWith("fixture-ws", "s3", "dismiss", undefined));
    expect(refresh).toHaveBeenCalled();
  });

  it("Accept all, and Suggest again with pasted text and the job's progress; no native dialogs", async () => {
    render(<ProfileSuggestions slug="fixture-ws" suggestions={SUGGESTIONS} hasWebsite readOnly={false} runningId={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Accept all" }));
    await waitFor(() => expect(acceptAllSuggestions).toHaveBeenCalledWith("fixture-ws"));
    await userEvent.click(screen.getByRole("button", { name: "Suggest again" }));
    await userEvent.type(screen.getByLabelText("Anything else to read (optional)"), "We help couriers");
    await userEvent.click(screen.getByRole("button", { name: "Read and suggest" }));
    await waitFor(() => expect(requestProfileSuggestions).toHaveBeenCalledWith("fixture-ws", "We help couriers"));
    await waitFor(() => expect(screen.getByText("Reading your website")).toBeTruthy());
    expect(window.alert).not.toHaveBeenCalled();
    expect(window.confirm).not.toHaveBeenCalled();
    expect(window.prompt).not.toHaveBeenCalled();
  });

  it("says when nothing is waiting, and viewers see no buttons", () => {
    render(<ProfileSuggestions slug="fixture-ws" suggestions={[]} hasWebsite readOnly runningId={null} />);
    expect(screen.getByText("No suggestions waiting")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("re-rank status", () => {
  it("appears after a save with the job's bar and step", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<RerankStatus slug="fixture-ws" initialId={null} />);
    expect(screen.queryByTestId("rerank-status")).toBeNull();
    await act(async () => {
      window.dispatchEvent(new Event("climbos:profile-saved"));
      vi.advanceTimersByTime(700);
    });
    await waitFor(() => expect(screen.getByTestId("rerank-status")).toBeTruthy());
    expect(latestProfileRerank).toHaveBeenCalledWith("fixture-ws");
    expect(screen.getByText("Re-ranking your suggestions")).toBeTruthy();
    vi.useRealTimers();
  });
});

describe("why suggested line", () => {
  it("names what matches, and says when a company isn't suggested", async () => {
    const { WhyLine } = await import("@/components/why-line");
    const { container, rerender } = render(<WhyLine text="Matches your buyers: logistics, 51–200 staff, Canada · Hiring: dispatcher (a trigger you chose)" />);
    expect(container.textContent).toBe("Why: Matches your buyers: logistics, 51–200 staff, Canada · Hiring: dispatcher (a trigger you chose)");
    rerender(<WhyLine text="Excluded industry: Casinos (your business profile), so it isn't suggested." />);
    expect(container.textContent).toBe("Not suggested: Excluded industry: Casinos");
    rerender(<WhyLine text="" />);
    expect(container.textContent).toBe("");
  });
});
