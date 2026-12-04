//! Core ML against the CPU for the e5 embedder and GLiNER, on real model files: speed (first load included, since
//! Core ML compiles the model then), and whether the answers match. Run by hand, never in the normal test run:
//!
//!   CLIMBOS_BENCH_MODELS=/path/to/models cargo test --lib --release coreml_vs_cpu -- --ignored --nocapture
//!
//! The folder holds copies of the installed `e5-small` and `gliner-multi` folders (each `model.onnx` and
//! `tokenizer.json` somewhere inside). Use copies: Core ML writes its compiled model into a `coreml` folder beside
//! each `model.onnx`, and this test deletes that folder first to time a cold load.

use std::path::{Path, PathBuf};
use std::time::Instant;

use super::embed::Embedder;
use super::gliner::{Entity, Gliner};
use super::{everyday_threads, Accel};

fn find(dir: &Path, name: &str) -> Option<PathBuf> {
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() && p.file_name().is_some_and(|n| n != "coreml") {
            if let Some(f) = find(&p, name) {
                return Some(f);
            }
        } else if p.file_name().is_some_and(|n| n == name) {
            return Some(p);
        }
    }
    None
}

/// A model's `model.onnx` and `tokenizer.json` under `root/id` (also the Directory's gate, gate/directory.rs).
pub(crate) fn model_files(root: &Path, id: &str) -> (PathBuf, PathBuf) {
    model(root, id)
}

fn model(root: &Path, id: &str) -> (PathBuf, PathBuf) {
    let dir = root.join(id);
    (find(&dir, "model.onnx").expect("model.onnx"), find(&dir, "tokenizer.json").expect("tokenizer.json"))
}

/// Job titles and names as the Directory embeds them, in the varied lengths real rows have.
fn texts(n: usize) -> Vec<String> {
    let seniority = ["", "Senior ", "Lead ", "Head of ", "VP ", "Chief ", "Junior ", "Principal ", "Associate ", "Director of "];
    let role = [
        "Software Engineer", "Marketing", "Sales Development Representative", "Product Manager", "Data Scientist", "Customer Success",
        "Finance", "Operations", "Human Resources", "Account Executive", "Brand Partnerships", "Growth", "Recruiter", "Designer",
        "Business Development", "Supply Chain", "Legal Counsel", "Merchandising", "E-commerce", "Procurement",
    ];
    let suffix = ["", " (EMEA)", ", North America", " – Enterprise", " at a Series B startup", " and Partnerships", " / Interim", ""];
    let first = ["Maria", "John", "Aisha", "Wei", "Lukas", "Sofia", "Rahul", "Emma", "Kenji", "Fatima", "Oliver", "Chloé", "Mateo", "Zara"];
    let last = ["García", "Smith", "Khan", "Zhang", "Müller", "Rossi", "Patel", "Johnson", "Tanaka", "Al-Sayed", "Brown", "Dubois", "López"];
    let company = ["Acme Corp", "Globex", "Initech", "Umbrella Group", "Stark Industries", "Wayne Enterprises", "Hooli", "Vandelay Imports"];
    (0..n)
        .map(|i| match i % 3 {
            0 => format!("passage: {}{}{}", seniority[i % seniority.len()], role[(i / 3) % role.len()], suffix[(i / 7) % suffix.len()]),
            1 => format!("passage: {} {}", first[i % first.len()], last[(i / 5) % last.len()]),
            _ => format!(
                "passage: {} {}, {}{} at {}",
                first[(i / 2) % first.len()],
                last[i % last.len()],
                seniority[(i / 11) % seniority.len()],
                role[i % role.len()],
                company[(i / 13) % company.len()]
            ),
        })
        .collect()
}

fn page_texts(n: usize) -> Vec<String> {
    let base = texts(n * 3);
    (0..n)
        .map(|i| {
            let a = base[i * 3 + 2].trim_start_matches("passage: ");
            let b = base[(i * 3 + 5) % base.len()].trim_start_matches("passage: ");
            format!("Meet our team. {a} leads the group since 2019. Reach out to {b} for press enquiries, or call our office in Berlin.")
        })
        .collect()
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn timed<T>(f: impl FnOnce() -> T) -> (T, f64) {
    let t = Instant::now();
    let r = f();
    (r, t.elapsed().as_secs_f64() * 1000.0)
}

#[test]
#[ignore = "benchmark: needs real model files in CLIMBOS_BENCH_MODELS"]
fn coreml_vs_cpu_benchmark() {
    let Some(root) = std::env::var_os("CLIMBOS_BENCH_MODELS").map(PathBuf::from) else {
        eprintln!("CLIMBOS_BENCH_MODELS isn't set; skipped.");
        return;
    };
    let threads = everyday_threads();
    eprintln!("threads per session: {threads}");

    // e5-small.
    let (onnx, tok) = model(&root, "e5-small");
    let _ = std::fs::remove_dir_all(onnx.parent().unwrap().join("coreml"));
    let input = texts(4096);
    let (cpu, cpu_load) = timed(|| Embedder::load(&onnx, &tok, 256, threads, Accel::Cpu).unwrap());
    let mut cpu = cpu;
    let (cpu_first, cpu_first_ms) = timed(|| cpu.embed(&input).unwrap());
    let (_, cpu_ms) = timed(|| cpu.embed(&input).unwrap());
    eprintln!("e5 CPU: load {cpu_load:.0} ms, 4,096 texts first {cpu_first_ms:.0} ms, again {cpu_ms:.0} ms ({:.0} ms per 1,000)", cpu_ms / 4.096);

    let (cm, cold) = timed(|| Embedder::load(&onnx, &tok, 256, threads, Accel::CoreMl).unwrap());
    assert_eq!(cm.accel, Accel::CoreMl, "Core ML didn't load");
    drop(cm);
    let (cm, warm) = timed(|| Embedder::load(&onnx, &tok, 256, threads, Accel::CoreMl).unwrap());
    let mut cm = cm;
    let (cm_first, cm_first_ms) = timed(|| cm.embed(&input).unwrap());
    let (_, cm_ms) = timed(|| cm.embed(&input).unwrap());
    eprintln!(
        "e5 Core ML: cold load (compile) {cold:.0} ms, cached load {warm:.0} ms, 4,096 texts first {cm_first_ms:.0} ms, again {cm_ms:.0} ms ({:.0} ms per 1,000)",
        cm_ms / 4.096
    );
    let sims: Vec<f32> = cpu_first.iter().zip(&cm_first).map(|(a, b)| cosine(a, b)).collect();
    let avg = sims.iter().sum::<f32>() / sims.len() as f32;
    let min = sims.iter().cloned().fold(f32::INFINITY, f32::min);
    eprintln!("e5 CPU vs Core ML cosine: average {avg:.6}, min {min:.6}");

    for batch in [8, 16, 32, 64, 128] {
        cpu.batch = batch;
        cm.batch = batch;
        let (_, c) = timed(|| cpu.embed(&input).unwrap());
        let (_, m) = timed(|| cm.embed(&input).unwrap());
        eprintln!("e5 internal batch {batch:>3}: CPU {:.0} ms per 1,000, Core ML {:.0} ms per 1,000", c / 4.096, m / 4.096);
    }
    drop(cpu);
    drop(cm);

    // GLiNER.
    let (onnx, tok) = model(&root, "gliner-multi");
    let _ = std::fs::remove_dir_all(onnx.parent().unwrap().join("coreml"));
    let pages = page_texts(200);
    let labels: Vec<String> = ["person", "job title", "organization"].iter().map(|s| s.to_string()).collect();
    let run = |g: &mut Gliner| -> Vec<Vec<Entity>> { pages.iter().map(|t| g.extract(t, &labels, 0.5).unwrap()).collect() };
    let (g, cpu_load) = timed(|| Gliner::load(&onnx, &tok, threads, Accel::Cpu).unwrap());
    let mut g = g;
    let (cpu_out, cpu_ms) = timed(|| run(&mut g));
    let (_, cpu_ms2) = timed(|| run(&mut g));
    eprintln!("GLiNER CPU: load {cpu_load:.0} ms, 200 texts {cpu_ms:.0} ms, again {cpu_ms2:.0} ms");
    drop(g);
    let (g, cold) = timed(|| Gliner::load(&onnx, &tok, threads, Accel::CoreMl).unwrap());
    assert_eq!(g.accel, Accel::CoreMl, "Core ML didn't load GLiNER");
    drop(g);
    let (g, warm) = timed(|| Gliner::load(&onnx, &tok, threads, Accel::CoreMl).unwrap());
    let mut g = g;
    let (cm_out, cm_ms) = timed(|| run(&mut g));
    let (_, cm_ms2) = timed(|| run(&mut g));
    eprintln!("GLiNER Core ML: cold load {cold:.0} ms, cached load {warm:.0} ms, 200 texts {cm_ms:.0} ms, again {cm_ms2:.0} ms");
    let key = |e: &Entity| (e.text.clone(), e.label.clone(), e.start, e.end);
    let (mut same, mut differ, mut max_score) = (0, 0, 0f32);
    for (a, b) in cpu_out.iter().zip(&cm_out) {
        if a.iter().map(key).collect::<Vec<_>>() == b.iter().map(key).collect::<Vec<_>>() {
            same += 1;
            for (x, y) in a.iter().zip(b) {
                max_score = max_score.max((x.score - y.score).abs());
            }
        } else {
            differ += 1;
            if differ <= 3 {
                eprintln!("  differs:\n    CPU     {:?}\n    Core ML {:?}", a.iter().map(key).collect::<Vec<_>>(), b.iter().map(key).collect::<Vec<_>>());
            }
        }
    }
    let total: usize = cpu_out.iter().map(Vec::len).sum();
    eprintln!("GLiNER entities: {total} on the CPU; texts with the same entities {same}, different {differ}; largest score difference {max_score:.5}");
}
