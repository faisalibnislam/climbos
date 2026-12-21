// The only names the staging smoke test accepts. scripts/staging.sh keeps the same list.

export const STAGING_HOST = "staging.climbos.app", STAGING_RUNNER = "climbos-runner-staging.fly.dev", PROD_BACKEND = "dynamic-jellyfish-88";

/** The host in an address: lowercased, without the scheme, path, trailing dot or a stray carriage return. A port stays, so it never matches. */
export function hostOf(address: string) {
  return address.replace(/\r/g, "").trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#].*$/, "").replace(/\.+$/, "");
}

/** Why these values can't be used for a smoke run, or null when they are staging's. */
export function refusal(env: Record<string, string | undefined>): string | null {
  if (hostOf(env.STAGING_HOST ?? "") !== STAGING_HOST) return `STAGING_HOST must be ${STAGING_HOST}. The smoke test runs on staging only, never production.`;
  if (hostOf(env.STAGING_RUNNER_URL ?? "") !== STAGING_RUNNER) return `STAGING_RUNNER_URL must be https://${STAGING_RUNNER}. The smoke test never uses the production runner.`;
  for (const name of ["CONVEX_CLOUD_URL", "STAGING_CLOUD_URL", "CONVEX_DEPLOY_KEY"]) if (env[name]?.includes(PROD_BACKEND)) return `${name} names the production backend. The smoke test runs on staging only.`;
  return null;
}
