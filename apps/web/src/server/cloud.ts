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
/** Calls the backend. Connects on first use, so a build needs no secrets. */
export const cloud: Cloud = async (fn, args) => {
  try { return await (made ??= connect("web", env("CLOUD_URL"), env("WEB_SECRET")))(fn, args); }
  // The backend answers its own bugs with "server". Everything else it says is a plain no.
  catch (e) { if (e instanceof CloudError && e.code === "server") lost(`cloud ${fn}`, e); throw e; }
};
export const site = () => (process.env.SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
