//! What Admin › Local AI models shows about the manager (manager.ts `view`, `diskReport`, `report`), and Clean up.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::models::catalog::{catalog, short_version, tier_rank, tier_words, ModelEntry};
use crate::models::download::dir_size;
use crate::query::rows;

use super::core::{ordinal, Manager, Recommended, CHECK_EVERY_MS};
use super::decide::{pick_for, route_ai, Route, Runtime, ROLLBACK_DAYS};
use super::iso;
use super::types::*;

/// What a feature's model does, in plain words.
fn power_of(feature: &str) -> String {
    let p = match feature {
        "plan_explain" => "plan explanations",
        "plan_howto" => "How do I do this? answers",
        "insights_themes" => "insight themes",
        "strategist_brief" => "the weekly brief",
        "advisor_ask" => "advisor answers",
        "advisor_refine" => "advisor follow-ups",
        "playbook_plan" => "Make it happen plans",
        "playbook_draft" => "Make it happen drafts",
        "playbook_titles" => "Make it happen titles",
        "outreach_label" => "reply labels",
        "outreach_draft" => "reply drafts",
        "outreach_first_line" => "first lines",
        "intent_match" => "likely needs",
        "opportunity_explain" => "opportunity explanations",
        "profile_suggest" => "business profile suggestions",
        "company_profile" => "company summaries",
        "job_needs" => "initiatives in job posts",
        "directory_clean" => "the Directory clean-up",
        other => return catalog().feature_label(other).to_lowercase(),
    };
    p.to_string()
}

fn join_and(xs: &[String]) -> String {
    match xs.len() {
        0 => String::new(),
        1 => xs[0].clone(),
        n => format!("{} and {}", xs[..n - 1].join(", "), xs[n - 1]),
    }
}

fn dedupe(xs: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    xs.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

/// Plain words for what a model does here: the features it runs, then what it does for enrichment or voice.
pub fn powers_text(features: &[String], extra: &[String]) -> String {
    let f = dedupe(features.iter().map(|x| power_of(x)));
    let shown: Vec<String> = if f.len() > 5 { f[..4].iter().cloned().chain([format!("{} more", f.len() - 4)]).collect() } else { f };
    let first = if shown.is_empty() { String::new() } else { format!("For {}.", join_and(&shown)) };
    std::iter::once(first).chain(dedupe(extra.iter().cloned())).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
}

/// A folder name as words, for files no candidate or model claims ("gemma-4-12b" → "Gemma 4 12b").
fn readable(name: &str) -> String {
    let spaced = regex::Regex::new(r"[-_]+").unwrap().replace_all(name, " ").into_owned();
    let mut c = spaced.chars();
    match c.next() {
        Some(f) if f.is_alphanumeric() || f == '_' => f.to_uppercase().chain(c).collect(),
        _ => spaced,
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Unfinished {
    pub path: String,
    pub label: String,
    pub why: String,
    pub bytes: u64,
    pub active: bool,
}

/// What the models folder holds; the byte counts add up to the folder's total.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskReport {
    pub models_bytes: u64,
    pub models: u64,
    pub trials_bytes: u64,
    pub previous_bytes: u64,
    pub unfinished_bytes: u64,
    pub unfinished: Vec<Unfinished>,
}

fn list(p: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(p).map(|it| it.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
    v.sort();
    v
}

impl Manager {
    /// What's on disk under models/: models in use, trials, previous versions, and unfinished files with what each is.
    pub fn disk_report(&self) -> DiskReport {
        let root = self.d.service.data_dir.join("models");
        let active_file = self.d.service.downloads.downloading().map(|d| d.file).unwrap_or_default();
        let mut out = DiskReport::default();
        let unfinished = |out: &mut DiskReport, path: PathBuf, label: String, why: &str| {
            let bytes = dir_size(&path);
            if bytes == 0 {
                return;
            }
            let p = path.display().to_string();
            let active = !active_file.is_empty() && (active_file == p.strip_suffix(".part").unwrap_or(&p) || active_file.starts_with(&format!("{p}/")));
            out.unfinished.push(Unfinished { path: p, label, why: if active { "Downloading now".into() } else { why.into() }, bytes, active });
            out.unfinished_bytes += bytes;
        };
        let st = self.snapshot();
        let entries: BTreeMap<String, ModelEntry> = self.entries().into_iter().map(|m| (m.name.clone(), m)).collect();
        for name in list(&root) {
            let p = root.join(&name);
            if name == "staging" {
                for cname in list(&p) {
                    for sha in list(&p.join(&cname)) {
                        let dir = p.join(&cname).join(&sha);
                        let cand = st.candidates.values().find(|c| c.name == cname && c.pin.files.iter().any(|f| f.sha256 == sha));
                        let label = cand
                            .map(|c| c.label.clone())
                            .or_else(|| st.candidates.values().find(|c| c.name == cname).map(|c| c.label.clone()))
                            .or_else(|| entries.get(&cname).map(|m| m.label.clone()))
                            .unwrap_or_else(|| readable(&cname));
                        let files = list(&dir);
                        let why = match cand.map(|c| c.status.as_str()) {
                            Some("stopped") => "Stopped trial download",
                            Some("found") => "Trial download, paused",
                            _ => "Unfinished trial download",
                        };
                        for f in files.iter().filter(|f| f.ends_with(".part")) {
                            unfinished(&mut out, dir.join(f), label.clone(), why);
                        }
                        let keep = cand.is_some_and(|c| matches!(c.status.as_str(), "downloading" | "checking" | "gating" | "passed" | "found"));
                        for f in files.iter().filter(|f| !f.ends_with(".part")) {
                            if keep {
                                out.trials_bytes += dir_size(&dir.join(f));
                            } else {
                                unfinished(&mut out, dir.join(f), label.clone(), "Leftover trial file");
                            }
                        }
                    }
                }
                continue;
            }
            let Some(m) = entries.get(&name).filter(|_| p.is_dir()) else {
                unfinished(&mut out, p, readable(&name), "Not a model climbOS knows");
                continue;
            };
            let active: BTreeSet<&str> = m.files.iter().map(|f| f.sha256.as_str()).collect();
            let prev: BTreeSet<String> = st.rollbacks.get(&name).and_then(|r| r.previous.as_ref()).map(|p| p.files.iter().map(|f| f.sha256.clone()).collect()).unwrap_or_default();
            let mut any = false;
            for sha in list(&p) {
                let dir = p.join(&sha);
                if active.contains(sha.as_str()) {
                    for f in list(&dir) {
                        if f.ends_with(".part") {
                            unfinished(&mut out, dir.join(&f), m.label.clone(), "Unfinished download");
                        } else {
                            out.models_bytes += dir_size(&dir.join(&f));
                            any = true;
                        }
                    }
                } else if prev.contains(&sha) {
                    out.previous_bytes += dir_size(&dir);
                } else {
                    unfinished(&mut out, dir, m.label.clone(), "Old version no longer used");
                }
            }
            if any {
                out.models += 1;
            }
        }
        out
    }

    /// Clean up: deletes every unfinished file but the download running now; stopped trials then wait for Retry or Remove.
    pub async fn cleanup(&self, by: &str) -> (u64, u64) {
        let r = self.disk_report();
        let (mut freed, mut removed) = (0, 0);
        for u in r.unfinished.iter().filter(|u| !u.active) {
            let p = Path::new(&u.path);
            let _ = if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) };
            freed += u.bytes;
            removed += 1;
        }
        {
            let mut st = self.st();
            for c in st.candidates.values_mut().filter(|c| c.status == "stopped") {
                c.why = format!("{}; its unfinished files were cleaned up by {by}", c.why);
            }
        }
        for f in self.d.service.downloads.failures() {
            self.d.service.downloads.forget_failure(&f.name, &f.label);
        }
        self.mark_dirty();
        self.save().await;
        let detail = json!({ "freed": freed, "files": removed, "by": by }).to_string();
        let _ = rows(self.d.db.as_ref(), "select public.write_platform_audit(null, $1, 'setting', $2, $3::jsonb)", vec![json!("local_ai.cleanup"), json!(catalog().model_policy_setting), json!(detail)]).await;
        (freed, removed)
    }

    fn feature_gate(&self, f: &str) -> crate::models::catalog::GateResults {
        if catalog().is_job_feature(f) {
            self.gate(&catalog().model_job_gate)
        } else {
            self.gate(&catalog().local_ai_gate)
        }
    }

    /// The manager part of `GET /__climbos/models` (ManagerView).
    pub async fn view(&self, can_manage: bool) -> Value {
        let svc = &self.d.service;
        let status = svc.read_status(5_000);
        let tier = status.as_ref().map_or_else(|| "8gb".to_string(), |s| s.tier.clone());
        let mode = svc.mode().await;
        let policy = svc.policy().await;
        let entries = self.entries();
        let loaded_key = status.as_ref().and_then(|s| s.loaded.iter().find(|l| l.0 == "llm").map(|l| l.1.clone()));
        let loaded_llm = loaded_key.as_ref().and_then(|k| entries.iter().find(|m| m.kind == "llm" && m.files.first().is_some_and(|f| svc.path(m, f).display().to_string() == *k)).map(|m| m.name.clone()));
        let loaded_keys: Vec<String> = status.as_ref().map(|s| s.loaded.iter().map(|l| l.1.clone()).collect()).unwrap_or_default();
        let installed_llms: Vec<String> = svc.llms_within(&tier).into_iter().filter(|m| svc.installed(m)).map(|m| m.name).collect();
        let within: Vec<String> = svc.llms_within(&tier).into_iter().map(|m| m.name).collect();
        let paused = svc.paused_because();
        let sw = svc.switches().await;
        let features = catalog().all_features();
        let route = |f: &str, installed: &[String]| {
            let g = self.feature_gate(f);
            route_ai(f, &mode, &Runtime { tier: &tier, paused: None, installed, loaded: None }, &g, policy.overrides.get(f).map(String::as_str))
        };
        let dl = svc.downloads.downloading();
        let queue = svc.downloads.downloads();
        let rec = self.recommended_for(&tier, &mode, &policy);
        let quality: Recommended = if mode == "quality" { rec.clone() } else { self.recommended_for(&tier, "quality", &policy) };
        let failed_dl: BTreeMap<String, String> = svc.downloads.failures().into_iter().filter(|f| f.staging != Some(true)).map(|f| (f.name, f.reason)).collect();
        let storage = self.disk_report();
        let st = self.snapshot();

        let feature_rows: Vec<Value> = features
            .iter()
            .map(|f| {
                let r = route(f, &installed_llms);
                let g = self.feature_gate(f);
                let balanced = pick_for(&g, f, "32gb", "balanced");
                let mut options: Vec<(u64, Value)> = g
                    .features
                    .get(*f)
                    .map(|fg| {
                        fg.models
                            .iter()
                            .filter(|(_, m)| m.approved)
                            .map(|(name, m)| {
                                let label = entries.iter().find(|e| &e.name == name).map_or(name.clone(), |e| e.label.clone());
                                (m.bytes, json!({ "name": name, "label": label, "score": js_num(m.score), "bytes": m.bytes, "bigger": balanced.as_ref().is_some_and(|b| m.bytes > b.r.bytes), "fits": tier_rank(&m.tier) <= tier_rank(&tier) }))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                options.sort_by_key(|o| o.0);
                let kind = catalog().local_feature(f).map_or("background".to_string(), |x| x.kind);
                json!({
                    "feature": f,
                    "label": catalog().feature_label(f),
                    "kind": kind,
                    "model": r.local_model(),
                    "why": r.why(),
                    "balanced": balanced.map(|b| b.name),
                    "override": policy.overrides.get(*f),
                    "options": options.into_iter().map(|o| o.1).collect::<Vec<_>>(),
                })
            })
            .collect();

        let rec_set: BTreeSet<&String> = rec.names.iter().collect();
        let mut models: Vec<Value> = vec![];
        for m in &entries {
            let installed = svc.installed(m);
            let present = svc.present(m);
            let repo = m.repo().to_string();
            let rev = m.revision().to_string();
            let update = st.candidates.values().find(|c| c.kind == "update" && c.name == m.name && !matches!(c.status.as_str(), "failed" | "switched" | "held"));
            let fail = st.failures.get(&m.name);
            let downloading = dl.as_ref().is_some_and(|d| d.name == m.name && d.staging != Some(true));
            let mut status = if installed { "ready" } else if present { "unverified" } else { "not_downloaded" };
            let mut why: Option<String> = None;
            if installed {
                if let Some(u) = update {
                    status = "update_available";
                    why = Some(format!("{}: {}", short_version(&u.repo, &u.pin.revision), u.why));
                }
            }
            if let Some(f) = fail.filter(|_| !installed) {
                status = "failed";
                why = Some(f.what.clone());
            }
            if present && !installed && fail.is_none() {
                why = Some("Its checksum is checked once before it is used".into());
            }
            if let Some(w) = self.work().filter(|w| w.kind == "verify" && w.name == m.name) {
                status = "checking";
                why = Some(w.what);
            }
            if downloading {
                status = "downloading";
            }
            if let Some(w) = queue.iter().find(|d| d.name == m.name && d.staging != Some(true) && d.state == "queued") {
                status = "downloading";
                why = Some(format!("Waiting to download: {} in line, after {}", ordinal(w.position.unwrap_or(1)), dl.as_ref().map_or("the download running now", |d| d.label.as_str())));
            }
            let mut uses: Vec<Value> = vec![];
            if m.kind == "llm" {
                for f in &features {
                    let r = if installed { route(f, &installed_llms) } else { route(f, &within) };
                    if r.local_model() == Some(m.name.as_str()) {
                        let score = self.feature_gate(f).features.get(*f).and_then(|g| g.models.get(&m.name)).map(|x| js_num(x.score));
                        uses.push(json!({ "feature": f, "label": catalog().feature_label(f), "why": r.why(), "score": score }));
                    }
                }
                if m.default_for.contains(&tier) {
                    for step in ["people_qwen", "summaries", "search_qwen", "topic_labels", "problems"] {
                        if sw.get(step).copied().unwrap_or(false) {
                            uses.push(json!({ "feature": step, "label": catalog().step_label(step).unwrap_or(step), "why": format!("Enrichment's language model on {} Macs", tier_words(&tier)), "score": null }));
                        }
                    }
                }
            } else if let Some(list) = catalog().role_features.get(&m.kind) {
                for x in list {
                    if sw.get(&x.step).copied().unwrap_or(true) {
                        uses.push(json!({ "feature": x.feature, "label": x.label, "why": x.why, "score": null }));
                    }
                }
            }
            let rb = st.rollbacks.get(&m.name);
            let rollback = rb.map(|rb| {
                let to = rb.previous.as_ref().map_or("not using it".to_string(), |p| short_version(p.files.first().map_or(m.name.as_str(), |f| f.hf.repo.as_str()), &p.revision));
                let since = iso::parse(rb.last_error_at.as_deref().unwrap_or(&rb.at)).unwrap_or(0);
                json!({ "to": to, "until": iso::format(since + ROLLBACK_DAYS * 86_400_000) })
            });
            let previous = rb.and_then(|rb| rb.previous.as_ref()).map(|p| {
                let bytes: u64 = p.files.iter().map(|f| dir_size(self.live_path(&m.name, f).parent().unwrap_or(Path::new("")))).sum();
                json!({ "version": short_version(p.files.first().map_or(m.name.as_str(), |f| f.hf.repo.as_str()), &p.revision), "bytes": bytes })
            });
            let too_big = tier_rank(&m.min_tier) > tier_rank(&tier);
            let group = if rec_set.contains(&m.name) { "recommended" } else if too_big { "too_big" } else { "optional" };
            let powers = if rec_set.contains(&m.name) {
                powers_text(rec.features.get(&m.name).map_or(&[][..], Vec::as_slice), rec.extra.get(&m.name).map_or(&[][..], Vec::as_slice))
            } else if too_big {
                format!("Needs a Mac with {} of memory or more; this one is in the {} tier.", tier_words(&m.min_tier), tier_words(&tier))
            } else if m.kind == "speech" {
                "Voice input for the assistant. It downloads the first time someone uses the mic.".into()
            } else if let Some(fs) = quality.features.get(&m.name) {
                let t = powers_text(fs, &[]);
                format!("Higher quality mode uses it {}", t.strip_prefix("For").map_or(t.clone(), |r| format!("for{r}")))
            } else {
                "No feature uses it on this Mac in this mode.".into()
            };
            let loaded = m.files.iter().any(|f| {
                let p = svc.path(m, f).display().to_string();
                loaded_keys.iter().any(|k| k.contains(&p))
            });
            models.push(json!({
                "name": m.name,
                "label": m.label,
                "role": m.kind,
                "purpose": m.purpose,
                "licence": m.licence,
                "version": short_version(&repo, &rev),
                "repo": repo,
                "bytes": m.bytes(),
                "memory": m.memory,
                "minTier": m.min_tier,
                "forThisMac": m.default_for.contains(&tier) || within.contains(&m.name) || m.kind == "speech",
                "status": status,
                "statusWhy": why,
                "lastUsed": st.last_used.get(&m.name),
                "loaded": loaded,
                "inUse": svc.in_use(&m.name),
                "uses": uses,
                "rollback": rollback,
                "removed": if !installed && !present { st.removed.get(&m.name).map(|r| json!(r)) } else { None },
                "previous": previous,
                "stopped": if installed { None } else { failed_dl.get(&m.name) },
                "group": group,
                "powers": powers,
            }));
        }

        let last = st.last_check.as_ref().and_then(|c| iso::parse(&c.at));
        let missing: Vec<&Value> = models.iter().filter(|x| x["group"] == "recommended" && (x["status"] == "not_downloaded" || x["status"] == "failed")).collect();
        let all_features = features.len();
        let unused: Vec<&Value> = models
            .iter()
            .filter(|x| !rec_set.contains(&x["name"].as_str().unwrap_or("").to_string()) && (x["status"] != "not_downloaded" || entries.iter().find(|m| x["name"] == m.name.as_str()).is_some_and(|m| svc.present(m))))
            .collect();
        let ready = feature_rows.iter().filter(|r| !r["model"].is_null() && rec.local.iter().any(|f| r["feature"] == f.as_str())).count();
        let work = self.work().map(|w| {
            let mut v = serde_json::to_value(&w).unwrap();
            if w.kind == "download" {
                if let Some(d) = &dl {
                    v["done"] = json!(d.received);
                    v["total"] = json!(d.total);
                }
            }
            if let (Some(p), true) = (&paused, w.slow.is_none()) {
                v["slow"] = json!(format!("Paused: {p}"));
            }
            v
        });
        let mut candidates: Vec<&Candidate> = st.candidates.values().collect();
        candidates.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        let candidates: Vec<Value> = candidates
            .into_iter()
            .take(40)
            .map(|c| json!({ "needsApproval": c.needs_approval.unwrap_or(false), "key": c.key, "kind": c.kind, "name": c.name, "label": c.label, "role": c.role, "family": c.family, "repo": c.repo, "licence": c.licence, "bytes": c.bytes, "minTier": c.min_tier, "status": c.status, "why": c.why, "foundAt": c.found_at, "updatedAt": c.updated_at, "plan": c.plan, "version": short_version(&c.repo, &c.pin.revision) }))
            .collect();
        let history: Vec<&SwitchRecord> = st.history.iter().rev().take(30).collect();
        json!({
            "tier": tier,
            "totalMemory": status.as_ref().map_or(0, |s| s.total_memory),
            "chip": status.as_ref().and_then(|s| s.chip.clone()),
            "mode": mode,
            "recommended": {
                "models": rec.names,
                "missing": missing.iter().map(|x| x["name"].clone()).collect::<Vec<_>>(),
                "missingBytes": missing.iter().map(|x| x["bytes"].as_u64().unwrap_or(0)).sum::<u64>(),
                "ready": ready,
                "features": rec.local.len(),
                "cloudOnly": all_features - rec.local.len(),
                "auto": { "on": policy.auto_download, "why": self.auto_why.lock().unwrap().clone() },
            },
            "storage": storage,
            "unused": { "names": unused.iter().map(|x| x["name"].clone()).collect::<Vec<_>>(), "bytes": unused.iter().map(|x| x["bytes"].as_u64().unwrap_or(0)).sum::<u64>() },
            "disk": { "modelsBytes": self.models_dir_bytes(), "freeBytes": svc.free_bytes(), "minFreeBytes": catalog().min_free_bytes },
            "loadedLlm": loaded_llm,
            "policy": policy,
            "canManage": can_manage,
            "work": work,
            "lastCheck": st.last_check,
            "nextCheck": if policy.auto_update { Some(iso::format(last.unwrap_or_else(iso::now_ms) + CHECK_EVERY_MS)) } else { None },
            "models": models,
            "features": feature_rows,
            "candidates": candidates,
            "history": history,
            "team": if can_manage { Some(self.team_view().await) } else { None },
        })
    }

    /// Every team Mac's model report (Owners and Admins).
    pub async fn team_view(&self) -> Vec<Value> {
        let me = (self.d.device_id)();
        let r = rows(self.d.db.as_ref(), "select d.device_id, d.name, m.report, m.updated_at::text as updated_at from climbos_team.devices d left join climbos_team.device_models m using (device_id) order by d.added_at", vec![]).await.unwrap_or_default();
        r.into_iter()
            .map(|x| {
                let id = x.get("device_id").and_then(Value::as_str).unwrap_or("").to_string();
                json!({ "deviceId": id, "name": x.get("name").and_then(Value::as_str).unwrap_or(""), "thisMac": Some(&id) == me.as_ref(), "updatedAt": x.get("updated_at").cloned().unwrap_or(Value::Null), "report": x.get("report").cloned().unwrap_or(Value::Null) })
            })
            .collect()
    }

    /// This Mac's report for the team.
    pub async fn report(&self) -> DeviceModelReport {
        let svc = &self.d.service;
        let tier = svc.read_status(30_000).map_or_else(|| "8gb".to_string(), |s| s.tier);
        let mode = svc.mode().await;
        let policy = svc.policy().await;
        let installed: Vec<String> = svc.llms_within(&tier).into_iter().filter(|m| svc.installed(m)).map(|m| m.name).collect();
        let gate = self.gate(&catalog().local_ai_gate);
        let mut features = Map::new();
        for f in catalog().local_feature_names() {
            let r = route_ai(f, &mode, &Runtime { tier: &tier, paused: None, installed: &installed, loaded: None }, &gate, policy.overrides.get(f).map(String::as_str));
            features.insert(f.into(), match r {
                Route::Local { model, .. } => json!(model),
                Route::Cloud { .. } => Value::Null,
            });
        }
        let free = svc.free_bytes();
        let downloading = svc.downloads.downloading().map(|d| d.name);
        let st = self.snapshot();
        let models = self
            .entries()
            .into_iter()
            .filter(|m| svc.present(m) || downloading.as_deref() == Some(m.name.as_str()))
            .map(|m| {
                let update = st.candidates.values().any(|c| c.kind == "update" && c.name == m.name && !matches!(c.status.as_str(), "failed" | "switched" | "held"));
                let installed = svc.installed(&m);
                let status = if downloading.as_deref() == Some(m.name.as_str()) {
                    "downloading"
                } else if st.failures.contains_key(&m.name) && !installed {
                    "failed"
                } else if !installed {
                    "checking"
                } else if update {
                    "update_available"
                } else {
                    "ready"
                };
                ReportModel { version: short_version(m.repo(), m.revision()), name: m.name, status: status.into() }
            })
            .collect();
        DeviceModelReport {
            tier,
            mode,
            auto_update: policy.auto_update,
            disk_used_mb: ((self.models_dir_bytes() as f64 / 1e8).round() as u64) * 100,
            disk_free_gb: free.map(|f| f / (5 * (1 << 30)) * 5),
            models,
            features,
            last_check: st.last_check.as_ref().map(|c| c.at.chars().take(10).collect()),
            switches: st.history.iter().filter(|h| h.kind != "override").count() as u64,
        }
    }
}

/// A number as JavaScript would write it into JSON.
fn js_num(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 9e15 {
        json!(n as i64)
    } else {
        json!(n)
    }
}
