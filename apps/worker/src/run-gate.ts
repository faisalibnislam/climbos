// The per-Mac pause, as manual runs see it (docs/local-compute-plan.md,
// "Per-Mac controls"). On the Mac app the engine sets a gate from Admin ›
// Devices' controls (this Mac's switch, or the team's): while it answers a
// reason, a manual run waits before its next target and says why. The hosted
// worker sets none and never waits.

export interface RunGate {
  /** Why this computer shouldn't work now, in words for the person; null when it may. */
  paused(): Promise<string | null>;
}

let current: RunGate | null = null;

/** Set by the Mac engine when it starts its jobs (compute/index.ts); null turns the gate off. */
export function setRunGate(g: RunGate | null): void {
  current = g;
}

export function runGate(): RunGate | null {
  return current;
}
