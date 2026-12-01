import type { RelayBudget, ProviderBudget } from "./budget";
import { REASON_TEXT, type CapabilityReport, type LocalCompute, type ShellStatus } from "./capability";
import { allControls, setControls, TEAM_DEFAULTS_ID, type ControlsChange, type DeviceControls, type Query } from "./controls";

// Admin › Devices' local-compute endpoints (docs/local-compute-plan.md, "6. Admin › Devices"):
//   GET  /__climbos/devices/compute  every Mac's controls and capabilities, this Mac's live state, the team budget
//   POST /__climbos/devices/compute  {deviceId | "*", paused?, cpuShare?, hoursPerDay?, bandwidthMbPerDay?}
// Called from main.ts's localApi (and, after stage 5, the window's): one hook line each.

export type ComputeView = {
  thisDevice: string | null;
  canManage: boolean;
  team: DeviceControls;
  devices: { deviceId: string; name: string; controls: DeviceControls; capability: CapabilityReport | null; reportedAt: string | null }[];
  live: (ShellStatus & { reasonText: string[] }) | null;
  budget: ProviderBudget[] | null;
  lastRefusal: { provider: string; message: string; at: number } | null;
};

export type ComputeApiDeps = {
  compute: LocalCompute | null;
  budget: RelayBudget | null;
  query: Query;
  thisDevice: () => string | null;
  isAdmin: () => Promise<boolean>;
  email: () => string | null;
};

const BUDGET_TTL_MS = 60_000;
let budgetCache: { at: number; value: ProviderBudget[] | null } | null = null;

async function budgetStatus(budget: RelayBudget | null): Promise<ProviderBudget[] | null> {
  if (!budget) return null;
  if (budgetCache && Date.now() - budgetCache.at < BUDGET_TTL_MS) return budgetCache.value;
  const value = await budget.status();
  budgetCache = { at: Date.now(), value };
  return value;
}

export async function computeView(deps: ComputeApiDeps): Promise<ComputeView> {
  const rows = (await deps.query<{ device_id: string; name: string }>("select device_id, name from climbos_team.devices order by added_at")).rows;
  const devices = rows.map((r) => r.device_id);
  const controls = await allControls(deps.query, devices);
  const caps = new Map(
    (await deps.query<{ device_id: string; report: CapabilityReport; updated_at: string }>("select device_id, report, updated_at::text from climbos_team.device_capabilities")).rows.map((r) => [r.device_id, r]),
  );
  const live = await deps.compute?.live().catch(() => null);
  return {
    thisDevice: deps.thisDevice(),
    canManage: await deps.isAdmin(),
    team: controls[TEAM_DEFAULTS_ID]!,
    devices: rows.map(({ device_id: id, name }) => ({ deviceId: id, name, controls: controls[id]!, capability: caps.get(id)?.report ?? null, reportedAt: caps.get(id)?.updated_at ?? null })),
    live: live ? { ...live, reasonText: live.reasons.map((r) => REASON_TEXT[r] ?? r) } : null,
    budget: await budgetStatus(deps.budget),
    lastRefusal: deps.budget?.lastRefusal ?? null,
  };
}

const CHANGE_KEYS = ["paused", "cpuShare", "hoursPerDay", "bandwidthMbPerDay"] as const;

export async function computeApi(method: string, path: string, body: unknown, deps: ComputeApiDeps): Promise<{ status: number; body: unknown } | null> {
  if (path !== "/__climbos/devices/compute") return null;
  if (method === "GET") return { status: 200, body: await computeView(deps) };
  if (method !== "POST") return { status: 405, body: { message: "GET or POST." } };
  const input = (body ?? {}) as Record<string, unknown>;
  const target = String(input.deviceId ?? "");
  if (!target) return { status: 400, body: { message: "Which Mac?" } };
  const change: ControlsChange = {};
  for (const k of CHANGE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(input, k)) continue;
    const v = input[k];
    if (k === "paused") change.paused = v as boolean;
    else change[k] = v === null ? null : Number(v);
  }
  const out = await setControls(deps.query, target, change, { thisDevice: deps.thisDevice(), isAdmin: await deps.isAdmin(), email: deps.email() });
  if (!out.ok) return { status: out.status, body: { message: out.message } };
  // This Mac's pause reaches the shell straight away (others' on their next controls check, within 30 s of syncing).
  if (target === deps.thisDevice() || target === TEAM_DEFAULTS_ID) await deps.compute?.applyControls().catch(() => null);
  return { status: 200, body: { ok: true, controls: out.controls } };
}
