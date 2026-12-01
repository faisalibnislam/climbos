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
    // Chunks of 16 so the compiler keeps several accumulators and vectorises the widening multiply.
    let mut acc = [0i32; 16];
    let (ca, ra) = a.split_at(a.len() - a.len() % 16);
    let (cb, rb) = b.split_at(ca.len());
    for (x, y) in ca.chunks_exact(16).zip(cb.chunks_exact(16)) {
        for i in 0..16 {
            acc[i] += x[i] as i32 * y[i] as i32;
        }
    }
    let mut s: i32 = acc.iter().sum();
    for (x, y) in ra.iter().zip(rb) {
        s += *x as i32 * *y as i32;
    }
    s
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
    let n = if dims == 0 { 0 } else { data.len() / dims };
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
                    let qs: Vec<&[i8]> = (0..take).map(|q| &data[(start + r + q) * dims..(start + r + q + 1) * dims]).collect();
                    for j in 0..n {
                        let cand = &data[j * dims..(j + 1) * dims];
                        for (q, top) in tops.iter_mut().enumerate() {
                            if start + r + q == j {
                                continue;
                            }
                            top.push(dot(qs[q], cand), j as u32);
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
    fn pads_when_there_are_too_few_rows() {
        let data: Vec<i8> = [q(&[1.0, 0.0]), q(&[0.0, 1.0])].concat();
        let (idx, score) = knn(&data, 2, 3, 2);
        assert_eq!(idx, vec![1, u32::MAX, u32::MAX, 0, u32::MAX, u32::MAX]);
        assert_eq!(score[1], -1.0);
        assert_eq!(knn(&[], 384, 5, 4).0.len(), 0);
    }
}
