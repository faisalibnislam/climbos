//! The people search's counts in as few scans as possible: every filter group asked for, and the total when it reads
//! the same rows, counted in one pass (GROUPING SETS). Each group's counts leave out that group's own filter, so groups
//! are batched by the filters they keep: usually one scan (only groups with a filter of their own need another).

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};

use super::search_filters::{num_json, time_in_role_sql, Cond, TimeInRole, TIME_IN_ROLE_PRESETS};

/// Filter groups whose counts need the company columns.
pub const COMPANY_FACETS: [&str; 3] = ["industry", "employees_band", "revenue_band"];

/// Below this many sample rows an estimated total would be too rough (about ±10%): count exactly instead.
pub const MIN_SAMPLE_HITS: f64 = 400.0;

/// A facet's value expression on the search rows (technologies is a list, counted per item).
pub fn facet_expr(f: &str) -> &'static str {
    match f {
        "seniority" => "seniority",
        "department" => "department",
        "industry" => "industry",
        "country" => "country",
        "state" => "state",
        "employees_band" => "employees_band(employees_n)",
        "revenue_band" => "revenue_band(revenue_n)",
        "email_status" => "email_status",
        "technologies" => "technologies",
        _ => "email_class",
    }
}

/// One scan: these facets over the rows matching the conditions `keep` (indexes into the compiled conditions), and
/// the total too when `total` (only when `keep` is every condition).
#[derive(Clone, Debug, PartialEq)]
pub struct Batch {
    pub keep: Vec<usize>,
    pub facets: Vec<String>,
    pub total: bool,
}

impl Batch {
    pub fn needs_company(&self, conds: &[Cond]) -> bool {
        self.keep.iter().any(|i| conds[*i].company) || self.facets.iter().any(|f| COMPANY_FACETS.contains(&f.as_str()))
    }

    pub fn where_sql(&self, conds: &[Cond]) -> String {
        self.keep.iter().map(|i| format!(" and ({})", conds[*i].sql)).collect()
    }
}

/// The facets grouped by the conditions each keeps (all but its own group's); `total` adds the total to the batch
/// with every condition (a batch of its own when no facet keeps them all).
pub fn batches(conds: &[Cond], facets: &[String], total: bool) -> Vec<Batch> {
    let mut by: BTreeMap<Vec<usize>, Vec<String>> = BTreeMap::new();
    for f in facets {
        let keep: Vec<usize> = conds.iter().enumerate().filter(|(_, c)| c.group != f.as_str()).map(|(i, _)| i).collect();
        by.entry(keep).or_default().push(f.clone());
    }
    let all: Vec<usize> = (0..conds.len()).collect();
    if total {
        by.entry(all.clone()).or_default();
    }
    // The batch with every condition first (it carries the total), then the others.
    let mut out: Vec<Batch> = by.into_iter().map(|(keep, facets)| Batch { total: total && keep == all, keep, facets }).collect();
    out.sort_by_key(|b| !b.total);
    out
}

/// time_in_role as one number per row: bit i set when the row is in preset i (presets overlap, so they can't be one
/// grouping value; the bits are summed per preset afterwards).
pub fn time_in_role_mask_sql(today: i64) -> String {
    TIME_IN_ROLE_PRESETS
        .iter()
        .enumerate()
        .map(|(i, p)| format!("(case when {} then {} else 0 end)", time_in_role_sql(&TimeInRole::Preset(p), today), 1 << i))
        .collect::<Vec<_>>()
        .join(" + ")
}

/// The one-scan statement: rows (f, v, n). f is the facet ('' for the total), v its value (the preset bits for
/// time_in_role), n the count. At most 30 values per facet, most first.
pub fn scan_sql(base: &str, wh: &str, facets: &[String], total: bool, today: i64) -> String {
    let mut cols: Vec<String> = vec![];
    let mut sets: Vec<String> = vec![];
    let mut which: Vec<String> = vec![];
    let mut vals: Vec<String> = vec![];
    let mut lv = "null::varchar[]".to_string();
    let mut m = "null::integer".to_string();
    for f in facets {
        let col = format!("f_{f}");
        match f.as_str() {
            "technologies" => {
                cols.push(format!("technologies as {col}"));
                lv = col.clone();
            }
            "time_in_role" => {
                cols.push(format!("({}) as {col}", time_in_role_mask_sql(today)));
                m = col.clone();
            }
            _ => {
                cols.push(format!("({}) as {col}", facet_expr(f)));
                vals.push(format!("when grouping({col}) = 0 then {col}::varchar"));
            }
        }
        sets.push(format!("({col})"));
        which.push(format!("when grouping({col}) = 0 then '{f}'"));
    }
    if total {
        sets.push("()".into());
    }
    if cols.is_empty() {
        cols.push("1 as f_none".into());
    }
    let which = if which.is_empty() { "''".to_string() } else { format!("case {} else '' end", which.join(" ")) };
    let v = if vals.is_empty() { "null::varchar".to_string() } else { format!("case {} end", vals.join(" ")) };
    format!(
        "with g as materialized (
           select {which} as f, {v} as v, {lv} as lv, {m} as m, count(*) as n
           from (select {} from {base} where true{wh})
           group by grouping sets ({})
         )
         select f, v, n from (
           select f, v, n, row_number() over (partition by f order by n desc, v) as rn from (
             select f, v, n from g where f not in ('', 'technologies', 'time_in_role')
             union all
             select 'technologies' as f, t as v, sum(n)::bigint as n from (select unnest(lv) as t, n from g where f = 'technologies') group by t
           ) where v is not null and v <> ''
         ) where rn <= 30
         union all
         select f, m::varchar as v, n from g where f = 'time_in_role'
         union all
         select f, null::varchar as v, n from g where f = ''",
        cols.join(", "),
        sets.join(", ")
    )
}

/// What one scan counted: each facet's buckets (as the search answers them) and the total's raw count.
#[derive(Debug, Default, PartialEq)]
pub struct Scanned {
    pub facets: Map<String, Value>,
    pub total: Option<f64>,
}

/// Reads a scan's rows. `scale` is the sample's factor (1 when the full rows were read): counts are scaled and
/// rounded the way the separate facet queries did.
pub fn read_scan(rows: &[Map<String, Value>], facets: &[String], scale: Option<f64>) -> Scanned {
    let mut out = Scanned::default();
    let mut lists: BTreeMap<String, Vec<(Value, f64)>> = BTreeMap::new();
    let mut tir = [0.0f64; TIME_IN_ROLE_PRESETS.len()];
    for r in rows {
        let f = r.get("f").and_then(Value::as_str).unwrap_or_default();
        let n = r.get("n").and_then(Value::as_f64).unwrap_or(0.0);
        match f {
            "" => out.total = Some(out.total.unwrap_or(0.0) + n),
            "time_in_role" => {
                let bits: i64 = r.get("v").and_then(Value::as_str).and_then(|s| s.parse().ok()).unwrap_or(0);
                for (i, t) in tir.iter_mut().enumerate() {
                    if bits & (1 << i) != 0 {
                        *t += n;
                    }
                }
            }
            _ => lists.entry(f.to_string()).or_default().push((r.get("v").cloned().unwrap_or(Value::Null), n)),
        }
    }
    for f in facets {
        let v = if f == "time_in_role" {
            Value::Array(
                TIME_IN_ROLE_PRESETS
                    .iter()
                    .zip(tir)
                    .map(|(p, n)| (p, scale.map(|s| (n * s + 0.5).floor()).unwrap_or(n)))
                    .filter(|(_, n)| *n > 0.0)
                    .map(|(p, n)| json!({ "value": p, "count": num_json(n) }))
                    .collect(),
            )
        } else {
            let mut l = lists.remove(f).unwrap_or_default();
            // Most first, then by value (row_number's order; the union doesn't keep it).
            l.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.as_str().unwrap_or_default().cmp(b.0.as_str().unwrap_or_default())));
            Value::Array(l.into_iter().map(|(v, n)| json!({ "value": v, "count": num_json(scale.map(|s| (n * s + 0.5).floor().max(1.0)).unwrap_or(n)) })).collect())
        };
        out.facets.insert(f.clone(), v);
    }
    out
}

/// An estimated total from the sample's count, or None when the sample saw too few to say.
pub fn estimate(sample_n: f64, scale: f64) -> Option<f64> {
    (sample_n >= MIN_SAMPLE_HITS).then(|| (sample_n * scale).round())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cond(group: &'static str, company: bool) -> Cond {
        Cond { group, sql: format!("{group}_ok"), company }
    }

    #[test]
    fn facets_batch_by_the_filters_they_keep() {
        let conds = vec![cond("other", false), cond("seniority", false), cond("industry", true)];
        let f = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let b = batches(&conds, &f(&["seniority", "department", "country", "industry"]), true);
        // department and country keep every filter (with the total); seniority and industry each drop their own.
        assert_eq!(b.len(), 3);
        assert_eq!(b[0], Batch { keep: vec![0, 1, 2], facets: f(&["department", "country"]), total: true });
        assert!(b.contains(&Batch { keep: vec![0, 2], facets: f(&["seniority"]), total: false }));
        assert!(b.contains(&Batch { keep: vec![0, 1], facets: f(&["industry"]), total: false }));
        assert!(b.iter().find(|x| x.facets == f(&["industry"])).unwrap().needs_company(&conds));
        // No filters: one scan for everything.
        assert_eq!(batches(&[], &f(&["seniority", "technologies"]), true), vec![Batch { keep: vec![], facets: f(&["seniority", "technologies"]), total: true }]);
        // Only the total.
        assert_eq!(batches(&conds, &[], true), vec![Batch { keep: vec![0, 1, 2], facets: vec![], total: true }]);
        assert!(batches(&conds, &[], false).is_empty());
    }

    #[test]
    fn reads_a_scan() {
        let row = |f: &str, v: Value, n: i64| {
            let mut m = Map::new();
            m.insert("f".into(), json!(f));
            m.insert("v".into(), v);
            m.insert("n".into(), json!(n));
            m
        };
        let rows = vec![
            row("seniority", json!("vp"), 2),
            row("seniority", json!("c_suite"), 5),
            row("seniority", json!("head"), 2),
            row("time_in_role", json!("7"), 3),
            row("time_in_role", json!("16"), 4),
            row("time_in_role", json!("0"), 9),
            row("", Value::Null, 20),
        ];
        let fs = vec!["seniority".to_string(), "time_in_role".to_string()];
        let s = read_scan(&rows, &fs, None);
        assert_eq!(s.total, Some(20.0));
        assert_eq!(s.facets["seniority"], json!([{ "value": "c_suite", "count": 5 }, { "value": "head", "count": 2 }, { "value": "vp", "count": 2 }]));
        assert_eq!(s.facets["time_in_role"], json!([{ "value": "3m", "count": 3 }, { "value": "6m", "count": 3 }, { "value": "12m", "count": 3 }, { "value": "3y+", "count": 4 }]));
        let scaled = read_scan(&rows, &fs, Some(100.0));
        assert_eq!(scaled.facets["seniority"][0], json!({ "value": "c_suite", "count": 500 }));
        assert_eq!(estimate(399.0, 100.0), None);
        assert_eq!(estimate(400.0, 100.0), Some(40_000.0));
    }
}
