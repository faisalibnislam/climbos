//! The pure parts of a store sync: @climbos/commerce's common.ts, facts.ts (orders to daily facts), insights.ts
//! (product insights and trimInsights), customers.ts (fillCustomerTotals), and @climbos/insights' rfm.ts, dates.ts
//! and snapshot.ts (the "Build segments" snapshot). Parity: fixtures/commerce.json.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use serde_json::{json, Map, Value};

use super::super::ads::rules::{jnum, js_round};
use super::super::js;

pub const DAY_MS: f64 = 86_400_000.0;
pub const DEFAULT_COGS_RATE: f64 = 0.4;

// ---------------------------------------------------------------- records (types.ts)

#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub product_id: String,
    pub variant_id: Option<String>,
    pub title: String,
    pub sku: Option<String>,
    pub quantity: f64,
    pub unit_price: f64,
    pub unit_cost: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Order {
    pub id: String,
    pub created_at: String,
    pub customer_id: Option<String>,
    pub email: Option<String>,
    pub currency: String,
    pub subtotal: f64,
    pub discounts: f64,
    pub shipping: f64,
    pub tax: f64,
    pub refunds: f64,
    pub total: f64,
    pub lines: Vec<Line>,
    pub source: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Product {
    pub id: String,
    pub title: String,
    pub kind: Option<String>,
    pub vendor: Option<String>,
    pub price: Option<f64>,
    pub cost: Option<f64>,
    pub inventory: Option<f64>,
    pub url: Option<String>,
    pub status: String,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Customer {
    pub id: String,
    pub email: Option<String>,
    pub created_at: String,
    pub orders_count: f64,
    pub total_spent: f64,
    pub source: String,
}

fn opt_s(v: &Option<String>) -> Value {
    v.clone().map(Value::String).unwrap_or(Value::Null)
}
fn opt_n(v: Option<f64>) -> Value {
    v.map(jnum).unwrap_or(Value::Null)
}

impl Order {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "createdAt": self.created_at, "customerId": opt_s(&self.customer_id), "email": opt_s(&self.email), "currency": self.currency,
            "subtotal": jnum(self.subtotal), "discounts": jnum(self.discounts), "shipping": jnum(self.shipping), "tax": jnum(self.tax),
            "refunds": jnum(self.refunds), "total": jnum(self.total), "source": self.source, "status": self.status,
            "lines": self.lines.iter().map(|l| json!({
                "productId": l.product_id, "variantId": opt_s(&l.variant_id), "title": l.title, "sku": opt_s(&l.sku),
                "quantity": jnum(l.quantity), "unitPrice": jnum(l.unit_price), "unitCost": opt_n(l.unit_cost)
            })).collect::<Vec<_>>()
        })
    }
    pub fn from_json(v: &Value) -> Order {
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let o = |k: &str| v.get(k).and_then(Value::as_str).map(String::from);
        let n = |k: &str| v.get(k).and_then(Value::as_f64).unwrap_or(0.0);
        Order {
            id: s("id"),
            created_at: s("createdAt"),
            customer_id: o("customerId"),
            email: o("email"),
            currency: s("currency"),
            subtotal: n("subtotal"),
            discounts: n("discounts"),
            shipping: n("shipping"),
            tax: n("tax"),
            refunds: n("refunds"),
            total: n("total"),
            source: s("source"),
            status: s("status"),
            lines: v
                .get("lines")
                .and_then(Value::as_array)
                .map(|ls| {
                    ls.iter()
                        .map(|l| Line {
                            product_id: l["productId"].as_str().unwrap_or("").into(),
                            variant_id: l["variantId"].as_str().map(String::from),
                            title: l["title"].as_str().unwrap_or("").into(),
                            sku: l["sku"].as_str().map(String::from),
                            quantity: l["quantity"].as_f64().unwrap_or(0.0),
                            unit_price: l["unitPrice"].as_f64().unwrap_or(0.0),
                            unit_cost: l["unitCost"].as_f64(),
                        })
                        .collect()
                })
                .unwrap_or_default(),
        }
    }
}

impl Product {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "title": self.title, "type": opt_s(&self.kind), "vendor": opt_s(&self.vendor), "price": opt_n(self.price),
            "cost": opt_n(self.cost), "inventory": opt_n(self.inventory), "url": opt_s(&self.url), "status": self.status, "source": self.source
        })
    }
    pub fn from_json(v: &Value) -> Product {
        Product {
            id: v["id"].as_str().unwrap_or("").into(),
            title: v["title"].as_str().unwrap_or("").into(),
            kind: v["type"].as_str().map(String::from),
            vendor: v["vendor"].as_str().map(String::from),
            price: v["price"].as_f64(),
            cost: v["cost"].as_f64(),
            inventory: v["inventory"].as_f64(),
            url: v["url"].as_str().map(String::from),
            status: v["status"].as_str().unwrap_or("").into(),
            source: v["source"].as_str().unwrap_or("").into(),
        }
    }
}

impl Customer {
    pub fn to_json(&self) -> Value {
        json!({ "id": self.id, "email": opt_s(&self.email), "createdAt": self.created_at, "ordersCount": jnum(self.orders_count), "totalSpent": jnum(self.total_spent), "source": self.source })
    }
    pub fn from_json(v: &Value) -> Customer {
        Customer {
            id: v["id"].as_str().unwrap_or("").into(),
            email: v["email"].as_str().map(String::from),
            created_at: v["createdAt"].as_str().unwrap_or("").into(),
            orders_count: v["ordersCount"].as_f64().unwrap_or(0.0),
            total_spent: v["totalSpent"].as_f64().unwrap_or(0.0),
            source: v["source"].as_str().unwrap_or("").into(),
        }
    }
}

// ---------------------------------------------------------------- JavaScript helpers

/// http.ts `round(n, places)`.
pub fn round(n: f64, places: i32) -> f64 {
    let f = 10f64.powi(places);
    js_round(n * f) / f
}

/// `Date.parse` of the ISO times the platforms send (a bare date is UTC midnight; a time without a zone is read as
/// UTC here, where JavaScript would use the Mac's zone: the connectors always add one).
pub fn parse_ms(s: &str) -> Option<f64> {
    if let Ok(d) = chrono::DateTime::parse_from_rfc3339(s) {
        return Some(d.timestamp_millis() as f64);
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return Some(d.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis() as f64);
    }
    for f in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M"] {
        if let Ok(d) = chrono::NaiveDateTime::parse_from_str(s, f) {
            return Some(d.and_utc().timestamp_millis() as f64);
        }
    }
    chrono::DateTime::parse_from_rfc2822(s).ok().map(|d| d.timestamp_millis() as f64)
}

/// `(y - x)` as a sort result, NaN counting as equal (JavaScript's comparator rule).
fn desc(x: f64, y: f64) -> Ordering {
    let d = y - x;
    if d.is_nan() || d == 0.0 {
        Ordering::Equal
    } else if d > 0.0 {
        Ordering::Greater
    } else {
        Ordering::Less
    }
}

fn asc(x: f64, y: f64) -> Ordering {
    desc(y, x)
}

/// A map that keeps insertion order (a JavaScript Map).
#[derive(Debug, Clone)]
pub struct OMap<V> {
    keys: Vec<String>,
    map: HashMap<String, V>,
}

impl<V> Default for OMap<V> {
    fn default() -> Self {
        OMap { keys: Vec::new(), map: HashMap::new() }
    }
}

impl<V> OMap<V> {
    pub fn get(&self, k: &str) -> Option<&V> {
        self.map.get(k)
    }
    pub fn entry(&mut self, k: &str, init: impl FnOnce() -> V) -> &mut V {
        if !self.map.contains_key(k) {
            self.keys.push(k.to_string());
            self.map.insert(k.to_string(), init());
        }
        self.map.get_mut(k).unwrap()
    }
    pub fn set(&mut self, k: &str, v: V) {
        if !self.map.contains_key(k) {
            self.keys.push(k.to_string());
        }
        self.map.insert(k.to_string(), v);
    }
    pub fn iter(&self) -> impl Iterator<Item = (&String, &V)> {
        self.keys.iter().map(|k| (k, &self.map[k]))
    }
    pub fn len(&self) -> usize {
        self.keys.len()
    }
    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }
}

// ---------------------------------------------------------------- common.ts

pub fn is_sale(o: &Order) -> bool {
    matches!(o.status.as_str(), "paid" | "partially_refunded" | "refunded")
}

/// UTC calendar date of an ISO timestamp.
pub fn utc_date(iso: &str) -> String {
    match parse_ms(iso) {
        Some(ms) => js::iso(ms)[..10].to_string(),
        None => iso.chars().take(10).collect(),
    }
}

pub fn order_revenue(o: &Order) -> f64 {
    o.total - o.tax
}

fn line_gross(l: &Line) -> f64 {
    l.quantity * l.unit_price
}

pub fn line_net(o: &Order, l: &Line) -> f64 {
    let gross: f64 = o.lines.iter().fold(0.0, |s, x| s + line_gross(x));
    if gross <= 0.0 {
        return 0.0;
    }
    let share = 1f64.min(0f64.max(o.discounts / gross));
    line_gross(l) * (1.0 - share)
}

pub fn line_cost(l: &Line, product_cost: Option<f64>, cogs_rate: Option<f64>) -> Option<(f64, bool)> {
    if let Some(unit) = l.unit_cost.or(product_cost) {
        return Some((l.quantity * unit, false));
    }
    cogs_rate.map(|r| (line_gross(l) * r, true))
}

/// `customerKey`: the email (lower case), else "<source>:<customerId>".
pub fn customer_key(email: &Option<String>, customer_id: &Option<String>, source: &str) -> Option<String> {
    if let Some(e) = email.as_deref().map(|e| super::super::outreach::js::trim(e).to_lowercase()).filter(|e| !e.is_empty()) {
        return Some(e);
    }
    customer_id.as_ref().filter(|c| !c.is_empty()).map(|c| format!("{source}:{c}"))
}

fn order_key(o: &Order) -> Option<String> {
    customer_key(&o.email, &o.customer_id, &o.source)
}

// ---------------------------------------------------------------- facts.ts

#[derive(Debug, Clone, PartialEq)]
pub struct Fact {
    pub date: String,
    pub metric: String,
    pub dimension: Option<String>,
    pub value: f64,
    pub currency: String,
    pub estimated: bool,
}

impl Fact {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("date".into(), json!(self.date));
        m.insert("metric".into(), json!(self.metric));
        if let Some(d) = &self.dimension {
            m.insert("dimension".into(), json!(d));
        }
        m.insert("value".into(), jnum(self.value));
        m.insert("currency".into(), json!(self.currency));
        if self.estimated {
            m.insert("estimated".into(), json!(true));
        }
        Value::Object(m)
    }
}

const DAILY_METRICS: [&str; 8] = ["revenue", "orders", "refunds", "cogs", "discounts", "shipping", "new_customers", "returning_customers"];

#[derive(Default)]
struct DayTotals {
    revenue: f64,
    orders: f64,
    refunds: f64,
    cogs: f64,
    cogs_estimated: bool,
    discounts: f64,
    shipping: f64,
    customers: Vec<String>,
    products: OMap<f64>,
}

/// `ordersToFacts(orders)` with the default 40% cost estimate.
pub fn orders_to_facts(orders: &[Order]) -> Vec<Fact> {
    let rate = Some(DEFAULT_COGS_RATE);
    let sales: Vec<&Order> = orders.iter().filter(|o| is_sale(o)).collect();
    let mut first_seen: HashMap<String, String> = HashMap::new();
    for o in &sales {
        let Some(k) = order_key(o) else { continue };
        let d = utc_date(&o.created_at);
        match first_seen.get(&k) {
            Some(prev) if d >= *prev => {}
            _ => {
                first_seen.insert(k, d);
            }
        }
    }
    let mut days: OMap<DayTotals> = OMap::default();
    for o in &sales {
        let date = utc_date(&o.created_at);
        let t = days.entry(&format!("{date}|{}", o.currency), DayTotals::default);
        t.revenue += order_revenue(o);
        t.orders += 1.0;
        t.refunds += o.refunds;
        t.discounts += o.discounts;
        t.shipping += o.shipping;
        for l in &o.lines {
            if let Some((c, est)) = line_cost(l, None, rate) {
                t.cogs += c;
                if est {
                    t.cogs_estimated = true;
                }
            }
            let n = line_net(o, l);
            *t.products.entry(&l.product_id, || 0.0) += n;
        }
        if let Some(k) = order_key(o) {
            if !t.customers.contains(&k) {
                t.customers.push(k);
            }
        }
    }
    let mut keys: Vec<&String> = days.keys.iter().collect();
    keys.sort_by(|a, b| js::locale_compare(a, b));
    let mut facts = Vec::new();
    for key in keys {
        let t = &days.map[key];
        let (date, currency) = key.split_once('|').unwrap_or((key, ""));
        let (mut fresh, mut returning) = (0.0, 0.0);
        for k in &t.customers {
            if first_seen.get(k).map(String::as_str) == Some(date) {
                fresh += 1.0;
            } else {
                returning += 1.0;
            }
        }
        let values = [t.revenue, t.orders, t.refunds, t.cogs, t.discounts, t.shipping, fresh, returning];
        for (metric, v) in DAILY_METRICS.iter().zip(values) {
            facts.push(Fact { date: date.into(), metric: (*metric).into(), dimension: None, value: round(v, 4), currency: currency.into(), estimated: *metric == "cogs" && t.cogs_estimated });
        }
        let mut products: Vec<(&String, &f64)> = t.products.iter().collect();
        products.sort_by(|a, b| js::locale_compare(a.0, b.0));
        for (pid, v) in products {
            facts.push(Fact { date: date.into(), metric: "revenue".into(), dimension: Some(pid.clone()), value: round(*v, 4), currency: currency.into(), estimated: false });
        }
    }
    facts
}

// ---------------------------------------------------------------- insights.ts

#[derive(Default, Clone)]
struct Agg {
    units: f64,
    revenue: f64,
    cost: f64,
    cost_missing: bool,
    estimated: bool,
    orders: f64,
    refunded_orders: f64,
}

/// `mainCurrency(orders)` (common.ts): most orders, then higher revenue, then alphabetical.
fn main_currency(orders: &[&Order]) -> Option<String> {
    let mut counts: OMap<(f64, f64)> = OMap::default();
    for o in orders {
        let c = counts.entry(&o.currency, || (0.0, 0.0));
        c.0 += 1.0;
        c.1 += order_revenue(o);
    }
    let mut ranked: Vec<(&String, &(f64, f64))> = counts.iter().collect();
    ranked.sort_by(|a, b| desc(a.1 .0, b.1 .0).then(desc(a.1 .1, b.1 .1)).then_with(|| js::locale_compare(a.0, b.0)));
    ranked.first().map(|(c, _)| (*c).clone())
}

fn pct(r: f64) -> String {
    format!("{}%", js_num(js_round(r * 100.0)))
}

/// A number as JavaScript prints it in a template string.
fn js_num(n: f64) -> String {
    super::super::ads::rules::js_string(Some(&jnum(n)))
}

/// `productInsights(orders, products, {from, to, currency})` with the defaults (40% estimate, 30 slow days).
pub fn product_insights(orders: &[Order], products: &[Product], from: Option<&str>, to: Option<&str>, currency_opt: Option<&str>) -> Value {
    let cogs_rate = Some(DEFAULT_COGS_RATE);
    let slow_days = 30.0;
    let mut notes: Vec<String> = Vec::new();
    let mut by_id: HashMap<&str, &Product> = HashMap::new();
    for p in products {
        by_id.insert(&p.id, p);
    }
    let mut line_titles: HashMap<&str, &str> = HashMap::new();
    for o in orders {
        for l in &o.lines {
            line_titles.insert(&l.product_id, &l.title);
        }
    }
    let title = |id: &str| -> String { by_id.get(id).map(|p| p.title.clone()).or_else(|| line_titles.get(id).map(|t| t.to_string())).unwrap_or_else(|| id.to_string()) };

    let sales: Vec<&Order> = orders.iter().filter(|o| is_sale(o)).collect();
    let up_to: Vec<&Order> = sales.iter().copied().filter(|o| to.is_none_or(|t| utc_date(&o.created_at).as_str() <= t)).collect();
    let in_window: Vec<&Order> = up_to.iter().copied().filter(|o| from.is_none_or(|f| utc_date(&o.created_at).as_str() >= f)).collect();
    let left = orders.len() - sales.len();
    if left > 0 {
        notes.push(format!("{left} pending or cancelled order{} left out.", if left == 1 { "" } else { "s" }));
    }
    let currency = currency_opt.map(String::from).or_else(|| main_currency(&in_window));
    let scoped: Vec<&Order> = in_window.iter().copied().filter(|o| Some(&o.currency) == currency.as_ref()).collect();
    let other = in_window.len() - scoped.len();
    if other > 0 {
        let mut codes: Vec<String> = Vec::new();
        for o in &in_window {
            if Some(&o.currency) != currency.as_ref() && !codes.contains(&o.currency) {
                codes.push(o.currency.clone());
            }
        }
        codes.sort();
        notes.push(format!(
            "Orders use more than one currency. Figures use {} only; {other} order{} in {} left out.",
            currency.clone().unwrap_or_else(|| "null".into()),
            if other == 1 { "" } else { "s" },
            codes.join(", ")
        ));
    }
    if scoped.is_empty() {
        notes.push("No paid orders in this period.".into());
    }

    let mut agg: OMap<Agg> = OMap::default();
    let mut orders_with: HashMap<String, f64> = HashMap::new();
    let mut pair_counts: OMap<f64> = OMap::default();
    for o in &scoped {
        let refunded = o.refunds > 0.0 || o.status == "refunded" || o.status == "partially_refunded";
        let mut ids: Vec<String> = Vec::new();
        for l in &o.lines {
            let net = line_net(o, l);
            let c = line_cost(l, by_id.get(l.product_id.as_str()).and_then(|p| p.cost), cogs_rate);
            let a = agg.entry(&l.product_id, Agg::default);
            a.units += l.quantity;
            a.revenue += net;
            match c {
                Some((cost, est)) => {
                    a.cost += cost;
                    if est {
                        a.estimated = true;
                    }
                }
                None => a.cost_missing = true,
            }
            if !ids.contains(&l.product_id) {
                ids.push(l.product_id.clone());
            }
        }
        for id in &ids {
            let a = agg.entry(id, Agg::default);
            a.orders += 1.0;
            if refunded {
                a.refunded_orders += 1.0;
            }
            *orders_with.entry(id.clone()).or_insert(0.0) += 1.0;
        }
        let mut sorted = ids.clone();
        // [...ids].sort(): UTF-16 code unit order.
        sorted.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        for i in 0..sorted.len() {
            for j in i + 1..sorted.len() {
                *pair_counts.entry(&format!("{}\u{0}{}", sorted[i], sorted[j]), || 0.0) += 1.0;
            }
        }
    }

    struct Row {
        id: String,
        a: Agg,
        gross: Option<f64>,
        margin: Option<f64>,
    }
    let rows: Vec<Row> = agg
        .iter()
        .map(|(id, a)| {
            let gross = if a.cost_missing { None } else { Some(a.revenue - a.cost) };
            let margin = match gross {
                Some(g) if a.revenue != 0.0 => Some(g / a.revenue),
                _ => None,
            };
            Row { id: id.clone(), a: a.clone(), gross, margin }
        })
        .collect();

    let mut best: Vec<&Row> = rows.iter().collect();
    best.sort_by(|x, y| desc(x.a.revenue, y.a.revenue).then(desc(x.a.units, y.a.units)).then_with(|| js::locale_compare(&x.id, &y.id)));
    let best_sellers: Vec<Value> = best
        .iter()
        .map(|r| json!({ "productId": r.id, "title": title(&r.id), "units": jnum(round(r.a.units, 4)), "revenue": jnum(round(r.a.revenue, 4)), "margin": r.margin.map(|m| jnum(round(m, 4))).unwrap_or(Value::Null) }))
        .collect();

    let mut by_margin: Vec<&Row> = rows.iter().collect();
    by_margin.sort_by(|x, y| desc(x.gross.unwrap_or(f64::NEG_INFINITY), y.gross.unwrap_or(f64::NEG_INFINITY)).then_with(|| js::locale_compare(&x.id, &y.id)));
    let margin_by_product: Vec<Value> = by_margin
        .iter()
        .map(|r| {
            json!({ "productId": r.id, "title": title(&r.id), "revenue": jnum(round(r.a.revenue, 4)),
                "grossProfit": r.gross.map(|g| jnum(round(g, 4))).unwrap_or(Value::Null), "marginPct": r.margin.map(|m| jnum(round(m, 4))).unwrap_or(Value::Null) })
        })
        .collect();

    let estimated = rows.iter().filter(|r| r.a.estimated).count();
    if !rows.is_empty() && estimated > 0 {
        let rate = pct(DEFAULT_COGS_RATE);
        notes.push(if estimated == rows.len() {
            format!("No product costs found; margins use a {rate} cost estimate you can change.")
        } else {
            format!("{estimated} of {} products have no cost; their margins use a {rate} cost estimate you can change.", rows.len())
        });
    }
    if rows.iter().any(|r| r.a.cost_missing) {
        notes.push("Some products have no cost, so their margins are blank. Add costs or set a cost estimate.".into());
    }

    let n_orders = scoped.len() as f64;
    let mut pairs: Vec<(String, String, f64, f64)> = pair_counts
        .iter()
        .map(|(k, n)| {
            let (a, b) = k.split_once('\u{0}').unwrap_or((k, ""));
            let lift = (n * n_orders) / (orders_with.get(a).copied().unwrap_or(1.0) * orders_with.get(b).copied().unwrap_or(1.0));
            (a.to_string(), b.to_string(), *n, round(lift, 4))
        })
        .filter(|p| p.2 >= 3.0 && p.3 > 1.0)
        .collect();
    pairs.sort_by(|x, y| desc(x.3, y.3).then(desc(x.2, y.2)).then_with(|| js::locale_compare(&x.0, &y.0)).then_with(|| js::locale_compare(&x.1, &y.1)));
    let bought_together: Vec<Value> = pairs.iter().map(|(a, b, n, lift)| json!({ "a": a, "b": b, "titleA": title(a), "titleB": title(b), "orders": jnum(*n), "lift": jnum(*lift) })).collect();

    let mut refunds: Vec<(String, f64)> = rows.iter().map(|r| (r.id.clone(), round(r.a.refunded_orders / r.a.orders, 4))).collect();
    refunds.sort_by(|x, y| desc(x.1, y.1).then_with(|| js::locale_compare(&x.0, &y.0)));
    if refunds.iter().any(|r| r.1 > 0.0) {
        notes.push("Refunds are recorded per order, so a refund counts against every product in that order.".into());
    }
    let refunds_by_product: Vec<Value> = refunds.iter().map(|(id, rate)| json!({ "productId": id, "title": title(id), "refundRate": jnum(*rate) })).collect();

    let mut last_sale: HashMap<&str, String> = HashMap::new();
    let mut latest: Option<String> = None;
    for o in &up_to {
        let d = utc_date(&o.created_at);
        if latest.as_ref().is_none_or(|l| d > *l) {
            latest = Some(d.clone());
        }
        for l in &o.lines {
            match last_sale.get(l.product_id.as_str()) {
                Some(prev) if d <= *prev => {}
                _ => {
                    last_sale.insert(&l.product_id, d.clone());
                }
            }
        }
    }
    let as_of = to.map(String::from).or(latest);
    let mut slow: Vec<(String, String, Option<f64>, Option<f64>)> = products
        .iter()
        .filter(|p| p.status == "active")
        .map(|p| {
            let days = match (last_sale.get(p.id.as_str()), &as_of) {
                (Some(last), Some(at)) => match (parse_ms(at), parse_ms(last)) {
                    (Some(a), Some(b)) => Some(js_round((a - b) / DAY_MS)),
                    _ => Some(f64::NAN),
                },
                _ => None,
            };
            (p.id.clone(), p.title.clone(), days, p.inventory)
        })
        .filter(|p| p.2.is_none_or(|d| d >= slow_days))
        .collect();
    slow.sort_by(|x, y| desc(x.2.unwrap_or(f64::INFINITY), y.2.unwrap_or(f64::INFINITY)).then(desc(x.3.unwrap_or(0.0), y.3.unwrap_or(0.0))).then_with(|| js::locale_compare(&x.0, &y.0)));
    let slow_movers: Vec<Value> = slow.iter().map(|(id, t, d, inv)| json!({ "productId": id, "title": t, "daysSinceLastSale": opt_n(*d), "inventory": opt_n(*inv) })).collect();

    let mut per_customer: HashMap<String, f64> = HashMap::new();
    for o in &up_to {
        if let Some(k) = order_key(o) {
            *per_customer.entry(k).or_insert(0.0) += 1.0;
        }
    }
    let buyers: HashSet<String> = scoped.iter().filter_map(|o| order_key(o)).collect();
    let repeat_rate = if buyers.is_empty() { Value::Null } else { jnum(round(buyers.iter().filter(|k| per_customer.get(*k).copied().unwrap_or(0.0) >= 2.0).count() as f64 / buyers.len() as f64, 4)) };
    if !scoped.is_empty() && buyers.is_empty() {
        notes.push("No customer emails or IDs on these orders, so repeat rate is blank.".into());
    }
    let aov = if scoped.is_empty() { Value::Null } else { jnum(round(scoped.iter().fold(0.0, |s, o| s + order_revenue(o)) / n_orders, 4)) };

    json!({
        "currency": currency, "bestSellers": best_sellers, "marginByProduct": margin_by_product, "boughtTogether": bought_together,
        "refundsByProduct": refunds_by_product, "slowMovers": slow_movers, "repeatRate": repeat_rate, "aov": aov, "notes": notes
    })
}

/// `trimInsights(i)`: the top 10 of each list.
pub fn trim_insights(i: &Value) -> Value {
    let list = |k: &str| i.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
    let mut out = i.clone();
    out["bestSellers"] = Value::Array(list("bestSellers").into_iter().take(10).collect());
    let mut m = list("marginByProduct");
    m.sort_by(|a, b| asc(a["marginPct"].as_f64().unwrap_or(2.0), b["marginPct"].as_f64().unwrap_or(2.0)));
    out["marginByProduct"] = Value::Array(m.into_iter().take(10).collect());
    out["boughtTogether"] = Value::Array(list("boughtTogether").into_iter().take(10).collect());
    let mut r: Vec<Value> = list("refundsByProduct").into_iter().filter(|x| x["refundRate"].as_f64().unwrap_or(0.0) > 0.0).collect();
    r.sort_by(|a, b| desc(a["refundRate"].as_f64().unwrap_or(0.0), b["refundRate"].as_f64().unwrap_or(0.0)));
    out["refundsByProduct"] = Value::Array(r.into_iter().take(10).collect());
    out["slowMovers"] = Value::Array(list("slowMovers").into_iter().take(10).collect());
    out["notes"] = Value::Array(list("notes").into_iter().take(10).collect());
    out
}

// ---------------------------------------------------------------- customers.ts

/// `fillCustomerTotals`: order counts and spend for customers the platform reports without them.
pub fn fill_customer_totals(customers: &[Customer], orders: &[Order]) -> Vec<Customer> {
    let mut by_id: HashMap<String, Vec<&Order>> = HashMap::new();
    let mut by_email: HashMap<String, Vec<&Order>> = HashMap::new();
    for o in orders.iter().filter(|o| is_sale(o)) {
        if let Some(c) = o.customer_id.as_ref().filter(|c| !c.is_empty()) {
            by_id.entry(format!("{}:{c}", o.source)).or_default().push(o);
        }
        if let Some(e) = o.email.as_deref().map(|e| super::super::outreach::js::trim(e).to_lowercase()).filter(|e| !e.is_empty()) {
            by_email.entry(e).or_default().push(o);
        }
    }
    customers
        .iter()
        .map(|c| {
            if c.orders_count > 0.0 || c.total_spent > 0.0 {
                return c.clone();
            }
            let email = c.email.as_deref().filter(|e| !e.is_empty()).map(|e| super::super::outreach::js::trim(e).to_lowercase());
            let mine = by_id.get(&format!("{}:{}", c.source, c.id)).or_else(|| email.as_ref().and_then(|e| by_email.get(e))).cloned().unwrap_or_default();
            if mine.is_empty() {
                return c.clone();
            }
            let mut per: OMap<Vec<&Order>> = OMap::default();
            for o in &mine {
                per.entry(&o.currency, Vec::new).push(o);
            }
            let mut groups: Vec<&Vec<&Order>> = per.iter().map(|(_, v)| v).collect();
            groups.sort_by_key(|g| std::cmp::Reverse(g.len()));
            let main = groups.first().map(|g| g.as_slice()).unwrap_or(&[]);
            Customer { orders_count: mine.len() as f64, total_spent: round(main.iter().fold(0.0, |s, o| s + o.total - o.refunds), 4), ..c.clone() }
        })
        .collect()
}

// ---------------------------------------------------------------- @climbos/insights: rfm.ts, snapshot.ts

pub const SEGMENT_ORDER: [&str; 10] = ["champions", "loyal", "potential_loyalist", "new", "promising", "needs_attention", "about_to_sleep", "at_risk", "cant_lose", "hibernating"];

fn segment_of(r: f64, fm: f64) -> &'static str {
    if r >= 5.0 {
        return if fm >= 4.0 {
            "champions"
        } else if fm >= 2.0 {
            "potential_loyalist"
        } else {
            "new"
        };
    }
    if r == 4.0 {
        return if fm >= 4.0 {
            "loyal"
        } else if fm >= 2.0 {
            "potential_loyalist"
        } else {
            "promising"
        };
    }
    if r == 3.0 {
        return if fm >= 4.0 {
            "loyal"
        } else if fm == 3.0 {
            "needs_attention"
        } else {
            "about_to_sleep"
        };
    }
    if fm >= 5.0 {
        "cant_lose"
    } else if fm >= 3.0 {
        "at_risk"
    } else {
        "hibernating"
    }
}

/// dates.ts `ms`: a bare date is UTC midnight; NaN when it can't be read.
fn ms(iso: &str) -> f64 {
    parse_ms(iso).unwrap_or(f64::NAN)
}

fn month_of(iso: &str) -> String {
    js::iso(ms(iso))[..7].to_string()
}

fn ym(s: &str) -> (i64, i64) {
    let mut p = s.split('-').map(|x| x.parse::<i64>().unwrap_or(0));
    (p.next().unwrap_or(0), p.next().unwrap_or(0))
}

fn month_range(from: &str, to: &str) -> Vec<String> {
    let (mut y, mut m) = ym(from);
    let (ty, tm) = ym(to);
    let mut out = Vec::new();
    while y < ty || (y == ty && m <= tm) {
        out.push(format!("{y}-{m:02}"));
        m += 1;
        if m > 12 {
            m = 1;
            y += 1;
        }
    }
    out
}

fn months_between(from: &str, to: &str) -> i64 {
    let (fy, fm) = ym(from);
    let (ty, tm) = ym(to);
    (ty - fy) * 12 + (tm - fm)
}

fn r2(v: f64, dp: i32) -> f64 {
    js_round(v * 10f64.powi(dp)) / 10f64.powi(dp)
}

struct Acc {
    key: String,
    first: f64,
    last: f64,
    orders: f64,
    revenue: f64,
    months: HashSet<String>,
}

/// `customersFrom(orders, currency)`: (currency, customers, counted, skipped status/currency/anonymous).
fn customers_from(orders: &[Order], currency: Option<&str>) -> (Option<String>, Vec<Acc>, f64, [f64; 3]) {
    let mut skipped = [0.0; 3];
    let sales: Vec<&Order> = orders
        .iter()
        .filter(|o| {
            if !matches!(o.status.as_str(), "paid" | "partially_refunded") {
                skipped[0] += 1.0;
                return false;
            }
            !ms(&o.created_at).is_nan()
        })
        .collect();
    let cur = currency.map(String::from).or_else(|| {
        let mut counts: OMap<f64> = OMap::default();
        for o in &sales {
            if !o.currency.is_empty() {
                *counts.entry(&o.currency, || 0.0) += 1.0;
            }
        }
        let mut ranked: Vec<(&String, &f64)> = counts.iter().collect();
        ranked.sort_by(|a, b| desc(*a.1, *b.1).then_with(|| js::locale_compare(a.0, b.0)));
        ranked.first().map(|(c, _)| (*c).clone())
    });
    let mut by_key: OMap<Acc> = OMap::default();
    let mut counted = 0.0;
    for o in sales {
        if let Some(c) = &cur {
            if !o.currency.is_empty() && o.currency != *c {
                skipped[1] += 1.0;
                continue;
            }
        }
        let Some(key) = order_key(o) else {
            skipped[2] += 1.0;
            continue;
        };
        let t = ms(&o.created_at);
        let a = by_key.entry(&key, || Acc { key: key.clone(), first: t, last: t, orders: 0.0, revenue: 0.0, months: HashSet::new() });
        a.first = a.first.min(t);
        a.last = a.last.max(t);
        a.orders += 1.0;
        a.revenue += 0f64.max(o.total - o.tax - o.refunds);
        a.months.insert(month_of(&o.created_at));
        counted += 1.0;
    }
    let keys = by_key.keys.clone();
    let mut map = by_key.map;
    let accs = keys.iter().filter_map(|k| map.remove(k)).collect();
    (cur, accs, counted, skipped)
}

fn rank_scores(values: &[f64]) -> Vec<f64> {
    let n = values.len() as f64;
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| asc(*a, *b));
    values
        .iter()
        .map(|v| {
            let below = sorted.partition_point(|x| x < v) as f64;
            5f64.min(1.0 + (5.0 * below / n).floor())
        })
        .collect()
}

fn frequency_score(orders: f64) -> f64 {
    let mut s = 1.0;
    for min in [2.0, 3.0, 4.0, 6.0] {
        if orders >= min {
            s += 1.0;
        }
    }
    s
}

/// `buildSnapshot(orders, {asOf, since, currency, partial})`: the customer_snapshots.data JSON.
pub fn build_snapshot(orders: &[Order], as_of: &str, since: &str, currency: Option<&str>, partial: bool) -> Value {
    let at = ms(as_of);
    let (cur, accs, counted, skipped) = customers_from(orders, currency);
    let recency: Vec<f64> = accs.iter().map(|a| 0f64.max(((at - a.last) / DAY_MS).floor())).collect();
    let r = rank_scores(&recency.iter().map(|d| -d).collect::<Vec<_>>());
    let m = rank_scores(&accs.iter().map(|a| r2(a.revenue, 2)).collect::<Vec<_>>());
    struct C {
        key: String,
        first: f64,
        last: f64,
        orders: f64,
        revenue: f64,
        recency: f64,
        segment: &'static str,
    }
    let mut customers: Vec<C> = accs
        .iter()
        .enumerate()
        .map(|(i, a)| {
            let f = frequency_score(a.orders);
            let fm = js_round((f + m[i]) / 2.0);
            C { key: a.key.clone(), first: a.first, last: a.last, orders: a.orders, revenue: r2(a.revenue, 2), recency: recency[i], segment: segment_of(r[i], fm) }
        })
        .collect();
    customers.sort_by(|a, b| desc(a.revenue, b.revenue).then_with(|| js::locale_compare(&a.key, &b.key)));
    let total_revenue = customers.iter().fold(0.0, |t, c| t + c.revenue);
    let total = customers.len() as f64;
    let segments: Vec<Value> = SEGMENT_ORDER
        .iter()
        .map(|seg| {
            let cs: Vec<&C> = customers.iter().filter(|c| c.segment == *seg).collect();
            let n = cs.len() as f64;
            let revenue = r2(cs.iter().fold(0.0, |t, c| t + c.revenue), 2);
            json!({
                "segment": seg, "customers": cs.len(),
                "share": jnum(if total > 0.0 { r2(n / total, 4) } else { 0.0 }),
                "revenue": jnum(revenue),
                "revenueShare": jnum(if total_revenue != 0.0 { r2(revenue / total_revenue, 4) } else { 0.0 }),
                "averageOrders": jnum(if n > 0.0 { r2(cs.iter().fold(0.0, |t, c| t + c.orders) / n, 2) } else { 0.0 }),
                "averageRecencyDays": jnum(if n > 0.0 { r2(cs.iter().fold(0.0, |t, c| t + c.recency) / n, 1) } else { 0.0 }),
            })
        })
        .collect();
    let mut top = Map::new();
    for seg in SEGMENT_ORDER {
        let list: Vec<Value> = customers
            .iter()
            .filter(|c| c.segment == seg)
            .take(10)
            .map(|c| json!({ "key": c.key, "orders": jnum(c.orders), "revenue": jnum(c.revenue), "lastOrderAt": js::iso(c.last), "firstOrderAt": js::iso(c.first) }))
            .collect();
        if !list.is_empty() {
            top.insert(seg.to_string(), Value::Array(list));
        }
    }
    let repeat = if customers.is_empty() { Value::Null } else { jnum(js_round(customers.iter().filter(|c| c.orders >= 2.0).count() as f64 / total * 10_000.0) / 10_000.0) };
    json!({
        "asOf": as_of, "since": since, "currency": cur, "partial": partial, "orders": jnum(counted), "customers": customers.len(),
        "repeatRate": repeat, "skipped": { "status": jnum(skipped[0]), "currency": jnum(skipped[1]), "anonymous": jnum(skipped[2]) },
        "segments": segments, "top": top, "cohorts": cohorts(orders, as_of, cur.as_deref(), 12)
    })
}

/// rfm.ts `cohorts`: monthly retention by the month of each customer's first counted order.
fn cohorts(orders: &[Order], as_of: &str, currency: Option<&str>, max_months: usize) -> Value {
    let as_of_month = month_of(as_of);
    let (_, customers, _, _) = customers_from(orders, currency);
    let mut groups: OMap<Vec<&Acc>> = OMap::default();
    for c in &customers {
        let k = js::iso(c.first)[..7].to_string();
        if k > as_of_month {
            continue;
        }
        groups.entry(&k, Vec::new).push(c);
    }
    let mut keys: Vec<&String> = groups.keys.iter().collect();
    keys.sort();
    let Some(first) = keys.first() else {
        return json!({ "months": 0, "rows": [], "average": [], "partialMonth": as_of_month });
    };
    let all = month_range(first, &as_of_month);
    let all: Vec<String> = all[all.len().saturating_sub(max_months)..].to_vec();
    let mut rows: Vec<(String, usize, Vec<usize>)> = Vec::new();
    for cohort in &all {
        let cs: Vec<&Acc> = groups.get(cohort).cloned().unwrap_or_default();
        let span = months_between(cohort, &as_of_month).max(0) as usize;
        let months = month_range(cohort, &as_of_month);
        let retained: Vec<usize> = (0..=span).map(|k| cs.iter().filter(|c| months.get(k).is_some_and(|m| c.months.contains(m))).count()).collect();
        rows.push((cohort.clone(), cs.len(), retained));
    }
    let width = rows.iter().map(|r| r.2.len()).max().unwrap_or(0);
    let average: Vec<Value> = (0..width)
        .map(|k| {
            let reached: Vec<&(String, usize, Vec<usize>)> = rows.iter().filter(|r| r.2.len() > k && r.1 > 0).collect();
            let size: usize = reached.iter().map(|r| r.1).sum();
            if size > 0 {
                jnum(r2(reached.iter().map(|r| r.2[k]).sum::<usize>() as f64 / size as f64, 4))
            } else {
                Value::Null
            }
        })
        .collect();
    let rows: Vec<Value> = rows
        .iter()
        .map(|(cohort, size, retained)| {
            let rates: Vec<Value> = retained.iter().map(|n| jnum(if *size > 0 { r2(*n as f64 / *size as f64, 4) } else { 0.0 })).collect();
            json!({ "cohort": cohort, "size": size, "retained": retained, "rates": rates })
        })
        .collect();
    json!({ "months": width, "rows": rows, "average": average, "partialMonth": as_of_month })
}

// ---------------------------------------------------------------- messages

/// `n.toLocaleString("en-GB")` for a whole number.
pub fn en_gb(n: f64) -> String {
    let neg = n < 0.0;
    let digits = format!("{}", n.abs().round() as u64);
    let mut out = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    if neg {
        format!("-{out}")
    } else {
        out
    }
}

pub fn sync_done_message(orders: f64, written: f64, partial: bool) -> String {
    let p = if partial { " The store is large, so this sync stopped early; sync again to continue." } else { "" };
    format!("Synced {} orders into {} daily numbers.{p}", en_gb(orders), en_gb(written))
}

pub fn segments_done_message(customers: f64, orders: f64, partial: bool) -> String {
    let cut = if partial { " The store is large, so only part of the year's orders were read." } else { "" };
    format!("Built segments for {} customers from {} orders.{cut}", en_gb(customers), en_gb(orders))
}
