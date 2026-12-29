// What a website's robots.txt lets climbOS open. One rule for everything that looks at a site that isn't the team's own.
import { robotsVerdict } from "@climbos/engine/robots";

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
export const allows = (robots: string, at: string): boolean => robotsVerdict(robots, "climbos", at).allowed;
