//! Sending-domain and pool-mailbox checks: outreach_domains_daily (cron) and outreach_managed_check (Admin › Managed
//! sending's "Check now"). Ports of packages/outreach/src/{dns.ts `checkDomain`, dnsbl.ts `blocklistQuery`/
//! `readBlocklistAnswer`}, apps/worker/src/outreach/deliverability.ts `checkWorkspaceDomains` and managed.ts
//! `runManagedCheck` (SMTP and IMAP sign-ins through the shell's mail.rs, nothing sent).

use std::future::Future;
use std::pin::Pin;

use serde_json::{json, Map, Value};

use super::mail::{smtp_options, MailError};
use crate::db::values::iso_from_unix_ms;
use crate::tasks::db::text;
use crate::tasks::{TaskCtx, TaskError, TaskFuture};

// ---------------------------------------------------------------- DNS

pub type DnsFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, String>> + Send + 'a>>;

/// dns.ts `Resolver`. Errors are Node's codes (ENODATA, ENOTFOUND, ETIMEOUT, ESERVFAIL…).
pub trait Resolver: Send + Sync {
    /// Each TXT record's chunks, joined.
    fn txt(&self, name: &str) -> DnsFuture<'_, Vec<String>>;
    fn mx(&self, name: &str) -> DnsFuture<'_, Vec<String>>;
    fn cname(&self, name: &str) -> DnsFuture<'_, Vec<String>>;
    /// A records (deliverability.ts `lookupA`): None for no answer.
    fn a(&self, name: &str) -> DnsFuture<'_, Option<Vec<String>>>;
}

/// The shell's resolver (net.rs, hickory with the system's servers).
pub struct SystemResolver;

fn code_of(e: &str) -> String {
    serde_json::from_str::<Value>(e).ok().and_then(|v| v["code"].as_str().map(String::from)).unwrap_or_else(|| "ESERVFAIL".into())
}

async fn records(kind: &str, name: &str) -> Result<Vec<Value>, String> {
    match crate::net::resolve(kind, name, 5_000, 4).await {
        Ok(Value::Array(a)) => Ok(a),
        Ok(_) => Ok(Vec::new()),
        Err(e) => Err(code_of(&e)),
    }
}

impl Resolver for SystemResolver {
    fn txt(&self, name: &str) -> DnsFuture<'_, Vec<String>> {
        let name = name.to_string();
        Box::pin(async move { Ok(records("TXT", &name).await?.iter().map(|r| r.as_array().map(|c| c.iter().filter_map(Value::as_str).collect::<String>()).unwrap_or_default()).collect()) })
    }
    fn mx(&self, name: &str) -> DnsFuture<'_, Vec<String>> {
        let name = name.to_string();
        Box::pin(async move { Ok(records("MX", &name).await?.iter().filter_map(|r| r["exchange"].as_str().map(String::from)).collect()) })
    }
    fn cname(&self, name: &str) -> DnsFuture<'_, Vec<String>> {
        let name = name.to_string();
        Box::pin(async move { Ok(records("CNAME", &name).await?.iter().filter_map(|r| r.as_str().map(String::from)).collect()) })
    }
    fn a(&self, name: &str) -> DnsFuture<'_, Option<Vec<String>>> {
        let name = name.to_string();
        Box::pin(async move {
            match records("A", &name).await {
                Ok(a) => Ok(Some(a.iter().filter_map(|r| r.as_str().map(String::from)).collect())),
                Err(c) if c == "ENOTFOUND" || c == "ENODATA" => Ok(None),
                // Anything else reads as the operator refusing, never as "listed".
                Err(_) => Ok(Some(vec!["127.255.255.255".into()])),
            }
        })
    }
}

/// dns.ts `safe`: not-found answers are no records; other failures are "error" (None).
fn safe<T>(r: Result<Vec<T>, String>) -> Option<Vec<T>> {
    match r {
        Ok(v) => Some(v),
        Err(c) if ["ENODATA", "ENOTFOUND", "ENONAME", "NXDOMAIN", "ESERVFAIL_NODATA"].contains(&c.as_str()) => Some(Vec::new()),
        Err(_) => None,
    }
}

fn check(key: &str, name: &str, status: &str, detail: &str, fix: Option<&str>, record: Option<Option<String>>) -> Value {
    let mut o = Map::new();
    o.insert("key".into(), json!(key));
    o.insert("name".into(), json!(name));
    o.insert("status".into(), json!(status));
    o.insert("detail".into(), json!(detail));
    o.insert("fix".into(), json!(fix));
    if let Some(r) = record {
        o.insert("record".into(), json!(r));
    }
    Value::Object(o)
}

fn spf_include(p: &str) -> &'static str {
    if p == "outlook" {
        "spf.protection.outlook.com"
    } else {
        "_spf.google.com"
    }
}

fn host_name(p: &str) -> &'static str {
    if p == "outlook" {
        "Microsoft 365"
    } else {
        "Google Workspace"
    }
}

fn starts_word(s: &str, prefix: &str) -> bool {
    // /^prefix\b/i
    s.get(..prefix.len()).is_some_and(|p| p.eq_ignore_ascii_case(prefix)) && !s[prefix.len()..].chars().next().is_some_and(super::js::is_word)
}

const RETRY: &str = "We couldn't look this up just now.";
const LATER: &str = "We'll try again later.";

/// dns.ts `checkDomain`: every check for one sending domain, as JSON (DomainCheck). Never fails.
pub async fn check_domain(r: &dyn Resolver, domain: &str, providers: &[String], tracking: Option<(&str, &str)>) -> Vec<Value> {
    let d = domain.to_lowercase();
    let providers: Vec<String> = if providers.is_empty() { vec!["gmail".into()] } else { providers.to_vec() };
    let mut out = Vec::new();

    match safe(r.mx(&d).await) {
        None => out.push(check("mx", "Mail server (MX)", "warn", RETRY, Some(LATER), None)),
        Some(mx) if mx.is_empty() => out.push(check("mx", "Mail server (MX)", "fail", "Missing. Replies to this domain have nowhere to go.", Some("Ask whoever manages your domain to add the mail server records your email provider gives you."), None)),
        Some(mx) => out.push(check("mx", "Mail server (MX)", "pass", "Passing. Replies can reach you.", None, Some(Some(mx.join(", "))))),
    }

    match safe(r.txt(&d).await) {
        None => out.push(check("spf", "Sender check (SPF)", "warn", RETRY, Some(LATER), None)),
        Some(txt) => {
            let spf: Vec<&String> = txt.iter().filter(|t| starts_word(super::js::trim(t), "v=spf1")).collect();
            let missing: Vec<&String> = providers.iter().filter(|p| !spf.iter().any(|s| s.to_lowercase().contains(&format!("include:{}", spf_include(p))))).collect();
            let name = "Sender check (SPF)";
            if spf.is_empty() {
                let fix = format!("Ask whoever manages your domain to add one SPF record that includes {}. We'll show you the exact line to send them.", providers.iter().map(|p| spf_include(p)).collect::<Vec<_>>().join(" and "));
                out.push(check("spf", name, "fail", "Missing. Mail servers can't tell your emails are really from you.", Some(&fix), Some(None)));
            } else if spf.len() > 1 {
                out.push(check("spf", name, "fail", "There are two SPF records, so both are ignored.", Some("Ask whoever manages your domain to merge them into one."), Some(Some(spf.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(" | ")))));
            } else if !missing.is_empty() {
                let detail = format!("Doesn't list {}, which sends your email.", missing.iter().map(|p| host_name(p)).collect::<Vec<_>>().join(" or "));
                let fix = format!("Ask whoever manages your domain to add include:{} to the SPF record.", missing.iter().map(|p| spf_include(p)).collect::<Vec<_>>().join(" include:"));
                out.push(check("spf", name, "fail", &detail, Some(&fix), Some(Some(spf[0].clone()))));
            } else if plus_all(spf[0]) {
                out.push(check("spf", name, "warn", "Lets anyone send as you (+all).", Some("Ask whoever manages your domain to end the record with ~all instead."), Some(Some(spf[0].clone()))));
            } else {
                out.push(check("spf", name, "pass", "Passing.", None, Some(Some(spf[0].clone()))));
            }
        }
    }

    let mut found: Vec<String> = Vec::new();
    let mut dkim_error = false;
    for p in &providers {
        let selectors: &[&str] = if p == "outlook" { &["selector1", "selector2"] } else { &["google"] };
        for sel in selectors {
            let name = format!("{sel}._domainkey.{d}");
            let t = safe(r.txt(&name).await);
            let c = if p == "outlook" { safe(r.cname(&name).await) } else { Some(Vec::new()) };
            match (t, c) {
                (Some(t), Some(c)) => {
                    let lower = |x: &String| x.to_lowercase();
                    if t.iter().any(|x| lower(x).contains("v=dkim1") || lower(x).contains("k=rsa") || x.to_lowercase().contains("p=")) || !c.is_empty() {
                        found.push(p.clone());
                    }
                }
                _ => dkim_error = true,
            }
        }
    }
    let unsigned: Vec<&String> = providers.iter().filter(|p| !found.contains(p)).collect();
    let names = unsigned.iter().map(|p| host_name(p)).collect::<Vec<_>>().join(" and ");
    if unsigned.is_empty() {
        out.push(check("dkim", "Signature check (DKIM)", "pass", "Passing.", None, None));
    } else if dkim_error {
        out.push(check("dkim", "Signature check (DKIM)", "warn", RETRY, Some(LATER), None));
    } else {
        out.push(check(
            "dkim",
            "Signature check (DKIM)",
            "fail",
            &format!("Missing for {names}. Your emails aren't signed, so more land in spam."),
            Some(&format!("Turn on email signing in {names} (an admin setting), then ask whoever manages your domain to add the record it shows.")),
            None,
        ));
    }

    match safe(r.txt(&format!("_dmarc.{d}")).await) {
        None => out.push(check("dmarc", "Domain policy (DMARC)", "warn", RETRY, Some(LATER), None)),
        Some(dm) => {
            let rec = dm.iter().find(|x| starts_word(super::js::trim(x), "v=DMARC1"));
            let policy = rec.and_then(|r| dmarc_policy(r));
            match (rec, policy) {
                (None, _) => out.push(check("dmarc", "Domain policy (DMARC)", "fail", "Missing. Gmail and Yahoo expect it from anyone sending a lot of email.", Some("Ask whoever manages your domain to add it, and we'll show you what to send them."), None)),
                (Some(r), None) => out.push(check("dmarc", "Domain policy (DMARC)", "fail", "Present but broken (no policy).", Some("Ask whoever manages your domain to fix it; we'll show you the right line."), Some(Some(r.clone())))),
                (Some(r), Some(p)) => {
                    let detail = if p == "none" { "Passing (monitoring only).".to_string() } else { format!("Passing ({p}).") };
                    out.push(check("dmarc", "Domain policy (DMARC)", "pass", &detail, None, Some(Some(r.clone()))));
                }
            }
        }
    }

    if let Some((host, target)) = tracking {
        let target = target.to_lowercase();
        let target = target.trim_end_matches('.');
        match safe(r.cname(host).await) {
            None => out.push(check("tracking", "Tracking domain", "warn", RETRY, Some(LATER), None)),
            Some(c) if c.iter().any(|x| x.to_lowercase().trim_end_matches('.') == target) => out.push(check("tracking", "Tracking domain", "pass", &format!("Passing. Links use {host}."), None, None)),
            Some(_) => out.push(check("tracking", "Tracking domain", "fail", &format!("{host} doesn't point to climbOS yet."), Some("Ask whoever manages your domain to add the record we show you. Until then, links aren't tracked."), None)),
        }
    }
    out
}

/// `/\+all\b/i`.
fn plus_all(s: &str) -> bool {
    let lower = s.to_lowercase();
    lower.match_indices("+all").any(|(i, _)| !lower[i + 4..].chars().next().is_some_and(super::js::is_word))
}

/// `/\bp=(none|quarantine|reject)\b/i`, lower case.
fn dmarc_policy(rec: &str) -> Option<String> {
    let re = regex::Regex::new(r"(?i)(?:^|[^A-Za-z0-9_])p=(none|quarantine|reject)(?:[^A-Za-z0-9_]|$)").unwrap();
    re.captures(rec).map(|c| c[1].to_lowercase())
}

/// dnsbl.ts `blocklistQuery`: the name to look up, or None (no key for a keyed zone, not an IPv4 or a domain).
pub fn blocklist_query(target: &str, list: &Value, key: Option<&str>) -> Option<String> {
    let zone = list["zone"].as_str().unwrap_or("");
    if zone.contains("{key}") && key.is_none() {
        return None;
    }
    let zone = zone.replacen("{key}", key.unwrap_or(""), 1);
    if list["kind"] == json!("ip") {
        let parts: Vec<&str> = target.split('.').collect();
        let ok = parts.len() == 4 && parts.iter().all(|p| (1..=3).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()));
        return ok.then(|| format!("{}.{}.{}.{}.{zone}", parts[3], parts[2], parts[1], parts[0]));
    }
    let d = target.to_lowercase();
    let d = d.strip_suffix('.').unwrap_or(&d);
    is_domain(d).then(|| format!("{d}.{zone}"))
}

/// `/^[a-z0-9.-]+\.[a-z]{2,}$/`.
pub fn is_domain(d: &str) -> bool {
    let Some(dot) = d.rfind('.') else { return false };
    let (head, tld) = (&d[..dot], &d[dot + 1..]);
    tld.len() >= 2 && tld.bytes().all(|b| b.is_ascii_lowercase()) && !head.is_empty() && head.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
}

/// dnsbl.ts `readBlocklistAnswer`: "listed", "clear" or "refused".
pub fn read_blocklist_answer(addresses: Option<&[String]>) -> &'static str {
    let Some(a) = addresses.filter(|a| !a.is_empty()) else { return "clear" };
    if a.iter().any(|x| x.starts_with("127.255.255.")) {
        return "refused";
    }
    let listing = |x: &str| {
        let p: Vec<&str> = x.split('.').collect();
        p.len() == 4 && p[0] == "127" && p[1] == "0" && (p[2] == "0" || p[2] == "1") && (1..=3).contains(&p[3].len()) && p[3].bytes().all(|b| b.is_ascii_digit()) && x != "127.0.0.1"
    };
    if a.iter().any(|x| listing(x)) {
        "listed"
    } else {
        "clear"
    }
}

/// One list's answer: its own "query refused" codes first (`refused` in the list's settings, e.g. URIBL's 127.0.0.1),
/// then [`read_blocklist_answer`].
pub fn read_list_answer(addresses: Option<&[String]>, list: &Value) -> &'static str {
    let refused: Vec<&str> = list["refused"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    if addresses.is_some_and(|a| a.iter().any(|x| refused.contains(&x.as_str()))) {
        return "refused";
    }
    read_blocklist_answer(addresses)
}

/// The public IPv4 addresses worth asking IP blocklists about (a mail server's A records): no private, loopback,
/// link-local or shared ranges, each once.
pub fn public_ipv4s(addresses: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for a in addresses {
        let Ok(ip) = a.trim().parse::<std::net::Ipv4Addr>() else { continue };
        let o = ip.octets();
        let shared = o[0] == 100 && (64..128).contains(&o[1]);
        if ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() || ip.is_broadcast() || ip.is_documentation() || shared || o[0] == 0 || o[0] >= 224 {
            continue;
        }
        let s = ip.to_string();
        if !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

/// One blocklist result as the Deliverability page shows it.
pub fn blocklist_result(list: &Value, target: &str, mailbox: Option<&str>, answer: Option<&[String]>) -> Value {
    json!({
        "id": list["id"], "name": list["name"], "kind": list["kind"], "target": target, "mailbox": mailbox,
        "result": read_list_answer(answer, list),
        "removal_url": list.get("removal_url").cloned().unwrap_or(Value::Null),
    })
}

/// Who a domain's blocklist results count against: `(true if a domain list lists it, the mailboxes whose own mail
/// server an IP list lists)`.
pub fn listed_for_mailboxes(results: &[Value]) -> (bool, Vec<String>) {
    let listed = |b: &&Value| b["result"] == json!("listed");
    let domain = results.iter().filter(listed).any(|b| b["mailbox"].is_null());
    let mut servers: Vec<String> = results.iter().filter(listed).filter_map(|b| b["mailbox"].as_str().map(String::from)).collect();
    servers.sort();
    servers.dedup();
    (domain, servers)
}

// ---------------------------------------------------------------- tracking CNAME (gap G10)

/// Where a team's tracking subdomain must point: `OUTREACH_TRACKING_CNAME`, else the team relay's host
/// (sync.climbos.app), which answers tracked links.
pub fn tracking_cname_target(ctx: &TaskCtx) -> Option<String> {
    if let Some(t) = ctx.env.get("OUTREACH_TRACKING_CNAME").map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty()) {
        return Some(t);
    }
    let relay = crate::runtime::get()?.relay_url();
    url::Url::parse(&relay).ok().filter(|u| u.scheme() == "https").and_then(|u| u.host_str().map(str::to_lowercase))
}

/// Whether `https://<host>/health` is the relay answering (the relay's `{ "ok": true }`).
async fn tracking_host_answers(ctx: &TaskCtx, host: &str) -> bool {
    if !is_domain(host) {
        return false;
    }
    let req = crate::tasks::http::HttpRequest { method: "GET".into(), url: format!("https://{host}/health"), timeout_ms: 10_000, ..Default::default() };
    match ctx.http.send(req).await {
        Ok(res) if res.ok() => res.json().is_some_and(|j| j["ok"] == json!(true)),
        _ => false,
    }
}

// ---------------------------------------------------------------- a workspace's domains

/// `checkWorkspaceDomains`: every check for one workspace's sending domains; owners hear about new failures.
pub async fn check_workspace_domains(ctx: &TaskCtx, r: &dyn Resolver, ws: &str, now: i64) -> Result<(usize, usize), TaskError> {
    let domains = ctx
        .db
        .service_rows(
            "select split_part(m.address, '@', 2) as domain, array_agg(distinct m.provider) as providers,
               (select o.tracking_host from public.outreach_domains o where o.workspace_id = $1 and o.domain = split_part(m.address, '@', 2)) as tracking_host,
               (select o.checks_summary from public.outreach_domains o where o.workspace_id = $1 and o.domain = split_part(m.address, '@', 2)) as previous
             from public.outreach_mailboxes m where m.workspace_id = $1 group by 1",
            &[json!(ws)],
        )
        .await?;
    let lists: Vec<Value> = ctx
        .db
        .service_row("select value from public.platform_settings where key = 'outreach_dnsbl_lists'", &[])
        .await?
        .and_then(|r| r["value"].as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter(|l| l["enabled"] == json!(true))
        .collect();
    let dqs_key = match ctx.db.service_row("select ciphertext from public.platform_secrets where provider = 'spamhaus_dqs' and active order by coalesce(rotated_at, created_at) desc limit 1", &[]).await?.and_then(|r| text(&r, "ciphertext")) {
        Some(sealed) => super::mail::key_of(ctx).and_then(|k| crate::api::secrets::open(&sealed, &k, None).ok()),
        None => None,
    };
    let now_iso = iso_from_unix_ms(now);
    let mut failing = 0;
    for dm in &domains {
        let domain = text(dm, "domain").unwrap_or_default();
        if !is_domain(&domain) {
            continue;
        }
        let providers: Vec<String> = dm["providers"].as_array().map(|a| a.iter().filter_map(|p| p.as_str().map(String::from)).collect()).unwrap_or_default();
        let ours: Vec<String> = providers.iter().filter(|p| *p == "gmail" || *p == "outlook").cloned().collect();
        let tracking_host = text(dm, "tracking_host");
        let target = tracking_cname_target(ctx);
        let tracking = match (&tracking_host, &target) {
            (Some(h), Some(t)) if !h.is_empty() => Some((h.as_str(), t.as_str())),
            _ => None,
        };
        let mut checks = check_domain(r, &domain, &ours, tracking).await;
        // A CNAME alone isn't enough: links only work once the relay answers on that host over https (its
        // certificate is set up on the relay's side). Until then the check warns and links use the relay itself.
        if let Some(host) = tracking_host.as_deref().filter(|h| !h.is_empty()) {
            if let Some(c) = checks.iter_mut().find(|c| c["key"] == json!("tracking") && c["status"] == json!("pass")) {
                if !tracking_host_answers(ctx, host).await {
                    *c = check(
                        "tracking",
                        "Tracking domain",
                        "warn",
                        &format!("{host} points to climbOS but doesn't answer over https yet."),
                        Some("Links use climbOS's own address until it does. This usually takes up to a day after the record is added."),
                        None,
                    );
                }
            }
        }
        let summary: Map<String, Value> = checks.iter().map(|c| (c["key"].as_str().unwrap_or("").to_string(), c["status"].clone())).collect();
        // Domain lists for the sending domain (and its tracking host). Google and Microsoft send from shared servers,
        // so IP lists are asked only about a mailbox's own mail server where climbOS knows it (an SMTP host).
        let mut blocklists = Vec::new();
        for l in lists.iter().filter(|l| l["kind"] == json!("domain")) {
            let mut targets = vec![domain.clone()];
            if let Some(h) = tracking_host.as_ref().filter(|h| !h.is_empty()) {
                targets.push(h.clone());
            }
            for t in targets {
                let Some(name) = blocklist_query(&t, l, dqs_key.as_deref()) else { continue };
                let answer = r.a(&name).await.unwrap_or(None);
                blocklists.push(blocklist_result(l, &t, None, answer.as_deref()));
            }
        }
        let ip_lists: Vec<&Value> = lists.iter().filter(|l| l["kind"] == json!("ip")).collect();
        if !ip_lists.is_empty() {
            let servers = ctx
                .db
                .service_rows(
                    "select m.address, btrim(p.smtp_host) as host from public.outreach_mailboxes m join public.outreach_pool_mailboxes p on p.id = m.pool_mailbox_id
                     where m.workspace_id = $1 and split_part(m.address, '@', 2) = $2 and nullif(btrim(p.smtp_host), '') is not null order by m.address",
                    &[json!(ws), json!(domain)],
                )
                .await?;
            for sv in &servers {
                let (Some(address), Some(host)) = (text(sv, "address"), text(sv, "host")) else { continue };
                let ips = public_ipv4s(&r.a(&host).await.unwrap_or(None).unwrap_or_default());
                for ip in ips {
                    for l in &ip_lists {
                        let Some(name) = blocklist_query(&ip, l, dqs_key.as_deref()) else { continue };
                        let answer = r.a(&name).await.unwrap_or(None);
                        blocklists.push(blocklist_result(l, &ip, Some(&address), answer.as_deref()));
                    }
                }
            }
        }
        let listed = blocklists.iter().any(|b| b["result"] == json!("listed"));
        // A listed domain counts against every mailbox on it; a listed mail server only against the mailboxes using it.
        let (domain_listed, server_listed) = listed_for_mailboxes(&blocklists);
        let previous = &dm["previous"];
        let newly: Vec<&Value> = checks.iter().filter(|c| c["status"] == json!("fail") && previous[c["key"].as_str().unwrap_or("")] != json!("fail")).collect();
        let mut tx = ctx.db.as_service().await?;
        tx.query(
            "insert into public.outreach_domains (workspace_id, domain, providers, checks, checks_summary, blocklists, checked_at, tracking_verified_at)
             values ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, case when $8 then $7::timestamptz end)
             on conflict (workspace_id, domain) do update set providers = excluded.providers, checks = excluded.checks, checks_summary = excluded.checks_summary,
               blocklists = excluded.blocklists, checked_at = excluded.checked_at,
               tracking_verified_at = case when $8 then coalesce(outreach_domains.tracking_verified_at, excluded.checked_at) else null end",
            &[json!(ws), json!(domain), json!(providers), json!(Value::Array(checks.clone()).to_string()), json!(Value::Object(summary.clone()).to_string()), json!(Value::Array(blocklists).to_string()), json!(now_iso), json!(summary.get("tracking") == Some(&json!("pass")))],
        )
        .await?;
        tx.query(
            "update public.outreach_mailboxes set health = health || jsonb_build_object('blocklisted', $3::boolean or address = any ($4::text[])) where workspace_id = $1 and split_part(address, '@', 2) = $2",
            &[json!(ws), json!(domain), json!(domain_listed), json!(server_listed)],
        )
        .await?;
        let was_listed = previous.get("listed").is_some_and(|v| !matches!(v, Value::Null | Value::Bool(false)));
        if !newly.is_empty() || (listed && !was_listed) {
            failing += 1;
            let body = if listed {
                format!("{domain} is on a blocklist. See what to do.")
            } else {
                let names = newly.iter().filter_map(|c| c["name"].as_str()).collect::<Vec<_>>().join(", ");
                crate::tasks::notification_emails::js_slice(&format!("{names}: {}", newly[0]["detail"].as_str().unwrap_or("")), 300)
            };
            tx.query("select public.notify($1, 'outreach.deliverability', $2, $3, public.workspace_path($1, 'outreach/deliverability'), 'owners')", &[json!(ws), json!(format!("{domain} needs attention")), json!(body)]).await?;
        }
        if listed {
            tx.query("update public.outreach_domains set checks_summary = checks_summary || '{\"listed\": true}'::jsonb where workspace_id = $1 and domain = $2", &[json!(ws), json!(domain)]).await?;
        }
        tx.commit().await?;
    }
    Ok((domains.len(), failing))
}

// ---------------------------------------------------------------- climbOS's pool mailboxes

/// imap.ts `verify`: signs in to SMTP, then IMAP, sending nothing.
async fn verify_pool(provider: &str, address: &str, password: &str, row: &Value) -> Result<(), MailError> {
    let port = |k: &str| row[k].as_u64().filter(|n| *n > 0).map(|n| n as u16);
    let smtp = smtp_options(provider, address, password, text(row, "smtp_host").as_deref(), port("smtp_port"));
    let req = json!({ "op": "verify", "host": smtp.host, "port": smtp.port, "secure": smtp.secure, "requireTls": smtp.require_tls, "ignoreTls": smtp.ignore_tls, "user": smtp.user, "pass": smtp.pass });
    let req: crate::mail::SmtpRequest = serde_json::from_value(req).map_err(|e| MailError::Provider { message: e.to_string(), status: 0 })?;
    if let Err(e) = tokio::task::spawn_blocking(move || crate::mail::smtp_run(req)).await.unwrap_or_else(|e| Err(e.to_string())) {
        let v: Value = serde_json::from_str(&e).unwrap_or_else(|_| json!({}));
        if v["code"] == json!("EAUTH") || v["responseCode"] == json!(535) {
            return Err(MailError::Reconnect("The mail server refused the password (SMTP).".into()));
        }
        return Err(MailError::Provider { message: format!("Couldn't sign in to {}:{} ({}).", smtp.host, smtp.port, v["code"].as_str().unwrap_or("Error")), status: 0 });
    }
    let (default_host, default_port) = match provider {
        "yahoo" => ("imap.mail.yahoo.com", 993),
        "gmail" => ("imap.gmail.com", 993),
        "outlook" => ("outlook.office365.com", 993),
        _ => ("", 993),
    };
    let host = text(row, "imap_host").map(|h| h.trim().to_string()).filter(|h| !h.is_empty()).unwrap_or_else(|| default_host.into());
    let imap_port = port("imap_port").unwrap_or(default_port);
    let local = host == "localhost" || host == "::1" || host == "[::1]" || host.starts_with("127.");
    let req = json!({ "op": "connect", "host": host, "port": imap_port, "secure": imap_port == 993 || !local, "user": address, "pass": password });
    let req: crate::mail::ImapRequest = serde_json::from_value(req).map_err(|e| MailError::Provider { message: e.to_string(), status: 0 })?;
    match crate::mail::imap_op(req).await {
        Ok(v) => {
            if let Ok(out) = serde_json::from_value::<crate::mail::ImapRequest>(json!({ "op": "logout", "session": v["session"] })) {
                let _ = crate::mail::imap_op(out).await;
            }
            Ok(())
        }
        Err(e) => {
            let v: Value = serde_json::from_str(&e).unwrap_or_else(|_| json!({ "message": e }));
            let msg = v["message"].as_str().unwrap_or("").to_lowercase();
            if v["authenticationFailed"] == json!(true) || ["auth", "login", "credential", "password"].iter().any(|w| msg.contains(w)) {
                Err(MailError::Reconnect("The mailbox refused its password.".into()))
            } else {
                Err(MailError::Provider { message: format!("Couldn't reach {host}."), status: 0 })
            }
        }
    }
}

/// `runManagedCheck`: signs in to every pool mailbox (nothing sent) and checks each sending domain's DNS.
pub async fn run_managed_check(ctx: &TaskCtx, r: &dyn Resolver, now: i64) -> Result<Value, TaskError> {
    let key = super::mail::key_of(ctx);
    let now_iso = iso_from_unix_ms(now);
    let (mut signed_in, mut refused, mut unreachable) = (0, 0, 0);
    let rows = ctx
        .db
        .service_rows("select id::text, provider, address, password_ciphertext, smtp_host, smtp_port, imap_host, imap_port from public.outreach_pool_mailboxes where status <> 'retired' order by address limit 200", &[])
        .await?;
    for p in &rows {
        let (provider, address) = (text(p, "provider").unwrap_or_default(), text(p, "address").unwrap_or_default());
        let mut error: Option<String> = None;
        let mut connected = false;
        match (text(p, "password_ciphertext").filter(|s| !s.is_empty()), &key) {
            (None, _) => error = Some("No app password saved.".into()),
            (Some(_), None) => error = Some("This computer has no team key to open the password.".into()),
            (Some(sealed), Some(k)) => match crate::api::secrets::open(&sealed, k, None) {
                Err(_) => error = Some("The saved password was sealed with another team key. Enter it again.".into()),
                Ok(password) => match verify_pool(&provider, &address, &password, p).await {
                    Ok(()) => connected = true,
                    Err(e) => {
                        if matches!(e, MailError::Reconnect(_)) {
                            refused += 1;
                        } else {
                            unreachable += 1;
                        }
                        error = Some(match e {
                            MailError::Reconnect(m) | MailError::Provider { message: m, .. } => m,
                            _ => "Couldn't sign in.".into(),
                        });
                    }
                },
            },
        }
        if connected {
            signed_in += 1;
        }
        let health = json!({ "connected": connected, "checked_at": now_iso, "error": error });
        ctx.db
            .service_rows("update public.outreach_pool_mailboxes set health = health || $2::jsonb, last_error = $3, last_synced_at = $4, updated_at = now() where id = $1", &[p["id"].clone(), json!(health.to_string()), json!(error), json!(now_iso)])
            .await?;
    }
    // DNS per sending domain (the same checks as a team's own domains), in the order the mailboxes came.
    let mut domains: Vec<(String, Vec<String>)> = Vec::new();
    for p in &rows {
        let domain = super::js::second_part(&text(p, "address").unwrap_or_default(), '@').unwrap_or("").to_string();
        if !is_domain(&domain) {
            continue;
        }
        let provider = text(p, "provider").unwrap_or_default();
        match domains.iter_mut().find(|(d, _)| *d == domain) {
            Some((_, ps)) if !ps.contains(&provider) => ps.push(provider),
            Some(_) => {}
            None => domains.push((domain, vec![provider])),
        }
    }
    for (domain, providers) in &domains {
        let checks = check_domain(r, domain, providers, None).await;
        let summary: Map<String, Value> = checks.iter().map(|c| (c["key"].as_str().unwrap_or("").to_string(), c["status"].clone())).collect();
        ctx.db
            .service_rows(
                "update public.outreach_pool_mailboxes set health = health || jsonb_build_object('dns', $2::jsonb, 'dns_at', $3::text) where split_part(address, '@', 2) = $1",
                &[json!(domain), json!(Value::Object(summary).to_string()), json!(now_iso)],
            )
            .await?;
    }
    ctx.db.service_rows("update public.outreach_managed_service set health = health || jsonb_build_object('check_at', $1::text), last_checked_at = $1::timestamptz where id", &[json!(now_iso)]).await?;
    Ok(json!({ "mailboxes": rows.len(), "signedIn": signed_in, "refused": refused, "unreachable": unreachable, "domains": domains.len() }))
}

// ---------------------------------------------------------------- the tasks

/// outreach_managed_check: Admin › Managed sending's "Check now" (sign-ins and DNS, nothing sent).
pub fn outreach_managed_check(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let s = run_managed_check(&ctx, &SystemResolver, super::now_ms()).await?;
        ctx.log.info("managed sending check", Some(s));
        Ok(())
    })
}

/// outreach_domains_daily (05:37 UTC): the pool check, then every workspace's sending domains.
pub fn outreach_domains_daily(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move { domains_daily(&ctx, &SystemResolver, super::now_ms()).await })
}

/// outreach_domain_check (a job request: the Deliverability page's "Check now"): the workspace's sending domains.
pub fn outreach_domain_check(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        crate::tasks::request::run_request(&ctx, "outreach_domain_check", &payload, |req, progress| async move {
            progress.report("Checking your sending domains", None, None);
            let (domains, failing) = check_workspace_domains(&c, &SystemResolver, &req.workspace_id, super::now_ms()).await.map_err(|e| crate::tasks::request::ReqError::retry(e.0))?;
            Ok(json!({ "domains": domains, "failing": failing }))
        })
        .await
    })
}

pub(crate) async fn domains_daily(ctx: &TaskCtx, r: &dyn Resolver, now: i64) -> Result<(), TaskError> {
    if let Err(e) = run_managed_check(ctx, r, now).await {
        ctx.log.warn("managed sending check failed", Some(json!({ "error": e.0 })));
    }
    let ws = ctx.db.service_rows("select distinct workspace_id::text from public.outreach_mailboxes limit 5000", &[]).await?;
    for w in ws {
        if ctx.stopping() {
            break;
        }
        let id = text(&w, "workspace_id").unwrap_or_default();
        if let Err(e) = check_workspace_domains(ctx, r, &id, now).await {
            ctx.log.warn("domain check failed", Some(json!({ "workspace_id": id, "error": e.0 })));
        }
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::testkit::{workspace, Kit};

    /// Answers from a table: name → records, or an error code as a string.
    pub struct FakeResolver(pub Value);

    impl FakeResolver {
        fn get(&self, kind: &str, name: &str) -> Result<Vec<Value>, String> {
            match &self.0[kind][name] {
                Value::Array(a) => Ok(a.clone()),
                Value::String(code) => Err(code.clone()),
                _ => Err("ENODATA".into()),
            }
        }
    }

    impl Resolver for FakeResolver {
        fn txt(&self, name: &str) -> DnsFuture<'_, Vec<String>> {
            let r = self.get("txt", name).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect());
            Box::pin(async move { r })
        }
        fn mx(&self, name: &str) -> DnsFuture<'_, Vec<String>> {
            let r = self.get("mx", name).map(|a| a.iter().filter_map(|x| x["exchange"].as_str().map(String::from)).collect());
            Box::pin(async move { r })
        }
        fn cname(&self, name: &str) -> DnsFuture<'_, Vec<String>> {
            let r = self.get("cname", name).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect());
            Box::pin(async move { r })
        }
        fn a(&self, name: &str) -> DnsFuture<'_, Option<Vec<String>>> {
            let r = self.get("a", name).ok().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect());
            Box::pin(async move { Ok(r) })
        }
    }

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("../fixtures/outreach-send.json")).unwrap();
        for c in f["checkDomain"].as_array().unwrap() {
            let i = &c["in"];
            let r = FakeResolver(i["records"].clone());
            let providers: Vec<String> = i["providers"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().to_string()).collect();
            let tracking = i["tracking"].as_object().map(|t| (t["host"].as_str().unwrap(), t["target"].as_str().unwrap()));
            let got = crate::rt::block_on(check_domain(&r, i["domain"].as_str().unwrap(), &providers, tracking));
            assert_eq!(Value::Array(got), c["out"], "checkDomain {}", i);
        }
        for c in f["blocklistQuery"].as_array().unwrap() {
            let i = &c["in"];
            assert_eq!(json!(blocklist_query(i["target"].as_str().unwrap(), &i["list"], i["key"].as_str())), c["out"], "blocklistQuery {i}");
        }
        for c in f["readBlocklistAnswer"].as_array().unwrap() {
            let a: Option<Vec<String>> = c["in"].as_array().map(|a| a.iter().map(|x| x.as_str().unwrap().to_string()).collect());
            assert_eq!(json!(read_blocklist_answer(a.as_deref())), c["out"], "readBlocklistAnswer {}", c["in"]);
        }
    }

    #[test]
    fn checks_a_workspaces_domains_and_tells_owners_once() {
        let Some(kit) = Kit::start() else { return };
        crate::rt::block_on(async {
            let (ws, _) = workspace(&kit, "domains").await;
            kit.owner("insert into public.outreach_mailboxes (workspace_id, provider, address, status) values ($1::uuid, 'gmail', 'ada@acme.test', 'paused')", &[json!(ws)]).await;
            kit.owner("insert into public.platform_settings (key, value) values ('outreach_dnsbl_lists', $1::jsonb) on conflict (key) do update set value = excluded.value", &[json!(json!([{ "id": "test_dbl", "name": "Test DBL", "kind": "domain", "zone": "dbl.example.test", "enabled": true, "terms_url": "https://x.test" }]).to_string())]).await;
            let r = FakeResolver(json!({
                "mx": { "acme.test": [{ "exchange": "aspmx.l.google.com", "priority": 1 }] },
                "txt": { "acme.test": ["v=spf1 include:_spf.google.com ~all"], "google._domainkey.acme.test": ["v=DKIM1; k=rsa; p=abc"], "_dmarc.acme.test": "ENOTFOUND" },
                "a": { "acme.test.dbl.example.test": ["127.0.1.2"] },
            }));
            let (ctx, _) = kit.ctx("outreach_domains_daily", FakeHttp::status(200), &[]);
            assert_eq!(check_workspace_domains(&ctx, &r, &ws, 1_796_137_200_000).await.unwrap(), (1, 1));
            let d = kit.owner("select checks_summary, blocklists->0->>'result' as listed, checked_at is not null as checked from public.outreach_domains where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(d[0], json!({ "checks_summary": { "mx": "pass", "spf": "pass", "dkim": "pass", "dmarc": "fail", "listed": true }, "listed": "listed", "checked": true }));
            let h = kit.owner("select health->>'blocklisted' as b from public.outreach_mailboxes where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(h[0]["b"], json!("true"));
            // The same failures again: no new notice.
            assert_eq!(check_workspace_domains(&ctx, &r, &ws, 1_796_137_200_000).await.unwrap(), (1, 0));
        });
    }

    #[test]
    fn free_blocklist_queries_and_answers() {
        let nordspam_bl = json!({ "id": "nordspam_bl", "name": "NordSpam", "kind": "ip", "zone": "bl.nordspam.com", "enabled": true });
        let nordspam_dbl = json!({ "id": "nordspam_dbl", "name": "NordSpam DBL", "kind": "domain", "zone": "dbl.nordspam.com", "enabled": true });
        let uribl = json!({ "id": "uribl", "name": "URIBL", "kind": "domain", "zone": "multi.uribl.com", "enabled": true, "refused": ["127.0.0.1"] });
        // IPs are reversed under the zone; domains go first, lower case, without a trailing dot.
        assert_eq!(blocklist_query("203.0.113.7", &nordspam_bl, None).as_deref(), Some("7.113.0.203.bl.nordspam.com"));
        assert_eq!(blocklist_query("Acme.Test.", &nordspam_dbl, None).as_deref(), Some("acme.test.dbl.nordspam.com"));
        assert_eq!(blocklist_query("2001:db8::1", &nordspam_bl, None), None);
        assert_eq!(blocklist_query("not a domain", &nordspam_dbl, None), None);
        // A keyed zone (Spamhaus DQS) is never asked without a key.
        assert_eq!(blocklist_query("acme.test", &json!({ "kind": "domain", "zone": "{key}.dbl.dq.spamhaus.net" }), None), None);
        // Answers: none is clear, 127.0.0.2 is listed, 127.255.255.x and a list's own refusal code are refused.
        let a = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(read_list_answer(None, &nordspam_bl), "clear");
        assert_eq!(read_list_answer(Some(&a(&["127.0.0.2"])), &nordspam_bl), "listed");
        assert_eq!(read_list_answer(Some(&a(&["127.255.255.254"])), &nordspam_bl), "refused");
        assert_eq!(read_list_answer(Some(&a(&["127.0.0.1"])), &uribl), "refused");
        assert_eq!(read_list_answer(Some(&a(&["127.0.0.1"])), &nordspam_dbl), "clear");
        assert_eq!(read_list_answer(Some(&a(&["10.0.0.1"])), &nordspam_dbl), "clear");
        // Only public IPv4 mail servers are worth asking about.
        assert_eq!(public_ipv4s(&a(&["192.168.1.4", "10.1.1.1", "127.0.0.1", "100.64.0.1", "203.0.113.9", "198.51.100.3", "93.184.215.14", "93.184.215.14", "nope"])), a(&["93.184.215.14"]));
        let res = blocklist_result(&nordspam_bl, "93.184.215.14", Some("ada@acme.test"), Some(&a(&["127.0.0.2"])));
        assert_eq!(res, json!({ "id": "nordspam_bl", "name": "NordSpam", "kind": "ip", "target": "93.184.215.14", "mailbox": "ada@acme.test", "result": "listed", "removal_url": null }));
        // A listed mail server counts only against its own mailboxes; a listed domain against all of them.
        let clear_domain = blocklist_result(&nordspam_dbl, "acme.test", None, None);
        assert_eq!(listed_for_mailboxes(&[res.clone(), clear_domain.clone(), res.clone()]), (false, vec!["ada@acme.test".to_string()]));
        let listed_domain = blocklist_result(&nordspam_dbl, "acme.test", None, Some(&a(&["127.0.0.2"])));
        assert_eq!(listed_for_mailboxes(&[listed_domain, clear_domain]), (true, vec![]));
    }

    #[test]
    fn a_mailboxs_own_mail_server_is_checked_on_ip_lists() {
        let Some(kit) = Kit::start() else { return };
        crate::rt::block_on(async {
            let (ws, _) = workspace(&kit, "domains-ip").await;
            let pool = uuid::Uuid::new_v4().to_string();
            kit.owner("insert into public.outreach_pool_mailboxes (id, provider, address, status, smtp_host) values ($1::uuid, 'gmail', 'bo@ipco.test', 'active', 'mail.ipco.test')", &[json!(pool)]).await;
            kit.owner("insert into public.outreach_mailboxes (workspace_id, provider, address, status, pool_mailbox_id) values ($1::uuid, 'gmail', 'bo@ipco.test', 'paused', $2::uuid)", &[json!(ws), json!(pool)]).await;
            kit.owner("insert into public.outreach_mailboxes (workspace_id, provider, address, status) values ($1::uuid, 'gmail', 'cy@ipco.test', 'paused')", &[json!(ws)]).await;
            kit.owner("insert into public.platform_settings (key, value) values ('outreach_dnsbl_lists', $1::jsonb) on conflict (key) do update set value = excluded.value", &[json!(json!([{ "id": "test_bl", "name": "Test BL", "kind": "ip", "zone": "bl.example.test", "enabled": true, "terms_url": "https://x.test" }, { "id": "test_off", "name": "Off", "kind": "ip", "zone": "off.example.test", "enabled": false, "terms_url": "https://x.test" }]).to_string())]).await;
            let r = FakeResolver(json!({
                "a": { "mail.ipco.test": ["93.184.215.14", "10.0.0.5"], "14.215.184.93.bl.example.test": ["127.0.0.2"] },
            }));
            let (ctx, _) = kit.ctx("outreach_domains_daily", FakeHttp::status(200), &[]);
            check_workspace_domains(&ctx, &r, &ws, 1_796_137_200_000).await.unwrap();
            let d = kit.owner("select blocklists from public.outreach_domains where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(d[0]["blocklists"], json!([{ "id": "test_bl", "name": "Test BL", "kind": "ip", "target": "93.184.215.14", "mailbox": "bo@ipco.test", "result": "listed", "removal_url": null }]));
            // Only the mailbox on the listed mail server counts as blocklisted.
            let h = kit.owner("select address, health->>'blocklisted' as b from public.outreach_mailboxes where workspace_id = $1::uuid order by address", &[json!(ws)]).await;
            assert_eq!(h, vec![json!({ "address": "bo@ipco.test", "b": "true" }), json!({ "address": "cy@ipco.test", "b": "false" })]);
        });
    }

    #[test]
    fn the_domain_check_request_reports_its_result() {
        let Some(kit) = Kit::start() else { return };
        crate::rt::block_on(async {
            let (ws, uid) = workspace(&kit, "domain-request").await;
            // No sending mailboxes yet: nothing to check, and the request says so.
            let (id, payload) = crate::tasks::request::testing::queue(&kit, &ws, &uid, "outreach_domain_check", json!({})).await;
            let (ctx, _) = kit.ctx("outreach_domain_check", FakeHttp::status(200), &[]);
            outreach_domain_check(ctx, payload).await.unwrap();
            let st = crate::tasks::request::testing::state(&kit, &id).await;
            assert_eq!((st["status"].clone(), st["result"].clone()), (json!("done"), json!({ "domains": 0, "failing": 0 })), "{st}");
        });
    }

    #[test]
    fn the_pool_check_signs_in_without_sending() {
        let Some(kit) = Kit::start() else { return };
        crate::rt::block_on(async {
            // No saved password, and one sealed on another key: both reported, nothing connected.
            let other = crate::api::secrets::seal("pw", &[9; 32], None).unwrap();
            kit.owner("insert into public.outreach_pool_mailboxes (provider, address, status, password_ciphertext) values ('gmail', 'a@pool.test', 'active', null), ('gmail', 'b@pool.test', 'active', $1)", &[json!(other)]).await;
            let key = crate::tasks::crypto::b64(&[7; 32]);
            let (ctx, _) = kit.ctx("outreach_managed_check", FakeHttp::status(200), &[("CONNECTIONS_KEY", key.as_str())]);
            let r = FakeResolver(json!({ "mx": { "pool.test": [{ "exchange": "mx.pool.test", "priority": 1 }] } }));
            let s = run_managed_check(&ctx, &r, 1_796_137_200_000).await.unwrap();
            assert_eq!(s, json!({ "mailboxes": 2, "signedIn": 0, "refused": 0, "unreachable": 0, "domains": 1 }));
            let rows = kit.owner("select address, last_error, health->>'connected' as c, health->'dns'->>'mx' as mx from public.outreach_pool_mailboxes order by address", &[]).await;
            assert_eq!(rows[0], json!({ "address": "a@pool.test", "last_error": "No app password saved.", "c": "false", "mx": "pass" }));
            assert_eq!(rows[1]["last_error"], json!("The saved password was sealed with another team key. Enter it again."));
        });
    }
}
