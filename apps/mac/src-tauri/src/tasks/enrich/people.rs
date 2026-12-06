//! People at a company from its own website, with a work email for each (packages/leads/src/people.ts
//! enrichCompanyPeople, enrichCompanyWithoutWebsite, matchEmailToPerson): the crawl, the phone checks, the free
//! public sources alongside, the pattern, the job board and registries side by side, each person's waterfall,
//! LinkedIn by web search, BetterContact for everyone still missing an email, and the sources read at the end.

use std::collections::HashSet;
use std::sync::Arc;

use serde_json::{json, Value};

use super::bettercontact::{BcInput, BcOutcome, BcRequest};
use super::emails::{by_seniority, classify_email, host_of, infer_email_pattern, patterns_matching, seniority_of, split_name, InferredPattern};
use super::profile_search::ProfileMatch;
use super::reacher::ReacherFn;
use super::verify::{check_email, EmailCheck, MxCache, MxResolver};
use super::waterfall::{better, find_person_email, FindFn, PersonDeps, PersonInput, ProviderStep, VerifyFn, EXTRA_GUESSES};
use super::website::{board_of, enrich_from_website, CrawlOpts};
use super::{cut, jn, msg300, EmailFinding, Fut, NowFn, ProgressFn, StepLog};
use crate::ejs;
use crate::tasks::enrich_sources::{phones, site_info_from_facts, SiteInfo};
use crate::tasks::http::Http;
use crate::tasks::intel::watch::{describe_hiring, summarise_jobs, website_board, HiringSummary, Job};
use crate::tasks::outreach::js;

/// One person found (people.ts FoundPerson).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct FoundPerson {
    pub name: String,
    pub first_name: String,
    pub last_name: Option<String>,
    pub role: Option<String>,
    pub seniority: Option<String>,
    pub linkedin: Option<String>,
    pub linkedin_source: Option<String>,
    pub linkedin_confidence: Option<f64>,
    pub found_on: String,
    pub source: Option<String>,
    pub source_confidence: Option<f64>,
    pub department: Option<String>,
    pub title_confidence: Option<f64>,
    pub appointed_on: Option<Option<String>>,
    pub email: Option<EmailFinding>,
    pub phone: Option<String>,
    /// (valid, display, type, reason)
    pub phone_check: Option<Value>,
    pub log: Vec<StepLog>,
    pub cost_credits: f64,
}

impl FoundPerson {
    pub fn to_json(&self) -> Value {
        let mut v = json!({
            "name": self.name, "firstName": self.first_name, "lastName": self.last_name, "role": self.role, "seniority": self.seniority,
            "linkedin": self.linkedin, "foundOn": self.found_on, "email": self.email.as_ref().map(EmailFinding::to_json), "phone": self.phone,
            "log": self.log.iter().map(StepLog::to_json).collect::<Vec<_>>(), "costCredits": jn(self.cost_credits),
        });
        let mut put = |k: &str, x: Option<Value>| {
            if let Some(x) = x {
                v[k] = x;
            }
        };
        put("linkedinSource", self.linkedin_source.clone().map(Value::String));
        put("linkedinConfidence", self.linkedin_confidence.map(jn));
        put("source", self.source.clone().map(Value::String));
        put("sourceConfidence", self.source_confidence.map(jn));
        put("department", self.department.clone().map(Value::String));
        put("titleConfidence", self.title_confidence.map(jn));
        put("appointedOn", self.appointed_on.clone().map(|a| json!(a)));
        put("phoneCheck", self.phone_check.clone());
        v
    }
}

/// people.ts CompanyEnrichment.
#[derive(Debug, Clone, Default)]
pub struct CompanyEnrichment {
    pub facts: Option<Value>,
    pub pattern: Option<InferredPattern>,
    pub company_email: Option<(String, EmailCheck)>,
    pub people: Vec<FoundPerson>,
    pub log: Vec<StepLog>,
    pub cost_credits: f64,
    pub searches: Option<f64>,
    /// None: not checked; Some(None): no board.
    pub hiring: Option<Option<Value>>,
    pub registry: Option<Value>,
    pub website_not_found: bool,
    pub sources: Option<Value>,
}

impl CompanyEnrichment {
    pub fn to_json(&self) -> Value {
        let mut v = json!({
            "facts": self.facts, "pattern": self.pattern.as_ref().map(InferredPattern::to_json),
            "companyEmail": self.company_email.as_ref().map(|(a, c)| json!({ "address": a, "check": c.to_json() })),
            "people": self.people.iter().map(FoundPerson::to_json).collect::<Vec<_>>(),
            "log": self.log.iter().map(StepLog::to_json).collect::<Vec<_>>(), "costCredits": jn(self.cost_credits),
        });
        if let Some(s) = self.searches {
            v["searches"] = jn(s);
        }
        if let Some(h) = &self.hiring {
            v["hiring"] = json!(h);
        }
        if let Some(r) = &self.registry {
            v["registry"] = r.clone();
        }
        if self.website_not_found {
            v["websiteNotFound"] = json!(true);
        }
        if let Some(s) = &self.sources {
            v["sources"] = s.clone();
        }
        v
    }
}

pub type CrawlFn = Arc<dyn Fn(String) -> Fut<Result<Value, String>> + Send + Sync>;
pub type BcBatchFn = Arc<dyn Fn(Vec<BcRequest>) -> Fut<Result<BcOutcome, String>> + Send + Sync>;
/// (full name, first, last) and (company name, domain) -> a likely profile.
pub type FindProfileFn = Arc<dyn Fn(String, String, Option<String>, Option<String>, Option<String>) -> Fut<Result<Option<ProfileMatch>, String>> + Send + Sync>;
/// (company name, domain) -> the company's LinkedIn page.
pub type FindCompanyPageFn = Arc<dyn Fn(Option<String>, Option<String>) -> Fut<Result<Option<String>, String>> + Send + Sync>;
pub type ValueFn = Arc<dyn Fn(Value) -> Fut<Result<Value, String>> + Send + Sync>;
pub type HiringFn = Arc<dyn Fn(Value) -> Fut<Result<Option<Value>, String>> + Send + Sync>;
pub type SourcesFn = Arc<dyn Fn(SiteInfo) -> Fut<Value> + Send + Sync>;
/// Name and email pairs already known at a mail domain (the Directory's), most first.
pub type KnownEmailsFn = Arc<dyn Fn(String) -> Fut<Vec<(String, String)>> + Send + Sync>;
pub type ArchiveFn = Arc<dyn Fn(String, String) -> Fut<Result<Option<Value>, String>> + Send + Sync>;
/// The local models (stage 2b): (facts, company) -> facts with people and model facts added, and their steps.
pub type RefineFn = Arc<dyn Fn(Value, Value) -> Fut<Result<(Value, Vec<StepLog>), String>> + Send + Sync>;

/// Adds the known pairs whose address isn't there yet; how many were added.
pub fn add_known_pairs(pairs: &mut Vec<(String, String)>, known: Vec<(String, String)>) -> usize {
    let mut seen: HashSet<String> = pairs.iter().map(|(_, e)| e.to_lowercase()).collect();
    let before = pairs.len();
    pairs.extend(known.into_iter().filter(|(n, e)| !n.trim().is_empty() && seen.insert(e.to_lowercase())));
    pairs.len() - before
}

/// people.ts EnrichCompanyDeps.
#[derive(Clone)]
pub struct PeopleDeps {
    pub http: Arc<dyn Http>,
    pub crawl: Option<CrawlFn>,
    pub crawl_opts: CrawlOpts,
    pub resolver: MxResolver,
    pub reacher: Option<ReacherFn>,
    pub hunter: Option<FindFn>,
    pub hunter_verify: Option<VerifyFn>,
    pub providers: Vec<ProviderStep>,
    pub bc_batch: Option<BcBatchFn>,
    pub enrich_phone: bool,
    pub phone_cost: f64,
    pub allow_paid: bool,
    pub budget_credits: f64,
    pub paid_cost: f64,
    pub max_people: usize,
    pub max_extra: usize,
    pub find_profile: Option<FindProfileFn>,
    pub find_company_page: Option<FindCompanyPageFn>,
    pub search_budget: f64,
    pub on_progress: Option<ProgressFn>,
    pub find_hiring: Option<HiringFn>,
    pub find_facts: Option<ValueFn>,
    pub refine_facts: Option<RefineFn>,
    pub check_phones: bool,
    pub sources: Option<SourcesFn>,
    pub archive: Option<ArchiveFn>,
    /// The Directory's name and email pairs at the company's domain, added to the website's for the pattern.
    pub known_emails: Option<KnownEmailsFn>,
    pub now: NowFn,
}

impl PeopleDeps {
    pub fn new(http: Arc<dyn Http>, resolver: MxResolver) -> PeopleDeps {
        PeopleDeps {
            http,
            crawl: None,
            crawl_opts: CrawlOpts::default(),
            resolver,
            reacher: None,
            hunter: None,
            hunter_verify: None,
            providers: vec![],
            bc_batch: None,
            enrich_phone: false,
            phone_cost: 10.0,
            allow_paid: false,
            budget_credits: 0.0,
            paid_cost: 1.0,
            max_people: 15,
            max_extra: 24,
            find_profile: None,
            find_company_page: None,
            search_budget: 0.0,
            on_progress: None,
            find_hiring: None,
            find_facts: None,
            refine_facts: None,
            check_phones: true,
            sources: None,
            archive: None,
            known_emails: None,
            now: super::real_now(),
        }
    }
    fn progress(&self, stage: &str, detail: Option<&str>, percent: Option<f64>) {
        if let Some(f) = &self.on_progress {
            f(stage, detail, percent);
        }
    }
}

/// The company being enriched.
#[derive(Debug, Clone, Default)]
pub struct CompanyIn {
    pub name: Option<String>,
    pub website: String,
    pub domain: Option<String>,
    pub country: Option<String>,
    pub postcode: Option<String>,
    pub city: Option<String>,
    pub email: Option<String>,
}

/// A person's name read from their address ("jane.doe@" -> "Jane Doe"); None when it doesn't read as a name.
pub fn name_from_address(address: &str) -> Option<String> {
    let local = address.split('@').next().unwrap_or("").to_lowercase();
    if classify_email(address) != "personal" || local.chars().any(|c| c.is_ascii_digit()) {
        return None;
    }
    let parts: Vec<&str> = local.split(['.', '_', '-']).filter(|p| !p.is_empty()).collect();
    if parts.is_empty() || parts.len() > 2 || !parts.iter().all(|p| js::test(ejs!(r"^[a-z][a-z']{1,19}$"), p)) {
        return None;
    }
    Some(parts.iter().map(|p| format!("{}{}", p[..1].to_uppercase(), &p[1..])).collect::<Vec<_>>().join(" "))
}

/// Which person a published personal email belongs to, by name pattern: name -> email.
pub fn match_email_to_person(people: &[String], emails: &[String]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for email in emails {
        if classify_email(email) == "generic" {
            continue;
        }
        let owners: Vec<&String> = people.iter().filter(|p| split_name(p).is_some_and(|n| !patterns_matching(&n.first, n.last.as_deref(), email).is_empty())).collect();
        if owners.len() == 1 && !out.iter().any(|(n, _)| n == owners[0]) {
            out.push((owners[0].clone(), email.clone()));
        }
    }
    out
}

fn fields_of(facts: &Value, with_address: bool) -> Vec<String> {
    let has = |k: &str| facts[k].as_array().is_some_and(|a| !a.is_empty());
    let mut f = Vec::new();
    if has("emails") {
        f.push("email".into());
    }
    if has("phones") {
        f.push("phone".into());
    }
    if with_address && facts["address"].as_str().is_some_and(|a| !a.is_empty()) {
        f.push("address".into());
    }
    if has("people") {
        f.push("people".into());
    }
    if has("tech") {
        f.push("tech".into());
    }
    if with_address && has("socials") {
        f.push("socials".into());
    }
    f
}

fn len(facts: &Value, k: &str) -> usize {
    facts[k].as_array().map(Vec::len).unwrap_or(0)
}

fn free_mail(a: &str) -> bool {
    js::test(ejs!(r"@(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|gmx|zoho)\.[a-z.]{2,6}$", "i"), a)
}

/// facts.tech with today's DNS tools in place of the last ones (dns-tools.ts mergeDnsTech).
pub fn merge_dns_tech(tech: &[Value], dns: &[Value]) -> Vec<Value> {
    let kept: Vec<Value> = tech.iter().filter(|t| t["source"] != "dns").cloned().collect();
    let names: HashSet<String> = kept.iter().map(|t| t["name"].as_str().unwrap_or("").to_lowercase()).collect();
    let mut out = kept;
    out.extend(dns.iter().filter(|d| !names.contains(&d["name"].as_str().unwrap_or("").to_lowercase())).map(|d| json!({ "name": d["name"], "category": d["category"], "source": "dns" })));
    out
}

/// github-org.ts mergeGithubTech.
pub fn merge_github_tech(tech: &[Value], github: &[Value]) -> Vec<Value> {
    let kept: Vec<Value> = tech.iter().filter(|t| t["source"] != "github").cloned().collect();
    let names: HashSet<String> = kept.iter().map(|t| t["name"].as_str().unwrap_or("").to_lowercase()).collect();
    let mut out = kept;
    out.extend(github.iter().filter(|g| !names.contains(&g["name"].as_str().unwrap_or("").to_lowercase())).cloned());
    out
}

/// commoncrawl.ts describeArchive.
pub fn describe_archive(a: &Value) -> String {
    let why = if a["reason"] == "blocked" { "the site turned our reader away" } else { "the site didn't answer" };
    let name = ejs!(r" Index$").replace(a["crawlName"].as_str().unwrap_or(""), " crawl").into_owned();
    let n = a["pages"].as_array().map(Vec::len).unwrap_or(0);
    format!("Read from Common Crawl's copy ({name}, {n} page{}) because {why}.", if n == 1 { "" } else { "s" })
}

fn hostname(url: &str) -> String {
    url::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default()
}

struct Cand {
    name: String,
    role: Option<String>,
    found_on: String,
    email: Option<String>,
    linkedin: Option<String>,
    source: Option<String>,
    appointed_on: Option<Option<String>>,
    confidence: Option<f64>,
    seniority: Option<String>,
    department: Option<String>,
    title_confidence: Option<f64>,
}

fn sv(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string)
}

pub async fn enrich_company_people(company: &CompanyIn, deps: &PeopleDeps) -> CompanyEnrichment {
    let now = deps.now.clone();
    let mut log: Vec<StepLog> = Vec::new();
    let site = url::Url::parse(&if js::test(ejs!("^https?:", "i"), &company.website) { company.website.clone() } else { format!("https://{}", company.website) })
        .ok()
        .and_then(|u| u.host_str().map(|h| ejs!(r"^www\.").replace(h, "").into_owned()))
        .unwrap_or_else(|| "their website".into());
    deps.progress("Reading their website", Some(&site), Some(3.0));
    let t0 = now();
    let crawled = match &deps.crawl {
        Some(c) => c(company.website.clone()).await,
        None => {
            let mut o = deps.crawl_opts.clone();
            o.keep_pages = deps.refine_facts.is_some();
            let p = deps.on_progress.clone();
            o.on_page = Some(Arc::new(move |page: &str, pages: usize, max: usize| {
                if let Some(p) = &p {
                    let detail = cut(&format!("page {pages} of up to {max}: {}", ejs!(r"^https?://(www\.)?", "i").replace(page, "")), 150);
                    p("Reading their website", Some(&detail), Some(3.0 + (pages as f64 / max as f64) * 32.0));
                }
            }));
            enrich_from_website(&*deps.http, &company.website, &o).await
        }
    };
    let mut facts = match crawled {
        Ok(f) => {
            let fields = fields_of(&f, true);
            let note = format!("{} people, {} emails, {} phones on the website.", len(&f, "people"), len(&f, "emails"), len(&f, "phones"));
            log.push(StepLog { fields, ..StepLog::new("website", true, &[], Some(0.9), 0.0, now() - t0) }.note(note));
            f
        }
        Err(e) => {
            log.push(StepLog::new("website", false, &[], None, 0.0, now() - t0).error(msg300(&e)));
            return CompanyEnrichment { log, ..Default::default() };
        }
    };
    if let (Some(reason), Some(archive)) = (facts["unreachable"].as_str().map(str::to_string), &deps.archive) {
        deps.progress("Reading an archived copy of their website", Some("Common Crawl"), Some(20.0));
        let ta = now();
        match archive(company.website.clone(), reason).await {
            Ok(Some(a)) => {
                facts = a["facts"].clone();
                let fields = fields_of(&facts, false);
                log.push(StepLog { fields, ..StepLog::new("commoncrawl", true, &[], Some(0.7), 0.0, now() - ta) }.note(describe_archive(&a["archive"])));
            }
            Ok(None) => log.push(StepLog::new("commoncrawl", true, &[], None, 0.0, now() - ta).note("Common Crawl has no copy of the site in its last three crawls.")),
            Err(e) => log.push(StepLog::new("commoncrawl", false, &[], None, 0.0, now() - ta).error(msg300(&e))),
        }
    }
    if let Some(refine) = &deps.refine_facts {
        let t1 = now();
        deps.progress("Reading their website", Some("Local models"), Some(36.0));
        let c = json!({ "name": company.name, "website": company.website, "domain": company.domain, "country": company.country });
        match refine(facts.clone(), c).await {
            Ok((f, steps)) => {
                facts = f;
                log.extend(steps);
            }
            Err(e) => log.push(StepLog::new("local_models", false, &[], None, 0.0, now() - t1).error(msg300(&e))),
        }
    }
    if let Some(o) = facts.as_object_mut() {
        o.remove("pages");
    }
    let facts_url = facts["url"].as_str().unwrap_or("").to_string();
    let domain = host_of(&company.domain.clone().filter(|d| !d.is_empty()).unwrap_or_else(|| hostname(&facts_url)));
    let region = phones::phone_region(company.country.as_deref(), Some(&domain));
    if deps.check_phones && len(&facts, "phones") > 0 {
        let list = facts["phones"].as_array().cloned().unwrap_or_default();
        let raws: Vec<String> = list.iter().map(|p| p["number"].as_str().unwrap_or("").to_string()).collect();
        let checked = phones::check_phones(&raws, region.as_deref());
        let valid = checked["valid"].as_array().cloned().unwrap_or_default();
        let invalid = checked["invalid"].as_array().cloned().unwrap_or_default();
        facts["phones"] = Value::Array(
            valid
                .iter()
                .map(|p| {
                    let raw = p["raw"].as_str().unwrap_or("");
                    let on = list.iter().rev().find(|x| x["number"] == raw).map(|x| x["foundOn"].clone()).unwrap_or(json!(facts_url));
                    json!({ "number": p["e164"], "foundOn": on, "display": p["display"], "type": p["type"], "country": p["country"] })
                })
                .collect(),
        );
        let dropped = if invalid.is_empty() {
            String::new()
        } else {
            format!(" Dropped: {}.", invalid.iter().take(3).map(|x| format!("{} ({})", x["raw"].as_str().unwrap_or(""), x["reason"].as_str().unwrap_or(""))).collect::<Vec<_>>().join(", "))
        };
        let note = cut(&format!("{}{dropped}{}", phones::describe_phone_check(&checked), if region.is_some() { "" } else { " No country known, so only numbers with a country code count." }), 900);
        let ok = !valid.is_empty();
        log.push(StepLog::new("phones", ok, if ok { &["phone"] } else { &[] }, if ok { Some(0.95) } else { None }, 0.0, 0.0).note(note));
    }
    // The free public sources run alongside everything below.
    let sources_run = deps.sources.as_ref().map(|s| {
        let info = site_info_from_facts(&facts, &domain, Some(json!({ "name": company.name, "country": company.country })));
        tokio::spawn(s(info))
    });
    let at_domain = |e: &str| e.to_lowercase().ends_with(&format!("@{domain}"));
    let emails = facts["emails"].as_array().cloned().unwrap_or_default();
    let personal: Vec<String> = emails.iter().filter(|e| e["kind"] == "personal").filter_map(|e| e["address"].as_str()).filter(|a| at_domain(a)).map(str::to_string).collect();
    let people_names: Vec<String> = facts["people"].as_array().into_iter().flatten().map(|p| p["name"].as_str().unwrap_or("").to_string()).collect();
    let by_name = match_email_to_person(&people_names, &personal);
    let by_name_get = |n: &str| by_name.iter().find(|(x, _)| x == n).map(|(_, e)| e.clone());
    let site_people: Vec<Value> = facts["people"].as_array().cloned().unwrap_or_default();
    let mut pairs: Vec<(String, String)> = site_people
        .iter()
        .filter_map(|p| {
            let n = p["name"].as_str().unwrap_or("").to_string();
            let e = p["email"].as_str().filter(|e| at_domain(e)).map(str::to_string).or_else(|| by_name_get(&n));
            e.map(|e| (n, e))
        })
        .collect();
    // The Directory often knows many more people at this domain than the website names (free, local).
    let from_directory = match deps.known_emails.as_ref().filter(|_| !domain.is_empty()) {
        Some(f) => add_known_pairs(&mut pairs, f(domain.clone()).await),
        None => 0,
    };
    let pattern = infer_email_pattern(&pairs, &domain, &personal);
    let known = if from_directory > 0 { format!(" ({from_directory} known in the Directory)") } else { String::new() };
    log.push(
        StepLog::new("pattern", pattern.is_some(), if pattern.is_some() { &["email_pattern"] } else { &[] }, pattern.as_ref().map(|p| p.confidence), 0.0, 0.0)
            .note(match &pattern {
                Some(p) => format!("Addresses look like {}@{domain}{known}.", p.pattern),
                None => format!("Not enough named emails to tell the pattern{known}."),
            }),
    );

    // The job board and the registries, side by side.
    let hiring_step = async {
        let deps_h = deps.find_hiring.as_ref()?;
        let boards = facts["atsBoards"].clone();
        let t1 = now();
        let posted = &facts["jobPostings"];
        let from_page: Option<HiringSummary> = posted.is_object().then(|| {
            let jobs: Vec<Job> = posted["jobs"].as_array().into_iter().flatten().map(Job::from_json).collect();
            summarise_jobs(&jobs, &website_board(posted["url"].as_str().unwrap_or("")), &crate::tasks::js::iso(now()), false, None)
        });
        if boards.as_array().is_none_or(|b| b.is_empty()) {
            let ok = from_page.is_some();
            let note = match &from_page {
                Some(h) => format!("{} (job postings on their careers page)", describe_hiring(h)),
                None => "No public job board linked from their website.".into(),
            };
            return Some((Some(from_page.map(|h| h.to_json())), StepLog::new("hiring", ok, if ok { &["hiring"] } else { &[] }, if ok { Some(0.9) } else { None }, 0.0, 0.0).note(note)));
        }
        let _ = board_of;
        match deps_h(boards).await {
            Ok(h) => {
                let h = h.or_else(|| from_page.map(|h| h.to_json()));
                let ok = h.is_some();
                let note = h.as_ref().and_then(HiringSummary::from_json).map(|s| describe_hiring(&s)).unwrap_or_else(|| "The job board their website links is empty or gone.".into());
                Some((Some(h), StepLog::new("hiring", ok, if ok { &["hiring"] } else { &[] }, if ok { Some(0.95) } else { None }, 0.0, now() - t1).note(note)))
            }
            Err(e) => Some((None, StepLog::new("hiring", false, &[], None, 0.0, now() - t1).error(msg300(&e)))),
        }
    };
    let registry_step = async {
        let f = deps.find_facts.as_ref()?;
        f(json!({ "name": company.name, "domain": domain, "website": facts_url, "country": company.country, "postcode": company.postcode, "city": company.city })).await.ok()
    };
    let (hiring_out, registry) = tokio::join!(hiring_step, registry_step);
    let mut hiring: Option<Option<Value>> = None;
    if let Some((h, step)) = hiring_out {
        log.push(step);
        hiring = h;
    }
    if let Some(r) = &registry {
        log.extend(r["log"].as_array().into_iter().flatten().map(StepLog::from_json));
    }

    let mx_cache = Arc::new(MxCache::default());
    let company_address = emails
        .iter()
        .find(|e| e["kind"] == "generic" && e["address"].as_str().is_some_and(at_domain))
        .and_then(|e| sv(&e["address"]))
        .or_else(|| emails.iter().find(|e| e["address"].as_str().is_some_and(free_mail)).and_then(|e| sv(&e["address"])))
        .or_else(|| personal.first().cloned());
    let company_email = match company_address {
        Some(a) => {
            let c = check_email(&a, &deps.resolver, &mx_cache).await;
            Some((a, c))
        }
        None => None,
    };

    let mut matched: HashSet<String> = by_name.iter().map(|(_, e)| e.to_lowercase()).collect();
    for p in &site_people {
        if let Some(e) = p["email"].as_str() {
            matched.insert(e.to_lowercase());
        }
    }
    let mut cands: Vec<Cand> = site_people
        .iter()
        .map(|p| Cand {
            name: p["name"].as_str().unwrap_or("").into(),
            role: sv(&p["role"]),
            found_on: p["foundOn"].as_str().unwrap_or("").into(),
            email: sv(&p["email"]),
            linkedin: sv(&p["linkedin"]),
            source: sv(&p["source"]),
            appointed_on: None,
            confidence: p["confidence"].as_f64(),
            seniority: sv(&p["seniority"]),
            department: sv(&p["department"]),
            title_confidence: p["titleConfidence"].as_f64(),
        })
        .collect();
    let mut from_addresses: Vec<Cand> = Vec::new();
    for a in personal.iter().filter(|a| !matched.contains(&a.to_lowercase())) {
        let Some(name) = name_from_address(a) else { continue };
        if site_people.iter().any(|p| p["name"].as_str().unwrap_or("").to_lowercase() == name.to_lowercase()) {
            continue;
        }
        let on = emails.iter().find(|e| e["address"] == json!(a)).and_then(|e| sv(&e["foundOn"])).unwrap_or_else(|| facts_url.clone());
        from_addresses.push(Cand { name, role: None, found_on: on, email: Some(a.clone()), linkedin: None, source: None, appointed_on: None, confidence: None, seniority: None, department: None, title_confidence: None });
    }
    let listed: HashSet<String> = cands.iter().chain(from_addresses.iter()).map(|p| split_name(&p.name).map(|n| n.display.to_lowercase()).unwrap_or_else(|| p.name.to_lowercase())).collect();
    let directors: Vec<Cand> = registry
        .as_ref()
        .and_then(|r| r["directors"].as_array())
        .into_iter()
        .flatten()
        .filter(|d| !listed.contains(&d["name"].as_str().unwrap_or("").to_lowercase()))
        .map(|d| Cand {
            name: d["name"].as_str().unwrap_or("").into(),
            role: sv(&d["role"]),
            found_on: d["url"].as_str().unwrap_or("").into(),
            email: None,
            linkedin: None,
            source: Some("companies_house".into()),
            appointed_on: Some(sv(&d["appointedOn"])),
            confidence: None,
            seniority: None,
            department: None,
            title_confidence: None,
        })
        .collect();
    cands.extend(from_addresses);
    cands.extend(directors);
    cands.sort_by(|a, b| by_seniority(a.role.as_deref(), b.role.as_deref()));
    cands.truncate(deps.max_people);

    let mut budget = if deps.allow_paid { deps.budget_credits } else { 0.0 };
    let mut spent = 0.0;
    let mut people: Vec<FoundPerson> = Vec::new();
    let n = cands.len();
    deps.progress("Working out their email pattern", Some(&match &pattern { Some(p) => format!("{}@{domain}", p.pattern), None => format!("{n} {} found", if n == 1 { "person" } else { "people" }) }), Some(40.0));
    let mut learned: Option<InferredPattern> = None;
    let mut extra_left = deps.max_extra;
    for (index, p) in cands.iter().enumerate() {
        let Some(name) = split_name(&p.name) else { continue };
        deps.progress("Finding each person's email", Some(&format!("{} of {n}: {}", index + 1, name.display)), Some(42.0 + ((index + 1) as f64 / n.max(1) as f64) * 38.0));
        let website_email = p.email.clone().filter(|e| at_domain(e)).or_else(|| by_name_get(&p.name));
        let pd = PersonDeps {
            pattern: pattern.clone().or_else(|| learned.clone()),
            resolver: deps.resolver.clone(),
            mx_cache: mx_cache.clone(),
            reacher: deps.reacher.clone(),
            hunter: deps.hunter.clone(),
            hunter_verify: deps.hunter_verify.clone(),
            providers: deps.providers.clone(),
            max_guesses: 3,
            max_extra: EXTRA_GUESSES.min(extra_left),
            now: now.clone(),
        };
        let r = find_person_email(&PersonInput { first: name.first.clone(), last: name.last.clone(), full_name: name.display.clone(), website_email, linkedin: p.linkedin.clone(), company_name: company.name.clone(), domain: Some(domain.clone()) }, &pd).await;
        budget -= r.cost_credits;
        spent += r.cost_credits;
        extra_left = extra_left.saturating_sub(r.extra_tried);
        if let Some(e) = &r.email {
            let accepted = e.source == "reacher" && e.pattern.is_some() && (e.status == "valid" || (e.status == "risky" && e.catch_all == Some(Some(false))));
            if pattern.is_none() && accepted && learned.as_ref().is_none_or(|l| Some(&l.pattern) != e.pattern.as_ref()) {
                learned = Some(InferredPattern { pattern: e.pattern.clone().unwrap_or_default(), confidence: if e.status == "valid" { 0.85 } else { 0.6 }, examples: vec![e.address.clone()], evidence: 1.0, conflicts: 0.0 });
            }
        }
        let model = p.source.as_deref() == Some("gliner") || p.source.as_deref() == Some("qwen");
        people.push(FoundPerson {
            name: name.display.clone(),
            first_name: name.first.clone(),
            last_name: name.last.clone(),
            role: p.role.clone(),
            seniority: p.seniority.clone().or_else(|| seniority_of(p.role.as_deref()).map(str::to_string)),
            linkedin: p.linkedin.clone(),
            linkedin_source: p.linkedin.as_ref().map(|_| "website".into()),
            linkedin_confidence: None,
            found_on: p.found_on.clone(),
            source: if p.source.as_deref() == Some("companies_house") || model { p.source.clone() } else { None },
            source_confidence: model.then(|| p.confidence.unwrap_or(0.5)),
            department: p.department.clone(),
            title_confidence: p.department.as_ref().map(|_| p.title_confidence.unwrap_or(0.5)),
            appointed_on: if p.source.as_deref() == Some("companies_house") { Some(p.appointed_on.clone().flatten()) } else { None },
            email: r.email,
            phone: r.phone,
            phone_check: None,
            log: r.log,
            cost_credits: r.cost_credits,
        });
    }

    // LinkedIn by web search: the company page first, then people the site didn't link (a failure stops the rest).
    let mut searches = 0.0;
    let mut search_budget = deps.search_budget;
    let has_company_page = facts["socials"].as_array().into_iter().flatten().any(|x| x["network"] == "linkedin" && js::test(ejs!("/company/", "i"), x["url"].as_str().unwrap_or("")));
    if let (Some(find), true, false) = (&deps.find_company_page, search_budget > 0.0, has_company_page) {
        let t1 = now();
        searches += 1.0;
        search_budget -= 1.0;
        match find(company.name.clone(), Some(domain.clone())).await {
            Ok(page) => {
                if let Some(pg) = &page {
                    if let Some(a) = facts["socials"].as_array_mut() {
                        a.push(json!({ "network": "linkedin", "url": pg }));
                    }
                }
                let ok = page.is_some();
                log.push(StepLog::new("web_search", ok, if ok { &["socials"] } else { &[] }, if ok { Some(0.7) } else { None }, 0.0, now() - t1).note(if ok { "Found the company's LinkedIn page by web search." } else { "No LinkedIn company page found." }));
            }
            Err(e) => {
                search_budget = 0.0;
                log.push(StepLog::new("web_search", false, &[], None, 0.0, now() - t1).error(msg300(&e)));
            }
        }
    }
    if let Some(find) = &deps.find_profile {
        let total = people.len();
        for (index, p) in people.iter_mut().enumerate() {
            if search_budget <= 0.0 {
                break;
            }
            if p.linkedin.is_some() {
                continue;
            }
            deps.progress("Looking up LinkedIn profiles", Some(&format!("{} ({} of {total})", p.name, index + 1)), Some(82.0 + ((index + 1) as f64 / total.max(1) as f64) * 12.0));
            let t1 = now();
            searches += 1.0;
            search_budget -= 1.0;
            match find(p.name.clone(), p.first_name.clone(), p.last_name.clone(), company.name.clone(), Some(domain.clone())).await {
                Ok(m) => {
                    if let Some(m) = &m {
                        p.linkedin = Some(m.url.clone());
                        p.linkedin_source = Some("search".into());
                        p.linkedin_confidence = Some(m.confidence);
                    }
                    let ok = m.is_some();
                    p.log.push(StepLog::new("web_search", ok, if ok { &["linkedin"] } else { &[] }, m.as_ref().map(|m| m.confidence), 0.0, now() - t1).note(if ok { "Likely LinkedIn profile, found by web search. Check before use." } else { "No matching LinkedIn profile found." }));
                }
                Err(e) => {
                    search_budget = 0.0;
                    p.log.push(StepLog::new("web_search", false, &[], None, 0.0, now() - t1).error(msg300(&e)));
                }
            }
        }
    }
    if deps.bc_batch.is_some() && deps.allow_paid && budget > 0.0 {
        let paid = paid_lookups(&mut people, company.name.as_deref(), &domain, budget, deps).await;
        spent += paid;
        budget -= paid;
    }
    let _ = budget;
    if deps.check_phones {
        for p in people.iter_mut() {
            let Some(ph) = p.phone.clone() else { continue };
            let v = phones::check_phone(&ph, region.as_deref());
            if v["valid"] == json!(true) {
                p.phone = sv(&v["e164"]);
                p.phone_check = Some(json!({ "valid": true, "display": v["display"], "type": v["type"] }));
            } else {
                p.phone_check = Some(json!({ "valid": false, "reason": v["reason"] }));
            }
        }
    }
    let mut sources = None;
    if let Some(run) = sources_run {
        deps.progress("Checking public records", Some("DNS, feeds, web archive, certificate logs, government awards, GitHub and Hacker News"), Some(96.0));
        if let Ok(s) = run.await {
            log.extend(s["log"].as_array().into_iter().flatten().map(StepLog::from_json));
            if let Some(dns) = s["dnsTools"].as_array() {
                facts["tech"] = Value::Array(merge_dns_tech(facts["tech"].as_array().map(Vec::as_slice).unwrap_or(&[]), dns));
            }
            if let Some(gh) = s["githubTech"].as_array() {
                facts["tech"] = Value::Array(merge_github_tech(facts["tech"].as_array().map(Vec::as_slice).unwrap_or(&[]), gh));
            }
            sources = Some(s);
        }
    }
    CompanyEnrichment { facts: Some(facts), pattern, company_email, people, log, cost_credits: spent, searches: Some(searches), hiring, registry, website_not_found: false, sources }
}

/// BetterContact for everyone still needing an email (or a phone), within what the budget covers at worst; charged
/// only for what came back, never twice for an earlier answer.
async fn paid_lookups(people: &mut [FoundPerson], company_name: Option<&str>, domain: &str, budget: f64, deps: &PeopleDeps) -> f64 {
    let email_cost = deps.paid_cost;
    let phone_cost = if deps.enrich_phone { deps.phone_cost } else { 0.0 };
    let mut requests: Vec<BcRequest> = Vec::new();
    let mut held = 0.0;
    for (i, p) in people.iter_mut().enumerate() {
        let Some(last) = p.last_name.clone() else { continue };
        if domain.is_empty() && company_name.is_none_or(str::is_empty) {
            continue;
        }
        let email = p.email.as_ref().is_none_or(|e| e.status != "valid");
        let phone = deps.enrich_phone && p.phone.is_none();
        if !email && !phone {
            continue;
        }
        let worst = (if email { email_cost } else { 0.0 }) + if phone { phone_cost } else { 0.0 };
        if held + worst > budget {
            p.log.push(StepLog::new("bettercontact", false, &[], None, 0.0, 0.0).note("Skipped: no paid credits left for lookups."));
            continue;
        }
        held += worst;
        requests.push(BcRequest {
            key: i.to_string(),
            email,
            phone,
            input: BcInput { first_name: p.first_name.clone(), last_name: last, company_name: company_name.map(str::to_string), company_domain: Some(domain.to_string()), linkedin_url: p.linkedin.clone() },
        });
    }
    if requests.is_empty() {
        return 0.0;
    }
    let n = requests.len();
    deps.progress("Paid lookups", Some(&format!("{n} {} at once with BetterContact", if n == 1 { "person" } else { "people" })), Some(95.0));
    let t0 = (deps.now)();
    let Some(batch) = &deps.bc_batch else { return 0.0 };
    let outcome = match batch(requests.clone()).await {
        Ok(o) => o,
        Err(e) => {
            for r in &requests {
                if let Some(p) = r.key.parse::<usize>().ok().and_then(|i| people.get_mut(i)) {
                    p.log.push(StepLog::new("bettercontact", false, &[], None, 0.0, (deps.now)() - t0).error(msg300(&e)));
                }
            }
            return 0.0;
        }
    };
    let mut spent = 0.0;
    for r in &requests {
        let Some(p) = r.key.parse::<usize>().ok().and_then(|i| people.get_mut(i)) else { continue };
        let ms = (deps.now)() - t0;
        if outcome.timed_out.contains(&r.key) {
            p.log.push(StepLog::new("bettercontact", false, &[], None, 0.0, ms).note("BetterContact didn't finish in time. Nothing was charged; the next enrichment reads its answer."));
            continue;
        }
        let Some(res) = outcome.results.get(&r.key) else { continue };
        let got_email = r.email && res.email.is_some() && res.email_status.as_deref().is_some_and(|s| s != "invalid");
        let got_phone = r.phone && res.phone.is_some();
        if got_email {
            let valid = res.email_status.as_deref() == Some("valid");
            p.email = Some(better(p.email.clone(), EmailFinding::new(res.email.as_deref().unwrap_or(""), res.email_status.as_deref().unwrap_or("risky"), "bettercontact", if valid { 0.9 } else { 0.6 })));
        }
        if got_phone {
            p.phone = res.phone.clone();
        }
        let charged = if res.cached { 0.0 } else { (if got_email { email_cost } else { 0.0 }) + if got_phone { phone_cost } else { 0.0 } };
        p.cost_credits += charged;
        spent += charged;
        let mut fields: Vec<&str> = Vec::new();
        if got_email {
            fields.extend(["email", "email_status"]);
        }
        if got_phone {
            fields.push("phone");
        }
        let note = if res.cached {
            "From an earlier BetterContact answer (already paid for).".to_string()
        } else if got_email || got_phone {
            format!("Found via {}.", res.provider.clone().unwrap_or_else(|| "BetterContact".into()))
        } else {
            "Nothing found.".into()
        };
        let confidence = got_email.then(|| if res.email_status.as_deref() == Some("valid") { 0.9 } else { 0.6 });
        p.log.push(StepLog::new("bettercontact", got_email || got_phone, &fields, confidence, charged, ms).note(note));
    }
    spent
}

/// Enrichment for a company with no website anywhere: open registries by name and place, the directors they list,
/// and a check of the company's own address.
pub async fn enrich_company_without_website(company: &CompanyIn, deps: &PeopleDeps) -> CompanyEnrichment {
    let now = deps.now.clone();
    let mut log = vec![StepLog::new("website", false, &[], None, 0.0, 0.0).note("Website not found: enriched from registries and what's already known.")];
    let registry = match &deps.find_facts {
        Some(f) => f(json!({ "name": company.name, "domain": null, "website": null, "country": company.country, "postcode": company.postcode, "city": company.city })).await.ok(),
        None => None,
    };
    if let Some(r) = &registry {
        log.extend(r["log"].as_array().into_iter().flatten().map(StepLog::from_json));
    }
    let mut people = Vec::new();
    for d in registry.as_ref().and_then(|r| r["directors"].as_array()).into_iter().flatten() {
        let Some(name) = split_name(d["name"].as_str().unwrap_or("")) else { continue };
        let role = sv(&d["role"]);
        people.push(FoundPerson {
            name: name.display,
            first_name: name.first,
            last_name: name.last,
            seniority: seniority_of(role.as_deref()).map(str::to_string),
            role,
            found_on: d["url"].as_str().unwrap_or("").into(),
            source: Some("companies_house".into()),
            appointed_on: Some(sv(&d["appointedOn"])),
            ..Default::default()
        });
    }
    let t0 = now();
    let company_email = match company.email.as_ref().filter(|e| !e.is_empty()) {
        Some(e) => {
            let c = check_email(e, &deps.resolver, &MxCache::default()).await;
            Some((e.to_lowercase(), c))
        }
        None => None,
    };
    if let Some((_, c)) = &company_email {
        log.push(StepLog::new("checks", c.status != "invalid", &["email_status"], None, 0.0, now() - t0).note(c.reason.clone()));
    }
    CompanyEnrichment { company_email, people, log, registry, website_not_found: true, ..Default::default() }
}
