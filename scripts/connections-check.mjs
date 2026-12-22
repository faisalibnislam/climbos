// What the release check asks about connected accounts. check.mjs runs both; apps/cloud/test/release-check.test.ts tests them.

const PRODUCTION = "dynamic-jellyfish-88", FAKE = "CONNECT_FAKE";
/** The cloud calls these itself. They handle tokens, count or tidy up, so the table must never offer them to the site. */
const INSIDE = {
  connections: ["use", "save", "again", "failed", "claim", "keep", "inUse", "unconfirmed", "leaving", "erase", "goodbye", "tidy", "tend", "lasting", "extend", "takeOut", "takeSources", "takeAllOut", "waiting"],
  gmail: [], googleAds: ["count"], meta: ["count"], origins: ["rest"],
};
/** The files whose functions are checked, in apps/cloud/convex. */
export const FILES = Object.keys(INSIDE);

/** Every function of those files is either in the table or known to be the cloud's own. `functions` holds each file's text by its name. */
export function tableComplete(functions, table) {
  const lines = table.replace(/^\s*\/\/.*$/gm, ""), listed = new Set([...lines.matchAll(/"(\w+\.\w+)": \["\w+", i\.(\w+\.\w+)\]/g)].filter((m) => m[1] === m[2]).map((m) => m[1]));
  const wrong = FILES.flatMap((file) => {
    const names = [...(functions[file] ?? "").matchAll(/^export const (\w+) = (?:internal)?(?:query|mutation|action)\(/gim)].map((m) => m[1]), own = INSIDE[file];
    return [
      ...(names.length ? [] : [`No functions found in apps/cloud/convex/${file}.ts, so nothing was checked there.`]),
      ...names.filter((n) => !listed.has(`${file}.${n}`) && !own.includes(n)).map((n) => `${file}.${n} isn’t in apps/cloud/table.ts. Add it there, or to INSIDE in scripts/connections-check.mjs if only the cloud calls it.`),
      ...own.filter((n) => listed.has(`${file}.${n}`)).map((n) => `${file}.${n} is for the cloud alone and must not be in apps/cloud/table.ts.`),
    ];
  });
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
