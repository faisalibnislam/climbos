//! The update check (packages/plan/src/ai/manager/updates.ts; at most daily, plus "Check now"): asks Hugging Face for
//! each pinned repository's newest commit and, when a model file changed, makes a candidate with the new pin (every
//! file with its size and SHA-256); and searches the watched families (families.rs) for models the catalogue doesn't
//! have. Candidates are only found here: the manager downloads them to staging, checks their checksums and gates
//! them before anything switches (decide.rs).

use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use crate::models::catalog::{catalog, short_version, version_key, HfRef};
use crate::query::BoxFut;

use super::core::{CheckModel, UpdateCheck, UpdateChecker};
use super::decide::to_fixed;
use super::families::{allowed_licences, label_of, model_families, name_of, params_of, tier_for, ModelFamily};
use super::hf::{HfClient, HfError, HfFetch, HfFile, ReqwestHf};
use super::types::{Candidate, Pin, PinFile};

/// Roles a Mac can check on its own today: the language models, through the AI features' labelled cases.
pub fn gated_roles() -> &'static [String] {
    &catalog().gated_roles
}

fn gated(role: &str) -> bool {
    gated_roles().iter().any(|r| r == role)
}

/// The update check against Hugging Face, for the manager (core.rs `UpdateChecker`).
pub struct HfUpdates {
    pub hf: HfClient,
    pub families: Vec<ModelFamily>,
    /// New repositories looked at per family, newest first.
    pub per_family: usize,
}

impl HfUpdates {
    /// Over any fetch (tests pass canned answers), watching every family.
    pub fn new(fetch: Arc<dyn HfFetch>) -> HfUpdates {
        HfUpdates { hf: HfClient::new(fetch), families: model_families().to_vec(), per_family: 3 }
    }

    /// The app's: huggingface.co through reqwest, 20 seconds per request.
    pub fn app() -> Result<HfUpdates, String> {
        Ok(HfUpdates::new(Arc::new(ReqwestHf::new(Duration::from_secs(20))?)))
    }

    pub fn with_families(mut self, families: Vec<ModelFamily>) -> HfUpdates {
        self.families = families;
        self
    }
}

impl UpdateChecker for HfUpdates {
    fn check<'a>(&'a self, models: Vec<CheckModel>, known: &'a BTreeMap<String, Candidate>, now: &'a str) -> BoxFut<'a, UpdateCheck> {
        Box::pin(async move { check_for_updates(&self.hf, &models, known, &self.families, now, self.per_family).await })
    }
}

fn lookup<'f>(files: &'f [HfFile], path: &str) -> Option<&'f HfFile> {
    files.iter().find(|f| f.path == path)
}

fn joined(files: &[&PinFile]) -> String {
    files.iter().map(|f| f.hf.file.as_str()).collect::<Vec<_>>().join(", ")
}

/// checkForUpdates: pinned repositories' newer commits, then the families' new models. Errors are collected, never
/// thrown; `requests` counts each model, files and search call as the TypeScript does.
pub async fn check_for_updates(hf: &HfClient, models: &[CheckModel], known: &BTreeMap<String, Candidate>, families: &[ModelFamily], now: &str, per_family: usize) -> UpdateCheck {
    let mut out = UpdateCheck::default();
    let known_repo_shas: HashSet<String> = known.values().map(|c| format!("{}@{}", c.repo, c.pin.revision)).collect();

    // 1. Newer commits of the pinned repositories (in the order they first appear).
    let mut by_repo: Vec<(String, Vec<&CheckModel>)> = vec![];
    for m in models {
        let Some(repo) = m.pin.files.first().map(|f| f.hf.repo.clone()).filter(|r| !r.is_empty()) else { continue };
        match by_repo.iter_mut().find(|(r, _)| *r == repo) {
            Some((_, v)) => v.push(m),
            None => by_repo.push((repo, vec![m])),
        }
    }
    for (repo, group) in &by_repo {
        out.requests += 1;
        let info = match hf.model(repo).await {
            Ok(i) => i,
            Err(e) => {
                out.errors.push(e.0);
                continue;
            }
        };
        for m in group {
            if info.sha == m.pin.revision || known_repo_shas.contains(&format!("{repo}@{}", info.sha)) {
                continue;
            }
            out.requests += 1;
            let paths: Vec<String> = m.pin.files.iter().map(|f| f.hf.file.clone()).collect();
            let files = match hf.files(repo, &info.sha, &paths).await {
                Ok(f) => f,
                Err(e) => {
                    out.errors.push(e.0);
                    continue;
                }
            };
            let missing: Vec<&PinFile> = m.pin.files.iter().filter(|f| lookup(&files, &f.hf.file).is_none()).collect();
            let unsummed: Vec<&PinFile> = m.pin.files.iter().filter(|f| lookup(&files, &f.hf.file).is_some_and(|h| h.sha256.is_none())).collect();
            let changed = m.pin.files.iter().any(|f| lookup(&files, &f.hf.file).and_then(|h| h.sha256.as_deref()).is_some_and(|s| s != f.sha256));
            if missing.is_empty() && unsummed.is_empty() && !changed {
                out.unchanged.push(m.name.clone());
                continue;
            }
            let pin = Pin {
                name: m.name.clone(),
                revision: info.sha.clone(),
                origin: "update".into(),
                recorded_at: now.to_string(),
                files: m
                    .pin
                    .files
                    .iter()
                    .map(|f| {
                        let h = lookup(&files, &f.hf.file);
                        PinFile {
                            path: f.path.clone(),
                            sha256: h.and_then(|h| h.sha256.clone()).unwrap_or_default(),
                            size: h.map_or(0, |h| h.size),
                            hf: HfRef { repo: repo.clone(), revision: info.sha.clone(), file: f.hf.file.clone() },
                        }
                    })
                    .collect(),
            };
            let bytes = pin.files.iter().map(|f| f.size).sum();
            let held = if !missing.is_empty() {
                Some(format!("The newest commit no longer has {}", joined(&missing)))
            } else if !unsummed.is_empty() {
                Some(format!("Hugging Face publishes no SHA-256 for {}, so it can't be pinned", joined(&unsummed)))
            } else if !gated(&m.kind) {
                let what = match m.kind.as_str() {
                    "embed" => "embeddings",
                    "entities" => "entity models",
                    _ => "voice",
                };
                Some(format!("No quality check runs on a Mac for {what} yet; {} stays on its pinned version", m.label))
            } else {
                None
            };
            out.candidates.push(Candidate {
                key: version_key(&m.name, &info.sha),
                kind: "update".into(),
                name: m.name.clone(),
                label: format!("{} ({})", m.label, short_version(repo, &info.sha)),
                role: m.kind.clone(),
                family: m.label.split(' ').next().unwrap_or_default().to_string(),
                repo: repo.clone(),
                licence: info.licence.clone().unwrap_or_else(|| m.licence.to_lowercase()),
                pin,
                bytes,
                params: m.params,
                active_params: m.active_params,
                min_tier: m.min_tier.clone(),
                status: if held.is_some() { "held" } else { "found" }.into(),
                why: held.unwrap_or_else(|| format!("A newer commit of {repo} changes the model file; it downloads to staging and is checked before anything switches")),
                found_at: now.to_string(),
                updated_at: now.to_string(),
                received: None,
                retries: None,
                gate: None,
                plan: None,
                needs_approval: None,
            });
        }
    }

    // 2. New models in the watched families.
    let have: HashSet<String> = models.iter().filter_map(|m| m.pin.files.first().map(|f| f.hf.repo.to_lowercase())).chain(known.values().map(|c| c.repo.to_lowercase())).collect();
    let names: HashSet<&str> = models.iter().map(|m| m.name.as_str()).collect();
    for fam in families {
        // Repository and when it was made, in the order first seen (a later hit updates the date in place).
        let mut hits: Vec<(String, String)> = vec![];
        for s in &fam.searches {
            out.requests += 1;
            match hf.search(&s.author, &s.search, 30).await {
                Ok(found) => {
                    for h in found.into_iter().filter(|h| fam.counts(&h.repo)) {
                        let at = h.created_at.unwrap_or_default();
                        match hits.iter_mut().find(|(r, _)| *r == h.repo) {
                            Some(x) => x.1 = at,
                            None => hits.push((h.repo, at)),
                        }
                    }
                }
                Err(e) => out.errors.push(e.0),
            }
        }
        let mut fresh: Vec<(String, String)> = hits.into_iter().filter(|(r, _)| !have.contains(&r.to_lowercase())).collect();
        // Newest first (a stable sort, as Array.prototype.sort).
        fresh.sort_by(|a, b| b.1.cmp(&a.1));
        fresh.truncate(per_family);
        for (repo, _) in fresh {
            match new_model(hf, fam, &repo, now, &mut out.requests).await {
                Ok(c) => {
                    if names.contains(c.name.as_str()) {
                        continue;
                    }
                    // The same model from two publishers (unsloth, ggml-org): the one a Mac can use, then the smaller file.
                    match out.candidates.iter().position(|x| x.kind == "new_model" && x.name == c.name) {
                        None => out.candidates.push(c),
                        Some(i) if rank(&c) < rank(&out.candidates[i]) => out.candidates[i] = c,
                        Some(_) => {}
                    }
                }
                Err(e) => out.errors.push(e.0),
            }
        }
    }
    out
}

fn rank(c: &Candidate) -> f64 {
    (if c.status == "found" { 0.0 } else { 1e15 }) + c.bytes as f64
}

async fn new_model(hf: &HfClient, fam: &ModelFamily, repo: &str, now: &str, requests: &mut u64) -> Result<Candidate, HfError> {
    *requests += 1;
    let info = hf.model(repo).await?;
    let name = name_of(repo);
    let (params, active_params) = params_of(repo).unwrap_or((0.0, 0.0));
    let empty_pin = Pin { name: name.clone(), revision: info.sha.clone(), files: vec![], origin: "new_model".into(), recorded_at: now.to_string() };
    let base = Candidate {
        key: version_key(&name, &info.sha),
        kind: "new_model".into(),
        name: name.clone(),
        label: label_of(repo),
        role: fam.role.clone(),
        family: fam.family.clone(),
        repo: repo.to_string(),
        licence: info.licence.clone().unwrap_or_else(|| "unknown".into()),
        pin: empty_pin,
        bytes: 0,
        params,
        active_params,
        min_tier: "32gb".into(),
        status: "held".into(),
        why: String::new(),
        found_at: now.to_string(),
        updated_at: now.to_string(),
        received: None,
        retries: None,
        gate: None,
        plan: None,
        needs_approval: None,
    };
    let hold = |why: &str, pin: Option<Pin>, bytes: u64| Candidate { pin: pin.unwrap_or_else(|| base.pin.clone()), bytes, why: why.to_string(), ..base.clone() };
    if info.gated {
        return Ok(hold("Hugging Face asks for an account to download it", None, 0));
    }
    let Some(wanted) = fam.files(&info.siblings) else {
        let why = if fam.role == "speech" {
            "Voice models have no quality check on a Mac, so new ones are listed and held; Parakeet TDT v3 stays as pinned"
        } else {
            "No file climbOS can run (a Q4_K_M GGUF or an int8 ONNX model)"
        };
        return Ok(hold(why, None, 0));
    };
    *requests += 1;
    let paths: Vec<String> = wanted.iter().map(|(_, p)| p.clone()).collect();
    let files = hf.files(repo, &info.sha, &paths).await?;
    let pin = Pin {
        files: wanted
            .iter()
            .map(|(path, file)| {
                let h = lookup(&files, file);
                PinFile {
                    path: path.clone(),
                    sha256: h.and_then(|h| h.sha256.clone()).unwrap_or_default(),
                    size: h.map_or(0, |h| h.size),
                    hf: HfRef { repo: repo.to_string(), revision: info.sha.clone(), file: file.clone() },
                }
            })
            .collect(),
        ..base.pin.clone()
    };
    let bytes: u64 = pin.files.iter().map(|f| f.size).sum();
    if pin.files.iter().any(|f| f.sha256.is_empty() || f.size == 0) {
        return Ok(hold("Hugging Face publishes no SHA-256 for its files, so it can't be pinned", Some(pin), bytes));
    }
    let Some(tier) = tier_for(&fam.role, bytes) else {
        return Ok(hold(&format!("Too big for any Mac tier ({} GB)", to_fixed(bytes as f64 / 1e9, 1)), Some(pin), bytes));
    };
    let c = Candidate { pin, bytes, min_tier: tier.into(), status: "found".into(), why: "New in the family; it downloads to staging and is gated on this Mac before it can be used".into(), ..base };
    if !allowed_licences().contains(&c.licence) {
        let why = format!("Licence {} isn't on the allowed list (Apache-2.0, MIT); an Owner decides", c.licence);
        return Ok(Candidate { status: "held".into(), why, ..c });
    }
    if !gated(&fam.role) {
        let what = if fam.role == "embed" { "embeddings" } else { "entity models" };
        return Ok(Candidate { status: "held".into(), why: format!("No quality check runs on a Mac for {what} yet, so it can't be offered"), ..c });
    }
    Ok(c)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::manager::hf::tests::{rev, sha, FakeHf, FakeModel};
    use crate::query::fake::block_on;

    fn pin(name: &str, repo: &str, revision: &str, file: &str, sha256: &str, size: u64, path: &str) -> Pin {
        Pin { name: name.into(), revision: revision.into(), origin: "manifest".into(), recorded_at: String::new(), files: vec![PinFile { path: path.into(), sha256: sha256.into(), size, hf: HfRef { repo: repo.into(), revision: revision.into(), file: file.into() } }] }
    }

    fn models() -> Vec<CheckModel> {
        vec![
            CheckModel { name: "qwen3.5-4b".into(), label: "Qwen3.5 4B".into(), kind: "llm".into(), licence: "Apache-2.0".into(), params: 4.0, active_params: 4.0, min_tier: "16gb".into(), pin: pin("qwen3.5-4b", "unsloth/Qwen3.5-4B-GGUF", &rev('a'), "Qwen3.5-4B-Q4_K_M.gguf", &sha('1'), 2_740_937_888, "model.gguf") },
            CheckModel {
                name: "e5-small".into(),
                label: "Multilingual E5 small".into(),
                kind: "embed".into(),
                licence: "MIT".into(),
                params: 0.1,
                active_params: 0.1,
                min_tier: "8gb".into(),
                pin: pin("e5-small", "intfloat/multilingual-e5-small", &rev('b'), "onnx/model_qint8_avx512_vnni.onnx", &sha('2'), 118_346_824, "model.onnx"),
            },
        ]
    }

    const NOW: &str = "2026-12-03T10:00:00.000Z";

    fn run(fake: FakeHf, models: &[CheckModel], known: &BTreeMap<String, Candidate>, families: &[ModelFamily]) -> (UpdateCheck, Arc<FakeHf>) {
        let fake = Arc::new(fake);
        let hf = HfClient::new(fake.clone());
        (block_on(check_for_updates(&hf, models, known, families, NOW, 3)), fake)
    }

    fn m(sha: String) -> FakeModel {
        FakeModel { sha, ..Default::default() }
    }

    #[test]
    fn finds_a_newer_commit_that_changes_the_model_file() {
        let fake = FakeHf::default()
            .model("unsloth/Qwen3.5-4B-GGUF", m(rev('c')))
            .model("intfloat/multilingual-e5-small", FakeModel { sha: rev('d'), licence: Some("mit".into()), ..Default::default() })
            .tree("unsloth/Qwen3.5-4B-GGUF", &rev('c'), vec![("Qwen3.5-4B-Q4_K_M.gguf".into(), 2_700_000_000, Some(sha('3')))])
            .tree("intfloat/multilingual-e5-small", &rev('d'), vec![("onnx/model_qint8_avx512_vnni.onnx".into(), 118_346_824, Some(sha('2')))]);
        let (r, _) = run(fake, &models(), &BTreeMap::new(), &[]);
        assert!(r.errors.is_empty(), "{:?}", r.errors);
        assert_eq!(r.unchanged, ["e5-small"]);
        assert_eq!(r.requests, 4);
        assert_eq!(r.candidates.len(), 1);
        let c = &r.candidates[0];
        assert_eq!((c.kind.as_str(), c.name.as_str(), c.status.as_str(), c.bytes), ("update", "qwen3.5-4b", "found", 2_700_000_000));
        assert_eq!(c.key, format!("qwen3.5-4b@{}", rev('c')));
        assert_eq!(c.label, "Qwen3.5 4B (unsloth/Qwen3.5-4B-GGUF@cccccccc)");
        assert_eq!(c.family, "Qwen3.5");
        assert_eq!(c.licence, "apache-2.0");
        assert_eq!(c.why, "A newer commit of unsloth/Qwen3.5-4B-GGUF changes the model file; it downloads to staging and is checked before anything switches");
        assert_eq!((c.pin.origin.as_str(), c.pin.recorded_at.as_str(), c.found_at.as_str()), ("update", NOW, NOW));
        assert_eq!(c.pin.files[0], PinFile { path: "model.gguf".into(), sha256: sha('3'), size: 2_700_000_000, hf: HfRef { repo: "unsloth/Qwen3.5-4B-GGUF".into(), revision: rev('c'), file: "Qwen3.5-4B-Q4_K_M.gguf".into() } });
        // Numbers as JavaScript writes them.
        let v = serde_json::to_value(c).unwrap();
        assert_eq!(serde_json::to_string(&v["params"]).unwrap(), "4");
    }

    #[test]
    fn holds_an_update_without_a_checksum_and_an_embedding_update_it_cant_gate() {
        let fake = FakeHf::default()
            .model("unsloth/Qwen3.5-4B-GGUF", m(rev('c')))
            .model("intfloat/multilingual-e5-small", m(rev('d')))
            .tree("unsloth/Qwen3.5-4B-GGUF", &rev('c'), vec![("Qwen3.5-4B-Q4_K_M.gguf".into(), 2_700_000_000, None)])
            .tree("intfloat/multilingual-e5-small", &rev('d'), vec![("onnx/model_qint8_avx512_vnni.onnx".into(), 118_000_000, Some(sha('9')))]);
        let (r, _) = run(fake, &models(), &BTreeMap::new(), &[]);
        let by = |n: &str| r.candidates.iter().find(|c| c.name == n).unwrap();
        assert_eq!(by("qwen3.5-4b").status, "held");
        assert_eq!(by("qwen3.5-4b").why, "Hugging Face publishes no SHA-256 for Qwen3.5-4B-Q4_K_M.gguf, so it can't be pinned");
        assert_eq!(by("e5-small").status, "held");
        assert_eq!(by("e5-small").why, "No quality check runs on a Mac for embeddings yet; Multilingual E5 small stays on its pinned version");
    }

    #[test]
    fn holds_an_update_whose_file_is_gone() {
        let fake = FakeHf::default().model("unsloth/Qwen3.5-4B-GGUF", m(rev('c'))).model("intfloat/multilingual-e5-small", m(rev('b'))).tree("unsloth/Qwen3.5-4B-GGUF", &rev('c'), vec![("other.gguf".into(), 1, Some(sha('3')))]);
        let (r, _) = run(fake, &models(), &BTreeMap::new(), &[]);
        assert_eq!(r.candidates.len(), 1);
        assert_eq!(r.candidates[0].why, "The newest commit no longer has Qwen3.5-4B-Q4_K_M.gguf");
        assert_eq!((r.candidates[0].bytes, r.candidates[0].pin.files[0].sha256.as_str()), (0, ""));
    }

    #[test]
    fn doesnt_ask_again_about_a_commit_it_already_knows() {
        let fake = FakeHf::default().model("unsloth/Qwen3.5-4B-GGUF", m(rev('c'))).model("intfloat/multilingual-e5-small", m(rev('b')));
        let mut known_c = new_known("unsloth/Qwen3.5-4B-GGUF", &rev('c'));
        known_c.key = "k".into();
        let known = BTreeMap::from([("k".to_string(), known_c)]);
        let (r, fake) = run(fake, &models(), &known, &[]);
        assert!(r.candidates.is_empty());
        assert!(!fake.asked().iter().any(|u| u.contains("/tree/")));
        assert_eq!(r.requests, 2);
    }

    fn new_known(repo: &str, revision: &str) -> Candidate {
        Candidate {
            key: String::new(),
            kind: "update".into(),
            name: "x".into(),
            label: "x".into(),
            role: "llm".into(),
            family: "x".into(),
            repo: repo.into(),
            licence: "mit".into(),
            pin: Pin { name: "x".into(), revision: revision.into(), files: vec![], origin: "update".into(), recorded_at: String::new() },
            bytes: 0,
            params: 0.0,
            active_params: 0.0,
            min_tier: "16gb".into(),
            status: "found".into(),
            why: String::new(),
            found_at: String::new(),
            updated_at: String::new(),
            received: None,
            retries: None,
            gate: None,
            plan: None,
            needs_approval: None,
        }
    }

    fn qwen_gemma() -> Vec<ModelFamily> {
        model_families().iter().filter(|f| f.family == "Qwen" || f.family == "Gemma").cloned().collect()
    }

    #[test]
    fn finds_new_models_in_the_watched_families_sized_into_a_tier() {
        let fake = FakeHf::default()
            .hits("unsloth/Qwen3", &["unsloth/Qwen3.8-27B-GGUF", "unsloth/Qwen3.8-27B-MTP-GGUF", "unsloth/Qwen3.7-3B-GGUF", "unsloth/Qwen3.5-4B-GGUF"])
            .hits("unsloth/gemma", &["unsloth/gemma-4-E4B-it-GGUF"])
            .model("unsloth/Qwen3.8-27B-GGUF", FakeModel { sha: rev('e'), siblings: vec!["Qwen3.8-27B-Q4_K_M.gguf".into(), "Qwen3.8-27B-Q8_0.gguf".into()], ..Default::default() })
            .model("unsloth/Qwen3.7-3B-GGUF", FakeModel { sha: rev('f'), siblings: vec!["Qwen3.7-3B-Q4_K_M.gguf".into()], ..Default::default() })
            .model("unsloth/gemma-4-E4B-it-GGUF", FakeModel { sha: rev('1'), licence: Some("gemma".into()), siblings: vec!["gemma-4-E4B-it-Q4_K_M.gguf".into()], ..Default::default() })
            .tree("unsloth/Qwen3.8-27B-GGUF", &rev('e'), vec![("Qwen3.8-27B-Q4_K_M.gguf".into(), 16_500_000_000, Some(sha('4')))])
            .tree("unsloth/Qwen3.7-3B-GGUF", &rev('f'), vec![("Qwen3.7-3B-Q4_K_M.gguf".into(), 2_100_000_000, Some(sha('5')))])
            .tree("unsloth/gemma-4-E4B-it-GGUF", &rev('1'), vec![("gemma-4-E4B-it-Q4_K_M.gguf".into(), 2_500_000_000, Some(sha('6')))]);
        // The catalogue already has Qwen3.5 4B (its repository is pinned), so only the new ones are looked at.
        let mut ms = models();
        ms.truncate(1);
        ms[0].pin.revision = rev('c');
        let (r, _) = run(fake, &ms, &BTreeMap::new(), &qwen_gemma());
        let news: Vec<&Candidate> = r.candidates.iter().filter(|c| c.kind == "new_model").collect();
        let mut names: Vec<&str> = news.iter().map(|c| c.name.as_str()).collect();
        names.sort();
        // The speculative-decoding (MTP) variant is left out.
        assert_eq!(names, ["gemma-4-e4b-it", "qwen3.7-3b", "qwen3.8-27b"]);
        let by = |n: &str| *news.iter().find(|c| c.name == n).unwrap();
        let q27 = by("qwen3.8-27b");
        assert_eq!((q27.status.as_str(), q27.min_tier.as_str(), q27.params, q27.label.as_str(), q27.family.as_str()), ("found", "32gb", 27.0, "Qwen3.8 27B", "Qwen"));
        assert_eq!(q27.why, "New in the family; it downloads to staging and is gated on this Mac before it can be used");
        assert_eq!((q27.pin.origin.as_str(), q27.pin.recorded_at.as_str()), ("new_model", NOW));
        let q3 = by("qwen3.7-3b");
        assert_eq!((q3.status.as_str(), q3.min_tier.as_str()), ("found", "16gb"));
        assert_eq!((q3.pin.files[0].path.as_str(), q3.pin.files[0].sha256.as_str(), q3.pin.files[0].size), ("model.gguf", sha('5').as_str(), 2_100_000_000));
        let g = by("gemma-4-e4b-it");
        assert_eq!(g.status, "held");
        assert_eq!(g.why, "Licence gemma isn't on the allowed list (Apache-2.0, MIT); an Owner decides");
        // 1 pinned repository + 3 searches (Qwen twice, Gemma once) + (model + files) for each of the three new ones.
        assert_eq!(r.requests, 1 + 3 + 6);
    }

    #[test]
    fn holds_new_models_it_may_not_offer() {
        let fams: Vec<ModelFamily> = model_families().iter().filter(|f| ["Qwen", "e5", "Parakeet"].contains(&f.family.as_str())).cloned().collect();
        let fake = FakeHf::default()
            .hits("unsloth/Qwen3", &["unsloth/Qwen3.9-80B-GGUF", "unsloth/Qwen3.9-1B-GGUF", "unsloth/Qwen3.9-2B-GGUF"])
            .hits("intfloat/multilingual-e5", &["intfloat/multilingual-e5-base"])
            .hits("istupakov/parakeet", &["istupakov/parakeet-tdt-0.6b-v4-onnx"])
            .model("unsloth/Qwen3.9-80B-GGUF", FakeModel { sha: rev('2'), siblings: vec!["Qwen3.9-80B-Q4_K_M.gguf".into()], ..Default::default() })
            .model("unsloth/Qwen3.9-1B-GGUF", FakeModel { sha: rev('3'), gated: true, ..Default::default() })
            .model("unsloth/Qwen3.9-2B-GGUF", FakeModel { sha: rev('4'), siblings: vec!["Qwen3.9-2B-Q8_0.gguf".into()], ..Default::default() })
            .model("intfloat/multilingual-e5-base", FakeModel { sha: rev('5'), licence: Some("mit".into()), siblings: vec!["onnx/model_int8.onnx".into(), "tokenizer.json".into()], ..Default::default() })
            .model("istupakov/parakeet-tdt-0.6b-v4-onnx", m(rev('6')))
            .tree("unsloth/Qwen3.9-80B-GGUF", &rev('2'), vec![("Qwen3.9-80B-Q4_K_M.gguf".into(), 48_000_000_000, Some(sha('7')))])
            .tree("intfloat/multilingual-e5-base", &rev('5'), vec![("tokenizer.json".into(), 17_000_000, Some(sha('8'))), ("onnx/model_int8.onnx".into(), 280_000_000, Some(sha('9')))]);
        let (r, _) = run(fake, &[], &BTreeMap::new(), &fams);
        let why = |n: &str| r.candidates.iter().find(|c| c.name == n).map(|c| (c.status.clone(), c.why.clone())).unwrap();
        assert_eq!(why("qwen3.9-80b"), ("held".into(), "Too big for any Mac tier (48.0 GB)".into()));
        assert_eq!(why("qwen3.9-1b"), ("held".into(), "Hugging Face asks for an account to download it".into()));
        assert_eq!(why("qwen3.9-2b"), ("held".into(), "No file climbOS can run (a Q4_K_M GGUF or an int8 ONNX model)".into()));
        assert_eq!(why("multilingual-e5-base"), ("held".into(), "No quality check runs on a Mac for embeddings yet, so it can't be offered".into()));
        assert_eq!(why("parakeet-tdt-0.6b-v4-onnx"), ("held".into(), "Voice models have no quality check on a Mac, so new ones are listed and held; Parakeet TDT v3 stays as pinned".into()));
        let e5 = r.candidates.iter().find(|c| c.name == "multilingual-e5-base").unwrap();
        assert_eq!((e5.min_tier.as_str(), e5.bytes, e5.pin.files.len()), ("8gb", 297_000_000, 2));
        // A held one without a usable file keeps the empty pin and the top tier.
        let gated = r.candidates.iter().find(|c| c.name == "qwen3.9-1b").unwrap();
        assert_eq!((gated.min_tier.as_str(), gated.bytes, gated.pin.files.len()), ("32gb", 0, 0));
    }

    #[test]
    fn the_same_model_from_two_publishers_keeps_the_usable_smaller_one() {
        let fams: Vec<ModelFamily> = model_families().iter().filter(|f| f.family == "Qwen").cloned().collect();
        let fake = FakeHf::default()
            .hits("unsloth/Qwen3", &["unsloth/Qwen3.9-4B-GGUF"])
            .hits("ggml-org/Qwen3", &["ggml-org/Qwen3.9-4B-GGUF"])
            .model("unsloth/Qwen3.9-4B-GGUF", FakeModel { sha: rev('2'), siblings: vec!["Qwen3.9-4B-Q4_K_M.gguf".into()], ..Default::default() })
            .model("ggml-org/Qwen3.9-4B-GGUF", FakeModel { sha: rev('3'), siblings: vec!["Qwen3.9-4B-Q4_K_M.gguf".into()], ..Default::default() })
            .tree("unsloth/Qwen3.9-4B-GGUF", &rev('2'), vec![("Qwen3.9-4B-Q4_K_M.gguf".into(), 2_600_000_000, Some(sha('7')))])
            .tree("ggml-org/Qwen3.9-4B-GGUF", &rev('3'), vec![("Qwen3.9-4B-Q4_K_M.gguf".into(), 2_500_000_000, Some(sha('8')))]);
        let (r, _) = run(fake, &[], &BTreeMap::new(), &fams);
        assert_eq!(r.candidates.len(), 1);
        assert_eq!(r.candidates[0].repo, "ggml-org/Qwen3.9-4B-GGUF");
    }

    #[test]
    fn the_manager_records_candidates_and_the_last_check() {
        use crate::models::manager::core::{Deps, Manager};
        use crate::models::manager::service::tests::{empty_db, service, temp_dir, FakeMachine};

        // Every catalogue repository answers its pinned commit (unchanged), except two language models with a new one.
        let mut fake = FakeHf::default();
        for e in &catalog().models {
            let (repo, revision) = (e.repo().to_string(), e.revision().to_string());
            let new = match e.name.as_str() {
                "qwen3.5-4b" => Some(rev('c')),
                "qwen3.5-9b" => Some(rev('d')),
                _ => None,
            };
            fake = fake.model(&repo, m(new.clone().unwrap_or(revision)));
            if let Some(n) = new {
                fake = fake.tree(&repo, &n, e.files.iter().map(|f| (f.hf.file.clone(), f.size + 1, Some(sha('7')))).collect());
            }
        }
        let fake = Arc::new(fake);
        let dir = temp_dir("hf-check");
        let db = empty_db();
        let now_ms = 1_796_292_000_000; // 2026-12-03T10:00:00.000Z
        let mgr = Manager::new(Deps {
            service: Arc::new(service(&dir, FakeMachine::new("16gb"), db.clone())),
            db,
            device_id: Arc::new(|| None),
            notify: None,
            log: Arc::new(|_| {}),
            now: Arc::new(move || now_ms),
            launched_at: 0,
            updates: Some(Arc::new(HfUpdates::new(fake.clone()).with_families(vec![]))),
            gate: None,
        });
        let (found, errors) = block_on(mgr.check("test")).unwrap();
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(found, 2);
        let st = mgr.st();
        let c4 = &st.candidates[&format!("qwen3.5-4b@{}", rev('c'))];
        assert_eq!((c4.kind.as_str(), c4.status.as_str()), ("update", "found"));
        // The 9B needs a 24 GB Mac; this one is 16 GB.
        let c9 = &st.candidates[&format!("qwen3.5-9b@{}", rev('d'))];
        assert_eq!(c9.status, "held");
        assert!(c9.why.starts_with("Needs a Mac with"), "{}", c9.why);
        let last = st.last_check.as_ref().unwrap();
        assert_eq!((last.at.as_str(), last.ok, last.error.as_ref(), last.found), (NOW, true, None, 2));
        // Only model info and the two changed trees were asked for; nothing was downloaded.
        assert!(fake.asked().iter().all(|u| u.starts_with("https://huggingface.co/api/models/")));
        drop(st);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn reports_hugging_faces_errors_instead_of_failing() {
        let (r, _) = run(FakeHf::default(), &models(), &BTreeMap::new(), &[]);
        assert!(r.candidates.is_empty());
        assert!(r.errors[0].contains("HTTP 404"), "{:?}", r.errors);
        assert_eq!(r.errors.len(), 2);
    }
}
