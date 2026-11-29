import { type NextRequest } from "next/server";
import { STRIPE_API, STRIPE_VERSION } from "@climbos/commerce";
import { stripeExchangeCode } from "@climbos/commerce/oauth";
import { backToMoney, stripeApp, takeFlow } from "@/lib/commerce-connect";
import { seal } from "@/lib/secrets";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Finishes a Stripe App install: checks our state, trades the code (with the
// platform key) for the installed account's id and saves the connection.
// Syncs then read that account with the platform key and a Stripe-Account
// header, so nothing secret from the customer is stored.
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const params = request.nextUrl.searchParams;
  const flow = await takeFlow("c_stripe");
  const slug = flow.slug ?? "";
  if (!flow.state || flow.state !== params.get("state")) return backToMoney(origin, slug, "error=expired");
  const code = params.get("code");
  if (!code) return backToMoney(origin, slug, "error=cancelled");
  const app = stripeApp();
  if (!app) return backToMoney(origin, slug, "error=unavailable");
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role === "viewer") return backToMoney(origin, slug, "error=permission");

  try {
    const install = await stripeExchangeCode({ secretKey: app.secretKey, code });
    const name = await accountName(app.secretKey, install.accountId);
    const label = `${name ?? `Stripe account …${install.accountId.slice(-4)}`}${install.livemode ? "" : " (test mode)"}`;
    const supabase = await createClient();
    const { error } = await supabase.rpc("save_connection", {
      ws: ws.id,
      provider_in: "stripe",
      external_id_in: install.accountId,
      label,
      scopes_in: [install.scope || "stripe_apps"],
      secret: seal(JSON.stringify({ stripeAccount: install.accountId, livemode: install.livemode, refreshToken: install.refreshToken })),
      settings_in: { livemode: install.livemode },
    });
    if (error) throw new Error(error.message);
    return backToMoney(origin, slug, "connected=stripe");
  } catch (e) {
    console.error("[money] stripe connect failed", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return backToMoney(origin, slug, "error=failed&provider=stripe");
  }
}

/** The account's display name, when the app may read it (connected_account_read). */
async function accountName(secretKey: string, account: string): Promise<string | null> {
  try {
    const res = await fetch(`${STRIPE_API}/accounts/${encodeURIComponent(account)}`, {
      headers: { authorization: `Bearer ${secretKey}`, "stripe-version": STRIPE_VERSION },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const a = (await res.json()) as { settings?: { dashboard?: { display_name?: string | null } }; business_profile?: { name?: string | null } };
    const name = (a.settings?.dashboard?.display_name || a.business_profile?.name || "").trim();
    return name ? name.slice(0, 120) : null;
  } catch {
    return null;
  }
}
