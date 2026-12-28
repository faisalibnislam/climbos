// What an app may ask for on /connect, and what it gets.
/** For chat apps and programs that work with a team's tests. */
export const TEST_SCOPES = ["runs:read", "runs:write", "branding:read"] as const;
/** Only to hand in audit requests, for another website. */
export const ASKS = "requests:write";
export type TestScope = (typeof TEST_SCOPES)[number];

/**
 * An app that names no scope gets those for tests, never the one for audit requests. That one always stands alone, whatever else was asked.
 * One exception: a chat app that connects to the MCP server and asks for every scope climbOS lists keeps the ones for tests, or it could no longer start any.
 */
export function askedFor(scope: string | undefined, resource?: string): TestScope[] | [typeof ASKS] {
  const named = (scope ?? "").split(" "), tests = TEST_SCOPES.filter((s) => named.includes(s));
  if (named.includes(ASKS) && !(tests.length && /\/api\/mcp\/?$/.test(resource ?? ""))) return [ASKS];
  return tests.length ? tests : [...TEST_SCOPES];
}
