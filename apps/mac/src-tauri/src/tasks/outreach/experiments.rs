//! The statistics the A/B winner pick uses: @climbos/experiments (numbers.ts, statistics.ts, inference.ts and
//! analysis.ts `analyseExperiment`), ported from GrowthBook's gbstats (MIT) by the TypeScript and again here. Only the
//! proportion and mean statistics are ported (the outreach engine never uses CUPED). fixtures/outreach-health.json
//! holds the window's answers; floating-point results agree to many digits (V8's and macOS's log/exp may differ in
//! the last place), verdicts exactly.

use serde_json::{json, Value};

// ---------------------------------------------------------------- numbers.ts

const LANCZOS: [f64; 9] = [
    0.999_999_999_999_809_9,
    676.520_368_121_885_1,
    -1_259.139_216_722_402_8,
    771.323_428_777_653_1,
    -176.615_029_162_140_6,
    12.507_343_278_686_905,
    -0.138_571_095_265_720_12,
    9.984_369_578_019_572e-6,
    1.505_632_735_149_311_6e-7,
];
const EPS: f64 = 1e-16;
const TINY: f64 = 1e-300;

pub fn log_gamma(x: f64) -> f64 {
    if x < 0.5 {
        return (std::f64::consts::PI / (std::f64::consts::PI * x).sin().abs()).ln() - log_gamma(1.0 - x);
    }
    let z = x - 1.0;
    let mut a = LANCZOS[0];
    let t = z + 7.5;
    for (i, l) in LANCZOS.iter().enumerate().skip(1) {
        a += l / (z + i as f64);
    }
    0.5 * (2.0 * std::f64::consts::PI).ln() + (z + 0.5) * t.ln() - t + a.ln()
}

fn gamma_series(a: f64, x: f64) -> f64 {
    let mut sum = 1.0 / a;
    let mut term = sum;
    for n in 1..100_000 {
        term *= x / (a + n as f64);
        sum += term;
        if term.abs() < sum.abs() * EPS {
            break;
        }
    }
    sum * (-x + a * x.ln() - log_gamma(a)).exp()
}

fn gamma_continued_fraction(a: f64, x: f64) -> f64 {
    let mut b = x + 1.0 - a;
    let mut c = 1.0 / TINY;
    let mut d = 1.0 / b;
    let mut h = d;
    for i in 1..100_000 {
        let i = i as f64;
        let an = -i * (i - a);
        b += 2.0;
        d = an * d + b;
        if d.abs() < TINY {
            d = TINY;
        }
        c = b + an / c;
        if c.abs() < TINY {
            c = TINY;
        }
        d = 1.0 / d;
        let del = d * c;
        h *= del;
        if (del - 1.0).abs() < EPS {
            break;
        }
    }
    (-x + a * x.ln() - log_gamma(a)).exp() * h
}

pub fn gamma_p(a: f64, x: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    if !x.is_finite() {
        return 1.0;
    }
    if x < a + 1.0 {
        gamma_series(a, x)
    } else {
        1.0 - gamma_continued_fraction(a, x)
    }
}

pub fn gamma_q(a: f64, x: f64) -> f64 {
    if x <= 0.0 {
        return 1.0;
    }
    if !x.is_finite() {
        return 0.0;
    }
    if x < a + 1.0 {
        1.0 - gamma_series(a, x)
    } else {
        gamma_continued_fraction(a, x)
    }
}

pub fn erfc(z: f64) -> f64 {
    if z.is_nan() {
        return f64::NAN;
    }
    if z >= 0.0 {
        gamma_q(0.5, z * z)
    } else {
        1.0 + gamma_p(0.5, z * z)
    }
}

pub fn normal_pdf(x: f64, mean: f64, sd: f64) -> f64 {
    let z = (x - mean) / sd;
    (-0.5 * z * z).exp() / (sd * (2.0 * std::f64::consts::PI).sqrt())
}

pub fn normal_cdf(x: f64, mean: f64, sd: f64) -> f64 {
    0.5 * erfc(-(x - mean) / (sd * std::f64::consts::SQRT_2))
}

pub fn normal_sf(x: f64, mean: f64, sd: f64) -> f64 {
    0.5 * erfc((x - mean) / (sd * std::f64::consts::SQRT_2))
}

const A: [f64; 6] = [-3.969_683_028_665_376e1, 2.209_460_984_245_205e2, -2.759_285_104_469_687e2, 1.383_577_518_672_69e2, -3.066_479_806_614_716e1, 2.506_628_277_459_239];
const B: [f64; 5] = [-5.447_609_879_822_406e1, 1.615_858_368_580_409e2, -1.556_989_798_598_866e2, 6.680_131_188_771_972e1, -1.328_068_155_288_572e1];
const C: [f64; 6] = [-7.784_894_002_430_293e-3, -3.223_964_580_411_365e-1, -2.400_758_277_161_838, -2.549_732_539_343_734, 4.374_664_141_464_968, 2.938_163_982_698_783];
const D: [f64; 4] = [7.784_695_709_041_462e-3, 3.224_671_290_700_398e-1, 2.445_134_137_142_996, 3.754_408_661_907_416];

pub fn normal_ppf(p: f64, mean: f64, sd: f64) -> f64 {
    if p <= 0.0 {
        return f64::NEG_INFINITY;
    }
    if p >= 1.0 {
        return f64::INFINITY;
    }
    let low = 0.02425;
    let tail = |q: f64| (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5]) / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0);
    let mut x = if p < low {
        tail((-2.0 * p.ln()).sqrt())
    } else if p <= 1.0 - low {
        let q = p - 0.5;
        let r = q * q;
        (((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q / (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1.0)
    } else {
        -tail((-2.0 * (1.0 - p).ln()).sqrt())
    };
    let e = normal_cdf(x, 0.0, 1.0) - p;
    let u = e * (2.0 * std::f64::consts::PI).sqrt() * (x * x / 2.0).exp();
    x -= u / (1.0 + x * u / 2.0);
    mean + sd * x
}

fn beta_continued_fraction(a: f64, b: f64, x: f64) -> f64 {
    let (qab, qap, qam) = (a + b, a + 1.0, a - 1.0);
    let mut c = 1.0;
    let mut d = 1.0 - qab * x / qap;
    if d.abs() < TINY {
        d = TINY;
    }
    d = 1.0 / d;
    let mut h = d;
    for m in 1..100_000 {
        let m = m as f64;
        let m2 = 2.0 * m;
        let mut aa = m * (b - m) * x / ((qam + m2) * (a + m2));
        d = 1.0 + aa * d;
        if d.abs() < TINY {
            d = TINY;
        }
        c = 1.0 + aa / c;
        if c.abs() < TINY {
            c = TINY;
        }
        d = 1.0 / d;
        h *= d * c;
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
        d = 1.0 + aa * d;
        if d.abs() < TINY {
            d = TINY;
        }
        c = 1.0 + aa / c;
        if c.abs() < TINY {
            c = TINY;
        }
        d = 1.0 / d;
        let del = d * c;
        h *= del;
        if (del - 1.0).abs() < EPS {
            break;
        }
    }
    h
}

pub fn incomplete_beta(x: f64, a: f64, b: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    let front = (log_gamma(a + b) - log_gamma(a) - log_gamma(b) + a * x.ln() + b * (-x).ln_1p()).exp();
    if x < (a + 1.0) / (a + b + 2.0) {
        front * beta_continued_fraction(a, b, x) / a
    } else {
        1.0 - front * beta_continued_fraction(b, a, 1.0 - x) / b
    }
}

pub fn student_t_sf(t: f64, df: f64) -> f64 {
    if !df.is_finite() || df > 1e8 {
        return normal_sf(t, 0.0, 1.0);
    }
    if t == 0.0 {
        return 0.5;
    }
    let tail = 0.5 * incomplete_beta(df / (df + t * t), df / 2.0, 0.5);
    if t > 0.0 {
        tail
    } else {
        1.0 - tail
    }
}

fn student_t_cdf(t: f64, df: f64) -> f64 {
    student_t_sf(-t, df)
}

fn student_t_pdf(t: f64, df: f64) -> f64 {
    (log_gamma((df + 1.0) / 2.0) - log_gamma(df / 2.0) - 0.5 * (df * std::f64::consts::PI).ln() - (df + 1.0) / 2.0 * (t * t / df).ln_1p()).exp()
}

pub fn student_t_ppf(p: f64, df: f64) -> f64 {
    if p <= 0.0 {
        return f64::NEG_INFINITY;
    }
    if p >= 1.0 {
        return f64::INFINITY;
    }
    if !df.is_finite() || df > 1e8 {
        return normal_ppf(p, 0.0, 1.0);
    }
    if p < 0.5 {
        return -student_t_ppf(1.0 - p, df);
    }
    if p == 0.5 {
        return 0.0;
    }
    let mut lo = 0.0;
    let mut hi = (normal_ppf(p, 0.0, 1.0) * 2.0).max(1.0);
    while student_t_cdf(hi, df) < p {
        lo = hi;
        hi *= 2.0;
        if hi > 1e12 {
            return hi;
        }
    }
    let mut x = normal_ppf(p, 0.0, 1.0).max(lo).min(hi);
    for _ in 0..200 {
        let f = student_t_cdf(x, df) - p;
        if f.abs() < 1e-15 {
            break;
        }
        if f < 0.0 {
            lo = x;
        } else {
            hi = x;
        }
        let mut next = x - f / student_t_pdf(x, df);
        if !(next > lo && next < hi) {
            next = (lo + hi) / 2.0;
        }
        if (next - x).abs() < 1e-14 * x.abs().max(1.0) {
            x = next;
            break;
        }
        x = next;
    }
    x
}

pub fn chi_square_sf(x: f64, k: f64) -> f64 {
    if k <= 0.0 {
        return f64::NAN;
    }
    gamma_q(k / 2.0, x / 2.0)
}

// ---------------------------------------------------------------- statistics.ts (proportion and mean)

/// A proportion (n, conversions) or a sample mean (n, sum, sum of squares).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Statistic {
    Proportion { n: f64, sum: f64 },
    Mean { n: f64, sum: f64, sum_squares: f64 },
}

impl Statistic {
    fn n(&self) -> f64 {
        match *self {
            Statistic::Proportion { n, .. } | Statistic::Mean { n, .. } => n,
        }
    }
    fn mean(&self) -> f64 {
        match *self {
            Statistic::Proportion { n, sum } | Statistic::Mean { n, sum, .. } => {
                if n == 0.0 {
                    0.0
                } else {
                    sum / n
                }
            }
        }
    }
    fn variance(&self) -> f64 {
        match *self {
            Statistic::Proportion { .. } => {
                let m = self.mean();
                m * (1.0 - m)
            }
            Statistic::Mean { n, sum, sum_squares } => {
                if n <= 1.0 {
                    0.0
                } else {
                    (sum_squares - sum * sum / n) / (n - 1.0)
                }
            }
        }
    }
}

pub const ZERO_VARIANCE: &str = "ZERO_NEGATIVE_VARIANCE";
pub const BASELINE_ZERO: &str = "BASELINE_VARIATION_ZERO";

fn variance_of_ratios(mean_m: f64, var_m: f64, mean_d: f64, var_d: f64, cov_md: f64) -> f64 {
    if mean_d == 0.0 {
        return 0.0;
    }
    var_m / mean_d.powi(2) + var_d * mean_m.powi(2) / mean_d.powi(4) - 2.0 * cov_md * mean_m / mean_d.powi(3)
}

/// `effectMoments` for the relative difference: (point estimate, standard error) or the error.
fn effect_moments(a: &Statistic, b: &Statistic) -> Result<(f64, f64), &'static str> {
    if a.variance() <= 0.0 || b.variance() <= 0.0 {
        return Err(ZERO_VARIANCE);
    }
    let v = variance_of_ratios(b.mean(), b.variance() / b.n(), a.mean(), a.variance() / a.n(), 0.0);
    if v.is_nan() || v <= 0.0 {
        return Err(ZERO_VARIANCE);
    }
    if a.mean() == 0.0 {
        return Err(BASELINE_ZERO);
    }
    Ok(((b.mean() - a.mean()) / a.mean().abs(), v.sqrt()))
}

// ---------------------------------------------------------------- inference.ts

pub type Interval = [f64; 2];

/// `FrequentistResult`.
#[derive(Debug, Clone, PartialEq)]
pub struct Frequentist {
    pub expected: f64,
    pub ci: Interval,
    pub p_value: f64,
    pub stddev: f64,
    pub error: Option<&'static str>,
}

fn empty_frequentist(error: &'static str) -> Frequentist {
    Frequentist { expected: 0.0, ci: [0.0, 0.0], p_value: 1.0, stddev: 0.0, error: Some(error) }
}

fn welch_dof(a: &Statistic, b: &Statistic) -> f64 {
    let (va, vb, na, nb) = (a.variance(), b.variance(), a.n(), b.n());
    (vb / nb + va / na).powi(2) / (vb.powi(2) / (nb.powi(2) * (nb - 1.0)) + va.powi(2) / (na.powi(2) * (na - 1.0)))
}

pub fn two_sided_t_test(a: &Statistic, b: &Statistic, alpha: f64) -> Frequentist {
    let (pe, se) = match effect_moments(a, b) {
        Ok(m) => m,
        Err(e) => return empty_frequentist(e),
    };
    let dof = welch_dof(a, b);
    let t = pe / se;
    let half = student_t_ppf(1.0 - alpha / 2.0, dof) * se;
    Frequentist { expected: pe, ci: [pe - half, pe + half], p_value: (2.0 * student_t_sf(t.abs(), dof)).min(1.0), stddev: se, error: None }
}

fn sequential_rho(alpha: f64, tuning: f64) -> f64 {
    ((-2.0 * alpha.ln() + (-2.0 * alpha.ln() + 1.0).ln()) / tuning).sqrt()
}

fn sequential_halfwidth(s2: f64, n: f64, rho: f64, alpha: f64) -> f64 {
    let nr2 = n * rho * rho;
    s2.sqrt() * (2.0 * (nr2 + 1.0) * ((nr2 + 1.0).sqrt() / alpha).ln() / (n * rho).powi(2)).sqrt()
}

pub fn sequential_two_sided_t_test(a: &Statistic, b: &Statistic, alpha: f64) -> Frequentist {
    let (pe, se) = match effect_moments(a, b) {
        Ok(m) => m,
        Err(e) => return empty_frequentist(e),
    };
    let n = a.n() + b.n();
    let rho = sequential_rho(alpha, 5000.0);
    let half = sequential_halfwidth(se.powi(2) * n, n, rho, alpha);
    let st2 = pe.powi(2) * n / se.powi(2);
    let tr2p1 = n * rho * rho + 1.0;
    let evalue = (rho * rho * st2 / (2.0 * tr2p1)).exp() / tr2p1.sqrt();
    Frequentist { expected: pe, ci: [pe - half, pe + half], p_value: (1.0 / evalue).min(1.0), stddev: se, error: None }
}

/// inference.ts `GaussianPrior`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Prior {
    pub mean: f64,
    pub variance: f64,
    pub proper: bool,
}

/// `BayesianResult`.
#[derive(Debug, Clone, PartialEq)]
pub struct Bayesian {
    pub chance_to_win: f64,
    pub expected: f64,
    pub ci: Interval,
    pub stddev: f64,
    pub risk: [f64; 2],
    pub error: Option<&'static str>,
}

fn bayesian_risk(mu: f64, sigma: f64) -> [f64; 2] {
    if sigma > 0.0 && (mu / sigma).abs() > 37.0 {
        return [mu.max(0.0), (-mu).max(0.0)];
    }
    let z = mu / sigma;
    let phi = sigma * normal_pdf(z, 0.0, 1.0);
    [mu * normal_cdf(z, 0.0, 1.0) + phi, phi - mu * normal_cdf(-z, 0.0, 1.0)]
}

pub fn bayesian_test(a: &Statistic, b: &Statistic, alpha: f64, inverse: bool, p: Prior) -> Bayesian {
    let empty = |error: &'static str| Bayesian { chance_to_win: 0.5, expected: 0.0, ci: [0.0, 0.0], stddev: 0.0, risk: [0.0, 0.0], error: Some(error) };
    let (pe, se) = match effect_moments(a, b) {
        Ok(m) => m,
        Err(e) => return empty(e),
    };
    let data_var = se.powi(2);
    let (post_prec, mean_diff) = if data_var != 0.0 && !data_var.is_nan() {
        let prec = 1.0 / data_var + if p.proper { 1.0 / p.variance } else { 0.0 };
        (prec, if p.proper { (pe / data_var + p.mean / p.variance) / prec } else { pe })
    } else {
        (if p.proper { 1.0 / p.variance } else { 0.0 }, if p.proper { p.mean } else { 0.0 })
    };
    if post_prec == 0.0 {
        return empty(BASELINE_ZERO);
    }
    let sd = (1.0 / post_prec).sqrt();
    let win = normal_sf(0.0, mean_diff, sd);
    let risk = bayesian_risk(mean_diff, sd);
    Bayesian {
        chance_to_win: if inverse { 1.0 - win } else { win },
        expected: mean_diff,
        ci: [normal_ppf(alpha / 2.0, mean_diff, sd), normal_ppf(1.0 - alpha / 2.0, mean_diff, sd)],
        stddev: sd,
        risk: if inverse { [risk[1], risk[0]] } else { risk },
        error: None,
    }
}

pub fn check_srm(units: &[f64], weights: &[f64]) -> f64 {
    let total: f64 = units.iter().sum();
    if total == 0.0 || total.is_nan() {
        return 1.0;
    }
    let total_weight: f64 = weights.iter().sum();
    let mut x = 0.0;
    for (i, o) in units.iter().enumerate() {
        let w = weights.get(i).copied().unwrap_or(0.0);
        if w <= 0.0 || w.is_nan() {
            continue;
        }
        let e = w / total_weight * total;
        x += (o - e).powi(2) / e;
    }
    chi_square_sf(x, units.len() as f64 - 1.0)
}

pub const SRM_THRESHOLD: f64 = 0.001;

// ---------------------------------------------------------------- analysis.ts

/// One variation's counts (control first).
#[derive(Debug, Clone, PartialEq)]
pub struct Variation {
    pub key: String,
    pub name: String,
    pub weight: f64,
    pub units: f64,
    pub conversions: f64,
    pub sum: f64,
    pub sum_squares: f64,
}

/// `AnalysisInput`.
#[derive(Debug, Clone, PartialEq)]
pub struct Input {
    pub proportion: bool,
    pub decrease: bool,
    pub variations: Vec<Variation>,
    pub alpha: f64,
    pub planned_units: Option<f64>,
    pub days_running: f64,
    pub min_days: f64,
    pub min_conversions: f64,
    pub prior: Prior,
}

impl Input {
    /// From the TypeScript's `AnalysisInput` JSON, with its defaults.
    pub fn from_json(v: &Value) -> Input {
        let f = |x: &Value| x.as_f64().unwrap_or(0.0);
        Input {
            proportion: v["metricKind"] == "proportion",
            decrease: v["direction"] == "decrease",
            variations: v["variations"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|x| Variation {
                            key: x["key"].as_str().unwrap_or("").into(),
                            name: x["name"].as_str().unwrap_or("").into(),
                            weight: f(&x["weight"]),
                            units: f(&x["units"]),
                            conversions: f(&x["conversions"]),
                            sum: f(&x["sum"]),
                            sum_squares: f(&x["sumSquares"]),
                        })
                        .collect()
                })
                .unwrap_or_default(),
            alpha: v["alpha"].as_f64().unwrap_or(0.05),
            planned_units: v["plannedUnitsPerVariation"].as_f64(),
            days_running: f(&v["daysRunning"]),
            min_days: v["minDays"].as_f64().unwrap_or(7.0),
            min_conversions: v["minConversions"].as_f64().unwrap_or(10.0),
            prior: if v["prior"].is_object() {
                Prior { mean: f(&v["prior"]["mean"]), variance: f(&v["prior"]["variance"]), proper: v["prior"]["proper"] == json!(true) }
            } else {
                Prior { mean: 0.0, variance: 0.3 * 0.3, proper: true }
            },
        }
    }
}

/// `VariationResult`.
#[derive(Debug, Clone, PartialEq)]
pub struct VariationResult {
    pub key: String,
    pub name: String,
    pub units: f64,
    pub conversions: f64,
    pub value: f64,
    pub fixed: Option<Frequentist>,
    pub sequential: Option<Frequentist>,
    pub bayesian: Option<Bayesian>,
    pub decision_ci: Option<Interval>,
}

/// `Verdict`.
#[derive(Debug, Clone, PartialEq)]
pub struct Verdict {
    pub status: &'static str,
    pub headline: String,
    pub detail: String,
    pub winner_key: Option<String>,
}

/// `Analysis`.
#[derive(Debug, Clone, PartialEq)]
pub struct Analysis {
    pub variations: Vec<VariationResult>,
    pub srm_p_value: f64,
    pub srm: bool,
    pub progress: Option<f64>,
    pub verdict: Verdict,
}

/// `x.toFixed(d)`.
fn to_fixed(x: f64, d: usize) -> String {
    crate::models::manager::decide::to_fixed(x, d)
}

fn pct(x: f64, digits: usize) -> String {
    format!("{}%", to_fixed(x * 100.0, digits))
}

fn signed(x: f64) -> String {
    format!("{}{}", if x >= 0.0 { "+" } else { "" }, pct(x, 1))
}

/// `n.toLocaleString("en-GB")` for counts: digits grouped by commas.
fn grouped(n: f64) -> String {
    if n.fract() != 0.0 || !n.is_finite() {
        // Counts are whole numbers; anything else is shown as the number with up to three decimals.
        let s = format!("{:.3}", n);
        return s.trim_end_matches('0').trim_end_matches('.').to_string();
    }
    let digits = format!("{}", n.abs() as u64);
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    format!("{}{out}", if n < 0.0 { "-" } else { "" })
}

fn plural(n: f64) -> &'static str {
    if n == 1.0 {
        ""
    } else {
        "s"
    }
}

fn number(x: f64) -> String {
    // `${n}` for whole counts and days.
    if x.fract() == 0.0 && x.abs() < 1e21 {
        format!("{}", x as i64)
    } else {
        format!("{x}")
    }
}

/// `analyseExperiment`.
pub fn analyse_experiment(input: &Input) -> Analysis {
    let vs = &input.variations;
    let control = vs.first();
    let units: Vec<f64> = vs.iter().map(|v| v.units).collect();
    let srm_p_value = check_srm(&units, &vs.iter().map(|v| v.weight).collect::<Vec<_>>());
    let srm = srm_p_value < SRM_THRESHOLD;
    let min_units = if units.is_empty() { 0.0 } else { units.iter().copied().fold(f64::INFINITY, f64::min) };
    let progress = input.planned_units.filter(|p| *p != 0.0 && !p.is_nan()).map(|p| (min_units / p).min(1.0));
    let reached_plan = progress.is_some_and(|p| p >= 1.0);
    let stat = |v: &Variation| if input.proportion { Statistic::Proportion { n: v.units, sum: v.conversions } } else { Statistic::Mean { n: v.units, sum: v.sum, sum_squares: v.sum_squares } };

    let results: Vec<VariationResult> = vs
        .iter()
        .enumerate()
        .map(|(i, v)| {
            let value = if v.units != 0.0 { (if input.proportion { v.conversions } else { v.sum }) / v.units } else { 0.0 };
            let Some(c) = control.filter(|_| i > 0) else {
                return VariationResult { key: v.key.clone(), name: v.name.clone(), units: v.units, conversions: v.conversions, value, fixed: None, sequential: None, bayesian: None, decision_ci: None };
            };
            let (a, b) = (stat(c), stat(v));
            let fixed = two_sided_t_test(&a, &b, input.alpha);
            let sequential = sequential_two_sided_t_test(&a, &b, input.alpha);
            let bayesian = bayesian_test(&a, &b, input.alpha, input.decrease, input.prior);
            let decision_ci = Some(if reached_plan { fixed.ci } else { sequential.ci });
            VariationResult { key: v.key.clone(), name: v.name.clone(), units: v.units, conversions: v.conversions, value, fixed: Some(fixed), sequential: Some(sequential), bayesian: Some(bayesian), decision_ci }
        })
        .collect();

    let none = |status: &'static str, headline: String, detail: String| Verdict { status, headline, detail, winner_key: None };
    let verdict = (|| {
        let total: f64 = units.iter().sum();
        let Some(control) = control.filter(|_| vs.len() >= 2 && total != 0.0) else {
            return none("no_data", "No results yet".into(), "Record the first day's numbers to see how each version is doing.".into());
        };
        if srm {
            let split = vs.iter().map(|v| format!("{} {}", v.name, grouped(v.units))).collect::<Vec<_>>().join(", ");
            let chance = if srm_p_value < 0.0001 { "under 0.01%".to_string() } else { pct(srm_p_value, 2) };
            return none(
                "srm",
                "The traffic split is off, so the results can't be trusted".into(),
                format!("The plan split units by weight, but the counts are {split} (chance of a split this uneven: {chance}). Check for a broken link, bots, a version that fails to load, or numbers entered against the wrong version before reading anything else."),
            );
        }
        if results.iter().skip(1).any(|r| r.fixed.as_ref().is_some_and(|f| f.error.is_some())) || min_units < 2.0 {
            return none("not_enough_data", "Not enough data to compare yet".into(), "Every version needs some units and some variation in the results (at least one conversion and one non-conversion) before they can be compared.".into());
        }
        if input.proportion {
            let fewest = vs.iter().map(|v| v.conversions).fold(f64::INFINITY, f64::min);
            if fewest < input.min_conversions {
                return none(
                    "not_enough_data",
                    "Too few conversions to judge".into(),
                    format!("One version has only {} conversion{}. Wait until every version has at least {}; with fewer, a single sale can swing the result.", number(fewest), plural(fewest), number(input.min_conversions)),
                );
            }
        }
        if input.days_running < input.min_days {
            return none(
                "too_early",
                "Too early to call".into(),
                format!(
                    "It has run for {} day{}. Wait at least {} days so weekday and weekend customers are both counted, even if one version looks ahead.",
                    number(input.days_running),
                    plural(input.days_running),
                    number(input.min_days)
                ),
            );
        }
        let good = |ci: &Interval| if input.decrease { ci[1] < 0.0 } else { ci[0] > 0.0 };
        let bad = |ci: &Interval| if input.decrease { ci[0] > 0.0 } else { ci[1] < 0.0 };
        let variants = &results[1..];
        let chance = |r: &VariationResult| r.bayesian.as_ref().map(|b| b.chance_to_win).unwrap_or(0.0);
        let winners: Vec<&VariationResult> = variants.iter().filter(|r| r.decision_ci.as_ref().is_some_and(good) && chance(r) >= 0.95).collect();
        let basis = if reached_plan { "at the planned sample" } else { "with an always-valid interval that allows checking daily" };
        if let Some(first) = winners.first() {
            let best = winners.iter().skip(1).fold(*first, |x, y| if chance(y) > chance(x) { y } else { x });
            let ci = best.decision_ci.unwrap_or([0.0, 0.0]);
            let expected = best.fixed.as_ref().map(|f| f.expected).unwrap_or(0.0);
            return Verdict {
                status: "winner",
                headline: format!("{} is better than {}", best.name, control.name),
                detail: format!(
                    "{} changed the metric by {} (likely between {} and {}), {basis}. Chance it beats {}: {}.",
                    best.name,
                    signed(expected),
                    signed(ci[0]),
                    signed(ci[1]),
                    control.name,
                    pct(chance(best), 1)
                ),
                winner_key: Some(best.key.clone()),
            };
        }
        if variants.iter().all(|r| r.decision_ci.as_ref().is_some_and(bad)) {
            return none("loser", format!("{} is better", control.name), format!("Every change made the metric worse, {basis}. Keep {} and record what you learned.", control.name));
        }
        if reached_plan {
            let r = &variants[0];
            let ci = r.decision_ci.unwrap_or([0.0, 0.0]);
            return none(
                "no_difference",
                "No clear difference".into(),
                format!(
                    "The planned sample is in and no version clearly beat {}. For {}, the true change is probably between {} and {}. If that range only holds changes too small to matter, keep the simpler version.",
                    control.name,
                    r.name,
                    signed(ci[0]),
                    signed(ci[1])
                ),
            );
        }
        let left = input.planned_units.filter(|p| *p != 0.0 && !p.is_nan()).map(|p| (p - min_units).max(0.0));
        none(
            "keep_going",
            "No clear answer yet; keep it running".into(),
            match left {
                Some(l) => format!("{} of the planned sample is in ({} more units per version). Calling it now would be a guess.", pct(progress.unwrap_or(0.0), 0), grouped(l)),
                None => "There's no planned sample size, so climbOS only calls a result when the always-valid interval rules out no change. Calling it now would be a guess.".into(),
            },
        )
    })();
    Analysis { variations: results, srm_p_value, srm, progress, verdict }
}

impl Analysis {
    /// The numbers the parity fixture compares (the TypeScript's field names).
    pub fn to_json(&self) -> Value {
        let freq = |f: &Option<Frequentist>| f.as_ref().map(|f| json!({ "expected": f.expected, "ci": f.ci, "pValue": f.p_value, "uplift": { "mean": f.expected, "stddev": f.stddev }, "error": f.error }));
        let variations: Vec<Value> = self
            .variations
            .iter()
            .map(|r| {
                json!({
                    "key": r.key, "name": r.name, "units": r.units, "conversions": r.conversions, "value": r.value, "fixed": freq(&r.fixed), "sequential": freq(&r.sequential),
                    "bayesian": r.bayesian.as_ref().map(|b| json!({ "chanceToWin": b.chance_to_win, "expected": b.expected, "ci": b.ci, "uplift": { "mean": b.expected, "stddev": b.stddev }, "risk": b.risk, "riskType": "relative", "error": b.error })),
                    "decisionCi": r.decision_ci,
                })
            })
            .collect();
        json!({
            "variations": variations, "srmPValue": self.srm_p_value, "srm": self.srm, "progress": self.progress,
            "verdict": { "status": self.verdict.status, "headline": self.verdict.headline, "detail": self.verdict.detail, "winnerKey": self.verdict.winner_key },
        })
    }
}
