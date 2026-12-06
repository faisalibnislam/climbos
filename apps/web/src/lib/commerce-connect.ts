import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import type { CommerceApps } from "@climbos/commerce/sync";
import { presenceEnv } from "@/lib/deployment-env";

// Which one-click store connections this server offers, and the small pieces
// the start and callback routes share. The app credentials are the climbOS
// admin's (env); a provider without them simply has no Connect button.
//
// Shopify   SHOPIFY_API_KEY, SHOPIFY_API_SECRET (a public or custom-distribution app)
// Stripe    STRIPE_CLIENT_ID (the Stripe App's OAuth client id), STRIPE_SECRET_KEY (platform key),
//           STRIPE_WEBHOOK_SECRET for the uninstall webhook
// WooCommerce  nothing to register; needs public https (the store posts keys to us)
//           and SUPABASE_SECRET_KEY (that post arrives without a session)
// All three need CONNECTIONS_KEY to seal what they receive.

const env = (name: string) => process.env[name]?.trim() || "";

const sealing = () => Boolean(env("CONNECTIONS_KEY"));

export function shopifyApp(): { clientId: string; clientSecret: string } | null {
  const clientId = env("SHOPIFY_API_KEY");
  const clientSecret = env("SHOPIFY_API_SECRET");
  return clientId && clientSecret && sealing() ? { clientId, clientSecret } : null;
}

export function stripeApp(): { clientId: string; secretKey: string } | null {
  const clientId = env("STRIPE_CLIENT_ID");
  const secretKey = env("STRIPE_SECRET_KEY");
  return clientId && secretKey && sealing() ? { clientId, secretKey } : null;
}

/** The platform apps a sync needs (Shopify for renewing tokens, Stripe for Stripe App installs). Server only: holds secrets. */
export const commerceApps = (): CommerceApps => ({ shopify: shopifyApp(), stripeSecretKey: stripeApp()?.secretKey ?? null });

/** WooCommerce posts the keys to our callback, which must be public https. */
export function wooAvailable(origin = env("APP_URL")): boolean {
  return origin.startsWith("https://") && sealing() && Boolean(env("SUPABASE_SECRET_KEY") && env("NEXT_PUBLIC_SUPABASE_URL"));
}

export type CommerceAvailability = { shopify: boolean; woocommerce: boolean; stripe: boolean };

/** Presence only (presenceEnv: the server's environment, or the names the desktop engine reports), for the Connect buttons. */
export const commerceAvailability = (): CommerceAvailability => {
  // The Mac app's engine doesn't run store connections yet (api/endpoints/connections.rs NOT_YET), so it offers none
  // rather than buttons that fail; pages show the "coming soon" note instead.
  if (process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1") return { shopify: false, woocommerce: false, stripe: false };
  const set = presenceEnv();
  const has = (...names: string[]) => names.every((n) => Boolean(set[n]?.trim()));
  return { shopify: has("SHOPIFY_API_KEY", "SHOPIFY_API_SECRET", "CONNECTIONS_KEY"), woocommerce: wooAvailable(), stripe: has("STRIPE_CLIENT_ID", "STRIPE_SECRET_KEY", "CONNECTIONS_KEY") };
};

export const newState = () => randomBytes(24).toString("base64url");
export const sha256Hex = (s: string) => createHash("sha256").update(s).digest("hex");

const COOKIE_PATH = "/api/connections";

/** Keeps the flow's state in a short-lived httpOnly cookie for the callback to check. */
export async function rememberFlow(name: string, value: Record<string, string>, origin: string) {
  (await cookies()).set(name, JSON.stringify(value), { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https"), maxAge: 900, path: COOKIE_PATH });
}

/** Reads and clears the flow cookie. */
export async function takeFlow(name: string): Promise<Record<string, string>> {
  const jar = await cookies();
  const raw = jar.get(name)?.value;
  jar.delete({ name, path: COOKIE_PATH });
  try {
    const v = JSON.parse(raw ?? "{}") as unknown;
    return v && typeof v === "object" ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Back to the workspace's Money page with a result for the banner. */
export const backToMoney = (origin: string, slug: string, query: string) =>
  NextResponse.redirect(new URL(slug ? `/app/${encodeURIComponent(slug)}/money?${query}` : "/app", origin));
