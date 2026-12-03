//! One person's work email, cheapest first (packages/leads/src/waterfall.ts findPersonEmail over runWaterfall):
//! the address the site shows, the company's pattern, the free checks, Reacher (with the rarer patterns when the
//! server refuses every first guess clearly), Hunter's verifier and finder, then Tomba, Snov.io and People Data
//! Labs, each only while nothing verified is found. Stops at the first verified address. (The single-person
//! BetterContact step isn't here: enrichment uses the batch lookup after everyone's free steps, people.rs.)

use std::collections::HashSet;
use std::sync::Arc;

use super::emails::{candidate_emails, InferredPattern, PATTERNS};
use super::providers::FinderInput;
use super::reacher::ReacherFn;
use super::verify::{check_email, mail_domain_for, MxCache, MxResolver};
use super::{msg300, EmailFinding, Fut, NowFn, StepLog};

pub const EXTRA_GUESSES: usize = 9;

pub type FindFn = Arc<dyn Fn(FinderInput) -> Fut<Option<EmailFinding>> + Send + Sync>;
pub type VerifyFn = Arc<dyn Fn(String) -> Fut<Option<EmailFinding>> + Send + Sync>;

/// One finder after Hunter (EmailProviderStep).
#[derive(Clone)]
pub struct ProviderStep {
    pub source: String,
    pub name: String,
    pub find: FindFn,
    pub verify: Option<VerifyFn>,
}

pub struct PersonInput {
    pub first: String,
    pub last: Option<String>,
    pub full_name: String,
    pub website_email: Option<String>,
    pub linkedin: Option<String>,
    pub company_name: Option<String>,
    pub domain: Option<String>,
}

#[derive(Clone)]
pub struct PersonDeps {
    pub pattern: Option<InferredPattern>,
    pub resolver: MxResolver,
    pub mx_cache: Arc<MxCache>,
    pub reacher: Option<ReacherFn>,
    pub hunter: Option<FindFn>,
    pub hunter_verify: Option<VerifyFn>,
    pub providers: Vec<ProviderStep>,
    pub max_guesses: usize,
    pub max_extra: usize,
    pub now: NowFn,
}

pub struct PersonEmail {
    pub email: Option<EmailFinding>,
    pub phone: Option<String>,
    pub rejected: Vec<String>,
    pub log: Vec<StepLog>,
    pub cost_credits: f64,
    pub extra_tried: usize,
}

const RANK: fn(&str) -> i32 = |s| match s {
    "valid" => 3,
    "risky" => 2,
    "unverified" => 1,
    _ => 0,
};

/// The better of two findings: higher status, then higher confidence.
pub fn better(a: Option<EmailFinding>, b: EmailFinding) -> EmailFinding {
    match a {
        None => b,
        Some(a) => {
            if RANK(&b.status) > RANK(&a.status) || (RANK(&b.status) == RANK(&a.status) && b.confidence > a.confidence) {
                b
            } else {
                a
            }
        }
    }
}

struct Cand {
    address: String,
    pattern: Option<&'static str>,
    confidence: f64,
    source: &'static str,
}

fn plural_es(n: usize) -> &'static str {
    if n == 1 {
        ""
    } else {
        "es"
    }
}

pub async fn find_person_email(input: &PersonInput, deps: &PersonDeps) -> PersonEmail {
    let mut log: Vec<StepLog> = Vec::new();
    let mut cands: Vec<Cand> = Vec::new();
    let mut best: Option<EmailFinding> = None;
    let mut rejected: Vec<String> = Vec::new();
    let mut extra_tried = 0usize;
    let mut inconclusive: HashSet<String> = HashSet::new();
    let max_guesses = deps.max_guesses;
    let now = deps.now.clone();
    let done = |b: &Option<EmailFinding>| b.as_ref().is_some_and(|b| b.status == "valid");
    let mk = |source: &str, t: f64, ok: bool, fields: &[&str], confidence: Option<f64>, note: Option<String>| -> StepLog {
        let mut s = StepLog::new(source, ok, fields, confidence, 0.0, now() - t);
        s.note = note;
        s
    };

    // website
    if let Some(w) = input.website_email.as_ref().filter(|w| !w.is_empty()) {
        let t = now();
        cands.push(Cand { address: w.to_lowercase(), pattern: None, confidence: 0.8, source: "website" });
        log.push(mk("website", t, true, &["email"], Some(0.8), Some("Shown next to them on the company's website.".into())));
    }
    // pattern
    if !done(&best) && cands.is_empty() && input.domain.as_ref().is_some_and(|d| !d.is_empty()) && input.last.is_some() {
        let t = now();
        let site = input.domain.as_deref().unwrap_or("").to_lowercase();
        let site = site.strip_prefix("www.").unwrap_or(&site).to_string();
        let mail = mail_domain_for(&site, &deps.resolver, &deps.mx_cache).await;
        let guesses = candidate_emails(&input.first, input.last.as_deref(), &mail, deps.pattern.as_ref(), max_guesses);
        for (a, p, c) in &guesses {
            cands.push(Cand { address: a.clone(), pattern: Some(p), confidence: *c, source: "pattern" });
        }
        let moved = if mail != site { format!(" {site} takes no email, so addresses use {mail}.") } else { String::new() };
        let note = match &deps.pattern {
            Some(p) => format!("Built from the company's pattern {} (seen in {} address{}).", p.pattern, p.examples.len(), plural_es(p.examples.len())),
            None => "No pattern seen on the site; common patterns guessed.".into(),
        } + &moved;
        log.push(mk("pattern", t, !guesses.is_empty(), if guesses.is_empty() { &[] } else { &["email"] }, guesses.first().map(|g| g.2), Some(note)));
    }
    // checks
    if !done(&best) && !cands.is_empty() {
        let t = now();
        let mut kept = Vec::new();
        let mut first_reason: Option<String> = None;
        for c in cands.drain(..) {
            let check = check_email(&c.address, &deps.resolver, &deps.mx_cache).await;
            if first_reason.is_none() {
                first_reason = Some(check.reason.clone());
            }
            if check.status == "invalid" {
                rejected.push(c.address.clone());
                continue;
            }
            let status = if check.status == "risky" { "risky" } else { "unverified" };
            let mut f = EmailFinding::new(&c.address, status, c.source, c.confidence);
            f.pattern = c.pattern.map(str::to_string);
            f.checks = Some(check.checks_json());
            best = Some(better(best, f));
            kept.push(c);
        }
        cands = kept;
        log.push(mk("checks", t, !cands.is_empty(), if cands.is_empty() { &[] } else { &["email_status"] }, best.as_ref().map(|b| b.confidence), first_reason));
    }
    // reacher
    if let (false, Some(reacher)) = (done(&best), deps.reacher.as_ref().filter(|_| !cands.is_empty())) {
        let t = now();
        let mut tried: Vec<String> = Vec::new();
        let mut catch_all = false;
        let mut all_refused = true;
        let mut failed: Option<String> = None;
        'run: {
            for c in cands.iter().take(max_guesses) {
                let v = match reacher(c.address.clone()).await {
                    Ok(v) => v,
                    Err(e) => {
                        failed = Some(e);
                        break 'run;
                    }
                };
                tried.push(format!("{}: {}", c.address, v.reachable));
                if v.catch_all == Some(true) {
                    catch_all = true;
                }
                if v.status != "invalid" {
                    all_refused = false;
                }
                if v.status != "invalid" && v.status != "valid" && (v.catch_all == Some(true) || v.status == "unknown") {
                    inconclusive.insert(c.address.clone());
                }
                if v.status == "invalid" {
                    rejected.push(c.address.clone());
                    if best.as_ref().is_some_and(|b| b.address == c.address) {
                        best = None;
                    }
                    continue;
                }
                let status = if v.status == "unknown" { "unverified".to_string() } else { v.status.clone() };
                let confidence = if v.status == "valid" { 0.95 } else if v.status == "risky" { c.confidence.max(0.5) } else { c.confidence };
                let mut f = EmailFinding::new(&c.address, &status, if c.source == "website" { "website" } else { "reacher" }, confidence);
                f.pattern = c.pattern.map(str::to_string);
                f.catch_all = Some(v.catch_all);
                best = if best.as_ref().is_some_and(|b| rejected.contains(&b.address)) { Some(f) } else { Some(better(best, f)) };
                if v.status == "valid" || v.catch_all == Some(true) || (v.status == "risky" && v.catch_all == Some(false)) {
                    break;
                }
            }
            let guessed: Vec<&Cand> = cands.iter().filter(|c| c.source == "pattern").collect();
            let need = best.as_ref().is_none_or(|b| b.status == "unverified" || rejected.contains(&b.address));
            if deps.max_extra > 0 && all_refused && !catch_all && !guessed.is_empty() && input.last.is_some() && need {
                let a = &guessed[0].address;
                let domain = a[a.rfind('@').map(|i| i + 1).unwrap_or(0)..].to_string();
                let done_set: HashSet<String> = rejected.iter().cloned().chain(cands.iter().map(|c| c.address.clone())).collect();
                let more: Vec<(String, &'static str, f64)> = candidate_emails(&input.first, input.last.as_deref(), &domain, None, PATTERNS.len()).into_iter().filter(|g| !done_set.contains(&g.0)).take(deps.max_extra).collect();
                for (addr, pattern, _) in more {
                    extra_tried += 1;
                    let v = match reacher(addr.clone()).await {
                        Ok(v) => v,
                        Err(e) => {
                            failed = Some(e);
                            break 'run;
                        }
                    };
                    tried.push(format!("{addr}: {}", v.reachable));
                    if v.catch_all == Some(true) {
                        catch_all = true;
                    }
                    if v.status != "invalid" && v.status != "valid" && (v.catch_all == Some(true) || v.status == "unknown") {
                        inconclusive.insert(addr.clone());
                    }
                    if v.status == "invalid" {
                        rejected.push(addr);
                        continue;
                    }
                    let mut f = EmailFinding::new(&addr, if v.status == "unknown" { "unverified" } else { &v.status }, "reacher", if v.status == "valid" { 0.95 } else { 0.6 });
                    f.pattern = Some(pattern.into());
                    f.catch_all = Some(v.catch_all);
                    best = Some(f);
                    break;
                }
                if best.as_ref().is_some_and(|b| rejected.contains(&b.address)) {
                    best = None;
                }
            }
        }
        match failed {
            Some(e) => log.push(StepLog::new("reacher", false, &[], None, 0.0, now() - t).error(msg300(&e))),
            None => {
                let note = format!("{}{}", if catch_all { "The mail server accepts every address (catch-all). " } else { "" }, tried.join("; "));
                log.push(mk("reacher", t, best.as_ref().is_some_and(|b| b.status == "valid"), if best.is_some() { &["email", "email_status"] } else { &[] }, best.as_ref().map(|b| b.confidence), Some(note)));
            }
        }
    }
    // hunter_verify
    let settle_candidate = |best: &Option<EmailFinding>, rejected: &[String], inconclusive: &HashSet<String>| best.as_ref().is_some_and(|b| b.status != "valid" && inconclusive.contains(&b.address) && !rejected.contains(&b.address));
    if let (false, Some(hv)) = (done(&best), deps.hunter_verify.as_ref().filter(|_| settle_candidate(&best, &rejected, &inconclusive))) {
        let t = now();
        let prev = best.clone().unwrap_or_default();
        let address = prev.address.clone();
        match hv(address.clone()).await {
            None => log.push(mk("hunter_verify", t, false, &[], None, Some("Hunter couldn't check it this time (monthly credits used or Hunter refused).".into()))),
            Some(v) if v.status == "invalid" => {
                rejected.push(address.clone());
                best = None;
                log.push(mk("hunter_verify", t, false, &[], None, Some(format!("Hunter reports {address} as undeliverable (provider-reported)."))));
            }
            Some(v) => {
                if v.status == "valid" || (v.status == "risky" && prev.status == "unverified") {
                    let ca = match &v.catch_all {
                        Some(Some(x)) => Some(*x),
                        _ => prev.catch_all.flatten(),
                    };
                    best = Some(EmailFinding { status: v.status.clone(), source: "hunter".into(), confidence: prev.confidence.max(v.confidence), catch_all: Some(ca), ..prev.clone() });
                }
                let word = if v.status == "risky" { if v.catch_all == Some(Some(true)) { "accept-all".to_string() } else { "risky".into() } } else { v.status.clone() };
                log.push(mk("hunter_verify", t, v.status == "valid", &["email_status"], Some(v.confidence), Some(format!("Hunter reports {address} as {word} (provider-reported)."))));
            }
        }
    }
    // hunter
    if let (false, Some(h)) = (done(&best), deps.hunter.as_ref().filter(|_| input.domain.as_ref().is_some_and(|d| !d.is_empty()))) {
        let t = now();
        let domain = input.domain.as_deref().unwrap_or("").to_lowercase();
        let domain = domain.strip_prefix("www.").unwrap_or(&domain).to_string();
        match h(FinderInput { domain, first: input.first.clone(), last: input.last.clone(), full_name: input.full_name.clone(), company_name: None }).await {
            None => log.push(mk("hunter", t, false, &[], None, Some("Hunter has no address for them (provider-reported).".into()))),
            Some(f) if f.status == "invalid" => {
                rejected.push(f.address.clone());
                if best.as_ref().is_some_and(|b| b.address == f.address) {
                    best = None;
                }
                log.push(mk("hunter", t, false, &[], None, Some(format!("Hunter reports {} as undeliverable (provider-reported).", f.address))));
            }
            Some(f) => {
                let note = format!("Found by Hunter: {}, {} (provider-reported).", f.address, f.status);
                let (ok, c) = (f.status == "valid", f.confidence);
                best = Some(better(best, f));
                log.push(mk("hunter", t, ok, &["email", "email_status"], Some(c), Some(note)));
            }
        }
    }
    // tomba, snov, pdl (and their verifiers)
    for p in &deps.providers {
        if let Some(verify) = &p.verify {
            let when = best.as_ref().is_some_and(|b| b.status != "valid" && b.status != "invalid" && inconclusive.contains(&b.address) && !rejected.contains(&b.address));
            if !done(&best) && when {
                let t = now();
                let address = best.as_ref().map(|b| b.address.clone()).unwrap_or_default();
                let src = format!("{}_verify", p.source);
                match verify(address.clone()).await {
                    None => log.push(mk(&src, t, false, &[], None, Some(format!("{} couldn't check it this time (monthly credits used or it refused).", p.name)))),
                    Some(v) if v.status == "invalid" => {
                        rejected.push(address.clone());
                        best = None;
                        log.push(mk(&src, t, false, &[], None, Some(format!("{} reports {address} as undeliverable (provider-reported).", p.name))));
                    }
                    Some(v) => {
                        if v.status == "valid" {
                            if let Some(b) = best.as_mut() {
                                b.status = "valid".into();
                                b.source = p.source.clone();
                                b.confidence = b.confidence.max(v.confidence);
                            }
                        }
                        let word = if v.status == "risky" { if v.catch_all == Some(Some(true)) { "accept-all".to_string() } else { "risky".into() } } else { v.status.clone() };
                        log.push(mk(&src, t, v.status == "valid", if v.status == "valid" { &["email_status"] } else { &[] }, Some(v.confidence), Some(format!("{} reports {address} as {word} (provider-reported).", p.name))));
                    }
                }
            }
        }
        if !done(&best) && input.domain.as_ref().is_some_and(|d| !d.is_empty()) {
            let t = now();
            let domain = input.domain.as_deref().unwrap_or("").to_lowercase();
            let domain = domain.strip_prefix("www.").unwrap_or(&domain).to_string();
            match (p.find)(FinderInput { domain, first: input.first.clone(), last: input.last.clone(), full_name: input.full_name.clone(), company_name: input.company_name.clone() }).await {
                None => log.push(mk(&p.source, t, false, &[], None, Some(format!("{} has no address for them (provider-reported).", p.name)))),
                Some(f) if f.status == "invalid" || rejected.contains(&f.address) => {
                    if !rejected.contains(&f.address) {
                        rejected.push(f.address.clone());
                    }
                    if best.as_ref().is_some_and(|b| b.address == f.address) {
                        best = None;
                    }
                    log.push(mk(&p.source, t, false, &[], None, Some(format!("{} reports {} as undeliverable (provider-reported).", p.name, f.address))));
                }
                Some(f) => {
                    let note = format!("Found by {}: {}, {} (provider-reported).", p.name, f.address, f.status);
                    let (ok, c) = (f.status == "valid", f.confidence);
                    best = Some(better(best, f));
                    log.push(mk(&p.source, t, ok, &["email", "email_status"], Some(c), Some(note)));
                }
            }
        }
    }
    PersonEmail { email: best, phone: None, rejected, log, cost_credits: 0.0, extra_tried }
}
