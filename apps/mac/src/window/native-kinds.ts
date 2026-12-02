// The job kinds the Rust runner claims (native-jobs: apps/mac/src-tauri/src/tasks). This window's runner leaves those
// kinds alone, so the two runners never run the same kind. The shell answers with an empty list until its runner is
// claiming jobs, so until then the window keeps running everything (nothing is dropped). Asked at start and every few
// seconds after; a claim always takes one job row under one lock, so the seconds between a change and the next ask
// can't run a job twice.

export type NativeKinds = {
  /** True when Rust runs this kind now. */
  has(kind: string): boolean;
  /** Asks the shell again now. */
  refresh(): Promise<void>;
  /** Stops asking. */
  stop(): void;
};

export function nativeKinds(ask: () => Promise<string[]>, everyMs = 10_000): NativeKinds {
  let kinds = new Set<string>();
  const refresh = async () => {
    // A shell without the command (an older build) or a failed ask keeps the last answer.
    const got = await ask().catch(() => null);
    if (Array.isArray(got)) kinds = new Set(got);
  };
  const timer = setInterval(() => void refresh(), everyMs);
  return { has: (k) => kinds.has(k), refresh, stop: () => clearInterval(timer) };
}
