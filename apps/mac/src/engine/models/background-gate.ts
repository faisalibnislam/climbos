// When background model work may start on this Mac: downloading recommended models, staging updates, and the
// smart-search value indexer (which loads e5 into the shell). None of it may begin in the first minutes after climbOS
// opens, while someone is using the Mac, or on battery: it costs memory and battery the person is waiting on, and the
// 1.2.03 release check measured the shell at 495 MB at idle when a fresh copy downloaded e5 at launch and the
// indexer loaded it a minute later. No Node APIs (the background window uses it too).

/** Nothing starts in the first 10 minutes after launch. */
export const BACKGROUND_AFTER_LAUNCH_MS = 10 * 60_000;
/** The Mac counts as idle after 5 minutes without keyboard, mouse or trackpad input. */
export const BACKGROUND_IDLE_MS = 5 * 60_000;

export type BackgroundReading = {
  /** Milliseconds since the last input (the shell's HID idle time), or null when it can't be read. */
  hidIdleMs?: number | null;
  /** On battery now (null: unknown). */
  onBattery?: boolean | null;
};

/** Why background model work waits now, or null when it may start. Unknown idle time or power counts as "wait". */
export function backgroundModelWait(o: { startedAt: number; now: number; reading: BackgroundReading | null }): string | null {
  const since = o.now - o.startedAt;
  if (since < BACKGROUND_AFTER_LAUNCH_MS) return `Waits ${Math.ceil((BACKGROUND_AFTER_LAUNCH_MS - since) / 60_000)} min after climbOS opens`;
  const r = o.reading;
  if (!r || r.onBattery === null || r.onBattery === undefined) return "Waits until it can tell the Mac is plugged in";
  if (r.onBattery) return "Waits for power (background downloads and indexing pause on battery)";
  if (typeof r.hidIdleMs !== "number") return "Waits until it can tell the Mac is idle";
  if (r.hidIdleMs < BACKGROUND_IDLE_MS) return "Waits until the Mac has been idle for 5 minutes";
  return null;
}
