//! Topic groups and look-alikes, the pure parts (packages/leads/src/topics: text.ts, vectors.ts centreMeans,
//! groups.ts, linkage.ts, link.ts, label.ts and similar.ts lookalikes). The job's database work is in
//! `topic_task`; the int8 helpers shared with similar-company search are in search/topics.rs.
//!
//! Parity: fixtures/topics.json (the TypeScript's answers, checked by both sides).

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};
use unicode_normalization::UnicodeNormalization;

use super::topics::{cosine, match_topic_rules, Topic};
use super::{cut, len16, round, round2, round3, trim};
pub use crate::search::topics::{centre_by, cos_i8, from_bytea, CentreMeans, TOPIC_DIMS};

// ---------------------------------------------------------------- text.ts

/// Fewer description words than this and a company isn't grouped.
pub const MIN_TOPIC_WORDS: usize = 4;
/// e5-small reads 256 tokens at most here; ~1,000 characters is about that.
pub const MAX_TOPIC_CHARS: usize = 1000;
/// Which model and text recipe made a vector: a change re-embeds every company.
pub const TOPIC_EMBED_VERSION: &str = "e5-small:v1";

fn squash(s: &str) -> String {
    trim(&super::squash(s)).to_string()
}

fn word_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"[\p{L}\p{N}][\p{L}\p{N}'’-]*").unwrap())
}

/// The company fields the text is built from (the job passes no name and no e5 industries).
#[derive(Debug, Clone, Default)]
pub struct TopicSource {
    pub category: Option<String>,
    pub industry: Option<String>,
    pub summary: Option<String>,
    pub site_text: Option<String>,
}

/// The text e5 reads for a company, or None when there's too little to say what it does.
pub fn company_topic_text(c: &TopicSource) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for s in [&c.category, &c.industry, &c.summary, &c.site_text] {
        let t = squash(s.as_deref().unwrap_or(""));
        if t.is_empty() || !seen.insert(t.to_lowercase()) {
            continue;
        }
        parts.push(t);
    }
    let text = cut(&parts.join(". "), MAX_TOPIC_CHARS);
    (word_re().find_iter(&text).count() >= MIN_TOPIC_WORDS).then_some(text)
}

/// e5's prefix for symmetric tasks: "query: " on both sides.
pub fn topic_query(text: &str) -> String {
    format!("query: {text}")
}

/// A short stable hash of the text and recipe (FNV-1a, two lanes).
pub fn topic_text_hash(text: &str) -> String {
    let mut a: u32 = 0x811c9dc5;
    let mut b: u32 = 0x01000193 ^ 0x5bd1e995;
    for c in format!("{TOPIC_EMBED_VERSION}\n{text}").encode_utf16() {
        let c = c as u32;
        a = (a ^ c).wrapping_mul(0x01000193);
        b = (b ^ c).wrapping_mul(0x5bd1e995);
        b ^= b >> 15;
    }
    // `b ^= b >>> 15` leaves b a signed 32-bit number, so toString(16) can start with "-".
    let b = b as i32;
    let b = if b < 0 { format!("-{:x}", (b as i64).unsigned_abs()) } else { format!("{b:x}") };
    format!("{a:08x}{b:0>8}")
}

const STOP_WORDS: &str = "a about above after again all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its itself just let me more most my no nor not now of off on once only or other our ours out over own same she should so some such than that the their theirs them then there these they this those through to too under until up us very was we were what when where which while who whom why will with would you your yours
  welcome home homepage page website site menu skip content main contact about read learn find discover explore click here view see get more cookie cookies privacy policy terms conditions copyright rights reserved login sign subscribe newsletter follow blog news faq search
  company companies business businesses group ltd limited inc llc llp plc gmbh ag sa sas sarl srl spa bv nv oy ab as aps kg co corp corporation holding holdings team people years year since established founded leading best top quality new world one two first
  service services solution solutions provide provides providing offer offers offering help helps helping work working make makes based way ways need needs today every customers clients customer client
  der die das und ist im in den dem des ein eine einer eines mit von zu zum zur für auf aus bei nach über unter wir sie ihr ihre unser unsere uns sich auch oder als wie wird werden sind hat haben nicht noch nur mehr kontakt startseite impressum datenschutz unternehmen leistungen
  le la les un une des du de et en au aux pour par sur dans avec est sont nous vous notre nos votre vos ce cette ces qui que plus pas accueil entreprise société mentions légales
  el los las una unos unas del al y en con por para es son su sus nuestro nuestra nuestros nuestras que más como inicio empresa contacto aviso
  il lo gli le di da con per su tra fra è sono nostro nostra nostri nostre che più chi siamo azienda contatti
  het een en van voor met op aan bij uit naar zijn wij ons onze die dat niet ook meer bedrijf over
  o os um uma uns umas do da dos das em no na nos nas com por para é são nosso nossa nossos nossas que mais empresa sobre
  och att det som för med på av till är vi oss vår våra den ett en om og til med av er vi oss vår vårt den det ett en for på som ikke ja
  har have vores jeres din dine ditt dit deres kunder kunde alle eller mere også kan skal vil blir blev hos inom samt
  todos todas tus tu más sus ofrecemos somos tua tuo tuoi tue tutti tutte nostra offriamo siamo
  unserer unseren unserem unserer ihren ihrer ihnen bietet bieten sowie seit jahren votre vos notre nos seu sua seus suas
  using use used easy simple strong trusted partner based";

fn stop() -> &'static HashSet<&'static str> {
    static S: OnceLock<HashSet<&'static str>> = OnceLock::new();
    S.get_or_init(|| STOP_WORDS.split_whitespace().collect())
}

/// A company's description words for naming groups: lower case, 3+ letters, no stop words or numbers.
pub fn topic_tokens(text: &str) -> Vec<String> {
    static POSS: OnceLock<Regex> = OnceLock::new();
    static EDGE: OnceLock<Regex> = OnceLock::new();
    static NUM: OnceLock<Regex> = OnceLock::new();
    let poss = POSS.get_or_init(|| Regex::new(r"['’]s$").unwrap());
    let edge = EDGE.get_or_init(|| Regex::new(r"^[-'’]+|[-'’]+$").unwrap());
    let num = NUM.get_or_init(|| Regex::new(r"^\p{N}+$").unwrap());
    let norm: String = text.nfkc().collect::<String>().to_lowercase();
    let mut out = Vec::new();
    for m in word_re().find_iter(&norm) {
        let w = poss.replace(m.as_str(), "");
        let w = edge.replace_all(&w, "").into_owned();
        if len16(&w) < 3 || num.is_match(&w) || stop().contains(w.as_str()) {
            continue;
        }
        out.push(w);
    }
    out
}

const LANG_WORDS: [(&str, [&str; 8]); 10] = [
    ("en", ["the", "and", "with", "our", "for", "you", "your", "are"]),
    ("de", ["und", "der", "die", "das", "mit", "für", "wir", "sie"]),
    ("fr", ["les", "des", "et", "pour", "avec", "nous", "vous", "une"]),
    ("es", ["los", "las", "para", "con", "una", "nuestro", "que", "del"]),
    ("it", ["il", "della", "per", "con", "che", "una", "sono", "nostri"]),
    ("nl", ["het", "een", "van", "voor", "met", "onze", "wij", "zijn"]),
    ("pt", ["os", "para", "com", "uma", "nossa", "que", "dos", "são"]),
    ("sv", ["och", "att", "för", "med", "som", "är", "vi", "till"]),
    ("da", ["og", "til", "med", "vi", "som", "har", "det", "af"]),
    ("fi", ["ja", "on", "ovat", "että", "kanssa", "meidän", "tai", "myös"]),
];

/// The main language of a text, from its commonest small words.
pub fn text_language(text: &str) -> String {
    static SPLIT: OnceLock<Regex> = OnceLock::new();
    let lower = text.to_lowercase();
    let words: Vec<&str> = SPLIT.get_or_init(|| Regex::new(r"[^\p{L}]+").unwrap()).split(&lower).collect();
    let (mut best, mut most) = ("en", 0);
    for (lang, list) in LANG_WORDS {
        let n = words.iter().filter(|w| list.contains(w)).count();
        if n > most {
            most = n;
            best = lang;
        }
    }
    best.to_string()
}

/// A word's crude stem: its first 5 letters, lower case.
pub fn stem_of(w: &str) -> String {
    cut(&w.to_lowercase(), 5)
}

// ---------------------------------------------------------------- vectors.ts

const SCALE: f64 = 127.0;

/// A unit vector (any numbers) → int8, as quantize does.
pub fn quantize(v: &[f64]) -> Vec<i8> {
    v.iter()
        .map(|x| {
            let r = round(x * SCALE);
            if r.is_nan() {
                0
            } else {
                r.clamp(-127.0, 127.0) as i8
            }
        })
        .collect()
}

/// The means centreBy uses, from int8 rows and each row's group (languages with at least 8 rows).
pub fn centre_means(data: &[i8], dims: usize, groups: &[String]) -> CentreMeans {
    let n = data.len() / dims;
    let mut order: Vec<String> = Vec::new();
    let mut sums: HashMap<String, (Vec<f64>, usize)> = HashMap::new();
    let mut total = vec![0f64; dims];
    for r in 0..n {
        let g = groups.get(r).cloned().unwrap_or_default();
        let s = sums.entry(g.clone()).or_insert_with(|| {
            order.push(g.clone());
            (vec![0f64; dims], 0)
        });
        s.1 += 1;
        for d in 0..dims {
            let x = data[r * dims + d] as f64 / SCALE;
            s.0[d] += x;
            total[d] += x;
        }
    }
    let all = (0..dims).map(|d| if n > 0 { (total[d] / n as f64) as f32 } else { 0.0 }).collect();
    let mut by = HashMap::new();
    for g in order {
        let (sum, k) = &sums[&g];
        if !g.is_empty() && *k >= 8 {
            by.insert(g, sum.iter().map(|x| (x / *k as f64) as f32).collect());
        }
    }
    CentreMeans { all, by }
}

fn r5(x: f32) -> Value {
    super::jn(round(x as f64 * 1e5) / 1e5)
}

/// The means as topic_state.means stores them (5 decimals).
pub fn means_to_json(m: &CentreMeans) -> Value {
    let mut keys: Vec<&String> = m.by.keys().collect();
    keys.sort();
    let by: serde_json::Map<String, Value> = keys.into_iter().map(|k| (k.clone(), Value::Array(m.by[k].iter().map(|x| r5(*x)).collect()))).collect();
    json!({ "all": m.all.iter().map(|x| r5(*x)).collect::<Vec<_>>(), "by": by })
}

/// topic_state.means back, or None when it isn't a full set.
pub fn means_from_json(v: &Value) -> Option<CentreMeans> {
    let f32s = |a: &Value| a.as_array().map(|a| a.iter().map(|x| super::super::js::number(Some(x)) as f32).collect::<Vec<f32>>());
    let all = f32s(&v["all"]).filter(|a| a.len() == TOPIC_DIMS)?;
    let by = v["by"].as_object().map(|o| o.iter().filter_map(|(k, x)| Some((k.clone(), f32s(x)?))).collect()).unwrap_or_default();
    Some(CentreMeans { all, by })
}

// ---------------------------------------------------------------- linkage.ts

/// Average linkage's settings and the grouping defaults (groups.ts TOPIC_DEFAULTS).
pub const THRESHOLD: f64 = 0.1;
pub const JOIN_THRESHOLD: f64 = 0.15;
pub const K: usize = 15;
pub const MIN_CLUSTER_SIZE: usize = 3;
pub const REBUILD_DAYS: f64 = 7.0;
pub const REBUILD_GROWTH: f64 = 0.2;

/// Each row's k nearest other rows (indices, cosines; padded with u32::MAX and -1).
pub struct Knn {
    pub k: usize,
    pub idx: Vec<u32>,
    pub score: Vec<f32>,
}

/// vectors.ts knnExact: the plain exact search (ties to the lower index, scores rounded as a Float32Array does).
pub fn knn_exact(data: &[i8], dims: usize, k: usize) -> Knn {
    let n = data.len() / dims;
    let mut idx = vec![u32::MAX; n * k];
    let mut score = vec![-1f32; n * k];
    let mut top: Vec<(i32, u32)> = Vec::with_capacity(k + 1);
    for r in 0..n {
        top.clear();
        let row = &data[r * dims..(r + 1) * dims];
        for j in 0..n {
            if j == r {
                continue;
            }
            let s: i32 = row.iter().zip(&data[j * dims..(j + 1) * dims]).map(|(a, b)| *a as i32 * *b as i32).sum();
            if top.len() == k && s <= top[k - 1].0 {
                continue;
            }
            let at = top.partition_point(|&(ts, ti)| ts > s || (ts == s && ti < j as u32));
            top.insert(at, (s, j as u32));
            top.truncate(k);
        }
        for (m, (s, i)) in top.iter().enumerate() {
            idx[r * k + m] = *i;
            score[r * k + m] = (*s as f64 / (SCALE * SCALE)) as f32;
        }
    }
    Knn { k, idx, score }
}

/// The heap linkage.ts keeps: (similarity, a, b), largest first, the same sift order.
#[derive(Default)]
struct Heap {
    s: Vec<f64>,
    a: Vec<usize>,
    b: Vec<usize>,
}

impl Heap {
    fn swap(&mut self, i: usize, j: usize) {
        self.s.swap(i, j);
        self.a.swap(i, j);
        self.b.swap(i, j);
    }
    fn push(&mut self, sim: f64, a: usize, b: usize) {
        let mut i = self.s.len();
        self.s.push(sim);
        self.a.push(a);
        self.b.push(b);
        while i > 0 {
            let p = (i - 1) >> 1;
            if self.s[p] >= sim {
                break;
            }
            self.swap(i, p);
            i = p;
        }
    }
    fn pop(&mut self) -> (f64, usize, usize) {
        let top = (self.s[0], self.a[0], self.b[0]);
        let last = self.s.len() - 1;
        self.swap(0, last);
        self.s.pop();
        self.a.pop();
        self.b.pop();
        let mut i = 0;
        loop {
            let l = 2 * i + 1;
            let r = l + 1;
            let mut m = i;
            if l < self.s.len() && self.s[l] > self.s[m] {
                m = l;
            }
            if r < self.s.len() && self.s[r] > self.s[m] {
                m = r;
            }
            if m == i {
                break;
            }
            self.swap(i, m);
            i = m;
        }
        top
    }
}

/// Average-linkage clustering with a threshold on the kNN graph: (labels, -1 for ungrouped; clusters).
pub fn average_linkage(data: &[i8], dims: usize, knn: &Knn, threshold: f64, min_cluster_size: usize) -> (Vec<i32>, usize) {
    let n = data.len() / dims;
    let mut sums: Vec<Option<Vec<f32>>> = (0..n).map(|i| Some((0..dims).map(|d| (data[i * dims + d] as f64 / 127.0) as f32).collect())).collect();
    let mut size = vec![1usize; n];
    let mut owner: Vec<usize> = (0..n).collect();
    fn find(owner: &mut [usize], mut x: usize) -> usize {
        while owner[x] != x {
            owner[x] = owner[owner[x]];
            x = owner[x];
        }
        x
    }
    let mut heap = Heap::default();
    for i in 0..n {
        for j in 0..knn.k {
            let t = knn.idx[i * knn.k + j];
            if t == u32::MAX {
                break;
            }
            let sim = knn.score[i * knn.k + j] as f64;
            if sim >= threshold {
                heap.push(sim, i, t as usize);
            }
        }
    }
    while !heap.s.is_empty() {
        let (sim, x, y) = heap.pop();
        if sim < threshold {
            break;
        }
        let a = find(&mut owner, x);
        let b = find(&mut owner, y);
        if a == b {
            continue;
        }
        let now = {
            let (xs, ys) = (sums[a].as_ref().unwrap(), sums[b].as_ref().unwrap());
            let mut s = 0f64;
            for d in 0..dims {
                s += xs[d] as f64 * ys[d] as f64;
            }
            s / (size[a] as f64 * size[b] as f64)
        };
        if now < sim - 1e-9 {
            if now >= threshold {
                heap.push(now, a, b);
            }
            continue;
        }
        let (keep, gone) = if size[a] >= size[b] { (a, b) } else { (b, a) };
        let sg = sums[gone].take().unwrap();
        let sk = sums[keep].as_mut().unwrap();
        for d in 0..dims {
            sk[d] += sg[d];
        }
        size[keep] += size[gone];
        owner[gone] = keep;
    }
    let mut labels = vec![-1i32; n];
    let mut ids: HashMap<usize, i32> = HashMap::new();
    for (i, label) in labels.iter_mut().enumerate() {
        let g = find(&mut owner, i);
        if size[g] < min_cluster_size {
            continue;
        }
        let next = ids.len() as i32;
        *label = *ids.entry(g).or_insert(next);
    }
    (labels, ids.len())
}

// ---------------------------------------------------------------- groups.ts

/// Smallest group for a workspace of n companies: 3 up to 1,500, then about n / 500.
pub fn min_cluster_size_for(n: usize) -> usize {
    MIN_CLUSTER_SIZE.max(round(n as f64 / 500.0) as usize)
}

/// Cluster labels (biggest group 0, -1 ungrouped).
pub fn cluster_vectors(data: &[i8], dims: usize, knn: &Knn, min_cluster_size: usize) -> (Vec<i32>, usize) {
    let (raw, clusters) = average_linkage(data, dims, knn, THRESHOLD, min_cluster_size);
    let mut sizes = vec![0usize; clusters];
    for l in &raw {
        if *l >= 0 {
            sizes[*l as usize] += 1;
        }
    }
    let mut order: Vec<usize> = (0..clusters).collect();
    order.sort_by(|a, b| sizes[*b].cmp(&sizes[*a]).then(a.cmp(b)));
    let mut remap = vec![0i32; clusters];
    for (i, g) in order.iter().enumerate() {
        remap[*g] = i as i32;
    }
    (raw.iter().map(|l| if *l >= 0 { remap[*l as usize] } else { -1 }).collect(), clusters)
}

/// A group's members, centroid, join radius and most typical members.
#[derive(Debug, Clone)]
pub struct GroupShape {
    pub members: Vec<usize>,
    pub centroid: Vec<i8>,
    pub radius: f64,
    pub typical: Vec<usize>,
}

/// Unit mean of some rows, int8.
pub fn centroid_of(data: &[i8], dims: usize, rows: &[usize]) -> Vec<i8> {
    let mut sum = vec![0f64; dims];
    for r in rows {
        for d in 0..dims {
            sum[d] += data[r * dims + d] as f64;
        }
    }
    let norm = sum.iter().map(|x| x * x).sum::<f64>().sqrt();
    let norm = if norm == 0.0 || norm.is_nan() { 1.0 } else { norm };
    quantize(&sum.iter().map(|x| x / norm).collect::<Vec<_>>())
}

/// Each group's shape, and each row's similarity to its centroid (f32, 0 for ungrouped).
pub fn describe_groups(data: &[i8], dims: usize, labels: &[i32], clusters: usize) -> (Vec<GroupShape>, Vec<f32>) {
    let mut members: Vec<Vec<usize>> = vec![vec![]; clusters];
    for (i, l) in labels.iter().enumerate() {
        if *l >= 0 {
            members[*l as usize].push(i);
        }
    }
    let mut fit = vec![0f32; labels.len()];
    let groups = members
        .into_iter()
        .map(|rows| {
            let centroid = centroid_of(data, dims, &rows);
            let sims: Vec<f64> = rows.iter().map(|r| cos_i8(&data[r * dims..(r + 1) * dims], &centroid)).collect();
            for (i, r) in rows.iter().enumerate() {
                fit[*r] = sims[i] as f32;
            }
            let mean_length = sims.iter().sum::<f64>() / rows.len().max(1) as f64;
            let radius = (JOIN_THRESHOLD / mean_length.max(1e-6)).min(1.0);
            let mut typical: Vec<(usize, f64)> = rows.iter().copied().zip(sims.iter().copied()).collect();
            typical.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
            GroupShape { members: rows, centroid, radius: round3(radius), typical: typical.into_iter().map(|(r, _)| r).collect() }
        })
        .collect();
    (groups, fit)
}

/// Class-based TF-IDF counted one company at a time (groups.ts TermCounter).
pub struct TermCounter {
    groups: usize,
    per_group: Vec<HashMap<String, u32>>,
    overall: HashMap<String, u32>,
    words: usize,
    sizes: Vec<u32>,
}

impl TermCounter {
    pub fn new(groups: usize) -> Self {
        TermCounter { groups, per_group: vec![HashMap::new(); groups], overall: HashMap::new(), words: 0, sizes: vec![0; groups] }
    }

    pub fn add(&mut self, group: i32, tokens: &[String]) {
        if group < 0 || group as usize >= self.groups {
            return;
        }
        let g = group as usize;
        let mut seen: HashSet<String> = HashSet::new();
        for i in 0..tokens.len() {
            seen.insert(tokens[i].clone());
            if i + 1 < tokens.len() && tokens[i] != tokens[i + 1] {
                seen.insert(format!("{} {}", tokens[i], tokens[i + 1]));
            }
        }
        self.words += seen.len();
        self.sizes[g] += 1;
        let m = &mut self.per_group[g];
        for w in seen {
            *self.overall.entry(w.clone()).or_insert(0) += 1;
            *m.entry(w).or_insert(0) += 1;
        }
        if m.len() > 50_000 {
            m.retain(|_, c| *c >= 2);
        }
    }

    pub fn terms(&self, top: usize) -> Vec<Vec<String>> {
        let avg = if self.groups > 0 { self.words as f64 / self.groups as f64 } else { 1.0 };
        let companies: f64 = self.sizes.iter().map(|x| *x as f64).sum();
        self.per_group
            .iter()
            .enumerate()
            .map(|(g, counts)| {
                let size = if self.sizes[g] == 0 { 1.0 } else { self.sizes[g] as f64 };
                let need = 2f64.max((size * 0.15).ceil());
                let mut scored: Vec<(&String, f64)> = counts
                    .iter()
                    .filter(|(w, c)| **c as f64 >= need && **c as f64 / size >= 1.5 * (self.overall[*w] as f64 / companies))
                    .map(|(w, c)| (w, (*c as f64 / size) * (1.0 + avg / self.overall[w] as f64).ln() * if w.contains(' ') { 1.15 } else { 1.0 }))
                    .collect();
                scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then_with(|| crate::tasks::js::locale_compare(a.0, b.0)));
                let mut out: Vec<String> = Vec::new();
                let mut used: HashSet<String> = HashSet::new();
                for (w, _) in scored {
                    if out.len() >= top {
                        break;
                    }
                    let parts: Vec<&str> = w.split(' ').collect();
                    if parts.iter().any(|p| used.contains(&stem_of(p))) {
                        continue;
                    }
                    out.push(w.clone());
                    for p in parts {
                        used.insert(stem_of(p));
                    }
                }
                out
            })
            .collect()
    }
}

fn upper_first(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

/// "Dental, implants, orthodontics" from the first three terms.
pub fn label_from_terms(terms: &[String]) -> String {
    if terms.is_empty() {
        return "Unnamed group".into();
    }
    upper_first(&terms[..terms.len().min(3)].join(", "))
}

/// A language model's name for a group, kept only when short and sharing a word stem with the terms.
pub fn check_group_label(label: &Value, terms: &[String]) -> Option<String> {
    static QUOTES: OnceLock<Regex> = OnceLock::new();
    let label = label.as_str()?;
    let l = super::squash(label);
    let l = QUOTES.get_or_init(|| Regex::new(r#"^["'“”]+|["'“”.]+$"#).unwrap()).replace_all(&l, "");
    let l = trim(&l);
    let words = topic_tokens(l);
    if len16(l) < 3 || len16(l) > 40 || l.split(' ').count() > 4 || words.is_empty() {
        return None;
    }
    let stems: HashSet<String> = terms.iter().flat_map(|t| t.split(' ').map(stem_of).collect::<Vec<_>>()).collect();
    words.iter().any(|w| stems.contains(&stem_of(w))).then(|| upper_first(l))
}

/// The nearest group a company may join (within its radius): (group, score).
pub fn nearest_group(v: &[i8], groups: &[(Vec<i8>, f64)]) -> Option<(usize, f64)> {
    let mut best: Option<(usize, f64)> = None;
    for (i, (c, radius)) in groups.iter().enumerate() {
        let s = cos_i8(v, c);
        if s >= *radius && best.is_none_or(|b| s > b.1) {
            best = Some((i, s));
        }
    }
    best
}

/// New groups keep the id of the old group they mostly are (Jaccard of members at least 0.5, each old id once).
pub fn keep_group_ids(old: &[(String, HashSet<String>)], fresh: &[Vec<String>]) -> Vec<Option<String>> {
    let mut owner: HashMap<&str, usize> = HashMap::new();
    for (o, (_, members)) in old.iter().enumerate() {
        for m in members {
            owner.insert(m.as_str(), o);
        }
    }
    let mut pairs: Vec<(usize, usize, f64)> = Vec::new();
    for (f, members) in fresh.iter().enumerate() {
        let mut overlap: Vec<(usize, usize)> = Vec::new();
        for m in members {
            if let Some(o) = owner.get(m.as_str()) {
                match overlap.iter_mut().find(|x| x.0 == *o) {
                    Some(x) => x.1 += 1,
                    None => overlap.push((*o, 1)),
                }
            }
        }
        for (o, inter) in overlap {
            let j = inter as f64 / (members.len() + old[o].1.len() - inter) as f64;
            if j >= 0.5 {
                pairs.push((o, f, j));
            }
        }
    }
    pairs.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
    let mut out: Vec<Option<String>> = vec![None; fresh.len()];
    let mut used: HashSet<usize> = HashSet::new();
    for (o, f, _) in pairs {
        if used.contains(&o) || out[f].is_some() {
            continue;
        }
        used.insert(o);
        out[f] = Some(old[o].0.clone());
    }
    out
}

// ---------------------------------------------------------------- link.ts

pub const GROUP_TOPIC_E5_MIN: f64 = 0.82;
pub const GROUP_TOPIC_E5_MARGIN: f64 = 0.01;
pub const GROUP_TOPIC_RULES_MIN: f64 = 0.8;

/// A group linked to an intent topic: (topic id, "rules" or "e5", score).
pub fn link_group_to_topic(terms: &[String], centroid: Option<&[f64]>, topics: &[Topic], topic_vectors: &[(String, Vec<f64>)]) -> Option<(String, &'static str, f64)> {
    let usable: Vec<Topic> = topics.iter().filter(|t| ["industry", "service", "product"].contains(&t.kind.as_str())).cloned().collect();
    let text = terms[..terms.len().min(6)].join(". ");
    if !text.is_empty() {
        if let Some(hit) = match_topic_rules(&text, &usable, "") {
            if hit.by == "rules" && hit.score >= GROUP_TOPIC_RULES_MIN {
                return Some((hit.topic_id, "rules", hit.score));
            }
        }
    }
    let c = centroid?;
    if topic_vectors.is_empty() {
        return None;
    }
    let allowed: HashSet<&str> = usable.iter().filter(|t| t.kind == "industry").map(|t| t.id.as_str()).collect();
    let mut ranked: Vec<(&str, f64)> = topic_vectors.iter().filter(|(id, _)| allowed.contains(id.as_str())).map(|(id, v)| (id.as_str(), cosine(c, v))).collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let first = ranked.first()?;
    if first.1 < GROUP_TOPIC_E5_MIN || ranked.get(1).is_some_and(|s| first.1 - s.1 < GROUP_TOPIC_E5_MARGIN) {
        return None;
    }
    Some((first.0.to_string(), "e5", round2(first.1)))
}

// ---------------------------------------------------------------- label.ts

pub fn group_label_schema() -> Value {
    json!({ "type": "object", "properties": { "label": { "type": "string", "maxLength": 40 } }, "required": ["label"] })
}

pub fn group_label_prompt(terms: &[String], examples: &[String]) -> String {
    let mut lines = vec![
        "These companies were grouped together because their websites describe similar work.".to_string(),
        format!("Words that set the group apart: {}.", terms[..terms.len().min(8)].join(", ")),
        "Some of the companies:".to_string(),
    ];
    for e in examples.iter().take(5) {
        lines.push(format!("- {}", cut(&super::squash(e), 200)));
    }
    lines.push("Name the group in 2 to 4 plain words that say what these companies do, using the words above where they fit (for example \"Dental clinics\" or \"Freight forwarding\"). No company names.".into());
    lines.join("\n")
}

// ---------------------------------------------------------------- similar.ts

/// Fewer seeds than this and look-alikes aren't scored.
pub const LOOKALIKE_MIN_SEEDS: usize = 2;

/// Every company's closest customer: (id, score, nearest), in row order (the seeds compared with each other only).
pub fn lookalikes(ids: &[String], data: &[i8], dims: usize, seeds: &[String]) -> Vec<(String, f64, String)> {
    let pos: HashMap<&str, usize> = ids.iter().enumerate().map(|(i, id)| (id.as_str(), i)).collect();
    let mut seen = HashSet::new();
    let rows: Vec<usize> = seeds.iter().filter(|s| seen.insert(s.as_str())).filter_map(|s| pos.get(s.as_str()).copied()).collect();
    if rows.len() < LOOKALIKE_MIN_SEEDS {
        return vec![];
    }
    let mut out = Vec::new();
    for r in 0..ids.len() {
        let (mut best, mut from) = (f64::NEG_INFINITY, None);
        for &s in &rows {
            if s == r {
                continue;
            }
            let v = cos_i8(&data[r * dims..(r + 1) * dims], &data[s * dims..(s + 1) * dims]);
            if v > best {
                best = v;
                from = Some(s);
            }
        }
        if let Some(f) = from {
            out.push((ids[r].clone(), round3(best), ids[f].clone()));
        }
    }
    out
}
