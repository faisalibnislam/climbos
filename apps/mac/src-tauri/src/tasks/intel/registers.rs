//! The national registers' readings for the register watch (1.1.02): Norway's Brønnøysund (brreg.ts), France's
//! Recherche d'entreprises (recherche-entreprises.ts), Finland's PRH (prh.ts) and Australia's ABN Lookup (abr.ts),
//! and registry-match.ts's `officerHash` and `registerChanges` (status, registered address and officer roles against
//! last week's reading; holders hashed, never kept). Only what the watch reads is here; the lookups by name are the
//! enrichment's.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::filings::{encode_component, fold};
use super::signals::SignalDraft;
use super::watch_http::{search_params, SourceClient, SourceError, SourceInfo, SourceReq};
use super::{cmp16, cut, len16, strings, trim};
use crate::js_re;

pub const NATIONAL_REGISTERS: [&str; 4] = ["brreg", "recherche_entreprises", "prh", "abr"];
/// The platform switch of each register (intel-sources.ts REGISTER_SETTING).
pub const REGISTER_SETTING: [(&str, &str); 4] = [("brreg", "source_registry_no"), ("recherche_entreprises", "source_registry_fr"), ("prh", "source_registry_fi"), ("abr", "source_registry_au")];

pub fn register_name(r: &str) -> &'static str {
    match r {
        "brreg" => "Brønnøysund",
        "recherche_entreprises" => "French register",
        "prh" => "PRH",
        _ => "ABN Lookup",
    }
}

const fn info(name: &'static str) -> SourceInfo {
    SourceInfo { name, requests: 1.0, per_ms: 1_000.0, attempts: 3, base_ms: 2_000.0, max_wait_ms: 30_000.0 }
}

pub fn register_info(r: &str) -> SourceInfo {
    match r {
        "brreg" => info("Brønnøysund Register Centre"),
        "recherche_entreprises" => info("Recherche d'entreprises (France)"),
        "prh" => info("Finnish Patent and Registration Office (PRH)"),
        _ => info("ABN Lookup (Australian Business Register)"),
    }
}

/// What a register says about a company today (registry-match.ts RegisterReading).
#[derive(Debug, Clone, PartialEq)]
pub struct RegisterReading {
    pub status: Option<String>,
    pub closing: bool,
    pub address: Option<String>,
    pub officers: Option<Vec<String>>,
    pub url: String,
}

impl RegisterReading {
    pub fn to_json(&self) -> Value {
        json!({ "status": self.status, "closing": self.closing, "address": self.address, "officers": self.officers, "url": self.url })
    }
    pub fn from_json(v: &Value) -> Self {
        RegisterReading {
            status: v["status"].as_str().map(str::to_string),
            closing: v["closing"].as_bool().unwrap_or(false),
            address: v["address"].as_str().map(str::to_string),
            officers: v["officers"].as_array().map(|_| strings(&v["officers"])),
            url: v["url"].as_str().unwrap_or("").to_string(),
        }
    }
}

/// A person's name as a short one-way hash with the company's register number.
pub fn officer_hash(register_id: &str, name: &str) -> String {
    let n = fold(name).to_lowercase();
    let n = js_re!(r"[^a-z]+").replace_all(&n, " ");
    let n = trim(&n);
    let digest = Sha256::digest(format!("{register_id}\u{0}{n}").as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect::<String>()[..16].to_string()
}

fn title_case(s: &str) -> String {
    js_re!(r"(^|[\s'-])(\p{L})").replace_all(&s.to_lowercase(), |c: &regex::Captures| format!("{}{}", &c[1], c[2].to_uppercase())).into_owned()
}

fn sorted(mut v: Vec<String>) -> Vec<String> {
    v.sort_by(|a, b| cmp16(a, b));
    v.dedup();
    v
}

fn joined(parts: &[Option<String>], sep: &str) -> String {
    parts.iter().flatten().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(sep)
}

fn s(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string)
}

fn truthy(v: &Value) -> bool {
    !matches!(v, Value::Null | Value::Bool(false)) && v != &json!("") && v != &json!(0)
}

// ---------------------------------------------------------------- Brønnøysund

pub const BRREG_API: &str = "https://data.brreg.no/enhetsregisteret/api";

pub fn brreg_url(orgnr: &str) -> String {
    format!("https://virksomhet.brreg.no/nb/oppslag/enheter/{}", encode_component(orgnr))
}

pub fn brreg_status(u: &Value) -> (&'static str, bool) {
    if truthy(&u["slettedato"]) {
        ("Deleted", true)
    } else if truthy(&u["konkurs"]) {
        ("Bankrupt", true)
    } else if truthy(&u["underTvangsavviklingEllerTvangsopplosning"]) {
        ("Compulsory winding up", true)
    } else if truthy(&u["underAvvikling"]) {
        ("Being wound up", true)
    } else {
        ("Active", false)
    }
}

/// Roles held now, "CODE:hash of the holder", sorted.
pub fn brreg_officers(body: &Value, orgnr: &str) -> Vec<String> {
    let mut out = Vec::new();
    for g in body["rollegrupper"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        for r in g["roller"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
            let Some(code) = r["type"]["kode"].as_str().filter(|c| !c.is_empty()) else { continue };
            if truthy(&r["fratraadt"]) || truthy(&r["avregistrert"]) {
                continue;
            }
            let n = &r["person"]["navn"];
            let holder = if truthy(n) {
                joined(&[s(&n["fornavn"]), s(&n["mellomnavn"]), s(&n["etternavn"])], " ")
            } else {
                s(&r["enhet"]["organisasjonsnummer"]).or_else(|| r["enhet"]["navn"].as_array().map(|_| strings(&r["enhet"]["navn"]).join(" "))).unwrap_or_default()
            };
            if trim(&holder).is_empty() {
                continue;
            }
            out.push(format!("{code}:{}", officer_hash(orgnr, &holder)));
        }
    }
    sorted(out)
}

pub fn brreg_role(code: &str) -> String {
    match code {
        "DAGL" => "CEO (daglig leder)",
        "LEDE" => "Chair of the board",
        "NEST" => "Deputy chair",
        "MEDL" => "Board member",
        "VARA" => "Deputy board member",
        "REVI" => "Auditor",
        "REGN" => "Accountant",
        "KONT" => "Contact person",
        "DTPR" | "DTSO" => "Partner",
        "INNH" => "Owner",
        "FFØR" => "Business manager",
        _ => return code.to_string(),
    }
    .into()
}

pub fn brreg_reading(u: &Value, officers: Option<Vec<String>>) -> RegisterReading {
    let a = if u["forretningsadresse"].is_null() { &u["postadresse"] } else { &u["forretningsadresse"] };
    let (status, closing) = brreg_status(u);
    let address = if truthy(a) {
        let first = joined(&[s(&a["postnummer"]), s(&a["poststed"]).filter(|p| !p.is_empty()).map(|p| title_case(&p))], " ");
        let all = joined(&[Some(first), s(&a["landkode"])], ", ");
        (!all.is_empty()).then_some(all)
    } else {
        None
    };
    RegisterReading { status: Some(status.into()), closing, address, officers, url: brreg_url(u["organisasjonsnummer"].as_str().unwrap_or("")) }
}

pub async fn brreg_read(client: &SourceClient, orgnr: &str) -> Result<Option<RegisterReading>, SourceError> {
    if !js_re!(r"^\d{9}$").is_match(orgnr) {
        return Ok(None);
    }
    let (status, body, _) = client.json(&SourceReq::get(format!("{BRREG_API}/enheter/{orgnr}")).ok(&[404, 410])).await?;
    if status == 410 {
        return Ok(Some(RegisterReading { status: Some("Deleted".into()), closing: true, address: None, officers: None, url: brreg_url(orgnr) }));
    }
    let Some(unit) = body.filter(truthy) else { return Ok(None) };
    let (_, roles, _) = client.json(&SourceReq::get(format!("{BRREG_API}/enheter/{orgnr}/roller")).ok(&[404])).await?;
    Ok(Some(brreg_reading(&unit, roles.filter(truthy).map(|r| brreg_officers(&r, orgnr)))))
}

// ---------------------------------------------------------------- Recherche d'entreprises

pub const RECHERCHE_API: &str = "https://recherche-entreprises.api.gouv.fr";

pub fn annuaire_url(siren: &str) -> String {
    format!("https://annuaire-entreprises.data.gouv.fr/entreprise/{}", encode_component(siren))
}

pub fn recherche_officers(r: &Value) -> Vec<String> {
    let siren = r["siren"].as_str().unwrap_or("");
    let mut out = Vec::new();
    for d in r["dirigeants"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let role = trim(d["qualite"].as_str().unwrap_or("")).to_string();
        let holder = if d["type_dirigeant"].as_str() == Some("personne morale") {
            s(&d["siren"]).or_else(|| s(&d["denomination"])).unwrap_or_default()
        } else {
            joined(&[s(&d["prenoms"]), s(&d["nom"])], " ")
        };
        if role.is_empty() || trim(&holder).is_empty() || js_re!(r"PROT[ÉE]G[ÉE]", i).is_match(&holder) {
            continue;
        }
        out.push(format!("{}:{}", cut(&role.replace(':', " "), 60), officer_hash(siren, &holder)));
    }
    sorted(out)
}

pub fn recherche_reading(r: &Value) -> RegisterReading {
    let closing = r["etat_administratif"].as_str() == Some("C");
    let siege = &r["siege"];
    let address = joined(&[s(&siege["code_postal"]), s(&siege["libelle_commune"]).filter(|c| !c.is_empty()).map(|c| title_case(&c))], " ");
    RegisterReading {
        status: Some(if closing { "Ceased" } else { "Active" }.into()),
        closing,
        address: (!address.is_empty()).then_some(address),
        officers: truthy(&r["dirigeants"]).then(|| recherche_officers(r)),
        url: annuaire_url(r["siren"].as_str().unwrap_or("")),
    }
}

pub async fn recherche_read(client: &SourceClient, siren: &str) -> Result<Option<RegisterReading>, SourceError> {
    if !js_re!(r"^\d{9}$").is_match(siren) {
        return Ok(None);
    }
    let (_, body, _) = client.json(&SourceReq::get(format!("{RECHERCHE_API}/search?{}", search_params(&[("q", siren), ("per_page", "1")])))).await?;
    let found = body.as_ref().and_then(|b| b["results"].as_array()).and_then(|a| a.iter().find(|x| x["siren"].as_str() == Some(siren)).cloned());
    Ok(found.filter(|r| !truthy(&r["opposition_diffusion_commerciale"])).map(|r| recherche_reading(&r)))
}

// ---------------------------------------------------------------- PRH (Finland)

pub const PRH_API: &str = "https://avoindata.prh.fi/opendata-ytj-api/v3";

pub fn ytj_url(id: &str) -> String {
    format!("https://tietopalvelu.ytj.fi/yritys/{}", encode_component(id))
}

pub fn prh_status(c: &Value) -> (&'static str, bool) {
    let situation = c["companySituations"].as_array().and_then(|a| {
        a.iter().find_map(|x| {
            if truthy(&x["endDate"]) {
                return None;
            }
            match x["type"].as_str() {
                Some("SANE") => Some("Restructuring"),
                Some("SELTILA") => Some("Liquidation"),
                Some("KONK") => Some("Bankruptcy"),
                _ => None,
            }
        })
    });
    if let Some(s) = situation {
        return (s, true);
    }
    if c["status"].as_str() == Some("5") {
        return ("Business ID invalidated", true);
    }
    match c["tradeRegisterStatus"].as_str() {
        Some("2") => ("Removed from register", true),
        Some("4") => ("Ceased", true),
        _ => ("Registered", false),
    }
}

pub fn prh_reading(c: &Value) -> RegisterReading {
    let (status, closing) = prh_status(c);
    let addrs = c["addresses"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let a = addrs.iter().find(|x| x["type"].as_f64() == Some(1.0)).or(addrs.first());
    let (postcode, city) = match a {
        None => (None, None),
        Some(a) => {
            let offices = a["postOffices"].as_array().map(Vec::as_slice).unwrap_or(&[]);
            let city = offices.iter().find(|p| p["languageCode"].as_str() == Some("1")).or(offices.first()).and_then(|p| s(&p["city"]));
            (s(&a["postCode"]), city.filter(|c| !c.is_empty()).map(|c| title_case(&c)))
        }
    };
    let address = joined(&[postcode, city], " ");
    RegisterReading { status: Some(status.into()), closing, address: (!address.is_empty()).then_some(address), officers: None, url: ytj_url(c["businessId"]["value"].as_str().unwrap_or("")) }
}

pub async fn prh_read(client: &SourceClient, id: &str) -> Result<Option<RegisterReading>, SourceError> {
    if !js_re!(r"^\d{7}-\d$").is_match(id) {
        return Ok(None);
    }
    let (_, body, _) = client.json(&SourceReq::get(format!("{PRH_API}/companies?{}", search_params(&[("businessId", id)]))).ok(&[404])).await?;
    let found = body.as_ref().and_then(|b| b["companies"].as_array()).and_then(|a| a.iter().find(|x| x["businessId"]["value"].as_str() == Some(id)).cloned());
    Ok(found.map(|c| prh_reading(&c)))
}

// ---------------------------------------------------------------- ABN Lookup (Australia)

pub const ABR_JSON: &str = "https://abr.business.gov.au/json";

pub fn abn_url(abn: &str) -> String {
    format!("https://abr.business.gov.au/ABN/View?abn={}", encode_component(abn))
}

/// The JSON inside "callback({...})".
pub fn unwrap_jsonp(text: &str) -> Result<Value, SourceError> {
    let s = trim(text);
    let json = match (s.find('('), s.rfind(')')) {
        (Some(o), Some(c)) if c > o => &s[o + 1..c],
        _ => s,
    };
    serde_json::from_str(json).map_err(|_| SourceError::new("ABN Lookup sent an answer that couldn't be read."))
}

fn check_message(body: &Value) -> Result<(), SourceError> {
    let m = trim(body["Message"].as_str().unwrap_or(""));
    if m.is_empty() {
        return Ok(());
    }
    if js_re!(r"guid", i).is_match(m) {
        return Err(SourceError { message: "ABN Lookup refused the GUID.".into(), status: Some(403), refused: true });
    }
    if js_re!(r"no records? found|not found", i).is_match(m) {
        return Ok(());
    }
    Err(SourceError::new(format!("ABN Lookup: {}", cut(m, 120))))
}

pub fn abr_reading(d: &Value) -> RegisterReading {
    let status = trim(d["AbnStatus"].as_str().unwrap_or("")).to_string();
    let (status, closing) = if status.is_empty() { ("Unknown".to_string(), false) } else { (status.clone(), js_re!(r"cancel", i).is_match(&status)) };
    let address = joined(&[s(&d["AddressState"]), s(&d["AddressPostcode"])], " ");
    RegisterReading { status: Some(status), closing, address: (!address.is_empty()).then_some(address), officers: None, url: abn_url(d["Abn"].as_str().unwrap_or("")) }
}

pub async fn abr_read(client: &SourceClient, abn: &str, guid: &str) -> Result<Option<RegisterReading>, SourceError> {
    if !js_re!(r"^\d{11}$").is_match(abn) {
        return Ok(None);
    }
    let mut req = SourceReq::get(format!("{ABR_JSON}/AbnDetails.aspx?{}", search_params(&[("abn", abn), ("callback", "c"), ("guid", guid)])));
    req.accept = Some("application/javascript, text/javascript, */*".into());
    let res = client.request(&req).await?;
    let body = unwrap_jsonp(&res.body)?;
    check_message(&body)?;
    Ok(truthy(&body["Abn"]).then(|| abr_reading(&body)))
}

// ---------------------------------------------------------------- changes between two readings

pub struct ChangeOpts<'a> {
    pub source: &'a str,
    pub register: &'a str,
    pub register_id: &'a str,
    pub at: &'a str,
    /// Plain names for Norway's role codes.
    pub brreg_roles: bool,
}

/// `o.slice(0, o.lastIndexOf(":"))`.
fn role_of(o: &str) -> String {
    match o.rfind(':') {
        Some(i) => o[..i].to_string(),
        None => cut(o, len16(o).saturating_sub(1)),
    }
}

/// Registry signals between two readings: status, registered address, officers joining or leaving (roles only).
/// Nothing on the first reading.
pub fn register_changes(prev: Option<&RegisterReading>, next: &RegisterReading, o: &ChangeOpts) -> Vec<SignalDraft> {
    let Some(prev) = prev else { return vec![] };
    let mut out = Vec::new();
    let day: String = o.at.chars().take(10).collect();
    let base = |kind: &str, title: String, reason: String, detail: Value, strength: f64, key: String| {
        let mut s = SignalDraft::new(kind, cut(&title, 300), detail);
        s.reason = Some(cut(&reason, 200));
        s.strength = Some(strength);
        s.event_at = Some(o.at.to_string());
        s.source = Some(o.source.to_string());
        s.source_url = Some(next.url.clone());
        s.dedupe_key = Some(key);
        s
    };
    if let (Some(n), Some(p)) = (next.status.as_deref().filter(|x| !x.is_empty()), prev.status.as_deref().filter(|x| !x.is_empty())) {
        if n != p {
            out.push(base(
                "registry",
                format!("{}: status changed from {p} to {n}", o.register),
                if next.closing { format!("Register status: {n}") } else { format!("Register status changed to {n}") },
                json!({ "change": "status", "from": p, "to": n, "closing": next.closing, "register": o.register, "register_id": o.register_id }),
                if next.closing { 0.6 } else { 0.3 },
                format!("registry:{}:status:{}:{day}", o.source, cut(&n.to_lowercase(), 60)),
            ));
        }
    }
    if let (Some(n), Some(p)) = (next.address.as_deref().filter(|x| !x.is_empty()), prev.address.as_deref().filter(|x| !x.is_empty())) {
        if n != p {
            out.push(base(
                "registry",
                format!("{}: registered address moved to {n}", o.register),
                format!("Registered office moved to {n}"),
                json!({ "change": "address", "from": p, "to": n, "register": o.register, "register_id": o.register_id }),
                0.4,
                format!("registry:{}:address:{}", o.source, cut(&n.to_lowercase(), 120)),
            ));
        }
    }
    if let (Some(now), Some(before)) = (&next.officers, &prev.officers) {
        let label = |r: &str| if o.brreg_roles { brreg_role(r) } else { r.to_string() };
        let joined: Vec<&String> = now.iter().filter(|x| !before.contains(x)).collect();
        let left: Vec<&String> = before.iter().filter(|x| !now.contains(x)).collect();
        let reshuffle = before.len() >= 3 && joined.len() >= before.len() && left.len() >= before.len();
        if !reshuffle {
            let summary = |list: &[&String]| {
                let mut counts: Vec<(String, usize)> = Vec::new();
                for x in list {
                    let l = label(&role_of(x));
                    match counts.iter_mut().find(|(r, _)| *r == l) {
                        Some(c) => c.1 += 1,
                        None => counts.push((l, 1)),
                    }
                }
                counts.into_iter().map(|(r, n)| if n > 1 { format!("{n} × {r}") } else { r }).collect::<Vec<_>>().join(", ")
            };
            let key = |list: &[&String]| {
                let mut v: Vec<String> = list.iter().map(|x| x.to_string()).collect();
                v.sort_by(|a, b| cmp16(a, b));
                cut(&v.join("|"), 240)
            };
            if !joined.is_empty() {
                let sm = summary(&joined);
                out.push(base(
                    "leadership",
                    format!("{}: new {sm}", o.register),
                    format!("New officer at the register: {sm}"),
                    json!({ "change": "officers_joined", "roles": joined.iter().map(|x| role_of(x)).collect::<Vec<_>>(), "register": o.register, "register_id": o.register_id }),
                    0.6,
                    format!("registry:{}:joined:{}", o.source, key(&joined)),
                ));
            }
            if !left.is_empty() {
                let sm = summary(&left);
                out.push(base(
                    "leadership",
                    format!("{}: {sm} left", o.register),
                    format!("Officer left, per the register: {sm}"),
                    json!({ "change": "officers_left", "roles": left.iter().map(|x| role_of(x)).collect::<Vec<_>>(), "register": o.register, "register_id": o.register_id }),
                    0.5,
                    format!("registry:{}:left:{}", o.source, key(&left)),
                ));
            }
        }
    }
    out
}
