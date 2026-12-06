// Settings › This Mac › Background work (apps/mac/src-tauri/src/bgwork.rs): how hard this Mac works on the AI
// clean-up and other background jobs. The setting is this Mac's own (its data folder), never synced; the app answers
// /__climbos/background-work with the mode, what it means right now, and the background work running.

export type BackgroundMode = "paused" | "keep_fast" | "balanced" | "high";
export type BackgroundSpeed = "stopped" | "slow" | "moderate" | "full";

export type BackgroundJob = {
  key: string;
  label: string;
  stage?: string | null;
  detail?: string | null;
  percent?: number | null;
  /** What's slow about the work itself (a slow model), not the pace. */
  slow?: string | null;
  /** Why it waits, when it does. */
  paused?: string | null;
  /** Null when the speed can't be told (the models manager's own work). */
  speed?: BackgroundSpeed | null;
  why?: string | null;
};

export type BackgroundState = {
  available: boolean;
  mode: BackgroundMode;
  decision: { speed: BackgroundSpeed; code: string; why: string };
  jobs: BackgroundJob[];
};

/** The four choices, in order, each with its one-line explanation. */
export const BACKGROUND_MODES: { value: BackgroundMode; label: string; description: string }[] = [
  { value: "paused", label: "Paused", description: "Background work doesn't run. Jobs you start still run." },
  { value: "keep_fast", label: "Keep my Mac fast", description: "Carries on slowly while you use the Mac, at full speed when it's idle and plugged in." },
  { value: "balanced", label: "Balanced", description: "About half speed while you use the Mac, full speed when it's idle and plugged in." },
  { value: "high", label: "High priority", description: "Full speed even while you use the Mac." },
];

/** A short tag for a speed. */
export function speedLabel(s: BackgroundSpeed): string {
  switch (s) {
    case "stopped":
      return "Paused";
    case "slow":
      return "Slowed";
    case "moderate":
      return "Half speed";
    default:
      return "Full speed";
  }
}

export function speedTone(s: BackgroundSpeed): "neutral" | "good" | "info" | "warn" {
  return s === "full" ? "good" : s === "stopped" ? "neutral" : s === "slow" ? "warn" : "info";
}

/** Whether anything is under way (the page reads the status more often then). */
export function backgroundBusy(s: BackgroundState | null): boolean {
  return !!s && s.jobs.length > 0;
}
