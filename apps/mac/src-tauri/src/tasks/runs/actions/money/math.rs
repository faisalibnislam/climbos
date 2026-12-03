//! packages/runs/src/actions/money-math.ts: the numbers behind the money playbooks, from the store's own sales. Pure:
//! every figure is computed from the orders given. Orders are OrderLite JSON (createdAt, currency, subtotal,
//! discounts, shipping, tax, total, customer, lines).

use std::collections::HashMap;

use serde_json::{json, Value};

use crate::tasks::js::{locale_compare, number};
use crate::tasks::runs::schemas::{js_round, num};

/// `Math.round(n * 100) / 100`.
pub fn round2(n: f64) -> f64 {
    js_round(n * 100.0) / 100.0
}

/// A number or null as JSON.
pub fn opt_num(n: Option<f64>) -> Value {
    n.map(num).unwrap_or(Value::Null)
}

#[derive(Debug, Clone)]
pub struct LineLite {
    pub product_id: String,
    pub title: String,
    pub quantity: f64,
    pub unit_price: f64,
}

#[derive(Debug, Clone)]
pub struct OrderLite {
    pub created_at: String,
    pub currency: String,
    pub subtotal: f64,
    pub discounts: f64,
    pub shipping: f64,
    pub tax: f64,
    pub total: f64,
    pub customer: Option<String>,
    pub lines: Vec<LineLite>,
}

fn f(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(0.0)
}

fn st(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or_default().to_string()
}

impl OrderLite {
    pub fn read(v: &Value) -> OrderLite {
        OrderLite {
            created_at: st(v, "createdAt"),
            currency: st(v, "currency"),
            subtotal: f(v, "subtotal"),
            discounts: f(v, "discounts"),
            shipping: f(v, "shipping"),
            tax: f(v, "tax"),
            total: f(v, "total"),
            customer: v.get("customer").and_then(Value::as_str).map(String::from),
            lines: v
                .get("lines")
                .and_then(Value::as_array)
                .map(|a| a.iter().map(|l| LineLite { product_id: st(l, "productId"), title: st(l, "title"), quantity: f(l, "quantity"), unit_price: f(l, "unitPrice") }).collect())
                .unwrap_or_default(),
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "createdAt": self.created_at, "currency": self.currency, "subtotal": num(self.subtotal), "discounts": num(self.discounts),
            "shipping": num(self.shipping), "tax": num(self.tax), "total": num(self.total), "customer": self.customer,
            "lines": self.lines.iter().map(|l| json!({ "productId": l.product_id, "title": l.title, "quantity": num(l.quantity), "unitPrice": num(l.unit_price) })).collect::<Vec<_>>(),
        })
    }
}

pub fn read_orders(v: &Value) -> Vec<OrderLite> {
    v.as_array().map(|a| a.iter().map(OrderLite::read).collect()).unwrap_or_default()
}

fn quantile(sorted: &[f64], q: f64) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    let pos = (sorted.len() - 1) as f64 * q;
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    Some(round2(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo as f64)))
}

fn mean(xs: &[f64]) -> Option<f64> {
    (!xs.is_empty()).then(|| round2(xs.iter().sum::<f64>() / xs.len() as f64))
}

fn basket_of(o: &OrderLite) -> f64 {
    (o.subtotal - o.discounts).max(0.0)
}

fn value_of(o: &OrderLite) -> f64 {
    o.total - o.tax
}

/// mainCurrency(): the currency most orders use.
pub fn main_currency(orders: &[OrderLite]) -> Option<String> {
    let mut n: Vec<(String, usize)> = vec![];
    for o in orders {
        match n.iter_mut().find(|(c, _)| *c == o.currency) {
            Some(x) => x.1 += 1,
            None => n.push((o.currency.clone(), 1)),
        }
    }
    n.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| locale_compare(&a.0, &b.0)));
    n.first().map(|x| x.0.clone())
}

/// orderStats() as its JSON.
pub fn order_stats(all: &[OrderLite]) -> Value {
    let currency = main_currency(all);
    let mut orders: Vec<OrderLite> = all.iter().filter(|o| Some(&o.currency) == currency.as_ref()).cloned().collect();
    orders.sort_by(|a, b| locale_compare(&a.created_at, &b.created_at));
    let mut baskets: Vec<f64> = orders.iter().map(basket_of).collect();
    baskets.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let paid: Vec<&OrderLite> = orders.iter().filter(|o| o.shipping > 0.0).collect();
    let disc: Vec<&OrderLite> = orders.iter().filter(|o| o.discounts > 0.0).collect();
    let full: Vec<&OrderLite> = orders.iter().filter(|o| o.discounts <= 0.0).collect();
    let subtotal: f64 = orders.iter().map(|o| o.subtotal).sum();
    let given = round2(disc.iter().map(|o| o.discounts).sum());

    let mut by: Vec<(String, Vec<&OrderLite>)> = vec![];
    for o in &orders {
        if let Some(c) = o.customer.as_deref().filter(|c| !c.is_empty()) {
            match by.iter_mut().find(|(k, _)| k == c) {
                Some(x) => x.1.push(o),
                None => by.push((c.to_string(), vec![o])),
            }
        }
    }
    let (mut fd, mut fdb, mut ff, mut ffb) = (0, 0, 0, 0);
    for (_, list) in &by {
        let first = list[0];
        let back = list[1..].iter().any(|o| o.discounts <= 0.0);
        if first.discounts > 0.0 {
            fd += 1;
            fdb += usize::from(back);
        } else {
            ff += 1;
            ffb += usize::from(back);
        }
    }
    let n = orders.len() as f64;
    let share = |k: usize| if orders.is_empty() { 0.0 } else { k as f64 / n };
    let avg_pct: Vec<f64> = disc.iter().filter(|o| o.subtotal > 0.0).map(|o| o.discounts / o.subtotal * 100.0).collect();
    json!({
        "currency": currency,
        "orders": orders.len(),
        "otherCurrency": all.len() - orders.len(),
        "aov": opt_num(mean(&orders.iter().map(value_of).collect::<Vec<_>>())),
        "basket": { "median": opt_num(quantile(&baskets, 0.5)), "p25": opt_num(quantile(&baskets, 0.25)), "p75": opt_num(quantile(&baskets, 0.75)), "p90": opt_num(quantile(&baskets, 0.9)), "mean": opt_num(mean(&baskets)) },
        "delivery": { "paid": paid.len(), "share": num(share(paid.len())), "average": opt_num(mean(&paid.iter().map(|o| o.shipping).collect::<Vec<_>>())) },
        "discounts": {
            "orders": disc.len(),
            "share": num(share(disc.len())),
            "aovWith": opt_num(mean(&disc.iter().map(|o| value_of(o)).collect::<Vec<_>>())),
            "aovWithout": opt_num(mean(&full.iter().map(|o| value_of(o)).collect::<Vec<_>>())),
            "given": num(given),
            "givenShare": num(if subtotal > 0.0 { given / subtotal } else { 0.0 }),
            "averagePct": opt_num(mean(&avg_pct)),
            "firstDiscounted": { "customers": fd, "cameBackFullPrice": fdb },
            "firstFullPrice": { "customers": ff, "cameBackFullPrice": ffb },
        },
        "pairs": pairs_of(&orders, 10),
    })
}

/// pairsOf(): two products in the same order, at least 3 orders and lift above 1.
pub fn pairs_of(orders: &[OrderLite], max: usize) -> Value {
    let total = orders.len() as f64;
    let mut in_orders: HashMap<String, f64> = HashMap::new();
    let mut both: Vec<(String, f64)> = vec![];
    let mut both_at: HashMap<String, usize> = HashMap::new();
    let mut title: HashMap<String, String> = HashMap::new();
    let mut price: HashMap<String, (f64, f64)> = HashMap::new();
    for o in orders {
        let mut ids: Vec<String> = vec![];
        for l in &o.lines {
            if !ids.contains(&l.product_id) {
                ids.push(l.product_id.clone());
            }
        }
        ids.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        for l in &o.lines {
            title.insert(l.product_id.clone(), l.title.clone());
            let p = price.entry(l.product_id.clone()).or_insert((0.0, 0.0));
            p.0 += l.unit_price * l.quantity.max(1.0);
            p.1 += l.quantity.max(1.0);
        }
        for id in &ids {
            *in_orders.entry(id.clone()).or_insert(0.0) += 1.0;
        }
        for i in 0..ids.len() {
            for j in i + 1..ids.len() {
                let k = format!("{}\u{0}{}", ids[i], ids[j]);
                match both_at.get(&k) {
                    Some(&at) => both[at].1 += 1.0,
                    None => {
                        both_at.insert(k.clone(), both.len());
                        both.push((k, 1.0));
                    }
                }
            }
        }
    }
    let avg = |id: &str| price.get(id).filter(|p| p.1 != 0.0).map(|p| round2(p.0 / p.1)).unwrap_or(0.0);
    let mut out: Vec<(String, String, f64, f64)> = both
        .iter()
        .map(|(k, n)| {
            let (a, b) = k.split_once('\u{0}').unwrap();
            let lift = round2(n * total / (in_orders.get(a).copied().unwrap_or(1.0) * in_orders.get(b).copied().unwrap_or(1.0)));
            (a.to_string(), b.to_string(), *n, lift)
        })
        .filter(|p| p.2 >= 3.0 && p.3 > 1.0)
        .collect();
    out.sort_by(|x, y| y.2.partial_cmp(&x.2).unwrap().then(y.3.partial_cmp(&x.3).unwrap()));
    out.truncate(max);
    Value::Array(
        out.into_iter()
            .map(|(a, b, n, lift)| {
                json!({ "a": a, "b": b, "titleA": title.get(&a).cloned().unwrap_or_else(|| a.clone()), "titleB": title.get(&b).cloned().unwrap_or_else(|| b.clone()), "orders": num(n), "lift": num(lift), "priceA": num(avg(&a)), "priceB": num(avg(&b)) })
            })
            .collect(),
    )
}

/// niceUp(): 5s below 100, 10s below 500, then 50s.
pub fn nice_up(n: f64) -> f64 {
    if !n.is_finite() || n <= 0.0 {
        return 0.0;
    }
    let step = if n < 100.0 {
        5.0
    } else if n < 500.0 {
        10.0
    } else {
        50.0
    };
    (n / step).ceil() * step
}

/// suggestThreshold(): 20% above the typical basket, rounded up.
pub fn suggest_threshold(typical: Option<f64>) -> f64 {
    match typical {
        Some(t) if t > 0.0 => nice_up(t * 1.2),
        _ => 0.0,
    }
}

/// reaching(): baskets that already reach the threshold.
pub fn reaching(orders: &[OrderLite], threshold: f64, currency: Option<&str>) -> Value {
    let own: Vec<&OrderLite> = orders.iter().filter(|o| Some(o.currency.as_str()) == currency).collect();
    let n = own.iter().filter(|o| basket_of(o) >= threshold).count();
    json!({ "orders": n, "share": num(if own.is_empty() { 0.0 } else { n as f64 / own.len() as f64 }) })
}

/// bundlePrice(): (together, price, saving).
pub fn bundle_price(price_a: f64, price_b: f64, pct: f64) -> (f64, f64, f64) {
    let together = round2(price_a + price_b);
    let price = round2(together * (1.0 - pct.clamp(0.0, 50.0) / 100.0));
    (together, price, round2(together - price))
}

/// beforeAfter().
pub fn before_after(all: &[OrderLite], day: &str) -> Value {
    let currency = main_currency(all);
    let own: Vec<&OrderLite> = all.iter().filter(|o| Some(&o.currency) == currency.as_ref()).collect();
    let side = |xs: Vec<&OrderLite>| {
        let n = xs.len();
        json!({
            "orders": n,
            "aov": opt_num(mean(&xs.iter().map(|o| value_of(o)).collect::<Vec<_>>())),
            "discountShare": num(if n == 0 { 0.0 } else { xs.iter().filter(|o| o.discounts > 0.0).count() as f64 / n as f64 }),
        })
    };
    let before = own.iter().filter(|o| crate::tasks::runs::schemas::slice(&o.created_at, 10).as_str() < day).copied().collect();
    let after = own.iter().filter(|o| crate::tasks::runs::schemas::slice(&o.created_at, 10).as_str() >= day).copied().collect();
    json!({ "currency": currency, "before": side(before), "after": side(after) })
}

/// The shortest decimal of |n| rounded to `digits` places, half away from zero (ICU's halfExpand on the shortest
/// round-trip decimal): (whole part, fraction digits).
fn round_decimal(n: f64, digits: usize) -> (String, String) {
    let s = format!("{}", n.abs());
    let (int, frac) = s.split_once('.').unwrap_or((&s, ""));
    let mut ds: Vec<u8> = int.bytes().chain(frac.bytes().chain(std::iter::repeat(b'0')).take(digits)).map(|b| b - b'0').collect();
    let up = frac.as_bytes().get(digits).is_some_and(|b| *b >= b'5');
    if up {
        let mut i = ds.len();
        loop {
            if i == 0 {
                ds.insert(0, 1);
                break;
            }
            i -= 1;
            if ds[i] == 9 {
                ds[i] = 0;
            } else {
                ds[i] += 1;
                break;
            }
        }
    }
    let split = ds.len() - digits;
    let w: String = ds[..split].iter().map(|d| (d + b'0') as char).collect();
    let f: String = ds[split..].iter().map(|d| (d + b'0') as char).collect();
    (w.trim_start_matches('0').to_string().chars().next().map(|_| w.trim_start_matches('0').to_string()).unwrap_or_else(|| "0".into()), f)
}

fn group(s: &str) -> String {
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// What `Intl.NumberFormat("en-US", { style: "currency" })` writes before the number.
fn currency_symbol(code: &str) -> String {
    match code {
        "USD" => "$",
        "EUR" => "€",
        "GBP" => "£",
        "JPY" => "¥",
        "CAD" => "CA$",
        "AUD" => "A$",
        "NZD" => "NZ$",
        "INR" => "₹",
        "CNY" => "CN¥",
        "MXN" => "MX$",
        "BRL" => "R$",
        "HKD" => "HK$",
        "ILS" => "₪",
        "KRW" => "₩",
        "TWD" => "NT$",
        "VND" => "₫",
        "PHP" => "₱",
        "XCD" => "EC$",
        _ => return format!("{code}\u{a0}"),
    }
    .to_string()
}

/// money(): "$48.20", "£1,250" (whole amounts drop the pence); "unknown" without a number.
pub fn money(n: Option<f64>, currency: Option<&str>) -> String {
    let Some(n) = n.filter(|x| x.is_finite()) else { return "unknown".into() };
    let whole = (n - js_round(n)).abs() < 0.005;
    let code = currency.unwrap_or("USD");
    if !(code.len() == 3 && code.bytes().all(|b| b.is_ascii_alphabetic())) {
        let fixed = crate::tasks::social::text::to_fixed(n, if whole { 0 } else { 2 });
        return format!("{fixed}{}", currency.map(|c| format!(" {c}")).unwrap_or_default());
    }
    let (w, f) = round_decimal(n, 2);
    // Whole amounts drop the pence (minimumFractionDigits 0), but still show up to two places when rounding leaves them.
    let f = if whole { f.trim_end_matches('0').to_string() } else { f };
    let body = if f.is_empty() { group(&w) } else { format!("{}.{f}", group(&w)) };
    let negative = n < 0.0 && (w != "0" || f.bytes().any(|b| b != b'0'));
    format!("{}{}{body}", if negative { "-" } else { "" }, currency_symbol(&code.to_ascii_uppercase()))
}

/// pct(): "38%".
pub fn pct(share: f64) -> String {
    format!("{}%", js_round(share * 100.0))
}

/// `String(n)` for the numbers the actions key by.
pub fn js_string(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e21 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

/// summarizeStore(): the plan's store numbers from a connections row and 90 days of daily facts.
pub fn summarize_store(c: &Value, totals: &Value) -> Value {
    let provider = c.get("provider").and_then(Value::as_str).unwrap_or_default();
    if !["shopify", "woocommerce", "stripe"].contains(&provider) {
        return Value::Null;
    }
    let empty = json!({});
    let s = c.get("settings").filter(|x| x.is_object()).unwrap_or(&empty);
    let r = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|x| x.is_finite()).map(round2).unwrap_or(0.0);
    let first = |vals: &[Option<&Value>]| vals.iter().flatten().find(|v| !v.is_null()).map(|v| (*v).clone()).unwrap_or(Value::Null);
    let label = first(&[c.get("account_label"), s.get("shop"), s.get("siteUrl"), c.get("external_id"), Some(&json!(provider))]);
    let insights = s.get("insights").filter(|x| x.is_object());
    let aov = insights.and_then(|i| i.get("aov")).and_then(Value::as_f64).map(|a| num(round2(a))).unwrap_or(Value::Null);
    let pairs: Vec<Value> = insights
        .and_then(|i| i.get("boughtTogether"))
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .take(5)
                .map(|p| {
                    let mut m = serde_json::Map::new();
                    for k in ["a", "b", "titleA", "titleB", "orders", "lift"] {
                        if let Some(v) = p.get(k) {
                            m.insert(k.into(), v.clone());
                        }
                    }
                    Value::Object(m)
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "provider": provider,
        "label": label,
        "currency": first(&[s.get("currency")]),
        "syncedAt": first(&[s.get("sync").and_then(|x| x.get("at")), c.get("last_synced_at")]),
        "orders90": num(js_round(r(totals.get("orders")))),
        "revenue90": num(r(totals.get("revenue"))),
        "discounts90": num(r(totals.get("discounts"))),
        "shipping90": num(r(totals.get("shipping"))),
        "aov": aov,
        "pairs": pairs,
    })
}

/// `Number(x)` (the thresholds a step is given).
pub fn js_number(v: &Value) -> f64 {
    match v {
        Value::Array(a) if a.is_empty() => 0.0,
        Value::Array(a) if a.len() == 1 => js_number(&a[0]),
        Value::Array(_) | Value::Object(_) => f64::NAN,
        other => number(Some(other)),
    }
}
