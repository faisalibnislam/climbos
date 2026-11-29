import { NextResponse, type NextRequest } from "next/server";
import { stripeAuthorizeUrl } from "@climbos/commerce/oauth";
import { backToMoney, newState, rememberFlow, stripeApp } from "@/lib/commerce-connect";
import { workspaceBySlug } from "@/lib/workspaces";

// Sends the business to Stripe to install climbOS's Stripe App (read-only
// permissions, set in the app's manifest). See @climbos/commerce/oauth.
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const slug = request.nextUrl.searchParams.get("ws") ?? "";
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return NextResponse.redirect(new URL("/app", origin));
  const app = stripeApp();
  if (!app) return backToMoney(origin, slug, "error=unavailable");
  const state = newState();
  await rememberFlow("c_stripe", { state, slug }, origin);
  return NextResponse.redirect(stripeAuthorizeUrl({ clientId: app.clientId, redirectUri: `${origin}/api/connections/stripe/callback`, state }));
}
