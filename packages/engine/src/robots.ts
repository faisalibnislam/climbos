// Reads robots.txt, as RFC 9309 and Google's own page about it say (https://developers.google.com/crawling/docs/robots-txt/robots-txt-spec, read on 29 December 2026): a crawler follows the groups that name it, all together, and the ones for everyone only when none does.
// The longest rule that fits counts, and "allow" on a tie. One reader for climbOS's own visits (apps/cloud/robots.ts) and for what Search check says about others.

export type RobotsRule = { allow: boolean; path: string; /** The line as somebody wrote it. */ line: string };
export type RobotsGroup = { agents: string[]; rules: RobotsRule[] };
/** What is read of a file, in letters: Google stops there too. */
const MOST = 500_000;
/** How many letters are compared in all for one answer. A usual file has a hundred rules and a path a hundred letters. Of a path that is far longer, with tens of thousands of rules, only the start is held against each. */
const MOST_COMPARED = 5_000_000;
export function robotsGroups(robots: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let open = false; // still reading the agents of the last group
  for (const line of robots.slice(0, MOST).split(/\r\n|\r|\n/)) {
    const m = /^\s*(user-agent|allow|disallow)\s*:([^#]*)/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase(), value = m[2]!.trim();
    if (key === "user-agent") { if (!open) groups.push({ agents: [], rules: [] }); groups.at(-1)!.agents.push(value.toLowerCase().split(/[\s/]/)[0]!); open = true; continue; }
    open = false;
    if (groups.length && value) groups.at(-1)!.rules.push({ allow: key === "allow", path: written(value), line: `${key === "allow" ? "Allow" : "Disallow"}: ${value}` });
  }
  return groups;
}
/** Whether a crawler may read a path, and the line that decides it with the group it stands in. */
export function robotsVerdict(robots: string | readonly RobotsGroup[], agent: string, at: string): { allowed: boolean; rule: string | null; group: string | null } {
  const path = written(at), groups = typeof robots === "string" ? robotsGroups(robots) : robots, name = agent.toLowerCase(), own = groups.filter((g) => g.agents.includes(name));
  const mine = own.length ? own : groups.filter((g) => g.agents.includes("*")), group = mine.length ? (own.length ? name : "*") : null;
  const all = mine.flatMap((g) => g.rules), read = path.slice(0, Math.max(100, Math.floor(MOST_COMPARED / (all.length || 1)))), whole = read.length === path.length;
  const rules = all.filter((r) => (whole || !r.path.endsWith("$")) && fits(r.path, read)), longest = rules.reduce((n, r) => Math.max(n, r.path.length), 0), last = rules.filter((r) => r.path.length === longest), rule = last.find((r) => r.allow) ?? last[0];
  return { allowed: rule?.allow ?? true, rule: rule?.line ?? null, group };
}
/** The sitemaps a file names. */
export const robotsSitemaps = (robots: string): string[] => robots.slice(0, MOST).split(/\r\n|\r|\n/).flatMap((l) => { const m = /^\s*sitemap\s*:\s*([^\s#]+)/i.exec(l); return m ? [m[1]!] : []; });

/** A path in one way of writing, so /café, /caf%c3%a9 and /caf%C3%A9 are the same. A sign with a meaning of its own, such as a slash or a star, stays written out. */
const written = (path: string) => path.replace(/%[0-9a-f]{2}|[^\x21-\x7e]/giu, (m) => {
  if (m.length !== 3 || m[0] !== "%") { try { return encodeURIComponent(m); } catch { return m; } }
  const sign = String.fromCharCode(parseInt(m.slice(1), 16));
  return /[!-~]/.test(sign) && !/[%/?#*$&=+;,:@!'()[\]]/.test(sign) ? sign : m.toUpperCase();
});
/** A rule's path with its `*` and closing `$`. Read piece by piece, so a hostile file can't make it slow. */
function fits(rule: string, path: string) {
  const ends = rule.endsWith("$"), parts = (ends ? rule.slice(0, -1) : rule).split("*"), last = parts.length - 1;
  if (!path.startsWith(parts[0]!)) return false;
  let at = parts[0]!.length;
  for (const [n, part] of parts.entries()) {
    if (n === 0) continue;
    if (n === last && ends) return path.length - part.length >= at && path.endsWith(part);
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return !ends || at === path.length;
}
