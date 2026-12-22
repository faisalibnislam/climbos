// The last step of connecting a Gmail, Google Ads or Meta account. The provider sends the person back with a one-time code. They are shown
// climbOS at once, on a page whose address has no code, and that page has the cloud finish it (/link/answer), which can take some seconds.
// The address they land on is always climbOS's own and carries one of climbOS's own words, never the provider's.
import "server-only";
import { randomUUID } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { NAME, PROBLEMS } from "@/lib/connect";
import { cloud, CloudError, site } from "./cloud";
import { sameOrigin, token } from "./session";

export const SETTINGS = "/app/settings/accounts";
const problem = (code: string) => `${SETTINGS}?problem=${code}`, SIGN_IN = `/sign-in?next=${encodeURIComponent(problem("session"))}`;
/** Which address the person came back to. `app` is the Mac app's own window. */
type From = "google" | "meta" | "app";

/** Finishes a connection for the person whose session this is. `from` is only for the log. */
export async function finish(from: From, q: URLSearchParams, session: string | null): Promise<string> {
  // The start isn't used up, and runs out on its own.
  if (!session) return SIGN_IN;
  try {
    const { provider, team } = await cloud("connections.finish", { token: session, state: q.get("state") ?? "", code: q.get("code") ?? "" });
    return Object.hasOwn(NAME, provider) ? `${SETTINGS}?${new URLSearchParams({ connected: provider, team })}` : problem("failed");
  } catch (e) {
    const why = e instanceof CloudError ? e.code : "";
    if (why === "signed_out" || why === "second_step") return SIGN_IN;
    if (Object.hasOwn(PROBLEMS, why)) return problem(why);
    // Never the message: it could hold what was sent.
    console.error("connect", from, /^\w{1,40}$/.test(why) ? why : "error");
    return problem("failed");
  }
}

/** Sends the browser on. The address it came from holds a one-time code, so nothing keeps it and the next page isn't told of it. */
const sendOn = (to: string) => new NextResponse(null, { status: 303, headers: { location: to.startsWith("/") ? `${site()}${to}` : to, "cache-control": "no-store", "referrer-policy": "no-referrer" } });

/** Holds a code on its way from the provider's redirect to /link/answer. Each has a name of its own, so two at once don't take each other's place. */
const held = (id: string) => `climbos-link-${id}`;
const COOKIE = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/link" } as const;

/** Where the provider's redirect goes at once. Only an answer that needs the cloud goes by the page that waits for it. */
export function arrive(from: From, q: URLSearchParams, session: string | null): NextResponse {
  const state = q.get("state") ?? "", code = q.get("code") ?? "", error = q.get("error");
  const why = error === null ? null : error === "access_denied" ? "cancelled" : "provider";
  // The Mac app's system window has no climbOS session, so the app goes on in its own: it finishes a code, or shows why there is none.
  if (from !== "app" && state.startsWith("m.")) return sendOn(`climbos://connect?${new URLSearchParams({ state, ...(code && !why ? { code } : { problem: why ?? "failed" }) })}`);
  if (why) return sendOn(problem(why));
  if (!session) return sendOn(SIGN_IN);
  const both = new URLSearchParams({ from, state, code }).toString();
  // A browser drops a cookie over 4 KB. Real codes are a few hundred letters.
  if (!state || !code || both.length > 3500) return sendOn(problem("failed"));
  const id = randomUUID(), out = sendOn(`/link/wait?${new URLSearchParams({ with: from, id })}`);
  out.cookies.set(held(id), both, { ...COOKIE, maxAge: 600 });
  return out;
}

/** Finishes the connection that /link/wait set aside under this id, or the one the Mac app's page got a code for, and says where to go. */
export async function finishHeld(request: NextRequest): Promise<NextResponse> {
  const headers = { "cache-control": "no-store" };
  if (!sameOrigin(request)) return NextResponse.json({}, { status: 403, headers });
  const { id, state, code } = (await request.json().catch(() => null) ?? {}) as { id?: unknown; state?: unknown; code?: unknown };
  if (typeof state === "string" && typeof code === "string") return NextResponse.json({ to: await finish("app", new URLSearchParams({ state, code }), await token()) }, { headers });
  const name = held(typeof id === "string" ? id : ""), kept = request.cookies.get(name)?.value;
  // Nothing is left when the page is opened a second time: Settings shows what is connected.
  if (!kept) return NextResponse.json({ to: SETTINGS }, { headers });
  const q = new URLSearchParams(kept), from = q.get("from"), out = NextResponse.json({ to: await finish(from === "google" || from === "meta" ? from : "app", q, await token()) }, { headers });
  out.cookies.set(name, "", { ...COOKIE, maxAge: 0 });
  return out;
}
