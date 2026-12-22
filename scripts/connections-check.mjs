// What the release check asks about connected accounts. check.mjs runs both; apps/cloud/test/release-check.test.ts tests them.

const PRODUCTION = "dynamic-jellyfish-88", FAKE = "CONNECT_FAKE";
/** The cloud calls these itself. They handle tokens or tidy up, so the table must never offer them to the site. */
const INSIDE = ["use", "save", "again", "failed", "claim", "keep", "inUse", "unconfirmed", "leaving", "erase", "goodbye", "tidy", "tend", "lasting", "extend", "takeOut", "takeSources", "takeAllOut", "waiting"];

/** Every function in connections.ts is either in the table or known to be the cloud's own. Without its line in the table a page fails only when someone opens it. */
export function tableComplete(functions, table) {
  const names = [...functions.matchAll(/^export const (\w+) = (?:internal)?(?:query|mutation|action)\(/gim)].map((m) => m[1]);
  const lines = table.replace(/^\s*\/\/.*$/gm, ""), listed = new Set([...lines.matchAll(/"connections\.(\w+)": \["\w+", i\.connections\.(\w+)\]/g)].filter((m) => m[1] === m[2]).map((m) => m[1]));
  const wrong = [
    ...(names.length ? [] : ["No functions found in apps/cloud/convex/connections.ts, so nothing was checked."]),
    ...names.filter((n) => !listed.has(n) && !INSIDE.includes(n)).map((n) => `connections.${n} isn’t in apps/cloud/table.ts. Add it there, or to INSIDE in scripts/connections-check.mjs if only the cloud calls it.`),
    ...INSIDE.filter((n) => listed.has(n)).map((n) => `connections.${n} is for the cloud alone and must not be in apps/cloud/table.ts.`),
  ];
  return { ok: !wrong.length, out: wrong.join("\n") };
}

/** Pretend accounts must be off in production. Reads that one setting by name, changes nothing and never prints its value. */
export async function pretendOff(run) {
  const r = await run("npx", ["convex", "env", "get", FAKE, "--deployment", PRODUCTION]);
  if (!r.ok) return { ok: false, out: `The production cloud couldn’t be asked whether ${FAKE} is set. Sign in with npx convex login on this Mac, then run the check again.\n${r.out.trim()}` };
  // The command succeeds either way: a missing setting is a sentence, a set one is its bare value.
  if (r.out.includes(`Environment variable "${FAKE}" not found`)) return { ok: true, out: "" };
  return { ok: false, out: `${FAKE} is set in the production cloud. Delete it there (Settings, Environment Variables): it is for testing with pretend accounts only.` };
}
