import type { ShellClient } from "../shell";
import { controlsFor, type DeviceControls, type Query } from "./controls";

// This Mac's side of local compute (docs/local-compute-plan.md, phase 1): it
// tells the shell's idle monitor (src-tauri/src/compute.rs) whether this Mac
// is paused, follows its start/stop events, and reports what the Mac can do
// (memory tier, installed models, free disk, port 25) to the team through the
// synced climbos_team.device_capabilities row, written only when it changes.
//
// Phase 2's work runner hooks in here: `mayWork()` before claiming a unit,
// and `onStop()` to give units back the moment the person touches the Mac.

export type Reading = {
  hidIdleMs: number | null;
  power: "ac" | "battery" | "ups" | "unknown";
  batteryPercent: number | null;
  lowPower: boolean;
  thermal: "nominal" | "fair" | "serious" | "critical" | "unknown";
  network: { known: boolean; online: boolean; expensive: boolean; constrained: boolean };
  lidClosed: boolean | null;
};

export type ShellStatus = {
  mayWork: boolean;
  reasons: string[];
  calmSecs: number;
  reading: Reading;
  controls: { paused: boolean; idleSecs: number };
  monitor: { samples: number; cpuUs: number; cpuShare: number; avgSampleUs: number; intervalMs: number; runningSecs: number };
};

export type Port25 = { ok: boolean; host: string; banner: string | null; error: string | null; at: number };

export type ShellCapability = {
  status: ShellStatus;
  memory: { tier: "8gb" | "16gb" | "24gb"; total: number; available: number; pressure: string };
  diskFree: number | null;
  port25: Port25 | null;
  cores: number;
};

/** What the team sees about a Mac (synced): only things that change slowly, so the row rarely changes. */
export type CapabilityReport = {
  tier: "8gb" | "16gb" | "24gb";
  memoryGb: number;
  cores: number;
  models: string[];
  /** Free disk in whole 5 GB steps (so a few downloads don't rewrite the row). */
  diskFreeGb: number | null;
  port25: { ok: boolean; at: number } | null;
};

/** The reasons the shell gives, in words for Admin › Devices. */
export const REASON_TEXT: Record<string, string> = {
  paused: "Paused",
  in_use: "In use",
  settling: "Waiting for 3 quiet minutes",
  idle_unknown: "Can't tell when it was last used",
  on_battery: "On battery",
  power_unknown: "Power source unknown",
  low_power: "Low Power Mode",
  hot: "Running hot",
  thermal_unknown: "Temperature unknown",
  metered: "On a metered network",
  constrained: "Low Data Mode",
  offline: "Offline",
  network_unknown: "Checking the network",
  no_shell: "Runs only in the climbOS app",
};

export function reportOf(cap: ShellCapability, models: readonly string[]): CapabilityReport {
  return {
    tier: cap.memory.tier,
    memoryGb: Math.round(cap.memory.total / 2 ** 30),
    cores: cap.cores,
    models: [...models].sort(),
    diskFreeGb: cap.diskFree === null ? null : Math.floor(cap.diskFree / (5 * 2 ** 30)) * 5,
    port25: cap.port25 ? { ok: cap.port25.ok, at: cap.port25.at } : null,
  };
}

/** A stable text for the report (sorted keys), compared before writing. */
export const reportKey = (r: CapabilityReport) => JSON.stringify(Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1))));

export type LocalComputeDeps = {
  shell: ShellClient;
  query: Query;
  deviceId: () => string | null;
  dataDir: string;
  /** Names of the local AI models installed on this Mac. */
  models: () => Promise<string[]>;
  log?: (message: string) => void;
  /** How often the synced controls are read again (an Owner may pause this Mac from another one). */
  controlsEveryMs?: number;
  /** How often the capability report is checked (the port-25 test itself runs at most daily in the shell). */
  reportEveryMs?: number;
};

export class LocalCompute {
  private status: ShellStatus | null = null;
  private capability: ShellCapability | null = null;
  private applied = "";
  private published = "";
  private timers: ReturnType<typeof setInterval>[] = [];
  private unsubscribe: (() => void) | null = null;
  private stopFns = new Set<(reasons: string[]) => void>();
  private startFns = new Set<() => void>();

  constructor(private readonly deps: LocalComputeDeps) {}

  /** Starts following the shell; without the shell (tests, the cloud device) this Mac never works. */
  async start(): Promise<void> {
    if (!this.deps.shell.available) return;
    this.unsubscribe = this.deps.shell.on("compute", (e) => {
      const reasons = Array.isArray(e.reasons) ? (e.reasons as string[]) : [];
      if (this.status) this.status = { ...this.status, mayWork: e.kind === "start", reasons };
      if (e.kind === "stop") for (const fn of this.stopFns) fn(reasons);
      else if (e.kind === "start") for (const fn of this.startFns) fn();
    });
    await this.applyControls();
    await this.refreshReport(true).catch((e: unknown) => this.deps.log?.(`capability report: ${e instanceof Error ? e.message : String(e)}`));
    const every = (ms: number, fn: () => Promise<unknown>) => {
      const t = setInterval(() => void fn().catch(() => undefined), ms);
      t.unref?.();
      this.timers.push(t);
    };
    every(this.deps.controlsEveryMs ?? 30_000, () => this.applyControls());
    every(this.deps.reportEveryMs ?? 15 * 60_000, () => this.refreshReport(true));
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.unsubscribe?.();
  }

  /** Whether the idle rule says this Mac may work now. */
  mayWork(): boolean {
    return this.status?.mayWork === true;
  }

  /** Called the moment the Mac must stop (input, power, heat, pause). Returns the unsubscribe. */
  onStop(fn: (reasons: string[]) => void): () => void {
    this.stopFns.add(fn);
    return () => this.stopFns.delete(fn);
  }

  onStart(fn: () => void): () => void {
    this.startFns.add(fn);
    return () => this.startFns.delete(fn);
  }

  /** Sends this Mac's pause to the shell when it changed (its own switch, or the team's). */
  async applyControls(): Promise<DeviceControls | null> {
    const id = this.deps.deviceId();
    if (!id || !this.deps.shell.available) return null;
    const controls = await controlsFor(this.deps.query, id);
    const want = JSON.stringify({ paused: controls.paused, idleSecs: 180 });
    if (want !== this.applied) {
      this.status = await this.deps.shell.request<ShellStatus>("compute.configure", JSON.parse(want), 5_000);
      this.applied = want;
    }
    return controls;
  }

  /** The shell's live answer for this Mac (null without the shell). */
  async live(): Promise<ShellStatus | null> {
    if (!this.deps.shell.available) return null;
    this.status = await this.deps.shell.request<ShellStatus>("compute.status", {}, 5_000);
    return this.status;
  }

  /** The full capability (and, at most daily, the port-25 test), and the synced report when it changed. */
  async refreshReport(testPort25 = false): Promise<ShellCapability | null> {
    const id = this.deps.deviceId();
    if (!this.deps.shell.available) return null;
    const cap = await this.deps.shell.request<ShellCapability>("compute.capability", { dataDir: this.deps.dataDir, testPort25 }, 20_000);
    this.capability = cap;
    this.status = cap.status;
    if (!id) return cap;
    const report = reportOf(cap, await this.deps.models().catch(() => []));
    const key = reportKey(report);
    if (key !== this.published) {
      // Written only when it changed, so the team's sync carries it rarely.
      await this.deps.query(
        `insert into climbos_team.device_capabilities (device_id, report, report_hash, updated_at) values ($1, $2::jsonb, md5($3), now())
         on conflict (device_id) do update set report = excluded.report, report_hash = excluded.report_hash, updated_at = now()
         where device_capabilities.report_hash <> excluded.report_hash`,
        [id, key, key],
      );
      this.published = key;
    }
    return cap;
  }

  lastCapability(): ShellCapability | null {
    return this.capability;
  }
}
