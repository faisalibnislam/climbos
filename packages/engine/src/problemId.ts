import type { Finding, Run } from "./types.ts";

/** The same problem keeps this name from test to test. The first test that saw it gives it. */
export const problemId = (run: Run, f: Finding) => f.problem ?? `${run.id}/${f.id}`;
