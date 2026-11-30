// Store admin steps for the money playbooks. climbOS's store connections are
// read-only (Shopify read_* scopes, WooCommerce "read" keys, the Stripe App's
// read permissions; see packages/commerce/src/oauth.ts and stripe.ts), so it
// can't create discounts, delivery rules or bundles itself. Each brief gives
// the exact clicks in the owner's own admin, with the numbers from their data.
// Admin paths checked against the Shopify, WooCommerce and Stripe help pages
// (2026-11): Discounts > Create discount > Free shipping; WooCommerce > Settings
// > Shipping > zone > Free shipping "A minimum order amount"; Stripe shipping
// rates are fixed per Checkout Session.

import type { FixBrief, StoreProvider } from "../types";
import { esc } from "./pages-briefs";
import { money, pct, type OrderStats, type Pair } from "./money-math";

type Item = FixBrief["items"][number];

const NAMES: Record<StoreProvider, string> = { shopify: "Shopify", woocommerce: "WooCommerce", stripe: "Stripe" };
export const storeName = (p: StoreProvider) => NAMES[p];

const bar = (text: string) => `<div class="cos-bar">${esc(text)}</div>\n<style>.cos-bar{padding:10px 16px;text-align:center;background:var(--brand,#1f2937);color:#fff;font:600 14px/1.4 system-ui,sans-serif}</style>`;

export function freeDeliveryBrief(provider: StoreProvider, threshold: number, currency: string | null, facts: string): FixBrief {
  const amount = money(threshold, currency);
  const items: Item[] = [];
  if (provider === "shopify") {
    items.push({
      what: `Create an automatic free delivery discount for orders of ${amount} or more`,
      where: `Shopify admin: Discounts > Create discount > Free shipping. Method: Automatic discount. Minimum purchase requirements: Minimum purchase amount ${amount}. Countries: the ones you deliver to. Active dates: from today. Save.`,
      why: `${facts} Free delivery a little above your typical basket gives people a reason to add one more item.`,
    });
    items.push({
      what: `Say it at the top of every page: “Free delivery on orders over ${amount}”`,
      where: "Shopify admin: Online Store > Themes > Customize > Announcement bar",
      why: "People only aim for a threshold they can see.",
    });
    items.push({
      what: "Show how far the basket is from free delivery, in the cart",
      where: "Online Store > Themes > Edit code > the cart template (often sections/main-cart-items.liquid), above the cart total",
      why: "A clear “add $12 more” nudges people over the line.",
      snippet: `{% assign cos_goal = ${Math.round(threshold * 100)} %}\n{% if cart.total_price < cos_goal %}\n  <p class="cos-goal">Add {{ cos_goal | minus: cart.total_price | money }} more for free delivery.</p>\n{% else %}\n  <p class="cos-goal">Your order has free delivery.</p>\n{% endif %}`,
      language: "liquid",
    });
  } else if (provider === "woocommerce") {
    items.push({
      what: `Add free delivery for orders of ${amount} or more`,
      where: `WordPress: WooCommerce > Settings > Shipping > Shipping zones. For each zone: Add shipping method > Free shipping, then Edit it. Free shipping requires: A minimum order amount. Minimum order amount: ${threshold}. Save. Keep your paid method for smaller orders.`,
      why: `${facts} Free delivery a little above your typical basket gives people a reason to add one more item.`,
    });
    items.push({
      what: `Say it at the top of every page: “Free delivery on orders over ${amount}”`,
      where: "Your theme's header or announcement bar (Appearance > Customize, or the block editor's header template)",
      why: "People only aim for a threshold they can see.",
      snippet: bar(`Free delivery on orders over ${amount}`),
      language: "html",
    });
  } else {
    items.push({
      what: `Offer free delivery when the basket is ${amount} or more`,
      where: "Stripe Dashboard: Product catalog > Shipping rates > Create a “Free delivery” rate at 0. Then your developer picks that rate in the Checkout Session when the basket reaches the threshold.",
      why: `${facts} Stripe Checkout and Payment Links don't apply a delivery rule by order amount on their own, so your checkout code has to choose the rate.`,
      snippet: `// When creating the Checkout Session (amounts in cents):\nconst free = basketTotalCents >= ${Math.round(threshold * 100)};\nshipping_options: [{ shipping_rate: free ? "shr_FREE_DELIVERY" : "shr_STANDARD" }],`,
      language: "javascript",
    });
    items.push({ what: `Say it on your site: “Free delivery on orders over ${amount}”`, where: "The top of your website, above the menu", why: "People only aim for a threshold they can see.", snippet: bar(`Free delivery on orders over ${amount}`), language: "html" });
  }
  return { title: `Free delivery over ${amount} in ${NAMES[provider]}`, summary: `Set free delivery just above what people usually spend, and show it everywhere.`, items };
}

export function bundleBrief(provider: StoreProvider, pair: Pair, b: { together: number; price: number; saving: number }, pctOff: number, currency: string | null): FixBrief {
  const name = `${pair.titleA} + ${pair.titleB}`;
  const price = money(b.price, currency);
  const facts = `${pair.orders} orders had both. Bought separately they cost ${money(b.together, currency)} on average; the bundle is ${pctOff}% off, ${price} (saves ${money(b.saving, currency)}).`;
  const items: Item[] = [];
  if (provider === "shopify")
    items.push({
      what: `Create the bundle “${name}” at ${price}`,
      where: "Shopify admin: Apps > Shopify Bundles (Shopify's free app; add it from the Shopify App Store if it isn't installed) > Create bundle > Fixed bundle. Add both products, set the price, Save.",
      why: facts,
    });
  else if (provider === "woocommerce")
    items.push({
      what: `Sell “${name}” as one product at ${price}`,
      where: "WordPress: Products > Add new. Name it after both products, set Regular price, describe what's in it, Publish. WooCommerce has no bundles without an extension (Product Bundles), so stock of the two products isn't linked; check it when the bundle sells.",
      why: facts,
    });
  else
    items.push({
      what: `Add “${name}” as one product at ${price}`,
      where: "Stripe Dashboard: Product catalog > Add product. One-off price. Then Payment Links > New, pick the bundle, and share the link.",
      why: facts,
    });
  items.push({
    what: `Show the bundle on both product pages: “Often bought together: ${name} for ${price}”`,
    where: `The product pages of ${pair.titleA} and ${pair.titleB}, under the Add to cart button`,
    why: "Customers who came for one product see the pair at the moment they decide.",
    snippet: `<div class="cos-bundle">\n  <p><strong>Often bought together</strong></p>\n  <p>${esc(name)}: <strong>${esc(price)}</strong> <s>${esc(money(b.together, currency))}</s></p>\n  <a class="cos-btn" href="#">Get the bundle</a>\n</div>\n<style>.cos-bundle{border:1px solid #e5e7eb;border-radius:12px;padding:16px;margin:16px 0;font:15px/1.5 system-ui,sans-serif}.cos-btn{display:inline-block;padding:10px 18px;border-radius:10px;background:var(--brand,#1f2937);color:#fff;text-decoration:none;font-weight:600}</style>`,
    language: "html",
  });
  return { title: `Bundle ${name}`.slice(0, 120), summary: "Offer the two products people already buy together as one, for a little less.", items };
}

export function discountBrief(provider: StoreProvider, s: OrderStats): FixBrief {
  const d = s.discounts;
  const c = s.currency;
  const facts = `${pct(d.share)} of your ${s.orders} orders used a discount (${d.averagePct === null ? "" : `about ${Math.round(d.averagePct)}% off, `}${money(d.given, c)} in total, ${pct(d.givenShare)} of what the goods were priced at).`;
  const loyal =
    d.firstDiscounted.customers >= 5 && d.firstFullPrice.customers >= 5
      ? ` Of customers whose first order was discounted, ${pct(d.firstDiscounted.cameBackFullPrice / d.firstDiscounted.customers)} came back and paid full price, against ${pct(d.firstFullPrice.cameBackFullPrice / d.firstFullPrice.customers)} of those who started at full price.`
      : "";
  const items: Item[] = [];
  const review =
    provider === "shopify"
      ? "Shopify admin: Discounts. Filter by Active. For every automatic discount and every code that's always on, set an end date (Active dates) or Deactivate it."
      : provider === "woocommerce"
        ? "WordPress: Marketing > Coupons. Edit each coupon: set a Coupon expiry date and, under Usage limits, a Usage limit per coupon."
        : "Stripe Dashboard: Product catalog > Coupons. For each coupon's promotion codes, set an expiry date and a redemption limit. In Payment Links, edit each link and turn off “Allow promotion codes” where you don't need them.";
  items.push({ what: "End the discounts that are always on", where: review, why: `${facts}${loyal} climbOS can't see your discount codes themselves (its store access can't read them), so check each one.` });
  const extra =
    provider === "shopify"
      ? "Shopify admin: Discounts > Create discount > Buy X get Y. Customer buys: your popular product. Customer gets: a low-cost add-on at Free (100%). Set Active dates."
      : provider === "woocommerce"
        ? "WordPress: Marketing > Coupons > Add coupon. Use “Fixed product discount” on a low-cost add-on equal to its price, limited to orders that include your popular product (Usage restriction > Products)."
        : "Add the free extra to the order yourself when you fulfil it, and say so on the product page.";
  items.push({ what: "Offer a free extra instead of money off", where: extra, why: "An extra that costs you little feels generous without teaching people to wait for the next sale." });
  items.push({
    what: "Keep discounts for specific moments",
    where: "A win-back email to customers who haven't ordered in a while, or a quiet week. Give each code an end date.",
    why: d.aovWith !== null && d.aovWithout !== null ? `Discounted orders averaged ${money(d.aovWith, c)}; full-price orders ${money(d.aovWithout, c)}.` : "Targeted discounts protect what each sale earns.",
  });
  return { title: `Fewer default discounts in ${NAMES[provider]}`, summary: "Save discounts for moments that need them, and use cheaper extras the rest of the time.", items };
}
