import "server-only";
import { cloud as connect } from "@climbos/cloud/client";
export { CloudError } from "@climbos/cloud/client";

export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}
type Cloud = ReturnType<typeof connect<"web">>;
let made: Cloud | undefined;
/** Calls the backend. Connects on first use, so a build needs no secrets. */
export const cloud: Cloud = (fn, args) => (made ??= connect("web", env("CLOUD_URL"), env("WEB_SECRET")))(fn, args);
export const site = () => (process.env.SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
