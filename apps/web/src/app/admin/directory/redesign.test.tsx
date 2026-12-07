// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { AdminDataset, AdminDirectoryJob } from "@/lib/directory";

// Admin › Directory's redesign (owner's decisions 2026-12-02): tabs with the tab in the address and old anchors
// redirected, the step-by-step Import dataset dialog, trust numbers that save themselves with Rebuild as its own
// confirmed action, Erase behind climbOS's own dialog, renaming a dataset in its row, the job row, and the fix for
// the empty white boxes (closed show/hide panels drew their box). Against fixtures for the engine's calls.

const nav = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/directory", useRouter: () => nav }));
const actions = vi.hoisted(() => ({
  eraseDirectoryPerson: vi.fn(),
  saveDirectorySettings: vi.fn(),
  deleteDataset: vi.fn(),
  startDirectoryEnrich: vi.fn(),
  stopDirectoryJob: vi.fn(),
  createDatasetUpload: vi.fn(),
  startDatasetImport: vi.fn(),
}));
vi.mock("@/app/admin-directory-actions", () => actions);

const calls: { name: string; args: Record<string, unknown> }[] = [];
let answers: Record<string, (args: Record<string, unknown>) => unknown> = {};
vi.mock("./local-file", async (orig) => ({
  ...(await orig<typeof import("./local-file")>()),
  localRpc: async (name: string, args: Record<string, unknown> = {}) => {
    calls.push({ name, args });
    const f = answers[name];
    if (!f) throw new Error(`no fixture for ${name}`);
    return f(args);
  },
}));

import { Disclosure } from "@/components/ui/disclosure";
import { ConfirmProvider } from "@/components/ui/confirm";
import { DatasetsSection } from "./datasets";
import { tidyDatasetName } from "./dataset-name";
import { checkColumns, ImportDialog } from "./import-dialog";
import { JobRow } from "./job-row";
import { splitNote } from "./jobs";
import { OldAnchorRedirect } from "./old-anchor-redirect";
import { EraseCard, TrustSettings } from "./settings";
import { directoryTab, directoryTabHref, directoryTabs, hrefForOldAnchor } from "./tabs";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= function () {};
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
});
beforeEach(() => {
  calls.length = 0;
  answers = {};
  nav.replace.mockReset();
  nav.refresh.mockReset();
  for (const f of Object.values(actions)) f.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = "";
});

const withDialog = (ui: ReactNode) => render(<ConfirmProvider>{ui}</ConfirmProvider>);
const called = (name: string) => calls.filter((c) => c.name === name);

const dataset = (over: Partial<AdminDataset> = {}): AdminDataset =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
    name: "Apollo.io Base 2026",
    status: "ready",
    source: "Apollo export",
    licence: "Apollo terms",
    filename: "apollo-base-2026.csv",
    file_bytes: 1_200_000,
    keep_blocked: true,
    rows_read: 6168,
    rows_imported: 5931,
    rows_merged: 139,
    rows_blocked: 652,
    rows_invalid: 98,
    rows_suppressed: 0,
    error: null,
    created_at: "2026-12-02T02:35:00Z",
    imported_at: "2026-12-02T02:36:00Z",
    created_by_email: "dev@climbos.test",
    ...over,
  }) as AdminDataset;

const job = (over: Partial<AdminDirectoryJob> = {}): AdminDirectoryJob => ({
  id: "22222222-2222-4222-8222-222222222222",
  kind: "directory_import",
  dataset_id: dataset().id,
  dataset_name: "Apollo.io Base 2026",
  payload: {},
  status: "done",
  progress: {
    rows_read: 6168,
    inserted: 5931,
    merged: 139,
    blocked: 652,
    invalid: 98,
    note: "98 rejected rows listed in /Users/someone/Library/Application Support/app.climbos.climbOS/directory/rejects/1111.csv",
  },
  error: null,
  attempts: 1,
  created_at: "2026-12-02T02:35:00Z",
  started_at: "2026-12-02T02:35:01Z",
  finished_at: "2026-12-02T02:36:00Z",
  requested_by_email: "dev@climbos.test",
  ...over,
});

describe("tabs and the address", () => {
  it("reads the tab from ?tab=, keeps Mac-only tabs off the web, and links each tab", () => {
    expect(directoryTabs(true).map((t) => t.label)).toEqual(["Overview", "Import", "Clean-up", "Duplicates", "Export", "Settings"]);
    expect(directoryTabs(false).map((t) => t.key)).toEqual(["overview", "import", "settings"]);
    expect(directoryTab("duplicates", true)).toBe("duplicates");
    expect(directoryTab(["settings"], true)).toBe("settings");
    expect(directoryTab("duplicates", false)).toBe("overview");
    expect(directoryTab("nonsense", true)).toBe("overview");
    expect(directoryTab(undefined, true)).toBe("overview");
    expect(directoryTabHref("overview")).toBe("/admin/directory");
    expect(directoryTabHref("cleanup")).toBe("/admin/directory?tab=cleanup");
  });

  it("sends the old one-page anchors to the tab that holds them now", () => {
    expect(hrefForOldAnchor("#duplicates", true)).toBe("/admin/directory?tab=duplicates");
    expect(hrefForOldAnchor("#directory-merge-log", true)).toBe("/admin/directory?tab=duplicates");
    expect(hrefForOldAnchor("#ai-cleanup-title", true)).toBe("/admin/directory?tab=cleanup");
    expect(hrefForOldAnchor("#Which-Source-Wins", true)).toBe("/admin/directory?tab=settings");
    expect(hrefForOldAnchor("#upload", true)).toBe("/admin/directory?tab=import");
    expect(hrefForOldAnchor("#datasets", true)).toBe("/admin/directory");
    expect(hrefForOldAnchor("#duplicates", false)).toBeNull();
    expect(hrefForOldAnchor("#nothing", true)).toBeNull();
  });

  it("replaces /admin/directory#duplicates with the Duplicates tab when the page opens", () => {
    window.location.hash = "#possible-duplicates";
    render(<OldAnchorRedirect local />);
    expect(nav.replace).toHaveBeenCalledWith("/admin/directory?tab=duplicates");
  });
});

describe("the empty white boxes (regression)", () => {
  it("a closed show/hide panel draws no box: its styling sits inside the part browsers hide", () => {
    render(
      <Disclosure summary="More" panelClassName="absolute mt-1 rounded-control border border-line bg-surface p-4 shadow-md">
        <p>Inside</p>
      </Disclosure>,
    );
    const panel = screen.getByText("Inside").parentElement!.parentElement!;
    // hidden="until-found" is drawn as content-visibility: hidden, which keeps the element's own box.
    expect(panel.getAttribute("hidden")).toBe("until-found");
    expect(panel.className).not.toMatch(/border|shadow|p-4|bg-surface|absolute/);
    expect(screen.getByText("Inside").parentElement!.className).toContain("shadow-md");
  });

  it("Enrich opens climbOS's dialog; nothing popover-like is on the page before", async () => {
    const user = userEvent.setup();
    const { container } = withDialog(<DatasetsSection datasets={[dataset()]} jobs={{}} owner local totalBytes={700_000} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    for (const el of container.querySelectorAll("[hidden]")) expect(el.className).not.toMatch(/absolute|shadow|border/);
    expect(screen.queryByLabelText("People to check")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Enrich the whole directory" }));
    const dlg = await screen.findByRole("dialog");
    expect(within(dlg).getByText("Enrich the whole directory")).toBeTruthy();
    expect(within(dlg).getByLabelText("People to check")).toBeTruthy();
  });
});

describe("datasets: rename, menus and Delete", () => {
  it("renames inline: click the name, type, Enter saves through the engine by id", async () => {
    const user = userEvent.setup();
    answers.climbos_directory_rename_dataset = (a) => ({ id: a.dataset_id, name: String(a.name).trim(), changed: true });
    withDialog(<DatasetsSection datasets={[dataset({ name: "93M-US-apollo.io-Personal-csv-2018", status: "importing" })]} jobs={{}} owner local totalBytes={0} />);
    await user.click(screen.getByRole("button", { name: "Rename 93M-US-apollo.io-Personal-csv-2018" }));
    const input = screen.getByLabelText("Dataset name") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "Apollo US personal 2018{Enter}");
    await waitFor(() => expect(called("climbos_directory_rename_dataset")).toHaveLength(1));
    expect(called("climbos_directory_rename_dataset")[0]!.args).toEqual({ dataset_id: dataset().id, name: "Apollo US personal 2018" });
    expect(await screen.findByRole("button", { name: "Rename Apollo US personal 2018" })).toBeTruthy();
    expect(screen.getByText(/from apollo-base-2026\.csv/)).toBeTruthy();
    expect(nav.refresh).toHaveBeenCalled();
  });

  it("Escape puts the name back; an empty name is refused beside the field; a taken one shows the engine's reason", async () => {
    const user = userEvent.setup();
    answers.climbos_directory_rename_dataset = () => {
      throw new Error("Another dataset already has that name.");
    };
    withDialog(<DatasetsSection datasets={[dataset()]} jobs={{}} owner local totalBytes={0} />);
    await user.click(screen.getByRole("button", { name: "Rename Apollo.io Base 2026" }));
    await user.type(screen.getByLabelText("Dataset name"), " draft{Escape}");
    expect(screen.queryByLabelText("Dataset name")).toBeNull();
    expect(screen.getByRole("button", { name: "Rename Apollo.io Base 2026" })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(called("climbos_directory_rename_dataset")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Rename Apollo.io Base 2026" }));
    await user.clear(screen.getByLabelText("Dataset name"));
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Give the dataset a name.")).toBeTruthy();
    expect(screen.getByLabelText("Dataset name")).toBeTruthy();
    expect(called("climbos_directory_rename_dataset")).toHaveLength(0);

    await user.type(screen.getByLabelText("Dataset name"), "Trade show leads Q3{Enter}");
    expect(await screen.findByText(/Another dataset already has that name\./)).toBeTruthy();
    expect(screen.getByLabelText("Dataset name")).toBeTruthy();
  });

  it("the row's ⋯ menu has Rename, Enrich and Delete; Delete asks in climbOS's dialog first", async () => {
    const user = userEvent.setup();
    actions.deleteDataset.mockResolvedValue({ ok: "Deleting in the background." });
    withDialog(<DatasetsSection datasets={[dataset()]} jobs={{}} owner local totalBytes={0} />);
    await user.click(screen.getByRole("button", { name: "More actions for Apollo.io Base 2026" }));
    expect(await screen.findByRole("menuitem", { name: "Enrich…" })).toBeTruthy();
    await user.click(screen.getByRole("menuitem", { name: "Rename" }));
    expect(await screen.findByLabelText("Dataset name")).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "More actions for Apollo.io Base 2026" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText("Delete Apollo.io Base 2026?")).toBeTruthy();
    expect(actions.deleteDataset).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole("button", { name: "Delete dataset" }));
    await waitFor(() => expect(actions.deleteDataset).toHaveBeenCalledTimes(1));
    expect((actions.deleteDataset.mock.calls[0]![1] as FormData).get("id")).toBe(dataset().id);
  });

  it("tags a dataset whose source rows weren't kept, quietly", () => {
    withDialog(<DatasetsSection datasets={[dataset({ sourceRowsKept: false }), dataset({ id: "33333333-3333-4333-8333-333333333333", name: "Kept" })]} jobs={{}} owner local totalBytes={0} />);
    expect(screen.getAllByText("Source rows not kept (very large file)")).toHaveLength(1);
  });

  it("pre-fills a tidy name from the file name", () => {
    expect(tidyDatasetName("93M-US-apollo.io-Lead-Generation-Platform-Personal-csv-2018.csv")).toBe("Apollo US personal 2018");
    expect(tidyDatasetName("trade_show_leads_q3.csv")).toBe("Trade show q3");
    expect(tidyDatasetName("2026.csv")).toBe("2026");
  });
});

describe("the job row", () => {
  it("a status tag, a one-line summary, Show rejected rows instead of the path, and the long text behind Details", async () => {
    const user = userEvent.setup();
    answers.climbos_directory_reveal_rejects = () => ({ shown: true });
    const j = job({ progress: { ...job().progress, cleaned: { email_typo: 150, title: 4052 } as unknown as string } });
    const { container } = render(
      <ul>
        <JobRow job={j} local />
      </ul>,
    );
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.getByText("6,168 rows, 5,931 new, 139 merged, 652 blocked, 98 invalid")).toBeTruthy();
    expect(container.textContent).not.toContain("/Users/someone");
    await user.click(screen.getByRole("button", { name: "Show 98 rejected rows" }));
    await waitFor(() => expect(called("climbos_directory_reveal_rejects")[0]?.args).toEqual({ job_id: j.id }));
    await user.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText(/^Clean-up:/)).toBeTruthy();
  });

  it("leaves room for Retry and a reason line", async () => {
    const retry = vi.fn();
    render(
      <ul>
        <JobRow job={job({ kind: "directory_enrich", status: "failed", error: "No web search key", progress: {} })} local onRetry={retry} reason="0 of 0 searches: no web search key in Admin › API keys" />
      </ul>,
    );
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText(/0 of 0 searches: no web search key/)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("reads an import's rejected-rows note", () => {
    expect(splitNote("1.2k rejected rows listed in /a/b.csv")).toEqual({ rejects: "1.2k", note: null });
    expect(splitNote("Stopped by staff")).toEqual({ rejects: null, note: "Stopped by staff" });
  });
});

describe("the Import dataset dialog", () => {
  const preview = (headers: string[], sample: string[]) => ({ kind: "csv", path: "/Volumes/Data/conference.csv", filename: "conference-2026.csv", bytes: 121_000, headers, sample: [sample] });

  it("goes step by step: choose a file, details, check columns, then import with the live bar", async () => {
    const user = userEvent.setup();
    answers.climbos_directory_pick_file = () => ({ path: "/Volumes/Data/conference.csv" });
    answers.climbos_directory_preview = () => preview(["Email", "Full name", "Phone", ""], ["a@b.com", "Ana B", "", "x"]);
    answers.climbos_directory_import_local = () => ({ dataset_id: "d1", job_id: "j1" });
    let polls = 0;
    answers.climbos_directory_jobs = () => [
      polls++ < 1
        ? { id: "j1", status: "running", progress: { stage: "Reading rows", percent: 40 }, error: null, started_at: new Date().toISOString() }
        : { id: "j1", status: "done", progress: { rows_read: 819, inserted: 787, merged: 19, blocked: 0, invalid: 13 }, error: null, started_at: new Date().toISOString() },
    ];
    render(<ImportDialog open onOpenChange={() => {}} local />);
    const dlg = await screen.findByRole("dialog");
    const steps = within(dlg).getByRole("list", { name: "Steps" });
    expect(within(steps).getByText("Choose file").closest("li")!.getAttribute("aria-current")).toBe("step");
    expect(within(dlg).getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(true);

    await user.click(within(dlg).getByRole("button", { name: "Choose file" }));
    expect(await within(dlg).findByText("conference-2026.csv")).toBeTruthy();
    await user.click(within(dlg).getByRole("button", { name: "Next" }));

    // Details: the name is pre-filled, tidied from the file's.
    const name = within(dlg).getByLabelText("Dataset name") as HTMLInputElement;
    expect(name.value).toBe("Conference 2026");
    await user.click(within(dlg).getByRole("button", { name: "Next" }));

    // Columns: problems flagged on the column.
    expect(within(steps).getByText("Check columns").closest("li")!.getAttribute("aria-current")).toBe("step");
    expect(within(dlg).getByText(/Empty in the first row/)).toBeTruthy();
    expect(within(dlg).getByText(/No header in the file/)).toBeTruthy();
    await user.click(within(dlg).getByRole("button", { name: "Import" }));

    await waitFor(() => expect(called("climbos_directory_import_local")).toHaveLength(1));
    const args = called("climbos_directory_import_local")[0]!.args;
    expect(args).toMatchObject({ name: "Conference 2026", path: "/Volumes/Data/conference.csv", keep_blocked: true });
    expect((args.mapping as Record<string, string>)["0"]).toBe("email");
    expect(await within(dlg).findByText(/Imported: 819 rows, 787 new/, {}, { timeout: 3000 })).toBeTruthy();
    expect(within(dlg).getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("won't import without a column to match people by", async () => {
    const user = userEvent.setup();
    answers.climbos_directory_preview = () => preview(["Full name", "Title"], ["Ana B", "CEO"]);
    render(<ImportDialog open onOpenChange={() => {}} local />);
    const dlg = await screen.findByRole("dialog");
    await user.type(within(dlg).getByLabelText("Path to the file"), "/Volumes/Data/names.csv");
    await user.click(within(dlg).getByRole("button", { name: "Read file" }));
    await within(dlg).findByText("conference-2026.csv");
    await user.click(within(dlg).getByRole("button", { name: "Next" }));
    await user.click(within(dlg).getByRole("button", { name: "Next" }));
    expect(within(dlg).getByRole("alert").textContent).toContain("Map a column to Email or LinkedIn");
    expect(within(dlg).getByRole("button", { name: "Import" }).hasAttribute("disabled")).toBe(true);
    expect(checkColumns(["Full name"], ["Ana"], { "0": "full_name" }).blocking).toMatch(/Email or LinkedIn/);
  });
});

describe("Settings: which source wins", () => {
  const trust = {
    sources: [
      { source: "edit", label: "edit", trust: 90 },
      { source: "web_search", label: "web_search", trust: 40 },
      { source: "ds:11111111-1111-4111-8111-111111111111", label: "Apollo.io Base 2026", trust: 50 },
    ],
    pending: { trust_changed: false, people_changed: false },
    rebuild_job: null,
  };

  it("is a table that saves each number by itself, without rebuilding", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    answers.climbos_directory_trust = () => trust;
    answers.climbos_directory_save_trust = () => ({ job_id: null, saved: 1 });
    withDialog(<TrustSettings owner />);
    const input = await screen.findByLabelText("Trust for Web search");
    expect(screen.getByRole("columnheader", { name: "What it is" })).toBeTruthy();
    expect(screen.getAllByText("LinkedIn profiles and details found with a web search").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
    fireEvent.change(input, { target: { value: "45" } });
    expect(screen.getByText("Saving…")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(900));
    await waitFor(() => expect(called("climbos_directory_save_trust")).toHaveLength(1));
    expect(called("climbos_directory_save_trust")[0]!.args).toEqual({ trust: { web_search: 45 }, rebuild: false });
    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy());
    expect(called("climbos_directory_rebuild")).toHaveLength(0);
    expect(screen.getByText(/The ranking changed since the records were merged/)).toBeTruthy();
  });

  it("rebuilds only after a yes in climbOS's dialog, then follows the job's bar", async () => {
    const user = userEvent.setup();
    answers.climbos_directory_trust = () => ({ ...trust, pending: { trust_changed: true, people_changed: false } });
    answers.climbos_directory_rebuild = () => ({ job_id: "r1" });
    answers.climbos_directory_jobs = () => [{ id: "r1", status: "running", progress: { stage: "Merging records", detail: "120 of 400 changed people", percent: 30 }, error: null, started_at: new Date().toISOString() }];
    withDialog(<TrustSettings owner />);
    await user.click(await screen.findByRole("button", { name: "Rebuild…" }));
    const ask = await screen.findByRole("alertdialog");
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(called("climbos_directory_rebuild")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Rebuild…" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Rebuild" }));
    await waitFor(() => expect(called("climbos_directory_rebuild")).toHaveLength(1));
    expect(await screen.findByText("Rebuilding merged records")).toBeTruthy();
    expect(await screen.findByText(/120 of 400 changed people/)).toBeTruthy();
  });

  it("shows each dataset's age and the trust it counts as, and flags datasets without a date", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const old = "ds:22222222-2222-4222-8222-222222222222";
    const undated = "ds:33333333-3333-4333-8333-333333333333";
    answers.climbos_directory_trust = () => ({
      sources: [
        { source: "edit", label: "edit", trust: 90 },
        { source: old, label: "Apollo 2018", trust: 50, effective: 6.5, date_known: true, day: "2018-06-01", age_years: 8.5, age_factor: 0.13 },
        { source: undated, label: "Old list", trust: 50, effective: 50, date_known: false, day: null, age_years: null, age_factor: 1 },
      ],
      pending: { trust_changed: true, as_of_changed: true, people_changed: false },
      age_day: "2026-12-07",
      half_life_years: 3,
      rebuild_job: null,
    });
    answers.climbos_directory_save_trust = () => ({ job_id: null, saved: 1 });
    withDialog(<TrustSettings owner />);
    await screen.findByLabelText("Trust for Apollo 2018");
    expect(screen.getByRole("columnheader", { name: "Data age" })).toBeTruthy();
    expect(screen.getAllByText("8.5 years · Jun 2018").length).toBeGreaterThan(0);
    expect(screen.getByTestId(`effective-${old}`).textContent).toBe("Counts as 6.5");
    // No date: its trust doesn't age, and it says so.
    expect(screen.getAllByText("Date unknown").length).toBeGreaterThan(0);
    expect(screen.queryByTestId(`effective-${undated}`)).toBeNull();
    expect(screen.getByText(/A dataset's trust halves every 3 years/)).toBeTruthy();
    expect(screen.getByText(/Data ages changed since the records were merged/)).toBeTruthy();
    // A new number shows its effect after age at once.
    fireEvent.change(screen.getByLabelText("Trust for Apollo 2018"), { target: { value: "400" } });
    await act(() => vi.advanceTimersByTimeAsync(900));
    await waitFor(() => expect(screen.getByTestId(`effective-${old}`).textContent).toBe("Counts as 52"));
  });
});

describe("Settings: Erase a person", () => {
  it("names the address in climbOS's dialog and erases only after a yes", async () => {
    const user = userEvent.setup();
    actions.eraseDirectoryPerson.mockResolvedValue({ ok: "Erased." });
    withDialog(<EraseCard />);
    await user.type(screen.getByLabelText("Email of the person to erase"), "jo@example.com");
    await user.click(screen.getByRole("button", { name: "Erase person" }));
    let ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText("Erase jo@example.com?")).toBeTruthy();
    expect(within(ask).getByText(/can't be undone/)).toBeTruthy();
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(actions.eraseDirectoryPerson).not.toHaveBeenCalled();

    await user.click(screen.getAllByRole("button", { name: "Erase person" }).find((b) => b.getAttribute("type") === "submit")!);
    ask = (await screen.findAllByRole("alertdialog")).at(-1)!;
    await user.click(within(ask).getByRole("button", { name: "Erase person" }));
    await waitFor(() => expect(actions.eraseDirectoryPerson).toHaveBeenCalledTimes(1));
    expect((actions.eraseDirectoryPerson.mock.calls[0]![1] as FormData).get("email")).toBe("jo@example.com");
  });
});

describe("disk space", () => {
  const report = (rejects = 4000) => ({
    measured_at: new Date().toISOString(),
    ms: 12,
    total: 18_400_000_000,
    free: 312_000_000_000,
    categories: { people: 12_000_000_000, search: 4_000_000_000, companies: 300_000_000, cleanup: 100_000_000, rejects, leftovers: 2_000_000_000 - rejects, other: 0 },
    datasets: [{ id: dataset().id, bytes: 18_400_000_000, people: 12_000_000_000, search: 4_000_000_000, shared: 400_000_000, rejects, leftovers: 2_000_000_000 - rejects, share: 1 }],
    leftovers: [{ kind: "import", bytes: 2_000_000_000 - rejects, job_id: "j0", dataset_id: dataset().id }],
    leftover_bytes: 2_000_000_000 - rejects,
  });

  it("shows the Directory's total and free space with its split, and Clean up asks first", async () => {
    const user = userEvent.setup();
    const { DiskCard, DiskProvider } = await import("./disk");
    answers.climbos_directory_disk = () => report();
    answers.climbos_data_clear_temp = () => ({ job_id: "c1" });
    answers.climbos_directory_jobs = () => [{ id: "c1", status: "running", progress: { stage: "Clearing leftovers", detail: "1 of 1: 2.0 GB of import staging files", percent: 50 }, error: null, started_at: new Date().toISOString() }];
    withDialog(
      <DiskProvider local>
        <DiskCard canManage />
      </DiskProvider>,
    );
    expect(await screen.findByText("Directory: 18.4 GB on disk · 312 GB free")).toBeTruthy();
    for (const label of ["People data", "Search index", "Companies", "Clean-up data", "Leftovers"]) expect(screen.getByText(label)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Clean up leftovers · 2\.0 GB/ }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText(/A running import's files stay/)).toBeTruthy();
    expect(called("climbos_data_clear_temp")).toHaveLength(0);
    await user.click(within(ask).getByRole("button", { name: "Clean up" }));
    await waitFor(() => expect(called("climbos_data_clear_temp")).toHaveLength(1));
    expect(await screen.findByText(/of import staging files/)).toBeTruthy();
  });

  it("says plainly why Compact can't start", async () => {
    const user = userEvent.setup();
    const { DiskCard, DiskProvider } = await import("./disk");
    answers.climbos_directory_disk = () => report();
    answers.climbos_data_compact = () => {
      throw new Error("An import is running. Compact the Directory when it has finished.");
    };
    withDialog(
      <DiskProvider local>
        <DiskCard canManage />
      </DiskProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Compact…" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Compact" }));
    expect(await screen.findByText("An import is running. Compact the Directory when it has finished.")).toBeTruthy();
  });

  it("shows backups on their own line with where they live, outside the total and Clean up", async () => {
    const { DiskCard, DiskProvider } = await import("./disk");
    const root = "/Volumes/Corsair/climbOS/climbos-backups";
    answers.climbos_directory_disk = () => ({
      ...report(),
      backups: { bytes: 4_200_000_000, snapshots: 7, roots: [{ kind: "drive", root, bytes: 4_200_000_000 }], next: { kind: "drive", root, note: null }, note: null },
    });
    withDialog(
      <DiskProvider local>
        <DiskCard canManage />
      </DiskProvider>,
    );
    expect(await screen.findByText("Directory: 18.4 GB on disk · 312 GB free")).toBeTruthy();
    const line = screen.getByLabelText("Backups");
    expect(within(line).getByText("4.2 GB")).toBeTruthy();
    expect(within(line).getByText(`· 7 kept on the working space drive (${root})`)).toBeTruthy();
    expect(within(line).getByText(/Not in the total above\. Clean up never removes a kept backup/)).toBeTruthy();
    // Clean up still offers only the leftovers.
    expect(screen.getByRole("button", { name: /Clean up leftovers · 2\.0 GB/ })).toBeTruthy();
  });

  it("a dataset shows its size, its breakdown in Details, and its rejected rows file can be removed", async () => {
    const user = userEvent.setup();
    const { DiskProvider } = await import("./disk");
    let rejects = 4000;
    answers.climbos_directory_disk = () => report(rejects);
    answers.climbos_directory_remove_rejects = () => {
      rejects = 0;
      return { removed: true, bytes: 4000 };
    };
    withDialog(
      <DiskProvider local>
        <DatasetsSection datasets={[dataset()]} jobs={{ [dataset().id]: { imported: job(), deleting: false } }} owner local totalBytes={0} />
      </DiskProvider>,
    );
    expect((await screen.findAllByText(/18\.4 GB on disk/)).length).toBe(2); // the header and the row
    await user.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText("Search index share")).toBeTruthy();
    expect(screen.getByText(/People in several datasets are counted in each dataset's share/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "More actions for Apollo.io Base 2026" }));
    expect(await screen.findByRole("menuitem", { name: "Show 98 rejected rows" })).toBeTruthy();
    await user.click(screen.getByRole("menuitem", { name: "Remove rejected rows file…" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove file" }));
    await waitFor(() => expect(called("climbos_directory_remove_rejects")[0]?.args).toEqual({ dataset_id: dataset().id }));
    expect(await screen.findByText(/Removed the rejected rows file \(4\.0 KB\)/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "More actions for Apollo.io Base 2026" }));
    await screen.findByRole("menuitem", { name: "Enrich…" });
    expect(screen.queryByRole("menuitem", { name: /rejected rows/ })).toBeNull();
  });
});
