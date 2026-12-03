//! The `dns` free source: packages/leads/src/dns-tools.ts (readDnsTools, dnsToolSignals) and company-sources.ts
//! runDnsSource. The tools a company uses, read from its public DNS records: the services its SPF record lets send
//! mail for it, the verification TXT records services ask for, and where its mail is hosted (MX). Lookups go through
//! `Http::dns_records` (Node's resolver in the TypeScript); answers are cached a day (an empty one six hours).

use serde_json::{json, Value};

use super::free_sources::{bare_domain, cached_lookup, SiteInfo, SourceDeps, SourceRun, DAY_MS, HOUR_MS};
use super::signals::SignalDraft;
use super::{cut, trim};
use crate::js_re;
use crate::tasks::http::{Http, HttpError};
use crate::tasks::js::{iso, locale_compare};

/// One row of DNS_RULES (maintained by hand in the TypeScript, each value as the vendor documents it).
pub struct DnsRule {
    pub name: &'static str,
    pub category: &'static str,
    pub group: Option<&'static str>,
    pub spf: &'static [&'static str],
    pub txt: &'static [&'static str],
    pub mx: &'static [&'static str],
}

pub const DNS_RULES: &[DnsRule] = &[
    // Mail hosting and productivity suites.
    DnsRule { name: "Google Workspace", category: "Email hosting", group: None, spf: &["_spf.google.com"], txt: &["google-gws-recovery-domain-verification="], mx: &["google.com", "googlemail.com"] },
    DnsRule { name: "Microsoft 365", category: "Email hosting", group: None, spf: &["spf.protection.outlook.com"], txt: &["MS="], mx: &["mail.protection.outlook.com"] },
    DnsRule { name: "HEY for Domains", category: "Email hosting", group: None, spf: &["_spf.hey.com"], txt: &["hey-verification:"], mx: &["app.hey.com"] },
    DnsRule { name: "Zoho Mail", category: "Email hosting", group: None, spf: &["zoho.com", "zoho.eu", "zohomail.com"], txt: &["zoho-verification="], mx: &["zoho.com", "zoho.eu"] },
    DnsRule { name: "Proofpoint", category: "Security", group: None, spf: &["pphosted.com"], txt: &[], mx: &["pphosted.com", "ppe-hosted.com"] },
    DnsRule { name: "Mimecast", category: "Security", group: None, spf: &["mimecast.com"], txt: &[], mx: &["mimecast.com"] },
    DnsRule { name: "Atlassian", category: "Productivity", group: None, spf: &["_spf.atlassian.net"], txt: &["atlassian-domain-verification="], mx: &[] },
    DnsRule { name: "Slack", category: "Productivity", group: None, spf: &[], txt: &["slack-domain-verification="], mx: &[] },
    DnsRule { name: "Zoom", category: "Video meetings", group: None, spf: &[], txt: &["ZOOM_verify_", "zoom-domain-verification="], mx: &[] },
    DnsRule { name: "Cisco Webex", category: "Video meetings", group: None, spf: &[], txt: &["cisco-ci-domain-verification=", "webexdomainverification."], mx: &[] },
    DnsRule { name: "Dropbox", category: "Productivity", group: None, spf: &[], txt: &["dropbox-domain-verification="], mx: &[] },
    DnsRule { name: "Airtable", category: "Productivity", group: None, spf: &[], txt: &["airtable-verification="], mx: &[] },
    DnsRule { name: "Smartsheet", category: "Productivity", group: None, spf: &[], txt: &["smartsheet-site-validation="], mx: &[] },
    DnsRule { name: "Miro", category: "Productivity", group: None, spf: &[], txt: &["miro-verification="], mx: &[] },
    DnsRule { name: "Canva", category: "Design", group: None, spf: &[], txt: &["canva-site-verification="], mx: &[] },
    DnsRule { name: "Adobe", category: "Design", group: None, spf: &[], txt: &["adobe-idp-site-verification="], mx: &[] },
    DnsRule { name: "Adobe Acrobat Sign", category: "E-signature", group: None, spf: &[], txt: &["adobe-sign-verification="], mx: &[] },
    DnsRule { name: "DocuSign", category: "E-signature", group: None, spf: &[], txt: &["docusign="], mx: &[] },
    DnsRule { name: "OpenAI", category: "AI", group: None, spf: &[], txt: &["openai-domain-verification="], mx: &[] },
    DnsRule { name: "Zapier", category: "Automation", group: None, spf: &[], txt: &["zapier-domain-verification-challenge="], mx: &[] },
    DnsRule { name: "Postman", category: "Developer tools", group: None, spf: &[], txt: &["postman-domain-verification="], mx: &[] },
    DnsRule { name: "1Password", category: "Security", group: None, spf: &[], txt: &["1password-site-verification="], mx: &[] },
    DnsRule { name: "LastPass", category: "Security", group: None, spf: &[], txt: &["lastpass-verification-code="], mx: &[] },
    DnsRule { name: "KnowBe4", category: "Security", group: None, spf: &[], txt: &["knowbe4-site-verification="], mx: &[] },
    DnsRule { name: "OneTrust", category: "Cookie consent", group: None, spf: &[], txt: &["onetrust-domain-verification="], mx: &[] },
    DnsRule { name: "GoTo", category: "Video meetings", group: None, spf: &[], txt: &["logmein-verification-code="], mx: &[] },
    DnsRule { name: "Citrix", category: "Productivity", group: None, spf: &[], txt: &["citrix-verification-code="], mx: &[] },
    DnsRule { name: "Apple Business", category: "Business", group: None, spf: &[], txt: &["apple-domain-verification="], mx: &[] },
    DnsRule { name: "Stripe", category: "Payments", group: None, spf: &[], txt: &["stripe-verification="], mx: &[] },
    // Search and ads accounts.
    DnsRule { name: "Google Search Console", category: "SEO", group: None, spf: &[], txt: &["google-site-verification="], mx: &[] },
    DnsRule { name: "Bing Webmaster Tools", category: "SEO", group: None, spf: &[], txt: &["bing-site-verification="], mx: &[] },
    DnsRule { name: "Yandex Webmaster", category: "SEO", group: None, spf: &[], txt: &["yandex-verification:"], mx: &[] },
    DnsRule { name: "Ahrefs", category: "SEO", group: None, spf: &[], txt: &["ahrefs-site-verification_"], mx: &[] },
    DnsRule { name: "Meta Business", category: "Advertising", group: None, spf: &[], txt: &["facebook-domain-verification="], mx: &[] },
    DnsRule { name: "Pinterest Business", category: "Advertising", group: None, spf: &[], txt: &["pinterest-site-verification="], mx: &[] },
    // CRM and marketing email.
    DnsRule { name: "HubSpot", category: "CRM", group: Some("crm"), spf: &["hubspotemail.net"], txt: &[], mx: &[] },
    DnsRule { name: "Salesforce", category: "CRM", group: Some("crm"), spf: &["_spf.salesforce.com"], txt: &[], mx: &[] },
    DnsRule { name: "Salesforce Marketing Cloud", category: "Email marketing", group: Some("email"), spf: &["exacttarget.com"], txt: &[], mx: &[] },
    DnsRule { name: "Pardot", category: "Marketing automation", group: Some("email"), spf: &["aspmx.pardot.com"], txt: &[], mx: &[] },
    DnsRule { name: "Marketo", category: "Marketing automation", group: Some("email"), spf: &["mktomail.com"], txt: &[], mx: &[] },
    DnsRule { name: "Mailchimp", category: "Email marketing", group: Some("email"), spf: &["servers.mcsv.net", "mcsv.net"], txt: &[], mx: &[] },
    DnsRule { name: "Mailchimp Transactional", category: "Email marketing", group: Some("email"), spf: &["spf.mandrillapp.com"], txt: &[], mx: &[] },
    DnsRule { name: "SendGrid", category: "Email marketing", group: Some("email"), spf: &["sendgrid.net"], txt: &[], mx: &[] },
    DnsRule { name: "Mailgun", category: "Email marketing", group: Some("email"), spf: &["mailgun.org"], txt: &[], mx: &[] },
    DnsRule { name: "Amazon SES", category: "Email marketing", group: Some("email"), spf: &["amazonses.com"], txt: &["amazonses:"], mx: &[] },
    DnsRule { name: "Postmark", category: "Email marketing", group: Some("email"), spf: &["spf.mtasv.net"], txt: &[], mx: &[] },
    DnsRule { name: "SparkPost", category: "Email marketing", group: Some("email"), spf: &["sparkpostmail.com"], txt: &[], mx: &[] },
    DnsRule { name: "Constant Contact", category: "Email marketing", group: Some("email"), spf: &["spf.constantcontact.com"], txt: &[], mx: &[] },
    DnsRule { name: "Campaign Monitor", category: "Email marketing", group: Some("email"), spf: &["_spf.createsend.com"], txt: &[], mx: &[] },
    DnsRule { name: "Brevo", category: "Email marketing", group: Some("email"), spf: &["spf.sendinblue.com", "spf.brevo.com"], txt: &["brevo-code:", "sendinblue-code:"], mx: &[] },
    DnsRule { name: "ActiveCampaign", category: "Email marketing", group: Some("email"), spf: &["emsd1.com"], txt: &[], mx: &[] },
    DnsRule { name: "Keap", category: "Email marketing", group: Some("email"), spf: &["infusionmail.com"], txt: &[], mx: &[] },
    DnsRule { name: "AWeber", category: "Email marketing", group: Some("email"), spf: &["send.aweber.com"], txt: &[], mx: &[] },
    DnsRule { name: "MailerLite", category: "Email marketing", group: Some("email"), spf: &["_spf.mlsend.com"], txt: &[], mx: &[] },
    DnsRule { name: "Mailjet", category: "Email marketing", group: Some("email"), spf: &["spf.mailjet.com"], txt: &[], mx: &[] },
    DnsRule { name: "Zoho Campaigns", category: "Email marketing", group: Some("email"), spf: &["zcsend.net"], txt: &[], mx: &[] },
    DnsRule { name: "Twilio", category: "Messaging", group: None, spf: &[], txt: &["twilio-domain-verification="], mx: &[] },
    DnsRule { name: "Segment", category: "Analytics", group: Some("analytics"), spf: &[], txt: &["segment-site-verification="], mx: &[] },
    // Help desks and chat.
    DnsRule { name: "Zendesk", category: "Helpdesk", group: None, spf: &["mail.zendesk.com"], txt: &["zendeskverification="], mx: &[] },
    DnsRule { name: "Freshdesk", category: "Helpdesk", group: None, spf: &["email.freshdesk.com"], txt: &[], mx: &[] },
    DnsRule { name: "Help Scout", category: "Helpdesk", group: None, spf: &["helpscoutemail.com"], txt: &[], mx: &[] },
    DnsRule { name: "Intercom", category: "Live chat", group: Some("chat"), spf: &["intercom.io"], txt: &[], mx: &[] },
    // Shops.
    DnsRule { name: "Shopify", category: "Ecommerce", group: Some("ecommerce"), spf: &["shops.shopify.com"], txt: &[], mx: &[] },
];

/// dns-tools.ts DnsTool.
#[derive(Debug, Clone, PartialEq)]
pub struct DnsTool {
    pub name: String,
    pub category: String,
    pub group: Option<String>,
    pub evidence: String,
}

impl DnsTool {
    pub fn to_json(&self) -> Value {
        json!({ "name": self.name, "category": self.category, "group": self.group, "evidence": self.evidence })
    }
    pub fn from_json(v: &Value) -> DnsTool {
        let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        DnsTool { name: s("name"), category: s("category"), group: v["group"].as_str().map(str::to_string), evidence: s("evidence") }
    }
}

/// A domain's TXT records (chunks joined) and MX hosts (by priority).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DnsRecords {
    pub txt: Vec<String>,
    pub mx: Vec<String>,
}

impl DnsRecords {
    pub fn from_json(v: &Value) -> DnsRecords {
        DnsRecords { txt: super::strings(&v["txt"]), mx: super::strings(&v["mx"]) }
    }
}

/// The records' error code as the TypeScript reads `e.code`.
fn code_of(e: &HttpError) -> Option<&str> {
    e.message.split_whitespace().nth(1).filter(|c| c.starts_with('E') && c.bytes().all(|b| b.is_ascii_uppercase()))
}

/// `records()`: a record type the domain doesn't have is an empty answer; anything else (timeout, refused) an error.
async fn records(http: &dyn Http, kind: &str, domain: &str) -> Result<Vec<Value>, String> {
    match http.dns_records(kind.into(), domain.into()).await {
        Ok(r) => Ok(r),
        Err(e) => match code_of(&e) {
            Some("ENODATA" | "ENOTFOUND" | "NXDOMAIN" | "ENONAME") => Ok(vec![]),
            Some(code) => Err(format!("DNS lookup failed ({code})")),
            None => Err(format!("DNS lookup failed ({})", if e.message.is_empty() { "error".into() } else { cut(&e.message, 80) })),
        },
    }
}

/// lookupDnsRecords: TXT and MX at once (TXT chunks joined, as RFC 7208 says for SPF).
pub async fn lookup_dns_records(http: &dyn Http, domain: &str) -> Result<DnsRecords, String> {
    let (txt, mx) = tokio::join!(records(http, "TXT", domain), records(http, "MX", domain));
    // Promise.all: the TXT lookup's error when both fail (both are started together and answer alike).
    let (txt, mut mx) = (txt?, mx?);
    let txt: Vec<String> = txt
        .iter()
        .map(|r| match r {
            Value::Array(chunks) => chunks.iter().filter_map(Value::as_str).collect::<String>(),
            Value::String(s) => s.clone(),
            _ => String::new(),
        })
        .take(100)
        .collect();
    mx.sort_by(|a, b| a["priority"].as_f64().unwrap_or(0.0).partial_cmp(&b["priority"].as_f64().unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal));
    let mx: Vec<String> = mx
        .iter()
        .map(|m| {
            let l = m["exchange"].as_str().unwrap_or_default().to_lowercase();
            l.strip_suffix('.').map(str::to_string).unwrap_or(l)
        })
        .take(20)
        .collect();
    Ok(DnsRecords { txt, mx })
}

fn no_dot(s: &str) -> String {
    s.strip_suffix('.').unwrap_or(s).to_string()
}

/// spfDomains: the domains an SPF record names (include:, redirect=, exists:).
pub fn spf_domains(txt: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for record in txt {
        let r = trim(record);
        if !js_re!(r"^v=spf1\b", i).is_match(r) {
            continue;
        }
        for term in js_re!(r"\s+").split(r) {
            if let Some(m) = js_re!(r"^[+~?-]?(?:include:|redirect=|exists:)(.+)$", i).captures(term) {
                let d = no_dot(&m[1].to_lowercase());
                if !out.contains(&d) {
                    out.push(d);
                }
            }
        }
    }
    out
}

fn under(host: &str, base: &str) -> bool {
    host == base || host.ends_with(&format!(".{base}"))
}

/// detectDnsTools: one entry per tool with its first piece of evidence, by name.
pub fn detect_dns_tools(rec: &DnsRecords) -> Vec<DnsTool> {
    let spf = spf_domains(&rec.txt);
    let lower_txt: Vec<String> = rec.txt.iter().map(|t| t.to_lowercase()).collect();
    let mut out: Vec<DnsTool> = Vec::new();
    for r in DNS_RULES {
        let evidence = if let Some(s) = spf.iter().find(|d| r.spf.iter().any(|base| under(d, &base.to_lowercase()))) {
            format!("SPF include:{s}")
        } else if let Some(p) = r.txt.iter().find(|p| lower_txt.iter().any(|t| t.starts_with(&p.to_lowercase()))) {
            // The evidence names the record type, never the token in it.
            format!("TXT {}", js_re!(r"[=:._]$").replace(p, ""))
        } else if let Some(m) = rec.mx.iter().find(|h| r.mx.iter().any(|base| under(h, &base.to_lowercase()))) {
            format!("MX {m}")
        } else {
            continue;
        };
        if !out.iter().any(|t| t.name == r.name) {
            out.push(DnsTool { name: r.name.into(), category: r.category.into(), group: r.group.map(str::to_string), evidence });
        }
    }
    out.sort_by(|a, b| locale_compare(&a.name, &b.name));
    out
}

/// dnsHosts: host names under the domain that its MX hosts and SPF mechanisms name.
pub fn dns_hosts(domain: &str, rec: &DnsRecords) -> Vec<String> {
    let d = domain.to_lowercase();
    let spf = rec.txt.iter().filter(|t| js_re!(r"^v=spf1\b", i).is_match(t)).flat_map(|t| js_re!(r"\b(?:include|a|mx|exists|redirect)[:=]([a-z0-9._-]+)", i).captures_iter(t).map(|m| m[1].to_lowercase()).collect::<Vec<_>>());
    let mut out: Vec<String> = Vec::new();
    for h in rec.mx.iter().cloned().chain(spf) {
        let h = no_dot(&h);
        if h.ends_with(&format!(".{d}")) && !out.contains(&h) {
            out.push(h);
        }
    }
    out.truncate(20);
    out
}

/// readDnsTools' answer.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DnsReading {
    pub domain: String,
    pub tools: Vec<DnsTool>,
    pub records: usize,
    pub cached: bool,
    pub hosts: Vec<String>,
}

/// readDnsTools: a domain's tools from DNS, cached a day (six hours when nothing was found; a failure isn't cached).
pub async fn read_dns_tools(domain_or_url: &str, d: &SourceDeps<'_>) -> Result<DnsReading, String> {
    let domain = bare_domain(domain_or_url).ok_or("No domain to look up.")?;
    let load = || async { lookup_dns_records(d.http, &domain).await.map(|r| json!({ "domain": domain, "txt": r.txt, "mx": r.mx })) };
    let ttl = |v: &Value| if v["txt"].as_array().is_some_and(|a| !a.is_empty()) || v["mx"].as_array().is_some_and(|a| !a.is_empty()) { DAY_MS } else { 6.0 * HOUR_MS };
    let (value, cached) = cached_lookup(d.db, &format!("dns:v1:{domain}"), DAY_MS, load, Some(&ttl)).await?;
    let rec = DnsRecords::from_json(&value);
    Ok(DnsReading { tools: detect_dns_tools(&rec), records: rec.txt.len() + rec.mx.len(), cached, hosts: dns_hosts(&domain, &rec), domain })
}

/// dnsToolSignals: tools that appeared in or left the records since the last reading. The first reading is a
/// baseline; a reading with no records never says a tool stopped.
pub fn dns_tool_signals(prev: Option<&[String]>, tools: &[DnsTool], records: usize, at: &str, domain: &str) -> Vec<SignalDraft> {
    let Some(prev) = prev else { return vec![] };
    let day = cut(at, 10);
    let before: Vec<String> = prev.iter().map(|n| n.to_lowercase()).collect();
    let now: Vec<String> = tools.iter().map(|t| t.name.to_lowercase()).collect();
    let mut out = Vec::new();
    for t in tools {
        let lower = t.name.to_lowercase();
        if before.contains(&lower) {
            continue;
        }
        let mut s = SignalDraft::new(
            "tool_change",
            format!("Started using {} (found in their DNS records)", t.name),
            json!({ "tool": t.name, "category": t.category, "change": "started", "evidence": t.evidence, "domain": domain }),
        );
        s.reason = Some(format!("Started using {} ({})", t.name, t.category));
        s.strength = Some(if matches!(t.group.as_deref(), Some("crm" | "email" | "ecommerce")) { 0.65 } else { 0.5 });
        s.event_at = Some(at.into());
        s.source = Some("dns".into());
        s.dedupe_key = Some(format!("dns:start:{lower}:{day}"));
        out.push(s);
    }
    if records > 0 {
        for name in prev {
            let lower = name.to_lowercase();
            if now.contains(&lower) {
                continue;
            }
            let mut s = SignalDraft::new("tool_change", format!("Stopped using {name} (gone from their DNS records)"), json!({ "tool": name, "change": "stopped", "domain": domain }));
            s.reason = Some(format!("Stopped using {name}"));
            s.strength = Some(0.45);
            s.event_at = Some(at.into());
            s.source = Some("dns".into());
            s.dedupe_key = Some(format!("dns:stop:{lower}:{day}"));
            out.push(s);
        }
    }
    out
}

/// company-sources.ts runDnsSource.
pub async fn run(site: &SiteInfo, prev: Option<&Value>, d: &SourceDeps<'_>) -> Result<SourceRun, String> {
    d.pace.pace().await;
    let reading = read_dns_tools(&site.domain, d).await?;
    let at = iso((d.now)());
    let before: Option<Vec<String>> = prev.filter(|p| p["tools"].is_array()).map(|p| super::strings(&p["tools"]));
    let signals = dns_tool_signals(before.as_deref(), &reading.tools, reading.records, &at, &reading.domain);
    // A reading with no records keeps the last set (a lookup that came back empty isn't news).
    let tools: Vec<String> = match &before {
        Some(b) if reading.records == 0 => b.clone(),
        _ => reading.tools.iter().map(|t| t.name.clone()).collect(),
    };
    let mut state = json!({ "tools": tools, "at": at });
    if !reading.hosts.is_empty() {
        state["hosts"] = json!(reading.hosts);
    }
    Ok(SourceRun { signals, state, dns_tools: Some(reading.tools.iter().map(DnsTool::to_json).collect()), dns_records: Some(reading.records as f64), github_tech: None })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::super::intent_watch::Pacer;
    use super::*;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::http::HttpErrorKind;

    const NOW: f64 = 1_795_000_000_000.0; // 2026-11-18

    fn site() -> SiteInfo {
        SiteInfo { domain: "acme.example".into(), ..Default::default() }
    }

    #[test]
    fn tools_appear_and_leave_between_readings() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::status(200);
            http.set_records("TXT", "acme.example", vec![json!(["v=spf1 include:_spf.google.com ", "include:mail.acme.example ~all"]), json!(["google-site-verification=abc"])]);
            http.set_records("MX", "acme.example", vec![json!({ "exchange": "ALT1.ASPMX.L.GOOGLE.COM.", "priority": 5 }), json!({ "exchange": "aspmx.l.google.com", "priority": 1 })]);
            let pace = Pacer::instant();
            let d = SourceDeps { http: &*http, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            // First reading: a baseline.
            let r = run(&site(), None, &d).await.unwrap();
            assert!(r.signals.is_empty());
            assert_eq!(r.state["tools"], json!(["Google Search Console", "Google Workspace"]));
            assert_eq!(r.state["hosts"], json!(["mail.acme.example"]));
            assert_eq!(r.dns_records, Some(4.0));
            assert_eq!(r.dns_tools.as_ref().unwrap()[1], json!({ "name": "Google Workspace", "category": "Email hosting", "group": null, "evidence": "SPF include:_spf.google.com" }));
            assert_eq!(*http.resolved.lock().unwrap(), vec![("TXT".to_string(), "acme.example".to_string()), ("MX".to_string(), "acme.example".to_string())]);

            // A week later HubSpot appears and Search Console is gone.
            let prev = json!({ "tools": ["Google Search Console", "Google Workspace"], "at": "x" });
            let http2 = FakeHttp::status(200);
            http2.set_records("TXT", "acme.example", vec![json!(["v=spf1 include:_spf.google.com include:123.spf.hubspotemail.net ~all"])]);
            let d2 = SourceDeps { http: &*http2, ..d };
            let r = run(&site(), Some(&prev), &d2).await.unwrap();
            let keys: Vec<_> = r.signals.iter().map(|s| (s.dedupe_key.clone().unwrap(), s.strength.unwrap())).collect();
            assert_eq!(keys, vec![("dns:start:hubspot:2026-11-18".to_string(), 0.65), ("dns:stop:google search console:2026-11-18".to_string(), 0.45)]);
            assert_eq!(r.state["tools"], json!(["Google Workspace", "HubSpot"]));
        });
    }

    #[test]
    fn an_empty_answer_keeps_the_last_set_and_a_failure_is_an_error() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::status(200); // no records: ENOTFOUND, an empty answer
            let pace = Pacer::instant();
            let d = SourceDeps { http: &*http, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            let prev = json!({ "tools": ["HubSpot"], "at": "x" });
            let r = run(&site(), Some(&prev), &d).await.unwrap();
            assert!(r.signals.is_empty());
            assert_eq!(r.state, json!({ "tools": ["HubSpot"], "at": iso(NOW) }));
            assert_eq!(r.dns_records, Some(0.0));

            struct Down;
            impl Http for Down {
                fn send(&self, _: crate::tasks::http::HttpRequest) -> crate::tasks::http::HttpFuture<'_, crate::tasks::http::HttpResponse> {
                    Box::pin(async { Err(HttpError { kind: HttpErrorKind::Failed, message: "no".into() }) })
                }
                fn lookup(&self, _: String) -> crate::tasks::http::HttpFuture<'_, Vec<std::net::IpAddr>> {
                    Box::pin(async { Ok(vec![]) })
                }
                fn dns_records(&self, kind: String, name: String) -> crate::tasks::http::HttpFuture<'_, Vec<Value>> {
                    Box::pin(async move { Err(HttpError { kind: HttpErrorKind::Timeout, message: format!("query{kind} ETIMEOUT {name}") }) })
                }
            }
            let d = SourceDeps { http: &Down, db: None, sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(|| NOW), pace: &pace };
            assert_eq!(run(&site(), Some(&prev), &d).await.unwrap_err(), "DNS lookup failed (ETIMEOUT)");
            assert_eq!(run(&SiteInfo::default(), None, &d).await.unwrap_err(), "No domain to look up.");
        });
    }

    /// The four sources through the intent watch on a database: signals, check rows with state, companies.tech and
    /// the tool history from DNS, and crt.sh backing one company off on a 502 while the others carry on.
    #[test]
    fn the_intent_watch_runs_dns_crtsh_gov_and_hacker_news() {
        use super::super::intent_watch::{run_intent_watch, Deps};
        use crate::tasks::http::{HttpRequest, HttpResponse};
        use crate::tasks::testkit::{workspace, Kit};

        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "free-sources").await;
            let acme = kit
                .owner("insert into public.companies (workspace_id, name, domain, country, intent_score, tech) values ($1::uuid, 'Acme Robotics', 'acme.example', 'US', 40, '[{\"name\": \"WordPress\", \"category\": \"CMS\"}]') returning id::text", &[json!(ws)])
                .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            let busy = kit.owner("insert into public.companies (workspace_id, name, domain, country, intent_score) values ($1::uuid, 'Busy Corp', 'busy.example', 'US', 40) returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            // Last month's DNS reading for Acme, due again now.
            kit.owner(
                "insert into public.company_intent_checks (company_id, workspace_id, detector, checked_at, state) values ($1::uuid, $2::uuid, 'dns', now() - interval '30 days', '{\"tools\": [\"Google Workspace\"], \"at\": \"2026-10-20T00:00:00.000Z\"}')",
                &[json!(acme), json!(ws)],
            )
            .await;

            let http = FakeHttp::new(|r: &HttpRequest| {
                let ok = |v: Value| Ok(HttpResponse { status: 200, headers: vec![], body: v.to_string().into_bytes() });
                if r.url.starts_with("https://crt.sh/") {
                    if r.url.contains("busy.example") {
                        return Ok(HttpResponse { status: 502, headers: vec![], body: vec![] });
                    }
                    return ok(json!([{ "name_value": "shop.acme.example", "not_before": "2026-11-15T00:00:00" }]));
                }
                if r.url.ends_with("/recipient/") {
                    return ok(json!({ "results": [{ "name": "ACME ROBOTICS INC", "uei": "U1", "amount": 1e6 }] }));
                }
                if r.url.contains("spending_by_award") {
                    let contract = !String::from_utf8_lossy(&r.body).contains("\"02\"");
                    return ok(json!({ "results": if contract { json!([{ "Recipient UEI": "U1", "generated_internal_id": "CONT_AWD_1", "Recipient Name": "ACME ROBOTICS INC", "Award Amount": 250000, "Awarding Agency": "NASA", "Base Obligation Date": "2026-11-05" }]) } else { json!([]) } }));
                }
                if r.url.contains("hn.algolia.com") && r.url.contains("restrictSearchableAttributes=url") && r.url.contains("acme.example") {
                    return ok(json!({ "hits": [{ "objectID": "77", "title": "Acme's robots", "url": "https://acme.example/robots", "points": 300, "num_comments": 12, "created_at": "2026-11-15T12:00:00.000Z" }] }));
                }
                ok(json!({ "hits": [], "noticeList": [] }))
            });
            http.set_records("TXT", "acme.example", vec![json!(["v=spf1 include:_spf.google.com include:spf.hubspotemail.net ~all"])]);
            let (ctx, log) = kit.ctx("intent_watch", http.clone(), &[]);
            let fixed = crate::tasks::intel::date_parse("2026-11-20T10:00:00.000Z").unwrap();
            let deps = Deps { sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(move || fixed), gaps: Some(0.0), ..Deps::default() };
            run_intent_watch(&ctx, &json!({ "only": ["dns", "crtsh", "gov_contracts", "hackernews"] }), deps).await.unwrap();

            let sigs = kit.owner("select company_id::text, dedupe_key from public.company_signals order by dedupe_key", &[]).await;
            let got: Vec<(String, String)> = sigs.iter().map(|s| (s["company_id"].as_str().unwrap().to_string(), s["dedupe_key"].as_str().unwrap().to_string())).collect();
            for key in ["dns:start:hubspot:2026-11-20", "crtsh:shop.acme.example", "usaspending:CONT_AWD_1", "hackernews:77"] {
                assert!(got.contains(&(acme.clone(), key.to_string())), "{key}: {got:?}");
            }
            assert!(got.iter().all(|(c, _)| *c == acme), "{got:?}");

            let checks = kit.owner("select company_id::text, detector, state, error from public.company_intent_checks", &[]).await;
            let check = |co: &str, d: &str| checks.iter().find(|c| c["company_id"] == json!(co) && c["detector"] == json!(d)).cloned().unwrap_or_else(|| panic!("no {d} check for {co}: {checks:?}"));
            assert_eq!(check(&acme, "dns")["state"], json!({ "tools": ["Google Workspace", "HubSpot"], "at": "2026-11-20T10:00:00.000Z" }));
            assert_eq!(check(&acme, "crtsh")["state"]["names"], json!(["shop.acme.example"]));
            assert_eq!(check(&acme, "gov_contracts")["state"]["us"], json!({ "name": "ACME ROBOTICS INC", "uei": "U1", "match": "exact" }));
            assert_eq!(check(&acme, "hackernews")["state"]["seen"], json!(["77"]));
            // Busy: crt.sh answered 502 three times; the company is backed off on its own, its state kept.
            let b = check(&busy, "crtsh");
            assert_eq!(b["error"], json!("crt.sh is busy (502)."));
            assert_eq!(b["state"]["failures"], json!(1));
            assert!(b["state"]["retry_after"].is_string());
            assert_eq!(http.requests().iter().filter(|r| r.url.contains("busy.example") && r.url.starts_with("https://crt.sh/")).count(), 3);
            assert_eq!(check(&busy, "dns")["state"], json!({ "tools": [], "at": "2026-11-20T10:00:00.000Z" }));

            // companies.tech: the site's tools kept, the DNS tools added; the tool history from DNS.
            let tech = kit.owner("select tech from public.companies where id = $1::uuid", &[json!(acme)]).await[0]["tech"].clone();
            assert_eq!(tech, json!([{ "name": "WordPress", "category": "CMS" }, { "name": "Google Workspace", "category": "Email hosting", "source": "dns" }, { "name": "HubSpot", "category": "CRM", "source": "dns" }]));
            let tools = kit.owner("select name, grp, evidence, detected_by from public.company_tools where company_id = $1::uuid and detected_by = 'dns' order by name", &[json!(acme)]).await;
            assert_eq!(
                tools,
                vec![
                    json!({ "name": "Google Workspace", "grp": "other", "evidence": "DNS SPF include:_spf.google.com", "detected_by": "dns" }),
                    json!({ "name": "HubSpot", "grp": "crm", "evidence": "DNS SPF include:spf.hubspotemail.net", "detected_by": "dns" })
                ]
            );
            let lines = log.lock().unwrap().clone();
            let done = lines.iter().find(|l| l.starts_with("info intent_watch: intent watch done")).unwrap();
            assert!(done.contains(r#""crtsh":{"companies":2,"failed":1,"signals":1}"#), "{done}");
        });
    }
}
