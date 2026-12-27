import "server-only";
import { cloud as connect, CloudError } from "@climbos/cloud/client";
import { lost } from "./lost";
export { CloudError } from "@climbos/cloud/client";

export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}
type Cloud = ReturnType<typeof connect<"web">>;
let made: Cloud | undefined;
/**
 * What a start asks for. Each reads the team, whose row holds its credits, and a test that is running changes those with every call to Claude. When the two meet too often the backend gives up on the start.
 * So it is asked again. Asking twice is safe for a run, which its id makes one, and for a place to send a file. The others only when the backend says itself that it kept nothing.
 */
const AGAIN: Record<string, "always" | "answered" | undefined> = { "runs.create": "always", "assets.uploadUrl": "always", "assets.add": "answered", "studies.create": "answered" };
const TRIES = 3;
/** Calls the backend. Connects on first use, so a build needs no secrets. */
export const cloud: Cloud = async (fn, args) => {
  for (let tried = 1; ; tried++) {
    try { return await (made ??= connect("web", env("CLOUD_URL"), env("WEB_SECRET")))(fn, args); }
    catch (e) {
      // The backend answers its own bugs with "server". Everything else it says is a plain no.
      if (!(e instanceof CloudError) || e.code !== "server") throw e;
      if (tried === TRIES || !(AGAIN[fn] === "always" || (AGAIN[fn] === "answered" && e.answered))) { lost(`cloud ${fn}`, e); throw e; }
      // Not at the same moment as whatever it met.
      await new Promise((go) => setTimeout(go, 250 * tried + Math.random() * 250));
    }
  }
};
export const site = () => (process.env.SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
