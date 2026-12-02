//! Reads Hugging Face's public model API for the update check (packages/plan/src/ai/manager/hf.ts): a repository's
//! newest commit and licence, the files at a commit with their size and SHA-256 (the LFS record), and searches by
//! author. Reads only; no token, no account. The fetch is passed in, so tests answer with canned replies.

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use regex::Regex;
use serde_json::Value;

use crate::query::BoxFut;

/// An answer from Hugging Face: the HTTP status and the body read as JSON (Null when an error page isn't JSON).
#[derive(Clone, Debug)]
pub struct HfResponse {
    pub status: u16,
    pub body: Value,
}

/// Gets one address with headers. Err: the request failed (no answer, a timeout, or a successful answer that isn't
/// JSON), in words.
pub trait HfFetch: Send + Sync {
    fn get<'a>(&'a self, url: &'a str, headers: &'a [(&'a str, &'a str)]) -> BoxFut<'a, Result<HfResponse, String>>;
}

/// The app's fetch: reqwest's async client with a time limit (20 seconds, as the TypeScript's abort timer).
pub struct ReqwestHf {
    client: reqwest::Client,
}

impl ReqwestHf {
    pub fn new(timeout: Duration) -> Result<ReqwestHf, String> {
        let client = reqwest::Client::builder().timeout(timeout).user_agent(concat!("climbOS/", env!("CARGO_PKG_VERSION"))).build().map_err(|e| e.to_string())?;
        Ok(ReqwestHf { client })
    }
}

impl HfFetch for ReqwestHf {
    fn get<'a>(&'a self, url: &'a str, headers: &'a [(&'a str, &'a str)]) -> BoxFut<'a, Result<HfResponse, String>> {
        Box::pin(async move {
            let mut r = self.client.get(url);
            for (k, v) in headers {
                r = r.header(*k, *v);
            }
            let resp = r.send().await.map_err(|e| e.to_string())?;
            let status = resp.status().as_u16();
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
            let body = match serde_json::from_slice(&bytes) {
                Ok(v) => v,
                // Only a successful answer is read; an error page needn't be JSON.
                Err(e) if (200..300).contains(&status) => return Err(e.to_string()),
                Err(_) => Value::Null,
            };
            Ok(HfResponse { status, body })
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct HfModelInfo {
    pub repo: String,
    pub sha: String,
    pub licence: Option<String>,
    pub siblings: Vec<String>,
    pub last_modified: Option<String>,
    pub gated: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct HfFile {
    pub path: String,
    pub size: u64,
    /// None for a file kept in git, not LFS.
    pub sha256: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct HfSearchHit {
    pub repo: String,
    pub created_at: Option<String>,
    pub last_modified: Option<String>,
}

/// Something went wrong talking to Hugging Face, in words for the Admin page.
#[derive(Clone, Debug, PartialEq)]
pub struct HfError(pub String);

impl std::fmt::Display for HfError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for HfError {}

fn err<T>(m: impl Into<String>) -> Result<T, HfError> {
    Err(HfError(m.into()))
}

/// `owner/name`, as Hugging Face allows them (JavaScript's `\w` is ASCII, so the classes are spelled out).
pub fn is_repo(s: &str) -> bool {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}/[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$").unwrap()).is_match(s)
}

/// A full commit id.
pub fn is_rev(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// JavaScript's Boolean(v).
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn str_of(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string)
}

#[derive(Clone)]
pub struct HfClient {
    fetch: Arc<dyn HfFetch>,
    base: String,
}

impl HfClient {
    pub fn new(fetch: Arc<dyn HfFetch>) -> HfClient {
        HfClient::with_base(fetch, "https://huggingface.co")
    }

    pub fn with_base(fetch: Arc<dyn HfFetch>, base: &str) -> HfClient {
        HfClient { fetch, base: base.to_string() }
    }

    async fn get(&self, path: &str) -> Result<Value, HfError> {
        let url = format!("{}{path}", self.base);
        match self.fetch.get(&url, &[("accept", "application/json")]).await {
            Ok(r) if r.status == 429 => err("Hugging Face asked climbOS to slow down; it checks again later."),
            Ok(r) if !(200..300).contains(&r.status) => err(format!("Hugging Face answered HTTP {} for {}.", r.status, path.split('?').next().unwrap_or(path))),
            Ok(r) => Ok(r.body),
            Err(e) => err(format!("Couldn't reach Hugging Face: {e}")),
        }
    }

    pub async fn model(&self, repo: &str) -> Result<HfModelInfo, HfError> {
        if !is_repo(repo) {
            return err(format!("Not a model repository: {repo}"));
        }
        let v = self.get(&format!("/api/models/{repo}")).await?;
        let Some(sha) = v.get("sha").and_then(Value::as_str).filter(|s| is_rev(s)) else { return err(format!("{repo} has no commit on Hugging Face.")) };
        let tag = v.get("tags").and_then(Value::as_array).and_then(|t| t.iter().filter_map(Value::as_str).find(|t| t.starts_with("license:")));
        let licence = v.get("cardData").and_then(|c| c.get("license")).and_then(str_of).or_else(|| tag.map(|t| t["license:".len()..].to_string()));
        let siblings = v.get("siblings").and_then(Value::as_array).map(|s| s.iter().filter_map(|x| x.get("rfilename").and_then(str_of)).collect()).unwrap_or_default();
        Ok(HfModelInfo {
            repo: repo.to_string(),
            sha: sha.to_string(),
            licence: licence.filter(|l| !l.is_empty()).map(|l| l.to_lowercase()),
            siblings,
            last_modified: v.get("lastModified").and_then(str_of),
            gated: v.get("gated").is_some_and(truthy),
        })
    }

    /// The files in one folder of a commit, with their LFS SHA-256 (None for a file kept in git, not LFS).
    pub async fn tree(&self, repo: &str, revision: &str, dir: &str) -> Result<Vec<HfFile>, HfError> {
        if !is_repo(repo) || !is_rev(revision) {
            return err("Not a repository commit.");
        }
        let clean = dir.trim_matches('/');
        if !clean.is_empty() && !(clean.encode_utf16().count() <= 200 && clean.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-/".contains(&b))) {
            return err("Not a folder.");
        }
        let sub = if clean.is_empty() { String::new() } else { format!("/{clean}") };
        let v = self.get(&format!("/api/models/{repo}/tree/{revision}{sub}")).await?;
        let Some(items) = v.as_array() else { return err(format!("Hugging Face listed no files for {repo}.")) };
        Ok(items
            .iter()
            .filter(|x| x.get("type").and_then(Value::as_str) == Some("file"))
            .filter_map(|x| {
                let lfs = x.get("lfs");
                let size = lfs.and_then(|l| l.get("size")).filter(|s| !s.is_null()).or_else(|| x.get("size")).and_then(Value::as_f64).unwrap_or(0.0);
                Some(HfFile {
                    path: x.get("path").and_then(str_of)?,
                    size: size as u64,
                    sha256: lfs.and_then(|l| l.get("oid")).and_then(Value::as_str).filter(|o| is_sha256(o)).map(str::to_string),
                })
            })
            .collect())
    }

    /// Several files of a commit (each folder listed once).
    pub async fn files(&self, repo: &str, revision: &str, paths: &[String]) -> Result<Vec<HfFile>, HfError> {
        let mut dirs: Vec<&str> = vec![];
        for p in paths {
            let d = p.rfind('/').map_or("", |i| &p[..i]);
            if !dirs.contains(&d) {
                dirs.push(d);
            }
        }
        let mut out: Vec<HfFile> = vec![];
        for d in dirs {
            for f in self.tree(repo, revision, d).await? {
                if paths.contains(&f.path) {
                    // A later listing of the same path replaces the earlier in place (the TypeScript's Map.set).
                    match out.iter_mut().find(|o| o.path == f.path) {
                        Some(o) => *o = f,
                        None => out.push(f),
                    }
                }
            }
        }
        Ok(out)
    }

    pub async fn search(&self, author: &str, search: &str, limit: u32) -> Result<Vec<HfSearchHit>, HfError> {
        let q = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("author", author)
            .append_pair("search", search)
            .append_pair("sort", "createdAt")
            .append_pair("direction", "-1")
            .append_pair("limit", &limit.to_string())
            .finish();
        let v = self.get(&format!("/api/models?{q}")).await?;
        let Some(items) = v.as_array() else { return Ok(vec![]) };
        Ok(items
            .iter()
            .map(|x| HfSearchHit {
                repo: x.get("id").and_then(str_of).unwrap_or_default(),
                created_at: x.get("createdAt").and_then(str_of),
                last_modified: x.get("lastModified").and_then(str_of),
            })
            .filter(|x| is_repo(&x.repo))
            .collect())
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::query::fake::block_on;
    use serde_json::json;
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    pub fn sha(c: char) -> String {
        c.to_string().repeat(64)
    }

    pub fn rev(c: char) -> String {
        c.to_string().repeat(40)
    }

    #[derive(Clone, Default)]
    pub struct FakeModel {
        pub sha: String,
        pub licence: Option<String>,
        pub siblings: Vec<String>,
        pub gated: bool,
    }

    /// A file in a fake tree: path, size, SHA-256 (None: kept in git).
    pub type FakeFile = (String, u64, Option<String>);

    /// A fake Hugging Face (manager.test.ts fakeHf): model info, folder listings and searches from a table, and every
    /// address asked for.
    #[derive(Default)]
    pub struct FakeHf {
        pub models: BTreeMap<String, FakeModel>,
        pub trees: BTreeMap<String, Vec<FakeFile>>,
        pub search: BTreeMap<String, Vec<String>>,
        pub asked: Mutex<Vec<String>>,
        /// Answers every request with this status (429, 500...).
        pub status: Option<u16>,
    }

    impl FakeHf {
        pub fn model(mut self, repo: &str, m: FakeModel) -> Self {
            self.models.insert(repo.into(), m);
            self
        }
        pub fn tree(mut self, repo: &str, rev: &str, files: Vec<FakeFile>) -> Self {
            self.trees.insert(format!("{repo}@{rev}"), files);
            self
        }
        pub fn hits(mut self, author_search: &str, repos: &[&str]) -> Self {
            self.search.insert(author_search.into(), repos.iter().map(|r| r.to_string()).collect());
            self
        }
        pub fn asked(&self) -> Vec<String> {
            self.asked.lock().unwrap().clone()
        }

        fn answer(&self, url: &str) -> (u16, Value) {
            let u = url::Url::parse(url).unwrap();
            let path = u.path();
            if let Some(s) = self.status {
                return (s, json!({ "error": "fake" }));
            }
            if path == "/api/models" {
                let q: BTreeMap<String, String> = u.query_pairs().into_owned().collect();
                let ids = self.search.get(&format!("{}/{}", q["author"], q["search"])).cloned().unwrap_or_default();
                return (200, Value::Array(ids.iter().enumerate().map(|(i, id)| json!({ "id": id, "createdAt": format!("2026-11-{:02}T00:00:00Z", 20 - i) })).collect()));
            }
            let rest = path.strip_prefix("/api/models/").unwrap_or("");
            let parts: Vec<&str> = rest.splitn(5, '/').collect();
            if parts.len() >= 4 && parts[2] == "tree" {
                let Some(files) = self.trees.get(&format!("{}/{}@{}", parts[0], parts[1], parts[3])) else { return (404, json!({ "error": "not found" })) };
                let dir = parts.get(4).copied().unwrap_or("");
                let listed = files
                    .iter()
                    .filter(|(p, _, _)| if dir.is_empty() { !p.contains('/') } else { p.starts_with(&format!("{dir}/")) })
                    .map(|(p, size, sha)| match sha {
                        Some(s) => json!({ "type": "file", "path": p, "size": size, "lfs": { "oid": s, "size": size } }),
                        None => json!({ "type": "file", "path": p, "size": size }),
                    })
                    .collect();
                return (200, Value::Array(listed));
            }
            if parts.len() == 2 {
                if let Some(m) = self.models.get(&format!("{}/{}", parts[0], parts[1])) {
                    let siblings: Vec<Value> = m.siblings.iter().map(|s| json!({ "rfilename": s })).collect();
                    return (200, json!({ "sha": m.sha, "tags": [format!("license:{}", m.licence.as_deref().unwrap_or("apache-2.0"))], "siblings": siblings, "gated": m.gated }));
                }
            }
            (404, json!({ "error": "not found" }))
        }
    }

    impl HfFetch for FakeHf {
        fn get<'a>(&'a self, url: &'a str, headers: &'a [(&'a str, &'a str)]) -> BoxFut<'a, Result<HfResponse, String>> {
            Box::pin(async move {
                assert!(headers.contains(&("accept", "application/json")));
                self.asked.lock().unwrap().push(url.to_string());
                let (status, body) = self.answer(url);
                Ok(HfResponse { status, body })
            })
        }
    }

    /// A fetch that never reaches Hugging Face.
    struct Offline;

    impl HfFetch for Offline {
        fn get<'a>(&'a self, _: &'a str, _: &'a [(&'a str, &'a str)]) -> BoxFut<'a, Result<HfResponse, String>> {
            Box::pin(async { Err("connection refused".to_string()) })
        }
    }

    #[test]
    fn model_info_licence_siblings_and_gating() {
        let fake = Arc::new(FakeHf::default().model("unsloth/Qwen3.5-4B-GGUF", FakeModel { sha: rev('a'), licence: Some("Apache-2.0".into()), siblings: vec!["a.gguf".into()], gated: true }));
        let hf = HfClient::new(fake.clone());
        let m = block_on(hf.model("unsloth/Qwen3.5-4B-GGUF")).unwrap();
        assert_eq!(m, HfModelInfo { repo: "unsloth/Qwen3.5-4B-GGUF".into(), sha: rev('a'), licence: Some("apache-2.0".into()), siblings: vec!["a.gguf".into()], last_modified: None, gated: true });
        assert_eq!(fake.asked(), ["https://huggingface.co/api/models/unsloth/Qwen3.5-4B-GGUF"]);
        assert_eq!(block_on(hf.model("not a repo")).unwrap_err().0, "Not a model repository: not a repo");
        assert_eq!(block_on(hf.model("x/missing")).unwrap_err().0, "Hugging Face answered HTTP 404 for /api/models/x/missing.");
    }

    #[test]
    fn errors_in_words() {
        let slow = HfClient::new(Arc::new(FakeHf { status: Some(429), ..Default::default() }));
        assert_eq!(block_on(slow.search("unsloth", "Qwen3", 30)).unwrap_err().0, "Hugging Face asked climbOS to slow down; it checks again later.");
        let busy = HfClient::new(Arc::new(FakeHf { status: Some(503), ..Default::default() }));
        assert_eq!(block_on(busy.search("unsloth", "Qwen3", 30)).unwrap_err().0, "Hugging Face answered HTTP 503 for /api/models.");
        let off = HfClient::new(Arc::new(Offline));
        assert_eq!(block_on(off.model("a/b")).unwrap_err().0, "Couldn't reach Hugging Face: connection refused");
        assert_eq!(block_on(off.tree("a/b", "nope", "")).unwrap_err().0, "Not a repository commit.");
        assert_eq!(block_on(off.tree("a/b", &rev('a'), "../x y")).unwrap_err().0, "Not a folder.");
    }

    #[test]
    fn files_list_each_folder_once_and_keep_lfs_checksums() {
        let fake = Arc::new(FakeHf::default().tree(
            "intfloat/multilingual-e5-small",
            &rev('b'),
            vec![("tokenizer.json".into(), 17_000_000, None), ("onnx/model_int8.onnx".into(), 118_000_000, Some(sha('2'))), ("onnx/model.onnx".into(), 470_000_000, Some(sha('3')))],
        ));
        let hf = HfClient::new(fake.clone());
        let got = block_on(hf.files("intfloat/multilingual-e5-small", &rev('b'), &["onnx/model_int8.onnx".into(), "tokenizer.json".into()])).unwrap();
        assert_eq!(got, vec![HfFile { path: "onnx/model_int8.onnx".into(), size: 118_000_000, sha256: Some(sha('2')) }, HfFile { path: "tokenizer.json".into(), size: 17_000_000, sha256: None }]);
        let base = format!("https://huggingface.co/api/models/intfloat/multilingual-e5-small/tree/{}", rev('b'));
        assert_eq!(fake.asked(), [format!("{base}/onnx"), base]);
    }

    #[test]
    fn search_keeps_real_repositories() {
        let fake = Arc::new(FakeHf::default().hits("unsloth/Qwen 3", &["unsloth/Qwen3-4B-GGUF", "bad id"]));
        let hf = HfClient::new(fake.clone());
        let hits = block_on(hf.search("unsloth", "Qwen 3", 30)).unwrap();
        assert_eq!(hits, vec![HfSearchHit { repo: "unsloth/Qwen3-4B-GGUF".into(), created_at: Some("2026-11-20T00:00:00Z".into()), last_modified: None }]);
        // URLSearchParams spelling: spaces as +.
        assert_eq!(fake.asked(), ["https://huggingface.co/api/models?author=unsloth&search=Qwen+3&sort=createdAt&direction=-1&limit=30"]);
    }
}
