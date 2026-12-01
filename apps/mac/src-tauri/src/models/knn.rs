//! Exact k nearest neighbours over int8 unit vectors, for topic clusters
//! (docs/mac-architecture-plan.md stage 2c item 12). The engine sends a
//! workspace's company embeddings (e5, quantised to int8: x * 127, rounded) and
//! gets back each row's k most similar rows; the clustering itself (HDBSCAN on
//! this graph) runs in TypeScript (packages/leads/src/topics/hdbscan.ts).
//!
//! Brute force on purpose: every pair is compared, so nothing is missed, and
//! at 50,000 companies it is ~1.25 billion int8 dot products, a second or two
//! on a few cores. Memory is the input plus k neighbours a row.

use std::thread;

/// Integer dot product of two int8 vectors (both at most 127 in size, 384 numbers: fits an i32).
#[inline]
fn dot(a: &[i8], b: &[i8]) -> i32 {
    a.iter().zip(b).map(|(&x, &y)| x as i32 * y as i32).sum()
}

/// Four rows' dot products with one candidate row. On Apple silicon (and any Arm with the dot-product
/// instructions) SDOT does 16 multiply-adds an instruction and the candidate is loaded once for all four;
/// elsewhere the plain loop, which the compiler vectorises.
#[inline]
fn dot4(q: [&[i8]; 4], c: &[i8]) -> [i32; 4] {
    #[cfg(target_arch = "aarch64")]
    {
        if c.len().is_multiple_of(16) && std::arch::is_aarch64_feature_detected!("dotprod") {
            // SAFETY: the dotprod feature was just detected, and every slice is c.len() long, a multiple of 16.
            return unsafe { dot4_sdot(q, c) };
        }
    }
    [dot(q[0], c), dot(q[1], c), dot(q[2], c), dot(q[3], c)]
}

/// One SDOT instruction: 16 int8 products summed into four int32 lanes. Written as assembly because
/// the vdotq_s32 intrinsic needs Rust 1.98 and the app builds on 1.89.
#[cfg(target_arch = "aarch64")]
#[target_feature(enable = "dotprod")]
#[inline]
unsafe fn sdot(acc: std::arch::aarch64::int32x4_t, a: std::arch::aarch64::int8x16_t, b: std::arch::aarch64::int8x16_t) -> std::arch::aarch64::int32x4_t {
    let mut acc = acc;
    std::arch::asm!("sdot {0:v}.4s, {1:v}.16b, {2:v}.16b", inout(vreg) acc, in(vreg) a, in(vreg) b, options(pure, nomem, nostack));
    acc
}

#[cfg(target_arch = "aarch64")]
#[target_feature(enable = "dotprod")]
unsafe fn dot4_sdot(q: [&[i8]; 4], c: &[i8]) -> [i32; 4] {
    use std::arch::aarch64::*;
    let (mut a0, mut a1, mut a2, mut a3) = (vdupq_n_s32(0), vdupq_n_s32(0), vdupq_n_s32(0), vdupq_n_s32(0));
    let mut i = 0;
    while i < c.len() {
        let v = vld1q_s8(c.as_ptr().add(i));
        a0 = sdot(a0, vld1q_s8(q[0].as_ptr().add(i)), v);
        a1 = sdot(a1, vld1q_s8(q[1].as_ptr().add(i)), v);
        a2 = sdot(a2, vld1q_s8(q[2].as_ptr().add(i)), v);
        a3 = sdot(a3, vld1q_s8(q[3].as_ptr().add(i)), v);
        i += 16;
    }
    [vaddvq_s32(a0), vaddvq_s32(a1), vaddvq_s32(a2), vaddvq_s32(a3)]
}

/// The k best (score, index) of one row, best first; a sorted insertion (k is small).
struct Top {
    k: usize,
    items: Vec<(i32, u32)>,
}

impl Top {
    fn new(k: usize) -> Self {
        Self { k, items: Vec::with_capacity(k + 1) }
    }
    #[inline]
    fn worst(&self) -> i32 {
        if self.items.len() < self.k {
            i32::MIN
        } else {
            self.items[self.items.len() - 1].0
        }
    }
    #[inline]
    fn push(&mut self, score: i32, index: u32) {
        if self.items.len() == self.k && score <= self.worst() {
            return;
        }
        // Ties keep the lower index first, so the answer doesn't depend on thread timing.
        let at = self.items.partition_point(|&(s, i)| s > score || (s == score && i < index));
        self.items.insert(at, (score, index));
        self.items.truncate(self.k);
    }
}

/// Each row's k nearest other rows: (indices, cosine scores), row-major, n * k each. Rows short of
/// k others (n <= k) are padded with u32::MAX and -1.0.
pub fn knn(data: &[i8], dims: usize, k: usize, threads: usize) -> (Vec<u32>, Vec<f32>) {
    let n = data.len().checked_div(dims).unwrap_or(0);
    let k = k.max(1);
    let mut idx = vec![u32::MAX; n * k];
    let mut score = vec![-1f32; n * k];
    if n == 0 {
        return (idx, score);
    }
    let threads = threads.clamp(1, 64).min(n);
    // Rows in blocks handed out in turn, so threads finish together even though work is even per row.
    let per = n.div_ceil(threads);
    let scale = 1.0 / (127.0f32 * 127.0);
    thread::scope(|s| {
        for (t, (idx_part, score_part)) in idx.chunks_mut(per * k).zip(score.chunks_mut(per * k)).enumerate() {
            s.spawn(move || {
                let start = t * per;
                let rows = idx_part.len() / k;
                // Four query rows at a time share each candidate row's load from memory.
                let mut r = 0;
                while r < rows {
                    let take = (rows - r).min(4);
                    let mut tops: Vec<Top> = (0..take).map(|_| Top::new(k)).collect();
                    // A short last block repeats its first row; the copies' results are dropped.
                    let row = |q: usize| &data[(start + r + q.min(take - 1)) * dims..(start + r + q.min(take - 1) + 1) * dims];
                    let qs = [row(0), row(1), row(2), row(3)];
                    let mut worst = [i32::MIN; 4];
                    for (j, cand) in data.chunks_exact(dims).enumerate() {
                        let s = dot4(qs, cand);
                        for (q, top) in tops.iter_mut().enumerate() {
                            // Most candidates don't make the top k: one comparison and on.
                            if s[q] <= worst[q] || start + r + q == j {
                                continue;
                            }
                            top.push(s[q], j as u32);
                            worst[q] = top.worst();
                        }
                    }
                    for (q, top) in tops.into_iter().enumerate() {
                        let o = (r + q) * k;
                        for (m, (s, i)) in top.items.into_iter().enumerate() {
                            idx_part[o + m] = i;
                            score_part[o + m] = s as f32 * scale;
                        }
                    }
                    r += take;
                }
            });
        }
    });
    (idx, score)
}

/// Query mode, for smart search (docs/intelligence-reference.md "Search"): each query row's k nearest rows
/// of `store` scoring at least `floor` (cosine x 127²), best first, as (row, cosine). The store is split
/// across threads and every thread keeps its own top k a query; four queries share each row's load.
pub fn search(store: &[i8], dims: usize, queries: &[i8], k: usize, floor: i32, threads: usize) -> Vec<Vec<(u32, f32)>> {
    let n = store.len().checked_div(dims).unwrap_or(0);
    let nq = queries.len().checked_div(dims).unwrap_or(0);
    let k = k.max(1);
    if n == 0 || nq == 0 {
        return vec![Vec::new(); nq];
    }
    // Small stores aren't worth a thread each.
    let threads = threads.clamp(1, 64).min(n.div_ceil(4096)).max(1);
    let per = n.div_ceil(threads);
    let scale = 1.0 / (127.0f32 * 127.0);
    let below = floor.saturating_sub(1);
    let parts: Vec<Vec<Top>> = thread::scope(|s| {
        let handles: Vec<_> = (0..threads)
            .map(|t| {
                s.spawn(move || {
                    let lo = (t * per).min(n);
                    let hi = ((t + 1) * per).min(n);
                    let mut tops: Vec<Top> = (0..nq).map(|_| Top::new(k)).collect();
                    let mut q0 = 0;
                    while q0 < nq {
                        let take = (nq - q0).min(4);
                        // A short last block repeats its first query; the copies' scores are ignored.
                        let row = |q: usize| &queries[(q0 + q.min(take - 1)) * dims..(q0 + q.min(take - 1) + 1) * dims];
                        let qs = [row(0), row(1), row(2), row(3)];
                        let mut worst = [below; 4];
                        for j in lo..hi {
                            let sc = dot4(qs, &store[j * dims..(j + 1) * dims]);
                            for q in 0..take {
                                if sc[q] <= worst[q] {
                                    continue;
                                }
                                let top = &mut tops[q0 + q];
                                top.push(sc[q], j as u32);
                                worst[q] = top.worst().max(below);
                            }
                        }
                        q0 += take;
                    }
                    tops
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().expect("search thread")).collect()
    });
    (0..nq)
        .map(|q| {
            let mut top = Top::new(k);
            for part in &parts {
                for &(s, i) in &part[q].items {
                    top.push(s, i);
                }
            }
            top.items.into_iter().map(|(s, i)| (i, s as f32 * scale)).collect()
        })
        .collect()
}

/// Threads for the job: half the cores, at most four (like the ONNX sessions), so the Mac stays responsive.
pub fn default_threads() -> usize {
    let cores = thread::available_parallelism().map(|n| n.get()).unwrap_or(2);
    (cores / 2).clamp(1, 4)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(v: &[f32]) -> Vec<i8> {
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        v.iter().map(|x| ((x / n) * 127.0).round().clamp(-127.0, 127.0) as i8).collect()
    }

    #[test]
    fn dot_matches_the_plain_sum() {
        let a: Vec<i8> = (0..37).map(|i| (i * 7 % 255 - 127) as i8).collect();
        let b: Vec<i8> = (0..37).map(|i| (i * 13 % 255 - 127) as i8).collect();
        let plain: i32 = a.iter().zip(&b).map(|(x, y)| *x as i32 * *y as i32).sum();
        assert_eq!(dot(&a, &b), plain);
    }

    #[test]
    fn finds_the_nearest_rows_on_any_thread_count() {
        let rows = [[1.0, 0.0, 0.0], [0.9, 0.1, 0.0], [0.0, 1.0, 0.0], [0.0, 0.9, 0.2], [0.0, 0.0, 1.0]];
        let data: Vec<i8> = rows.iter().flat_map(|r| q(r)).collect();
        for threads in [1, 2, 3, 8] {
            let (idx, score) = knn(&data, 3, 2, threads);
            assert_eq!(&idx[0..2], &[1, 2]);
            assert_eq!(idx[2 * 2], 3);
            assert!(score[0] > 0.98 && score[0] <= 1.0);
            // The row itself is never its own neighbour.
            for r in 0..5 {
                assert!(!idx[r * 2..r * 2 + 2].contains(&(r as u32)));
            }
        }
    }

    #[test]
    fn fast_path_matches_plain_sums() {
        // 384 numbers a row (multiples of 16 take the SDOT path on Apple silicon); 61 rows (a short last block).
        let dims = 384;
        let mut x: u32 = 7;
        let data: Vec<i8> = (0..61 * dims)
            .map(|_| {
                x = x.wrapping_mul(1664525).wrapping_add(1013904223);
                ((x >> 24) as i32 - 128).clamp(-127, 127) as i8
            })
            .collect();
        let (idx, score) = knn(&data, dims, 5, 3);
        for r in 0..61 {
            let mut all: Vec<(i32, u32)> = (0..61).filter(|&j| j != r).map(|j| (dot(&data[r * dims..(r + 1) * dims], &data[j * dims..(j + 1) * dims]), j as u32)).collect();
            all.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
            assert_eq!(&idx[r * 5..r * 5 + 5], &all[..5].iter().map(|x| x.1).collect::<Vec<_>>()[..]);
            let want = all[0].0 as f32 / (127.0 * 127.0);
            assert!((score[r * 5] - want).abs() <= 1e-5 * want.abs().max(1.0));
        }
    }

    #[test]
    fn pads_when_there_are_too_few_rows() {
        let data: Vec<i8> = [q(&[1.0, 0.0]), q(&[0.0, 1.0])].concat();
        let (idx, score) = knn(&data, 2, 3, 2);
        assert_eq!(idx, vec![1, u32::MAX, u32::MAX, 0, u32::MAX, u32::MAX]);
        assert_eq!(score[1], -1.0);
        assert_eq!(knn(&[], 384, 5, 4).0.len(), 0);
    }

    #[test]
    fn search_finds_the_nearest_rows_above_the_floor_on_any_thread_count() {
        // 10,000 rows of 32 numbers; three queries copy rows 17, 5000 and 9999.
        let dims = 32;
        let mut store = Vec::with_capacity(10_000 * dims);
        for r in 0..10_000u32 {
            let mut x = r.wrapping_mul(2654435761u32) ^ 0x9e37_79b9;
            let v: Vec<f32> = (0..dims)
                .map(|_| {
                    x = x.wrapping_mul(1664525).wrapping_add(1013904223);
                    ((x >> 16) % 97) as f32 - 48.0
                })
                .collect();
            store.extend(q(&v));
        }
        let queries: Vec<i8> = [17usize, 5000, 9999].iter().flat_map(|&r| store[r * dims..(r + 1) * dims].to_vec()).collect();
        for threads in [1, 3, 8] {
            let hits = search(&store, dims, &queries, 3, 0, threads);
            assert_eq!(hits.len(), 3);
            assert_eq!(hits[0][0].0, 17);
            assert_eq!(hits[1][0].0, 5000);
            assert_eq!(hits[2][0].0, 9999);
            assert!(hits[0][0].1 > 0.99);
            assert!(hits.iter().all(|h| h.windows(2).all(|w| w[0].1 >= w[1].1)));
            // Same answer whatever the threads.
            assert_eq!(hits, search(&store, dims, &queries, 3, 0, 1));
        }
        // A floor above every other row's score leaves only the copy.
        let only = search(&store, dims, &queries[..dims], 5, (0.999 * 127.0 * 127.0) as i32, 4);
        assert_eq!(only[0].len(), 1);
        assert!(search(&[], dims, &queries, 3, 0, 2).iter().all(Vec::is_empty));
    }
}
