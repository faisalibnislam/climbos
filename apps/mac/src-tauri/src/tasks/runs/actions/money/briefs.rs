//! packages/runs/src/actions/money-briefs.ts: store admin steps for the money playbooks. climbOS's store connections
//! are read-only, so each brief gives the exact clicks in the owner's own admin, with the numbers from their data.

use serde_json::{json, Value};

use super::math::{money, pct};
use crate::tasks::runs::actions::pages::briefs::esc;
use crate::tasks::runs::schemas::{js_round, slice};

pub fn store_name(p: &str) -> &'static str {
    match p {
        "shopify" => "Shopify",
        "woocommerce" => "WooCommerce",
        _ => "Stripe",
    }
}

fn item(what: String, where_: String, why: String) -> Value {
    json!({ "what": what, "where": where_, "why": why })
}

fn item_code(what: String, where_: String, why: String, snippet: String, language: &str) -> Value {
    json!({ "what": what, "where": where_, "why": why, "snippet": snippet, "language": language })
}

fn bar(text: &str) -> String {
    format!("<div class=\"cos-bar\">{}</div>\n<style>.cos-bar{{padding:10px 16px;text-align:center;background:var(--brand,#1f2937);color:#fff;font:600 14px/1.4 system-ui,sans-serif}}</style>", esc(text))
}

pub fn free_delivery_brief(provider: &str, threshold: f64, currency: Option<&str>, facts: &str) -> Value {
    let amount = money(Some(threshold), currency);
    let cents = js_round(threshold * 100.0) as i64;
    let mut items = vec![];
    if provider == "shopify" {
        items.push(item(
            format!("Create an automatic free delivery discount for orders of {amount} or more"),
            format!("Shopify admin: Discounts > Create discount > Free shipping. Method: Automatic discount. Minimum purchase requirements: Minimum purchase amount {amount}. Countries: the ones you deliver to. Active dates: from today. Save."),
            format!("{facts} Free delivery a little above your typical basket gives people a reason to add one more item."),
        ));
        items.push(item(format!("Say it at the top of every page: “Free delivery on orders over {amount}”"), "Shopify admin: Online Store > Themes > Customize > Announcement bar".into(), "People only aim for a threshold they can see.".into()));
        items.push(item_code(
            "Show how far the basket is from free delivery, in the cart".into(),
            "Online Store > Themes > Edit code > the cart template (often sections/main-cart-items.liquid), above the cart total".into(),
            "A clear “add $12 more” nudges people over the line.".into(),
            format!("{{% assign cos_goal = {cents} %}}\n{{% if cart.total_price < cos_goal %}}\n  <p class=\"cos-goal\">Add {{{{ cos_goal | minus: cart.total_price | money }}}} more for free delivery.</p>\n{{% else %}}\n  <p class=\"cos-goal\">Your order has free delivery.</p>\n{{% endif %}}"),
            "liquid",
        ));
    } else if provider == "woocommerce" {
        items.push(item(
            format!("Add free delivery for orders of {amount} or more"),
            format!("WordPress: WooCommerce > Settings > Shipping > Shipping zones. For each zone: Add shipping method > Free shipping, then Edit it. Free shipping requires: A minimum order amount. Minimum order amount: {}. Save. Keep your paid method for smaller orders.", super::math::js_string(threshold)),
            format!("{facts} Free delivery a little above your typical basket gives people a reason to add one more item."),
        ));
        items.push(item_code(
            format!("Say it at the top of every page: “Free delivery on orders over {amount}”"),
            "Your theme's header or announcement bar (Appearance > Customize, or the block editor's header template)".into(),
            "People only aim for a threshold they can see.".into(),
            bar(&format!("Free delivery on orders over {amount}")),
            "html",
        ));
    } else {
        items.push(item_code(
            format!("Offer free delivery when the basket is {amount} or more"),
            "Stripe Dashboard: Product catalog > Shipping rates > Create a “Free delivery” rate at 0. Then your developer picks that rate in the Checkout Session when the basket reaches the threshold.".into(),
            format!("{facts} Stripe Checkout and Payment Links don't apply a delivery rule by order amount on their own, so your checkout code has to choose the rate."),
            format!("// When creating the Checkout Session (amounts in cents):\nconst free = basketTotalCents >= {cents};\nshipping_options: [{{ shipping_rate: free ? \"shr_FREE_DELIVERY\" : \"shr_STANDARD\" }}],"),
            "javascript",
        ));
        items.push(item_code(format!("Say it on your site: “Free delivery on orders over {amount}”"), "The top of your website, above the menu".into(), "People only aim for a threshold they can see.".into(), bar(&format!("Free delivery on orders over {amount}")), "html"));
    }
    json!({ "title": format!("Free delivery over {amount} in {}", store_name(provider)), "summary": "Set free delivery just above what people usually spend, and show it everywhere.", "items": items })
}

pub fn bundle_brief(provider: &str, pair: &Value, together: f64, price_n: f64, saving: f64, pct_off: f64, currency: Option<&str>) -> Value {
    let ta = pair["titleA"].as_str().unwrap_or_default();
    let tb = pair["titleB"].as_str().unwrap_or_default();
    let name = format!("{ta} + {tb}");
    let price = money(Some(price_n), currency);
    let pct_s = super::math::js_string(pct_off);
    let facts = format!(
        "{} orders had both. Bought separately they cost {} on average; the bundle is {pct_s}% off, {price} (saves {}).",
        super::math::js_string(pair["orders"].as_f64().unwrap_or(0.0)),
        money(Some(together), currency),
        money(Some(saving), currency)
    );
    let mut items = vec![];
    if provider == "shopify" {
        items.push(item(format!("Create the bundle “{name}” at {price}"), "Shopify admin: Apps > Shopify Bundles (Shopify's free app; add it from the Shopify App Store if it isn't installed) > Create bundle > Fixed bundle. Add both products, set the price, Save.".into(), facts));
    } else if provider == "woocommerce" {
        items.push(item(format!("Sell “{name}” as one product at {price}"), "WordPress: Products > Add new. Name it after both products, set Regular price, describe what's in it, Publish. WooCommerce has no bundles without an extension (Product Bundles), so stock of the two products isn't linked; check it when the bundle sells.".into(), facts));
    } else {
        items.push(item(format!("Add “{name}” as one product at {price}"), "Stripe Dashboard: Product catalog > Add product. One-off price. Then Payment Links > New, pick the bundle, and share the link.".into(), facts));
    }
    items.push(item_code(
        format!("Show the bundle on both product pages: “Often bought together: {name} for {price}”"),
        format!("The product pages of {ta} and {tb}, under the Add to cart button"),
        "Customers who came for one product see the pair at the moment they decide.".into(),
        format!(
            "<div class=\"cos-bundle\">\n  <p><strong>Often bought together</strong></p>\n  <p>{}: <strong>{}</strong> <s>{}</s></p>\n  <a class=\"cos-btn\" href=\"#\">Get the bundle</a>\n</div>\n<style>.cos-bundle{{border:1px solid #e5e7eb;border-radius:12px;padding:16px;margin:16px 0;font:15px/1.5 system-ui,sans-serif}}.cos-btn{{display:inline-block;padding:10px 18px;border-radius:10px;background:var(--brand,#1f2937);color:#fff;text-decoration:none;font-weight:600}}</style>",
            esc(&name),
            esc(&price),
            esc(&money(Some(together), currency))
        ),
        "html",
    ));
    json!({ "title": slice(&format!("Bundle {name}"), 120), "summary": "Offer the two products people already buy together as one, for a little less.", "items": items })
}

pub fn discount_brief(provider: &str, s: &Value) -> Value {
    let d = &s["discounts"];
    let c = s["currency"].as_str();
    let g = |k: &str| d[k].as_f64().unwrap_or(0.0);
    let avg = d["averagePct"].as_f64();
    let facts = format!(
        "{} of your {} orders used a discount ({}{} in total, {} of what the goods were priced at).",
        pct(g("share")),
        super::math::js_string(s["orders"].as_f64().unwrap_or(0.0)),
        avg.map(|a| format!("about {}% off, ", js_round(a))).unwrap_or_default(),
        money(Some(g("given")), c),
        pct(g("givenShare"))
    );
    let fd = &d["firstDiscounted"];
    let ff = &d["firstFullPrice"];
    let n = |v: &Value, k: &str| v[k].as_f64().unwrap_or(0.0);
    let loyal = if n(fd, "customers") >= 5.0 && n(ff, "customers") >= 5.0 {
        format!(
            " Of customers whose first order was discounted, {} came back and paid full price, against {} of those who started at full price.",
            pct(n(fd, "cameBackFullPrice") / n(fd, "customers")),
            pct(n(ff, "cameBackFullPrice") / n(ff, "customers"))
        )
    } else {
        String::new()
    };
    let review = match provider {
        "shopify" => "Shopify admin: Discounts. Filter by Active. For every automatic discount and every code that's always on, set an end date (Active dates) or Deactivate it.",
        "woocommerce" => "WordPress: Marketing > Coupons. Edit each coupon: set a Coupon expiry date and, under Usage limits, a Usage limit per coupon.",
        _ => "Stripe Dashboard: Product catalog > Coupons. For each coupon's promotion codes, set an expiry date and a redemption limit. In Payment Links, edit each link and turn off “Allow promotion codes” where you don't need them.",
    };
    let mut items = vec![item("End the discounts that are always on".into(), review.into(), format!("{facts}{loyal} climbOS can't see your discount codes themselves (its store access can't read them), so check each one."))];
    let extra = match provider {
        "shopify" => "Shopify admin: Discounts > Create discount > Buy X get Y. Customer buys: your popular product. Customer gets: a low-cost add-on at Free (100%). Set Active dates.",
        "woocommerce" => "WordPress: Marketing > Coupons > Add coupon. Use “Fixed product discount” on a low-cost add-on equal to its price, limited to orders that include your popular product (Usage restriction > Products).",
        _ => "Add the free extra to the order yourself when you fulfil it, and say so on the product page.",
    };
    items.push(item("Offer a free extra instead of money off".into(), extra.into(), "An extra that costs you little feels generous without teaching people to wait for the next sale.".into()));
    let why = match (d["aovWith"].as_f64(), d["aovWithout"].as_f64()) {
        (Some(w), Some(wo)) => format!("Discounted orders averaged {}; full-price orders {}.", money(Some(w), c), money(Some(wo), c)),
        _ => "Targeted discounts protect what each sale earns.".into(),
    };
    items.push(item("Keep discounts for specific moments".into(), "A win-back email to customers who haven't ordered in a while, or a quiet week. Give each code an end date.".into(), why));
    json!({ "title": format!("Fewer default discounts in {}", store_name(provider)), "summary": "Save discounts for moments that need them, and use cheaper extras the rest of the time.", "items": items })
}
