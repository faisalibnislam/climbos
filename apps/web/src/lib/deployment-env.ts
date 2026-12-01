// Which server settings are present, for code that only checks presence
// ("is Google set up?"). On the web that's this server's environment. The
// desktop window has none of its own: its pages ask the engine for the names
// set on this Mac (never the values: /__climbos/admin/status for staff pages,
// /__climbos/connections/available for Connect buttons) and hand them here.
let names: Record<string, string> | null = null;

/** Desktop app: the names set on this Mac. Values are placeholders ("set", or "true" for WORKER_ENABLED). */
export function setDeploymentEnv(setNames: string[]): void {
  names = { ...names, ...Object.fromEntries(setNames.map((n) => [n, n === "WORKER_ENABLED" ? "true" : "set"])) };
}

/** The desktop app's names once loaded, else null (use process.env). */
export function deploymentEnv(): Record<string, string | undefined> | null {
  return names;
}

/** The environment presence checks should read. */
export function presenceEnv(): Record<string, string | undefined> {
  return names ?? process.env;
}

/** Whether one setting is present. */
export function envIsSet(name: string): boolean {
  return Boolean(presenceEnv()[name]?.trim());
}
