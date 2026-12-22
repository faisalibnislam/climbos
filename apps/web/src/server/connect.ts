// The last step of connecting a Gmail, Google Ads or Meta account: the provider sends the person back here, and the cloud finishes it.
// The address they land on is always climbOS's own and carries one of climbOS's own words, never the provider's.
import "server-only";
import { NAME, PROBLEMS } from "@/lib/connect";
import { cloud, CloudError, site } from "./cloud";

export const SETTINGS = "/app/settings/accounts";
const SIGN_IN = `/sign-in?next=${SETTINGS}`, problem = (code: string) => `${SETTINGS}?problem=${code}`;

/** Finishes a connection for the person whose session this is. `from` is only for the log. */
export async function finish(from: "google" | "meta" | "app", q: URLSearchParams, session: string | null): Promise<string> {
  if (q.has("error")) return problem("cancelled");
  // The start isn't used up, and runs out on its own.
  if (!session) return SIGN_IN;
  const state = q.get("state"), code = q.get("code");
  if (!state || !code) return problem("failed");
  try {
    const { provider } = await cloud("connections.finish", { token: session, state, code });
    return Object.hasOwn(NAME, provider) ? `${SETTINGS}?connected=${provider}` : problem("failed");
  } catch (e) {
    const why = e instanceof CloudError ? e.code : "";
    if (why === "signed_out" || why === "second_step") return SIGN_IN;
    if (Object.hasOwn(PROBLEMS, why)) return problem(why);
    // Never the message: it could hold what was sent.
    console.error("connect", from, /^\w{1,40}$/.test(why) ? why : "error");
    return problem("failed");
  }
}
/** Where the provider's redirect goes next. Never a provider's own words. */
export async function back(home: "google" | "meta", q: URLSearchParams, session: string | null): Promise<string> {
  const state = q.get("state") ?? "", code = q.get("code");
  // The Mac app's system window has no climbOS session, so the app finishes it in its own. Without a code the window only closes.
  if (state.startsWith("m.")) return `climbos://connect?${new URLSearchParams({ state, ...(code && !q.has("error") ? { code } : {}) })}`;
  return await finish(home, q, session);
}
/** Sends the browser on. The address it came from holds a one-time code, so nothing keeps it and the next page isn't told of it. */
export const sendOn = (to: string) => new Response(null, { status: 303, headers: { location: to.startsWith("/") ? `${site()}${to}` : to, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
