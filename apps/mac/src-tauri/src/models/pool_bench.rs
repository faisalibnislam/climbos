//! ONNX Runtime on Apple silicon without model files: a synthetic e5-sized network (12 layers of 384 → 1536 → 384
//! matrix products, like e5-small's feed-forward blocks; in fp32 and in e5's int8 export pattern) built in memory and
//! run in e5's pattern (a batch of 16 short texts, ~160 rows, then a pause while the next batch is tokenised).
//! Measures, per setting, the time per batch and the CPU time it burned: intra-op thread counts, intra-op spinning
//! on and off, and a session loaded on a background-QoS thread (whose pool threads must be background too: checked).
//! Run by hand (a debug build is fine: the work is in ONNX Runtime's prebuilt library):
//!
//!   cargo test --lib onnx_pool_benchmark -- --ignored --nocapture
//!
//! The numbers in HANDOFF.md (2026-12-07, apple-silicon) came from this test.

use std::time::{Duration, Instant};

use super::{ort_env, session_builder_with, Accel, SessionQos};

// ------------------------------------------------------------------------------------------------ a tiny ONNX writer

fn varint(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        if v == 0 {
            out.push(b);
            return;
        }
        out.push(b | 0x80);
    }
}

fn field_varint(out: &mut Vec<u8>, field: u32, v: u64) {
    varint(out, (field as u64) << 3);
    varint(out, v);
}

fn field_bytes(out: &mut Vec<u8>, field: u32, b: &[u8]) {
    varint(out, ((field as u64) << 3) | 2);
    varint(out, b.len() as u64);
    out.extend_from_slice(b);
}

/// ValueInfoProto for a float tensor; `None` dims are symbolic ("rows").
fn value_info(name: &str, dims: &[Option<u64>]) -> Vec<u8> {
    let mut shape = vec![];
    for d in dims {
        let mut dim = vec![];
        match d {
            Some(v) => field_varint(&mut dim, 1, *v),
            None => field_bytes(&mut dim, 2, b"rows"),
        }
        field_bytes(&mut shape, 1, &dim);
    }
    let mut tensor = vec![];
    field_varint(&mut tensor, 1, 1); // FLOAT
    field_bytes(&mut tensor, 2, &shape);
    let mut ty = vec![];
    field_bytes(&mut ty, 1, &tensor);
    let mut vi = vec![];
    field_bytes(&mut vi, 1, name.as_bytes());
    field_bytes(&mut vi, 2, &ty);
    vi
}

fn node(op: &str, inputs: &[&str], output: &str) -> Vec<u8> {
    let mut n = vec![];
    for i in inputs {
        field_bytes(&mut n, 1, i.as_bytes());
    }
    field_bytes(&mut n, 2, output.as_bytes());
    field_bytes(&mut n, 4, op.as_bytes());
    n
}

fn initializer(name: &str, rows: u64, cols: u64, seed: u32) -> Vec<u8> {
    let mut t = vec![];
    field_varint(&mut t, 1, rows);
    field_varint(&mut t, 1, cols);
    field_varint(&mut t, 2, 1);
    field_bytes(&mut t, 8, name.as_bytes());
    let mut s = seed.wrapping_mul(2_654_435_761).max(1);
    let scale = 1.0 / (rows as f32).sqrt();
    let mut raw = Vec::with_capacity((rows * cols * 4) as usize);
    for _ in 0..rows * cols {
        s ^= s << 13;
        s ^= s >> 17;
        s ^= s << 5;
        raw.extend_from_slice(&(((s as f32 / u32::MAX as f32) * 2.0 - 1.0) * scale).to_le_bytes());
    }
    field_bytes(&mut t, 9, &raw);
    t
}

/// An int8 weight matrix (TensorProto INT8) or a scalar (FLOAT, UINT8, INT8).
fn int8_initializer(name: &str, rows: u64, cols: u64, seed: u32) -> Vec<u8> {
    let mut t = vec![];
    field_varint(&mut t, 1, rows);
    field_varint(&mut t, 1, cols);
    field_varint(&mut t, 2, 3); // INT8
    field_bytes(&mut t, 8, name.as_bytes());
    let mut s = seed.wrapping_mul(2_654_435_761).max(1);
    let raw: Vec<u8> = (0..rows * cols)
        .map(|_| {
            s ^= s << 13;
            s ^= s >> 17;
            s ^= s << 5;
            (s >> 24) as u8
        })
        .collect();
    field_bytes(&mut t, 9, &raw);
    t
}

fn scalar(name: &str, data_type: u64, raw: &[u8]) -> Vec<u8> {
    let mut t = vec![];
    field_varint(&mut t, 2, data_type);
    field_bytes(&mut t, 8, name.as_bytes());
    field_bytes(&mut t, 9, raw);
    t
}

fn node_with_int(op: &str, inputs: &[&str], outputs: &[&str], attr: (&str, u64)) -> Vec<u8> {
    let mut n = vec![];
    for i in inputs {
        field_bytes(&mut n, 1, i.as_bytes());
    }
    for o in outputs {
        field_bytes(&mut n, 2, o.as_bytes());
    }
    field_bytes(&mut n, 4, op.as_bytes());
    if !attr.0.is_empty() {
        let mut a = vec![];
        field_bytes(&mut a, 1, attr.0.as_bytes());
        field_varint(&mut a, 3, attr.1);
        field_varint(&mut a, 20, 2); // INT
        field_bytes(&mut n, 5, &a);
    }
    n
}

/// e5-small's int8 export pattern (dynamic quantisation): DynamicQuantizeLinear on the activations, MatMulInteger
/// against int8 weights, Cast to float and two scale multiplies, per matrix product.
fn int8_matmul(g: &mut Vec<u8>, input: &str, weight: &str, out: &str, tag: &str) {
    let (q, qs, qz, mi, f, m1) = (format!("{tag}_q"), format!("{tag}_qs"), format!("{tag}_qz"), format!("{tag}_mi"), format!("{tag}_f"), format!("{tag}_m1"));
    field_bytes(g, 1, &node_with_int("DynamicQuantizeLinear", &[input], &[&q, &qs, &qz], ("", 0)));
    field_bytes(g, 1, &node_with_int("MatMulInteger", &[&q, weight, &qz, "wz"], &[&mi], ("", 0)));
    field_bytes(g, 1, &node_with_int("Cast", &[&mi], &[&f], ("to", 1)));
    field_bytes(g, 1, &node("Mul", &[&f, &qs], &m1));
    field_bytes(g, 1, &node("Mul", &[&m1, "ws"], out));
}

/// The synthetic network: x [rows, 384] → 12 × (MatMul 384×1536, Relu, MatMul 1536×384, Add x) → y [rows, 384];
/// `int8`: each MatMul as e5's int8 export does it (int8_matmul).
pub(crate) fn synthetic_model(int8: bool) -> Vec<u8> {
    let mut g = vec![];
    if int8 {
        field_bytes(&mut g, 5, &scalar("wz", 3, &[0]));
        field_bytes(&mut g, 5, &scalar("ws", 1, &(1.0f32 / 4096.0).to_le_bytes()));
    }
    let mut prev = "x".to_string();
    for l in 0..12 {
        if int8 {
            let (w1, w2) = (format!("w1_{l}"), format!("w2_{l}"));
            let (a, r, b) = (format!("a{l}"), format!("r{l}"), format!("b{l}"));
            let out = if l == 11 { "y".to_string() } else { format!("h{l}") };
            int8_matmul(&mut g, &prev, &w1, &a, &format!("l{l}a"));
            field_bytes(&mut g, 1, &node("Relu", &[&a], &r));
            int8_matmul(&mut g, &r, &w2, &b, &format!("l{l}b"));
            field_bytes(&mut g, 1, &node("Add", &[&b, &prev], &out));
            field_bytes(&mut g, 5, &int8_initializer(&w1, 384, 1536, 2 * l + 1));
            field_bytes(&mut g, 5, &int8_initializer(&w2, 1536, 384, 2 * l + 2));
            prev = out;
            continue;
        }
        let (w1, w2) = (format!("w1_{l}"), format!("w2_{l}"));
        let (a, r, b) = (format!("a{l}"), format!("r{l}"), format!("b{l}"));
        let out = if l == 11 { "y".to_string() } else { format!("h{l}") };
        field_bytes(&mut g, 1, &node("MatMul", &[&prev, &w1], &a));
        field_bytes(&mut g, 1, &node("Relu", &[&a], &r));
        field_bytes(&mut g, 1, &node("MatMul", &[&r, &w2], &b));
        field_bytes(&mut g, 1, &node("Add", &[&b, &prev], &out));
        field_bytes(&mut g, 5, &initializer(&w1, 384, 1536, 2 * l + 1));
        field_bytes(&mut g, 5, &initializer(&w2, 1536, 384, 2 * l + 2));
        prev = out;
    }
    field_bytes(&mut g, 2, b"synthetic-e5");
    field_bytes(&mut g, 11, &value_info("x", &[None, Some(384)]));
    field_bytes(&mut g, 12, &value_info("y", &[None, Some(384)]));
    let mut opset = vec![];
    field_bytes(&mut opset, 1, b"");
    field_varint(&mut opset, 2, 17);
    let mut m = vec![];
    field_varint(&mut m, 1, 8);
    field_bytes(&mut m, 7, &g);
    field_bytes(&mut m, 8, &opset);
    m
}

// ------------------------------------------------------------------------------------------------ measuring

fn cpu_time() -> Duration {
    // SAFETY: getrusage fills the struct it is given.
    let mut u: libc::rusage = unsafe { std::mem::zeroed() };
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut u) };
    let tv = |t: libc::timeval| Duration::new(t.tv_sec as u64, t.tv_usec as u32 * 1000);
    tv(u.ru_utime) + tv(u.ru_stime)
}

pub(crate) struct Run {
    pub ms_per_batch: f64,
    pub cpu_ms_per_batch: f64,
}

/// Loads the network with `threads` on the calling thread and runs `batches` e5-like batches of `rows` rows, with
/// `gap` between them (the next batch being tokenised). The first two runs warm up and aren't counted.
pub(crate) fn run(model: &[u8], threads: usize, rows: usize, batches: usize, gap: Duration, no_spin: bool) -> Run {
    run_on(model, threads, rows, batches, gap, no_spin, Accel::Cpu)
}

fn run_on(model: &[u8], threads: usize, rows: usize, batches: usize, gap: Duration, no_spin: bool, accel: Accel) -> Run {
    use ort::value::Tensor;
    let env = ort_env().unwrap();
    let mut builder = session_builder_with(env, threads, accel, None).unwrap();
    if no_spin {
        builder = builder.with_intra_op_spinning(false).unwrap();
    }
    let mut session = builder.commit_from_memory(model).unwrap();
    let input: Vec<f32> = (0..rows * 384).map(|i| ((i % 97) as f32 - 48.0) / 97.0).collect();
    let mut once = || {
        let t = Tensor::from_array(([rows, 384], input.clone())).unwrap();
        let out = session.run(ort::inputs!["x" => t]).unwrap();
        let (_, y) = out[0].try_extract_tensor::<f32>().unwrap();
        std::hint::black_box(y[0]);
    };
    once();
    once();
    let c0 = cpu_time();
    let mut busy = Duration::ZERO;
    for _ in 0..batches {
        // The gap is real work on the calling thread in the app (tokenising); a sleep here, so only ONNX Runtime's
        // pool threads can burn CPU in it.
        let t = Instant::now();
        once();
        busy += t.elapsed();
        if !gap.is_zero() {
            std::thread::sleep(gap);
        }
    }
    let cpu = cpu_time() - c0;
    Run { ms_per_batch: busy.as_secs_f64() * 1000.0 / batches as f64, cpu_ms_per_batch: cpu.as_secs_f64() * 1000.0 / batches as f64 }
}

#[derive(Debug)]
#[allow(dead_code)]
struct Topology {
    performance: u32,
    efficiency: u32,
    logical: usize,
}

/// The Mac's cores by level: perflevel0 (performance; "super" on the M5 Pro and Max), perflevel1 (efficiency; the
/// M5 Pro and Max's "performance" cores).
fn topology() -> Topology {
    let read = |name: &std::ffi::CStr| {
        let mut v: u32 = 0;
        let mut len = std::mem::size_of::<u32>();
        // SAFETY: sysctlbyname writes at most `len` bytes into `v`; the name is NUL-terminated.
        unsafe { libc::sysctlbyname(name.as_ptr(), (&mut v as *mut u32).cast(), &mut len, std::ptr::null_mut(), 0) };
        v
    };
    Topology {
        performance: read(c"hw.perflevel0.physicalcpu"),
        efficiency: read(c"hw.perflevel1.physicalcpu"),
        logical: std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
    }
}

fn set_qos(class: libc::qos_class_t) {
    // SAFETY: changes only the calling thread's QoS.
    unsafe { libc::pthread_set_qos_class_self_np(class, 0) };
}

#[test]
#[ignore = "benchmark: run by hand (see the module comment)"]
fn onnx_pool_benchmark() {
    let fp32 = synthetic_model(false);
    let model = synthetic_model(true);
    let topo = topology();
    eprintln!("cores: {topo:?}; synthetic e5: fp32 {:.1} MB, int8 {:.1} MB", fp32.len() as f64 / 1e6, model.len() as f64 / 1e6);
    let rows = 160;
    let gap = Duration::from_millis(3);

    for (name, m) in [("fp32", &fp32), ("int8", &model)] {
        eprintln!("\n-- {name}: intra-op threads (spinning on, default QoS), {rows} rows a batch, {gap:?} between batches");
        for threads in [1, 2, 4, 6, 8, 12, topo.logical] {
            let r = run(m, threads, rows, 40, gap, false);
            eprintln!("threads {threads:>2}: {:>6.1} ms a batch, CPU {:>6.1} ms a batch", r.ms_per_batch, r.cpu_ms_per_batch);
        }
    }

    eprintln!("\n-- Core ML (compute units All) against the CPU, 4 threads");
    for (name, m) in [("fp32", &fp32), ("int8", &model)] {
        let cpu = run(m, 4, rows, 20, gap, false);
        let coreml = run_on(m, 4, rows, 20, gap, false, Accel::CoreMl);
        eprintln!("{name}: CPU {:>6.1} ms a batch; Core ML {:>6.1} ms a batch (CPU time {:.1} ms)", cpu.ms_per_batch, coreml.ms_per_batch, coreml.cpu_ms_per_batch);
    }

    eprintln!("\n-- spinning (4 threads, default QoS)");
    for spin in [true, false] {
        let r = run(&model, 4, rows, 40, gap, !spin);
        eprintln!("spinning {}: {:>6.1} ms a batch, CPU {:>6.1} ms a batch", if spin { "on " } else { "off" }, r.ms_per_batch, r.cpu_ms_per_batch);
    }

    eprintln!("\n-- the QoS of the pool threads of a session loaded on a background thread");
    for class in [libc::qos_class_t::QOS_CLASS_DEFAULT, libc::qos_class_t::QOS_CLASS_BACKGROUND] {
        let (r, pool) = std::thread::scope(|s| {
            s.spawn(|| {
                set_qos(class);
                super::POOL_QOS_SEEN.lock().unwrap().clear();
                let r = run(&model, 4, rows, 20, gap, false);
                (r, super::POOL_QOS_SEEN.lock().unwrap().clone())
            })
            .join()
            .unwrap()
        });
        eprintln!("loaded at {:?}: pool threads {pool:?}; {:>6.1} ms a batch, CPU {:>6.1} ms a batch", SessionQos::of(class), r.ms_per_batch, r.cpu_ms_per_batch);
        if SessionQos::of(class) == SessionQos::Background {
            assert!(!pool.is_empty() && pool.iter().all(|q| *q == SessionQos::Background), "{pool:?}");
        }
    }
}
