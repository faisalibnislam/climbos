// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";

// Admin › Data's tabs render from the engine's answers (Mac app only): each
// panel with a fixture for every climbos_data_* call it makes.

const now = "2026-11-30T10:00:00.000Z";
const job = { id: "j1", kind: "data_backup", title: "Backing up", dataset_id: null, dataset_name: null, status: "running", progress: { stage: "Copying the directory", detail: "File 2 of 9", percent: 30 }, error: null, started_at: now, finished_at: null };
const FIXTURES: Record<string, unknown> = {
  climbos_data_jobs: [job],
  climbos_data_overview: {
    role: "owner",
    totals: { people: 1200, companies: 300, imports: 2, disk: 5e8 },
    disk: [{ key: "directory", label: "Directory (people Parquet)", bytes: 4e8 }],
    last: { import: now, sync: null, backup: now },
    health: { people: 1200, with_email: 1000, with_work_email: 700, verified: 100, region_blocked: 20, suppressed: 3, invalid: 5, rejected: 12, stale: 4, duplicates: 7 },
    jobs: [job],
    trash: 1,
  },
  climbos_data_imports: {
    role: "owner",
    datasets: [
      {
        id: "d1", name: "Leads 2026", source: "Vendor", licence: "1 year", licence_ends_on: "2027-01-01", filename: "leads.csv", file_bytes: 1e6, status: "ready", error: null,
        rows_read: 100, rows_imported: 90, rows_merged: 5, rows_blocked: 2, rows_invalid: 3, rows_suppressed: 0, created_at: now, imported_at: now, created_by_email: "o@x.io",
        notes: null, refresh_schedule: null, refresh_last_at: null, refresh_last_ok: null, refresh_last_result: null, busy: false, type: "csv", path: "/Users/me/leads.csv", connection_id: null,
        has_source_rows: true, has_rejects: true,
        runs: [{ version: 2, kind: "reimport", file_name: "leads.csv", file_path: "/Users/me/leads.csv", file_bytes: 1e6, file_mtime: now, fingerprint: "sha256:abc", rows_total: 100, counts: { read: 100, added: 2, updated: 1, removed: 1 }, cleanup: {}, status: "done", started_at: now, finished_at: now, imported_by_email: "o@x.io" }],
      },
    ],
    trash: [{ id: "t1", dataset_id: "d2", name: "Old list", people: 10, only_here: 4, shared: 6, bytes: 1000, deleted_at: now, purge_after: now, status: "trashed" }],
  },
  climbos_data_connections: [{ id: "c1", label: "Postgres · me@db:5432/crm", datasets: [{ id: "d3", name: "CRM", what: "people", refresh_schedule: "daily", refresh_last_at: now, refresh_last_ok: true, refresh_last_result: "No changes" }] }],
  climbos_data_suppressions: { total: 1, rows: [{ value: "no@spam.io", reason: "Asked", source: "opt_out", created_at: now, workspace_name: null, created_by_email: null }] },
  climbos_data_erasures: [{ id: "e1", email_masked: "b•••@x.io", requested_by: "By email", requested_at: now, note: null, removed: { directory: 1, trash: 1 }, handled_at: now, handled_by_email: "o@x.io" }],
  climbos_data_licences: [{ source: "Vendor", licence: "1 year", ends_on: "2026-12-10", remove_on_expiry: false, reminded_at: null, expired_at: null, datasets: 1, dataset_names: ["Leads 2026"], days_left: 10 }],
  climbos_data_retention: { rejects_days: 90, job_logs_days: 90, trash_days: 30 },
  climbos_data_regions: { blocked_countries: ["DE", "GB"], region_blocked_people: 20, datasets: [{ name: "Leads 2026", keep_blocked: true, rows_blocked: 2 }], rule: "EU and UK people are blocked." },
  climbos_data_audit: [{ id: 1, created_at: now, action: "admin.data_exported", target_type: "data_export", target_id: null, details: { people: 3 }, actor_email: "o@x.io" }],
  climbos_data_backups: {
    role: "owner",
    backups: [
      {
        id: "b1", created_at: now, kind: "nightly", format: 2, directory: { totals: { people: 1200 } },
        datasets: [{ id: "d1", name: "Leads 2026", people: 90, source_rows_kept: true }, { id: "d9", name: "Apollo 93M", people: 1100, source_rows_kept: false }],
        tables: { directory_datasets: 2 }, bytes: 18_400_000_000, own_bytes: 120_000_000, r2: { uploaded: false, note: "" },
        location: { kind: "drive", root: "/Volumes/Corsair/climbOS/climbos-backups", label: "the working space drive (/Volumes/Corsair/climbOS/climbos-backups)", note: null },
      },
    ],
    location: { kind: "drive", root: "/Volumes/Corsair/climbOS/climbos-backups", note: null, bytes: 18_500_000_000, snapshots: 1 },
    test: { at: "2026-12-02T03:00:00.000Z", ok: true, message: "Test restore OK: the backup restored 1,200 people, matching the backup.", backup_id: "b1" },
    settings: { keep: 7, nightly: true },
    exports: [{ file: "2026-11-30 People.csv", bytes: 2000, created_at: now }],
    datasets: [{ id: "d1", name: "Leads 2026" }],
    countries: [{ country: "US", n: 900 }],
  },
  climbos_data_backup_preview: { backup: { created_at: now, people: 1200 }, people_now: 1150, people_then: 1200, datasets_back: ["Apollo 93M"], datasets_removed: [], datasets_changed: [], not_kept: ["Apollo 93M"] },
  climbos_data_backup_restore: { job_id: "r1" },
  climbos_data_rollback_preview: { backup: { id: "b1", kind: "backup", created_at: now, bytes: 2e6 }, other_macs: 1, team_macs: 2 },
  climbos_data_rollback: { started: true, status: null },
  climbos_data_cloud_status: { available: true, state: { last_ok_ms: Date.parse("2026-12-07T03:10:00Z"), last_bytes: 52_000_000 }, fetch: null, policy: { daily: 7, weekly: 4, min_battery: 50 } },
  climbos_data_cloud_list: { copies: [{ name: "2026-12-07.cbak", size: 52_000_000, uploaded: now, meta: { created: "2026-12-07T02:00:00Z", device: "aaaa000000000001" } }] },
  climbos_data_cloud_fetch: { started: true, fetch: { state: "running", name: "2026-12-07.cbak", stage: "Downloading", detail: "Downloading the 2026-12-07 cloud copy: 10.0 MB of 49.6 MB", percent: 20 } },
  climbos_data_rollback_status: {
    status: { running: true, ok: null, backup_created_at: now, stage: "Putting the database back", detail: "4.0 MB loaded", slow: "Loading every table and rebuilding its indexes: about a minute per GB", percent: 50, history: ["Stopping background work", "Taking a safety backup"], started_at: Date.now(), message: null },
    safety: [],
  },
  climbos_data_storage: {
    role: "owner",
    layers: [{ key: "directory", label: "Directory (people Parquet)", bytes: 4e8, path: "/x" }, { key: "backups", label: "Backups", bytes: 1e6, path: "/y", note: "Only what isn't shared" }],
    directory: { version: 4, people: 1200, bytes: 4e8, files: 9, updated_at: now },
    attachments: { bytes: 2.5e8, files: 42, warn: false },
    devices: [{ name: "Studio", this_device: true, full_copy: true, version: 4, people: 1200, bytes: 4e8, updated_at: now }],
  },
};

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/data", useRouter: () => ({ refresh: () => {} }) }));
const rpcCalls = vi.hoisted(() => [] as [string, unknown][]);
vi.mock("../directory/local-file", () => ({
  localRpc: async (name: string, args?: unknown) => {
    rpcCalls.push([name, args]);
    if (!(name in FIXTURES)) throw new Error(`no fixture for ${name}`);
    return FIXTURES[name];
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
afterEach(cleanup);

const show = (el: React.ReactNode) => render(<ConfirmProvider>{el}</ConfirmProvider>);

describe("Admin › Data panels", () => {
  it("Overview: totals, health, last changes and the running job", async () => {
    const { OverviewPanel } = await import("./overview-panel");
    show(<OverviewPanel />);
    await waitFor(() => expect(screen.getByText("1,200")).toBeTruthy());
    expect(screen.getByText("With a work email")).toBeTruthy();
    expect(screen.getByText("58.3%")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText(/Copying the directory/).length).toBeGreaterThan(0));
  });

  it("Imports: datasets with versions and counts, the trash and connections", async () => {
    const { ImportsPanel } = await import("./imports/imports-panel");
    show(<ImportsPanel />);
    await waitFor(() => expect(screen.getByText("Leads 2026")).toBeTruthy());
    expect(screen.getByText(/100 read · 2 added · 1 updated · 1 removed/)).toBeTruthy();
    expect(screen.getByText("Old list")).toBeTruthy();
    expect(screen.getByText("Empty trash now")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Postgres · me@db:5432/crm")).toBeTruthy());
  });

  it("Privacy: suppressions, erasures, licences, retention, regions and the audit log", async () => {
    const { PrivacyPanel } = await import("./privacy/privacy-panel");
    show(<PrivacyPanel />);
    await waitFor(() => expect(screen.getByText("no@spam.io")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("b•••@x.io")).toBeTruthy());
    expect(screen.getByText("10 days left")).toBeTruthy();
    expect(screen.getByText(/20 people blocked now/)).toBeTruthy();
    expect(screen.getByText("Data exported")).toBeTruthy();
  });

  it("Backups: where they are, the last test restore, snapshots with their datasets, settings and exports", async () => {
    const { BackupsPanel } = await import("./backups/backups-panel");
    show(<BackupsPanel />);
    await waitFor(() => expect(screen.getByText("Nightly")).toBeTruthy());
    expect(screen.getByText("On the working space drive (/Volumes/Corsair/climbOS/climbos-backups); the database also goes to Cloud copies below.")).toBeTruthy();
    expect(screen.getByText("Last test restore: OK")).toBeTruthy();
    expect(screen.getByText("· 2 Dec")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Test restore now" })).toBeTruthy();
    expect(screen.getByText("Working space drive")).toBeTruthy();
    expect(screen.getByText(/1,200 people · 2 datasets · 18\.4 GB · 120\.0 MB new/)).toBeTruthy();
    expect(screen.getByText("Leads 2026, Apollo 93M (very large)")).toBeTruthy();
    expect(screen.getByText("Restore all…")).toBeTruthy();
    expect(screen.getByText("2026-11-30 People.csv")).toBeTruthy();
  });

  it("Backups: restoring everything says every dataset comes back, very large ones included, and asks first", async () => {
    const user = userEvent.setup();
    const { BackupsPanel } = await import("./backups/backups-panel");
    show(<BackupsPanel />);
    await user.click(await screen.findByRole("button", { name: "Restore all…" }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText(/Every dataset comes back, very large ones included \(Apollo 93M\)\./)).toBeTruthy();
    expect(within(ask).getByText(/1,150 people now, 1,200 then/)).toBeTruthy();
    await user.click(within(ask).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("Backups: the Owner puts everything back only after typing RESTORE, then sees the rollback's progress", async () => {
    const user = userEvent.setup();
    const { BackupsPanel } = await import("./backups/backups-panel");
    show(<BackupsPanel />);
    await user.click(await screen.findByRole("button", { name: "Put everything back to this backup…" }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText(/Leads, contacts, workspaces, outreach and settings go back/)).toBeTruthy();
    expect(within(ask).getByText(/suppressions, erased people and the Directory stay as they are now/)).toBeTruthy();
    expect(within(ask).getByText("Your teammate's Mac gets the rollback through sync.")).toBeTruthy();
    expect(within(ask).getByText("A safety backup of now is taken first, so you can undo this.")).toBeTruthy();
    const go = within(ask).getByRole("button", { name: "Put everything back" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await user.type(within(ask).getByLabelText("Type RESTORE to confirm"), "restore");
    expect(go.disabled).toBe(true);
    await user.clear(within(ask).getByLabelText("Type RESTORE to confirm"));
    await user.type(within(ask).getByLabelText("Type RESTORE to confirm"), "RESTORE");
    expect(go.disabled).toBe(false);
    await user.click(go);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(rpcCalls.find(([n]) => n === "climbos_data_rollback")?.[1]).toEqual({ backup_id: "b1", confirm: "RESTORE" });
    await waitFor(() => expect(screen.getAllByText(/Putting the database back/).length).toBeGreaterThan(0));
    expect(screen.getByText(/about a minute per GB/)).toBeTruthy();
  });

  it("Backups: the Owner restores from a cloud copy: downloaded with a progress bar, then the rollback's confirmation", async () => {
    const user = userEvent.setup();
    const status = FIXTURES.climbos_data_cloud_status as { fetch: unknown };
    try {
      const { BackupsPanel } = await import("./backups/backups-panel");
      show(<BackupsPanel />);
      expect(await screen.findByText("7 Dec 2026")).toBeTruthy();
      expect(screen.getByText(/Uploads wait on battery under 50%/)).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Restore from cloud copy…" }));
      expect(rpcCalls.find(([n]) => n === "climbos_data_cloud_fetch")?.[1]).toEqual({ name: "2026-12-07.cbak" });
      expect(await screen.findByText(/10\.0 MB of 49\.6 MB/)).toBeTruthy();
      expect(screen.getAllByRole("progressbar").length).toBeGreaterThan(0);
      status.fetch = { state: "ready", name: "2026-12-07.cbak", stage: "Ready", percent: 100, cloud_id: "2026-12-07" };
      expect(await screen.findByRole("alertdialog", {}, { timeout: 3000 })).toBeTruthy();
      expect(rpcCalls.find(([n, a]) => n === "climbos_data_rollback_preview" && (a as { cloud_id?: string }).cloud_id)?.[1]).toEqual({ cloud_id: "2026-12-07" });
    } finally {
      status.fetch = null;
    }
  });

  it("Backups: Admins see cloud copies but can't restore from one", async () => {
    const backups = FIXTURES.climbos_data_backups as { role: string };
    backups.role = "admin";
    try {
      const { BackupsPanel } = await import("./backups/backups-panel");
      show(<BackupsPanel />);
      expect(await screen.findByText("7 Dec 2026")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Upload now" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Restore from cloud copy…" })).toBeNull();
    } finally {
      backups.role = "owner";
    }
  });

  it("Backups: Admins don't see putting everything back", async () => {
    const backups = FIXTURES.climbos_data_backups as { role: string };
    backups.role = "admin";
    try {
      const { BackupsPanel } = await import("./backups/backups-panel");
      show(<BackupsPanel />);
      await waitFor(() => expect(screen.getByText("Nightly")).toBeTruthy());
      expect(screen.queryByRole("button", { name: "Put everything back to this backup…" })).toBeNull();
      expect(screen.queryByText("Restore all…")).toBeNull();
    } finally {
      backups.role = "owner";
    }
  });

  it("Storage: layers, the directory's files and this Mac's copy", async () => {
    const { StoragePanel } = await import("./storage/storage-panel");
    show(<StoragePanel />);
    await waitFor(() => expect(screen.getByText("Studio")).toBeTruthy());
    expect(screen.getByText("Compact files")).toBeTruthy();
    expect(screen.getByText("Full copy")).toBeTruthy();
    // Email files: their size and count, no warning under 1 GB.
    expect(screen.getByText("Email files")).toBeTruthy();
    expect(screen.getByText("250.0 MB")).toBeTruthy();
    expect(screen.getByText("42")).toBeTruthy();
    expect(screen.queryByText(/Team sync and backups get slower/)).toBeNull();
  });

  it("Storage: a soft warning once email files pass 1 GB", async () => {
    const storage = FIXTURES.climbos_data_storage as { attachments: { bytes: number; files: number; warn: boolean } };
    storage.attachments = { bytes: 1.2e9, files: 900, warn: true };
    try {
      const { StoragePanel } = await import("./storage/storage-panel");
      show(<StoragePanel />);
      await waitFor(() => expect(screen.getByText(/Email files take 1\.2 GB, over 1 GB/)).toBeTruthy());
      expect(screen.getByText(/Nothing is deleted automatically/)).toBeTruthy();
      expect(screen.getByText(/Over 1 GB\./)).toBeTruthy();
    } finally {
      storage.attachments = { bytes: 2.5e8, files: 42, warn: false };
    }
  });
});
