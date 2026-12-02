// When data last arrived on this Mac from somewhere else (docs/action-results.md): rows a teammate's Mac sent
// (the local network or the cloud relay), and Directory change rows folded in by auto-apply. The sync center's
// status carries it (receive.lastAppliedAt), and the window's sync icon, which polls that status, reloads every
// open view when it moves. Nothing else tells the window, so without it teammates' changes waited for a reload.

let lastAt: number | null = null;
let total = 0;

/** Where arrivals also go: the Rust sync center (1.5, src-tauri/src/sync/center.rs) when it is the one the icon reads. */
let forward: ((count: number) => void) | null = null;

/** The Node engine (shell request `sync.note_arrived`) and the background window (`rt_call note_arrived`) set this. */
export function forwardArrivals(fn: ((count: number) => void) | null): void {
  forward = fn;
}

/** Rows from elsewhere were written into this Mac's data (count > 0). */
export function noteArrived(count: number, now = Date.now()): void {
  if (!(count > 0)) return;
  total += count;
  lastAt = Math.max(now, (lastAt ?? 0) + 1);
  forward?.(count);
}

export function lastArrival(): { at: number | null; total: number } {
  return { at: lastAt, total };
}

/** For tests. */
export function resetArrivals(): void {
  lastAt = null;
  total = 0;
}
