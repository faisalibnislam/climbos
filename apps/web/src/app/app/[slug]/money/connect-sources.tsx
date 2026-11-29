import type { CommerceAvailability } from "@/lib/commerce-connect";
import { LinkForm } from "@/components/link-form";
import { buttonClass, inputClass } from "@/components/ui";
import { STORE_COMING_SOON_TITLE } from "@/components/store-coming-soon";

// One-click store connections. Each button opens the provider's own approval
// page; nobody pastes a key. Providers this server can't offer aren't shown.
export function ConnectSources({ slug, available }: { slug: string; available: CommerceAvailability }) {
  if (!available.shopify && !available.woocommerce && !available.stripe) {
    return <p className="text-xs text-fg-3">{STORE_COMING_SOON_TITLE}.</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 md:grid-cols-3">
        {available.shopify ? (
          <LinkForm action="/api/connections/shopify/start" className="flex flex-col gap-2 rounded-md border border-line p-3">
            <input type="hidden" name="ws" value={slug} />
            <p className="text-[13px] font-medium">Shopify</p>
            <label className="flex flex-col gap-1 text-xs text-fg-2">
              Store address
              <input name="shop" required placeholder="yourstore.myshopify.com" autoComplete="off" spellCheck={false} className={inputClass} />
            </label>
            <button type="submit" className={buttonClass("primary", "sm", "w-fit")}>Connect Shopify</button>
            <p className="text-xs text-fg-3">You approve climbOS in your Shopify admin.</p>
          </LinkForm>
        ) : null}
        {available.woocommerce ? (
          <LinkForm action="/api/connections/woocommerce/start" className="flex flex-col gap-2 rounded-md border border-line p-3">
            <input type="hidden" name="ws" value={slug} />
            <p className="text-[13px] font-medium">WooCommerce</p>
            <label className="flex flex-col gap-1 text-xs text-fg-2">
              Store address
              <input name="site" required placeholder="yourstore.com" autoComplete="off" spellCheck={false} className={inputClass} />
            </label>
            <button type="submit" className={buttonClass("primary", "sm", "w-fit")}>Connect WooCommerce</button>
            <p className="text-xs text-fg-3">You sign in to WordPress and click Approve.</p>
          </LinkForm>
        ) : null}
        {available.stripe ? (
          <div className="flex flex-col gap-2 rounded-md border border-line p-3">
            <p className="text-[13px] font-medium">Stripe</p>
            <p className="text-xs text-fg-2">For subscriptions, invoices and one-off payments.</p>
            <a href={`/api/connections/stripe/start?ws=${encodeURIComponent(slug)}`} className={buttonClass("primary", "sm", "mt-auto w-fit")}>
              Connect Stripe
            </a>
            <p className="text-xs text-fg-3">You install the climbOS app in your Stripe dashboard.</p>
          </div>
        ) : null}
      </div>
      <p className="text-xs text-fg-3">Read-only. climbOS never changes anything in your store, and you can disconnect at any time.</p>
    </div>
  );
}
