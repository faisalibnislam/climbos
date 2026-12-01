// Per-Mac controls for local compute (docs/local-compute-plan.md, "Idle rule"
// and "6. Admin › Devices"): each Mac's pause switch and caps (CPU share,
// hours a day, bandwidth a day), plus the team's defaults in the row for
// device "*". They live in climbos_team.device_controls, which syncs between
// the team's Macs like the devices list.
//
// Who may change them: the person on a Mac changes that Mac's own controls
// (from that Mac); an Owner or Admin changes any Mac's and the team defaults.
//
// Phase 1 stores and shows the caps and applies the pause to the shell's
// idle rule; the work network (phase 2) enforces CPU share, hours and
// bandwidth when it runs work units.

export const TEAM_DEFAULTS_ID = "*";

/** The tables (part of the sync schema, sync/store.ts, so they sync and get capture triggers). */
export const COMPUTE_TEAM_SCHEMA = `
  create table if not exists climbos_team.device_controls (
    -- A Mac's device id, or '*' for the team's defaults.
    device_id text primary key,
    paused boolean not null default false,
    -- Null: the team's default.
    cpu_share integer check (cpu_share between 5 and 100),
    hours_per_day numeric(4, 1) check (hours_per_day between 0 and 24),
    bandwidth_mb_per_day integer check (bandwidth_mb_per_day between 0 and 1000000),
    updated_by text,
    updated_at timestamptz not null default now()
  );
  -- What each Mac can do, as it last reported (only slow-changing facts; live idle state stays on the Mac).
  create table if not exists climbos_team.device_capabilities (
    device_id text primary key,
    report jsonb not null,
    report_hash text not null,
    updated_at timestamptz not null default now()
  );
`;

export type Controls = { paused: boolean; cpuShare: number; hoursPerDay: number; bandwidthMbPerDay: number };

/** Built-in defaults until an Owner sets the team's own. */
export const BUILT_IN: Controls = { paused: false, cpuShare: 50, hoursPerDay: 8, bandwidthMbPerDay: 2048 };

export const LIMITS = {
  cpuShare: { min: 5, max: 100 },
  hoursPerDay: { min: 0, max: 24 },
  bandwidthMbPerDay: { min: 0, max: 1_000_000 },
} as const;

type Row = { device_id: string; paused: boolean; cpu_share: number | null; hours_per_day: string | number | null; bandwidth_mb_per_day: number | null; updated_by: string | null; updated_at: string };

export type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;

export type DeviceControls = Controls & {
  /** Values set on this Mac itself (the rest come from the team's defaults). */
  own: Partial<Controls>;
  /** Paused by the team's switch rather than this Mac's. */
  teamPaused: boolean;
  updatedBy: string | null;
  updatedAt: string | null;
};

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function merge(row: Row | undefined, team: Row | undefined): DeviceControls {
  const t: Controls = {
    paused: team?.paused ?? false,
    cpuShare: num(team?.cpu_share) ?? BUILT_IN.cpuShare,
    hoursPerDay: num(team?.hours_per_day) ?? BUILT_IN.hoursPerDay,
    bandwidthMbPerDay: num(team?.bandwidth_mb_per_day) ?? BUILT_IN.bandwidthMbPerDay,
  };
  const own: Partial<Controls> = {};
  if (row?.paused) own.paused = true;
  if (num(row?.cpu_share) !== null) own.cpuShare = num(row!.cpu_share)!;
  if (num(row?.hours_per_day) !== null) own.hoursPerDay = num(row!.hours_per_day)!;
  if (num(row?.bandwidth_mb_per_day) !== null) own.bandwidthMbPerDay = num(row!.bandwidth_mb_per_day)!;
  return {
    paused: t.paused || own.paused === true,
    cpuShare: own.cpuShare ?? t.cpuShare,
    hoursPerDay: own.hoursPerDay ?? t.hoursPerDay,
    bandwidthMbPerDay: own.bandwidthMbPerDay ?? t.bandwidthMbPerDay,
    own,
    teamPaused: t.paused,
    updatedBy: row?.updated_by ?? null,
    updatedAt: row?.updated_at ?? null,
  };
}

const SELECT = "select device_id, paused, cpu_share, hours_per_day::text, bandwidth_mb_per_day, updated_by, updated_at::text from climbos_team.device_controls";

/** Every Mac's effective controls (and the team's defaults under "*"). */
export async function allControls(query: Query, deviceIds: readonly string[]): Promise<Record<string, DeviceControls>> {
  const rows = (await query<Row>(SELECT)).rows;
  const team = rows.find((r) => r.device_id === TEAM_DEFAULTS_ID);
  const out: Record<string, DeviceControls> = { [TEAM_DEFAULTS_ID]: merge(team, undefined) };
  for (const id of deviceIds) out[id] = merge(rows.find((r) => r.device_id === id), team);
  return out;
}

export async function controlsFor(query: Query, deviceId: string): Promise<DeviceControls> {
  return (await allControls(query, [deviceId]))[deviceId]!;
}

export type ControlsChange = { paused?: boolean; cpuShare?: number | null; hoursPerDay?: number | null; bandwidthMbPerDay?: number | null };

/** Checks a change; returns the message to show, or null. */
export function checkChange(change: ControlsChange): string | null {
  const range = (v: number | null | undefined, k: keyof typeof LIMITS, what: string) => {
    if (v === undefined || v === null) return null;
    const { min, max } = LIMITS[k];
    return Number.isFinite(v) && v >= min && v <= max ? null : `${what} must be between ${min.toLocaleString("en")} and ${max.toLocaleString("en")}.`;
  };
  if (change.paused !== undefined && typeof change.paused !== "boolean") return "Pause is on or off.";
  return range(change.cpuShare, "cpuShare", "The CPU share") ?? range(change.hoursPerDay, "hoursPerDay", "Hours a day") ?? range(change.bandwidthMbPerDay, "bandwidthMbPerDay", "Bandwidth a day");
}

/**
 * Saves a change for one Mac (or the team's defaults, "*"). `allowed` is the caller's right:
 * their own Mac, or an Owner or Admin. Null values go back to the team's default.
 */
export async function setControls(
  query: Query,
  target: string,
  change: ControlsChange,
  who: { thisDevice: string | null; isAdmin: boolean; email: string | null },
): Promise<{ ok: true; controls: DeviceControls } | { ok: false; status: number; message: string }> {
  if (target === TEAM_DEFAULTS_ID ? !who.isAdmin : target !== who.thisDevice && !who.isAdmin) {
    return { ok: false, status: 403, message: target === TEAM_DEFAULTS_ID ? "Only Owners and Admins change the team's defaults." : "You can change your own Mac. Owners and Admins can change any Mac." };
  }
  const problem = checkChange(change);
  if (problem) return { ok: false, status: 400, message: problem };
  if (target !== TEAM_DEFAULTS_ID && !(await query("select 1 from climbos_team.devices where device_id = $1", [target])).rows.length) {
    return { ok: false, status: 404, message: "No such Mac." };
  }
  const has = (k: keyof ControlsChange) => Object.prototype.hasOwnProperty.call(change, k);
  await query(
    `insert into climbos_team.device_controls (device_id, paused, cpu_share, hours_per_day, bandwidth_mb_per_day, updated_by, updated_at)
     values ($1, coalesce($2, false), $3, $4, $5, $6, now())
     on conflict (device_id) do update set
       paused = case when $7 then coalesce($2, false) else device_controls.paused end,
       cpu_share = case when $8 then $3 else device_controls.cpu_share end,
       hours_per_day = case when $9 then $4 else device_controls.hours_per_day end,
       bandwidth_mb_per_day = case when $10 then $5 else device_controls.bandwidth_mb_per_day end,
       updated_by = $6, updated_at = now()`,
    [
      target,
      change.paused ?? null,
      change.cpuShare ?? null,
      change.hoursPerDay ?? null,
      change.bandwidthMbPerDay ?? null,
      who.email,
      has("paused"),
      has("cpuShare"),
      has("hoursPerDay"),
      has("bandwidthMbPerDay"),
    ],
  );
  return { ok: true, controls: target === TEAM_DEFAULTS_ID ? (await allControls(query, []))[TEAM_DEFAULTS_ID]! : await controlsFor(query, target) };
}
