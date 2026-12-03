"use server";

import { redirect } from "next/navigation";
import { createCheckout, createPortalLink, polarConfigured, productMap, PolarError } from "@/lib/polar";
import { isPaidPlan, packById } from "@/lib/plans";
import { createClient, currentUser } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";

// Billing actions on /app/[slug]/billing. Only an Owner or Admin can act; the
// browser sends a plan or pack id, never a price or Polar product id.

export type BillingState = { error?: string } | undefined;

function appUrl(): string {
  return (process.env.APP_URL || "http://localhost:3101").replace(/\/+$/, "");
}

async function ownerWorkspace(fd: FormData) {
  const ws = await workspaceBySlug(String(fd.get("slug") ?? ""));
  if (!ws) return { error: "Workspace not found." } as const;
  if (ws.role !== "owner") return { error: "Only an Owner or Admin can change billing." } as const;
  if (!polarConfigured()) return { error: "Upgrades and top-ups are coming soon." } as const;
  return { ws } as const;
}

function friendly(e: unknown): string {
  if (e instanceof PolarError && e.status === undefined) return e.message;
  return "We couldn't reach the payment provider. Try again in a minute.";
}

/** Starts a Polar checkout for a plan subscription or a credit pack, then sends the browser there. */
export async function startCheckout(_: BillingState, fd: FormData): Promise<BillingState> {
  const owned = await ownerWorkspace(fd);
  if ("error" in owned) return { error: owned.error };
  const { ws } = owned;

  const kind = String(fd.get("kind") ?? "");
  const item = String(fd.get("item") ?? "");
  const products = await productMap();
  let productId: string | undefined;
  if (kind === "plan" && isPaidPlan(item)) productId = products.plans[item];
  else if (kind === "pack" && packById(item)) productId = products.topups[item];
  else return { error: "Choose a plan or a credit pack." };
  if (!productId) return { error: "That option isn't available yet." };

  const user = await currentUser();
  let url: string;
  try {
    const checkout = await createCheckout({
      productId,
      workspaceId: ws.id,
      customerEmail: user?.email,
      successUrl: `${appUrl()}/app/${ws.slug}/settings/billing?checkout=done&checkout_id={CHECKOUT_ID}`,
      metadata: { kind, item },
    });
    url = checkout.url;
  } catch (e) {
    return { error: friendly(e) };
  }
  redirect(url);
}

/** Opens Polar's customer portal to change the plan, update the card, see invoices or cancel. */
export async function openPortal(_: BillingState, fd: FormData): Promise<BillingState> {
  const owned = await ownerWorkspace(fd);
  if ("error" in owned) return { error: owned.error };
  const { ws } = owned;
  const supabase = await createClient();
  const { data } = await supabase.from("billing_customers").select("polar_customer_id").eq("workspace_id", ws.id).maybeSingle();
  let url: string;
  try {
    url = await createPortalLink({ polarCustomerId: data?.polar_customer_id ?? null, workspaceId: ws.id });
  } catch (e) {
    return { error: friendly(e) };
  }
  redirect(url);
}
