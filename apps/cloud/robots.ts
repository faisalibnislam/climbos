// What a website's robots.txt lets climbOS open. One rule for everything that looks at a site that isn't the team's own.

/** Said when a site that isn't the team's own turns automated visits away. The runner ends a test with it, and a competitor watch knows it by these words. */
export const REFUSES = "This site refuses automated visits, so climbOS didn’t test it.";

/**
 * What the answer for robots.txt says about a path. Only a file that isn't there (404 or 410) is permission without reading one. Anything else that
 * isn't a readable file, such as a server error or no answer at all (null), says nothing, so the site stays unvisited.
 */
export function robotsSay(answer: { status: number; text: string } | null, path: string): "yes" | "no" | "unknown" {
  if (answer?.status === 404 || answer?.status === 410) return "yes";
  if (!answer || answer.status < 200 || answer.status > 299) return "unknown";
  return allows(answer.text, path) ? "yes" : "no";
}
/** Whether robots.txt lets climbOS open a path: the group for climbOS, or else the one for everyone. The longest rule counts, and "allow" on a tie. */
export function allows(robots: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let open = false; // still reading the agents of the last group
  for (const line of robots.slice(0, 500_000).split(/\r\n|\r|\n/)) {
    const m = /^\s*(user-agent|allow|disallow)\s*:([^#]*)/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase(), value = m[2]!.trim();
    if (key === "user-agent") { if (!open) groups.push({ agents: [], rules: [] }); groups.at(-1)!.agents.push(value.toLowerCase()); open = true; continue; }
    open = false;
    if (groups.length && value) groups.at(-1)!.rules.push({ allow: key === "allow", path: value });
  }
  const own = groups.filter((g) => g.agents.includes("climbos")), rules = (own.length ? own : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules).filter((r) => fits(r.path, path));
  const longest = Math.max(0, ...rules.map((r) => r.path.length));
  return !rules.length || rules.some((r) => r.allow && r.path.length === longest);
}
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
