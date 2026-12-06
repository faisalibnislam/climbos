// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { colLabel } from "./export";

// Admin › Directory › Export (Mac app only): the choices from the engine, the
// estimate with Excel's limit, the call that opens the Save panel and starts
// the job, the live bar with Stop, and Reveal in Finder for recent exports.

const now = "2026-12-06T10:00:00.000Z";
const OPTIONS = {
  role: "owner",
  people: { rows: 137_000_000, bytes: 40e9 },
  companies: { rows: 9_000_000 },
  datasets: [
    { id: "d1", name: "Apollo US 2018", source: "Apollo", rows: 93_000_000, bytes: 20e9, kept: true },
    { id: "d2", name: "Trello customers", source: null, rows: 1200, bytes: 2e5, kept: true },
  ],
  columns: {
    people: [{ name: "id", provenance: false }, { name: "email", provenance: false }, { name: "prov", provenance: true }],
    dataset: [{ name: "person_id", provenance: false }, { name: "email", provenance: false }],
    companies: [{ name: "name", provenance: false }],
  },
  limits: { excel_sheet_rows: 1_048_575, excel_max_rows: 5_000_000 },
  recent: [{ job_id: "j0", file: "climbOS Directory 2026-12-05.parquet", path: "/Users/me/Downloads/x.parquet", exists: true, rows: 1200, bytes: 2e5, format: "parquet", finished_at: now }],
};
const running = { id: "j1", kind: "data_dir_export", title: "Exporting the Directory", dataset_id: null, dataset_name: null, status: "running", progress: { stage: "Writing", detail: "Writing CSV · about 1.2M of 3.4M rows · 410 MB written", percent: 40 }, error: null, started_at: now, finished_at: null };

const calls = vi.hoisted(() => [] as [string, Record<string, unknown>][]);
const answers = vi.hoisted(() => ({ jobs: [] as unknown[] }));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/directory", useRouter: () => ({ refresh: () => {} }) }));
vi.mock("./local-file", () => ({
  localRpc: async (name: string, args: Record<string, unknown> = {}) => {
    calls.push([name, args]);
    if (name === "climbos_data_dir_export_options") return OPTIONS;
    if (name === "climbos_data_jobs") return answers.jobs;
    if (name === "climbos_data_dir_export_estimate") {
      const parts = args.parts as string[];
      const rows = parts.reduce((n, p) => n + (p === "people" ? 137_000_000 : p === "d1" ? 93_000_000 : p === "d2" ? 1200 : 9_000_000), 0);
      const big = rows > 5_000_000;
      return { rows, bytes: rows * 100, need_bytes: rows * 130, excel: { ok: !big, reason: big ? `Excel export holds up to 5,000,000 rows (sheets of 1,048,575 each); this is ${rows.toLocaleString("en-GB")} rows. Choose CSV or Parquet.` : null, sheets: 1 }, suggested: rows > 10_000_000 ? "parquet" : "csv" };
    }
    if (name === "climbos_data_dir_export") return { job_id: "j1", path: "/Users/me/Downloads/x.csv" };
    if (name === "climbos_data_dir_export_reveal") return { ok: true };
    if (name === "climbos_data_stop_job") return { ok: true };
    throw new Error(`no answer for ${name}`);
  },
}));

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
  answers.jobs = [];
});
afterEach(cleanup);

const last = (name: string) => calls.filter((c) => c[0] === name).at(-1)?.[1];

describe("Admin › Directory › Export", () => {
  it("names columns plainly", () => {
    expect(colLabel("full_name")).toBe("Full name");
    expect(colLabel("linkedin_url")).toBe("LinkedIn");
  });

  it("lists what can go in, suggests Parquet for 137M people, and says why Excel is off", async () => {
    const { DirectoryExport } = await import("./export");
    render(<DirectoryExport />);
    await waitFor(() => expect(screen.getByText("Apollo US 2018")).toBeTruthy());
    expect(screen.getByRole("checkbox", { name: "All people (merged)" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("checkbox", { name: "Companies (merged)" }).getAttribute("aria-checked")).toBe("false");
    await waitFor(() => expect(screen.getByText(/Excel export holds up to 5,000,000 rows/)).toBeTruthy());
    expect((screen.getByRole("radio", { name: "Excel" }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(screen.getByRole("radio", { name: "Parquet" }).getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByText("climbOS Directory 2026-12-05.parquet")).toBeTruthy();
  });

  it("exports several datasets as one SQL file and shows the live bar with Stop", async () => {
    const user = userEvent.setup();
    const { DirectoryExport } = await import("./export");
    render(<DirectoryExport />);
    await waitFor(() => expect(screen.getByText("Trello customers")).toBeTruthy());
    // Only the small dataset: Excel comes back on; then SQL.
    await user.click(screen.getByRole("checkbox", { name: "All people (merged)" }));
    await user.click(screen.getByRole("checkbox", { name: "Trello customers" }));
    await waitFor(() => expect((screen.getByRole("radio", { name: "Excel" }) as HTMLButtonElement).disabled).toBe(false));
    await user.click(screen.getByRole("radio", { name: "SQL" }));
    expect(screen.getByText(/one table per dataset, loaded with COPY/)).toBeTruthy();
    answers.jobs = [running];
    await user.click(screen.getByRole("button", { name: "Export…" }));
    await waitFor(() => expect(last("climbos_data_dir_export")).toBeTruthy());
    expect(last("climbos_data_dir_export")).toMatchObject({ parts: ["d2"], format: "sql", zip: false, provenance: false, columns: { dataset: ["person_id", "email"] } });
    await waitFor(() => expect(screen.getAllByText(/about 1.2M of 3.4M rows/).length).toBeGreaterThan(0));
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(last("climbos_data_stop_job")).toEqual({ job_id: "j1" }));
  });

  it("reveals a recent export in Finder", async () => {
    const user = userEvent.setup();
    const { DirectoryExport } = await import("./export");
    render(<DirectoryExport />);
    await user.click(await screen.findByRole("button", { name: "Reveal in Finder" }));
    await waitFor(() => expect(last("climbos_data_dir_export_reveal")).toEqual({ job_id: "j0" }));
  });
});
