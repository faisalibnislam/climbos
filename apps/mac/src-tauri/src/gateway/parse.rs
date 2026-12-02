//! Reading PostgREST's query language: the select list, filters, logic trees, order, limit and offset
//! (rest.ts's parseSelect and parseQuery, rule for rule).

use std::collections::HashMap;

use super::json::js_number;
use super::RestError;

#[derive(Debug, Clone, PartialEq)]
pub enum SelectNode {
    Col { path: String, alias: String, cast: Option<String> },
    Star,
    Count { alias: String },
    Embed { name: String, alias: String, hint: Option<String>, inner: bool, children: Vec<SelectNode> },
}

#[derive(Debug, Clone, PartialEq)]
pub enum Cond {
    Leaf { col: String, op: String, value: String, not: bool },
    Group { op: &'static str, not: bool, items: Vec<Cond> },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Order {
    pub col: String,
    pub desc: bool,
    pub nulls: Option<&'static str>,
}

#[derive(Debug, Default)]
pub struct ParsedQuery {
    pub select: Vec<SelectNode>,
    /// Filters by embed path ("" for the main table).
    pub filters: HashMap<String, Vec<Cond>>,
    pub order: HashMap<String, Vec<Order>>,
    pub limit: HashMap<String, f64>,
    pub offset: HashMap<String, f64>,
}

/// A request's query string, as URLSearchParams holds it: every pair, in order.
#[derive(Debug, Clone, Default)]
pub struct Query(pub Vec<(String, String)>);

impl Query {
    pub fn parse(raw: &str) -> Query {
        Query(url::form_urlencoded::parse(raw.as_bytes()).map(|(k, v)| (k.into_owned(), v.into_owned())).collect())
    }

    /// The first value for `key`.
    pub fn get(&self, key: &str) -> Option<&str> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.0.iter().map(|(k, v)| (k.as_str(), v.as_str()))
    }
}

fn bad(msg: impl Into<String>) -> RestError {
    RestError::new(400, "PGRST100", msg)
}

/// Splits on `sep` outside parentheses and double quotes (rest.ts's splitTop).
pub fn split_top(s: &str, sep: char) -> Vec<String> {
    let chars: Vec<char> = s.chars().collect();
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut quoted = false;
    let mut cur = String::new();
    for (i, &ch) in chars.iter().enumerate() {
        if ch == '"' && (i == 0 || chars[i - 1] != '\\') {
            quoted = !quoted;
        }
        if !quoted {
            if ch == '(' {
                depth += 1;
            }
            if ch == ')' {
                depth -= 1;
            }
            if ch == sep && depth == 0 {
                out.push(std::mem::take(&mut cur));
                continue;
            }
        }
        cur.push(ch);
    }
    if !cur.is_empty() || !out.is_empty() {
        out.push(cur);
    }
    out
}

/// The part after the last `->` or `->>` (the name a JSON path's column gets).
fn last_json_part(expr: &str) -> String {
    expr.split("->").last().map(|s| s.strip_prefix('>').unwrap_or(s)).unwrap_or(expr).to_string()
}

pub fn parse_select(raw: &str) -> Vec<SelectNode> {
    let text: String = raw.chars().filter(|c| !is_js_space(*c)).collect();
    if text.is_empty() {
        return vec![SelectNode::Star];
    }
    split_top(&text, ',')
        .into_iter()
        .map(|item| {
            if item == "*" {
                return SelectNode::Star;
            }
            if let Some(open) = item.find('(').filter(|&o| o > 0 && item.ends_with(')')) {
                let mut head = &item[..open];
                let inside = &item[open + 1..item.len() - 1];
                let mut alias = None;
                if let Some(c) = head.find(':') {
                    alias = Some(head[..c].to_string());
                    head = &head[c + 1..];
                }
                if head == "count" && inside.is_empty() {
                    return SelectNode::Count { alias: alias.unwrap_or_else(|| "count".into()) };
                }
                let mut bits = head.split('!');
                let name = bits.next().unwrap_or("").to_string();
                let mut inner = false;
                let mut hint = None;
                for m in bits {
                    match m {
                        "inner" => inner = true,
                        "left" => inner = false,
                        m => hint = Some(m.to_string()),
                    }
                }
                return SelectNode::Embed { alias: alias.unwrap_or_else(|| name.clone()), name, hint, inner, children: parse_select(inside) };
            }
            let mut expr = item.as_str();
            let mut alias: Option<String> = None;
            if let Some(c) = expr.find(':') {
                if expr.as_bytes().get(c + 1) != Some(&b':') {
                    alias = Some(expr[..c].to_string());
                    expr = &expr[c + 1..];
                }
            }
            let mut cast = None;
            if let Some(at) = expr.find("::") {
                cast = Some(expr[at + 2..].to_string());
                expr = &expr[..at];
            }
            if expr == "count" && cast.is_none() && alias.as_deref().is_none_or(str::is_empty) {
                return SelectNode::Count { alias: "count".into() };
            }
            SelectNode::Col { path: expr.to_string(), alias: alias.unwrap_or_else(|| last_json_part(expr)), cast }
        })
        .collect()
}

/// JavaScript's `\s`.
fn is_js_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

const OPS: [&str; 25] = [
    "eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "match", "imatch", "is", "isdistinct", "in", "cs", "cd", "ov", "sl", "sr", "nxr", "nxl", "adj", "fts", "plfts", "phfts", "wfts",
];

fn parse_op_value(col: &str, s: &str) -> Result<Cond, RestError> {
    let (not, rest) = match s.strip_prefix("not.") {
        Some(r) => (true, r),
        None => (false, s),
    };
    let (mut op, mut value) = match rest.find('.') {
        Some(d) => (rest[..d].to_string(), rest[d + 1..].to_string()),
        None => (rest.to_string(), String::new()),
    };
    // Full-text operators may carry a config: fts(english).term
    if let Some(open) = op.find('(') {
        let (name, cfg) = (&op[..open], &op[open + 1..]);
        if ["fts", "plfts", "phfts", "wfts"].contains(&name) && cfg.ends_with(')') && cfg.len() > 1 && !cfg[..cfg.len() - 1].contains(')') {
            value = format!("{}\u{0}{value}", &cfg[..cfg.len() - 1]);
            op = name.to_string();
        }
    }
    if !OPS.contains(&op.as_str()) {
        return Err(bad(format!("Unknown filter operator \"{op}\"")));
    }
    Ok(Cond::Leaf { col: col.to_string(), op, value, not })
}

/// JavaScript's `.` in a regular expression: anything but a line break.
fn no_line_breaks(s: &str) -> bool {
    !s.chars().any(|c| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'))
}

/// A logic tree like `(a.eq.1,and(b.gt.2,c.is.null))`.
fn parse_logic(op: &'static str, not: bool, inside: &str) -> Result<Cond, RestError> {
    let body = if inside.starts_with('(') && inside.ends_with(')') && inside.len() >= 2 { &inside[1..inside.len() - 1] } else { inside };
    let items = split_top(body, ',')
        .into_iter()
        .map(|part| {
            let (n, rest) = match part.strip_prefix("not.") {
                Some(r) => (true, r),
                None => (false, part.as_str()),
            };
            for name in ["and", "or"] {
                if let Some(tree) = rest.strip_prefix(name) {
                    if tree.starts_with('(') && tree.ends_with(')') && no_line_breaks(tree) {
                        return parse_logic(if name == "and" { "and" } else { "or" }, n, tree);
                    }
                }
            }
            let dot = part.find('.').ok_or_else(|| bad(format!("Couldn't read the filter \"{part}\"")))?;
            parse_op_value(&part[..dot], &part[dot + 1..])
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Cond::Group { op, not, items })
}

const RESERVED: [&str; 6] = ["select", "order", "limit", "offset", "on_conflict", "columns"];

pub fn parse_query(params: &Query, skip: &dyn Fn(&str) -> bool) -> Result<ParsedQuery, RestError> {
    let mut pq = ParsedQuery { select: parse_select(params.get("select").unwrap_or("*")), ..Default::default() };
    let add = |pq: &mut ParsedQuery, path: String, c: Cond| pq.filters.entry(path).or_default().push(c);
    for (key, value) in params.iter() {
        if skip(key) {
            continue;
        }
        let parts: Vec<&str> = key.split('.').collect();
        let last = *parts.last().unwrap_or(&"");
        let embed_path = parts[..parts.len() - 1].join(".");
        if last == "select" && embed_path.is_empty() {
            continue;
        }
        if last == "order" {
            let list = split_top(value, ',')
                .into_iter()
                .map(|o| {
                    let bits: Vec<&str> = o.split('.').collect();
                    let nulls = if bits.contains(&"nullsfirst") {
                        Some("first")
                    } else if bits.contains(&"nullslast") {
                        Some("last")
                    } else {
                        None
                    };
                    Order { col: bits[0].to_string(), desc: bits.contains(&"desc"), nulls }
                })
                .collect();
            pq.order.insert(embed_path, list);
        } else if last == "limit" {
            pq.limit.insert(embed_path, js_number(value));
        } else if last == "offset" {
            pq.offset.insert(embed_path, js_number(value));
        } else if RESERVED.contains(&last) && embed_path.is_empty() {
            continue;
        } else if last == "or" || last == "and" {
            // ("not.or" as a key lands here too, as in rest.ts: its "not" reads as an embed path.)
            let c = parse_logic(if last == "or" { "or" } else { "and" }, false, value)?;
            add(&mut pq, embed_path, c);
        } else {
            // A column filter: an embed path plus a column (companies.name), or a JSON path (data->>x).
            let json = key.contains("->");
            let prefix = if json { String::new() } else { embed_path };
            let col = if json { key } else { last };
            let c = parse_op_value(col, value)?;
            add(&mut pq, prefix, c);
        }
    }
    Ok(pq)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn col(path: &str, alias: &str, cast: Option<&str>) -> SelectNode {
        SelectNode::Col { path: path.into(), alias: alias.into(), cast: cast.map(str::to_string) }
    }

    #[test]
    fn reads_columns_aliases_casts_json_paths_embeds_hints_and_counts() {
        let got = parse_select("id, name:full_name, created_at::text, payload->>audit_id, companies!company_id(name), items:plan_items!inner(id), contacts(count)");
        assert_eq!(
            got,
            vec![
                col("id", "id", None),
                col("full_name", "name", None),
                col("created_at", "created_at", Some("text")),
                col("payload->>audit_id", "audit_id", None),
                SelectNode::Embed { name: "companies".into(), alias: "companies".into(), hint: Some("company_id".into()), inner: false, children: vec![col("name", "name", None)] },
                SelectNode::Embed { name: "plan_items".into(), alias: "items".into(), hint: None, inner: true, children: vec![col("id", "id", None)] },
                SelectNode::Embed { name: "contacts".into(), alias: "contacts".into(), hint: None, inner: false, children: vec![SelectNode::Count { alias: "count".into() }] },
            ]
        );
        assert_eq!(parse_select(""), vec![SelectNode::Star]);
        assert_eq!(parse_select("count"), vec![SelectNode::Count { alias: "count".into() }]);
        assert_eq!(parse_select("n:count()"), vec![SelectNode::Count { alias: "n".into() }]);
        assert_eq!(parse_select("data->a->>b"), vec![col("data->a->>b", "b", None)]);
    }

    #[test]
    fn reads_filters_or_trees_order_limit_and_embed_options() {
        let q = Query::parse("status=eq.done&or=(a.is.null,and(b.gte.4,c.neq.x))&order=rank.asc.nullslast,id.desc&limit=5&plan_items.order=rank.desc&plan_items.limit=2");
        let pq = parse_query(&q, &|_| false).unwrap();
        assert_eq!(pq.filters[""].len(), 2);
        assert_eq!(pq.order[""], vec![Order { col: "rank".into(), desc: false, nulls: Some("last") }, Order { col: "id".into(), desc: true, nulls: None }]);
        assert_eq!(pq.limit[""], 5.0);
        assert_eq!(pq.order["plan_items"], vec![Order { col: "rank".into(), desc: true, nulls: None }]);
        assert_eq!(pq.limit["plan_items"], 2.0);
        match &pq.filters[""][1] {
            Cond::Group { op: "or", items, .. } => assert!(matches!(&items[1], Cond::Group { op: "and", items, .. } if items.len() == 2)),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn reads_negation_full_text_configs_and_json_filters() {
        let q = Query::parse("name=not.ilike.*x*&body=fts(english).cat&data->>k=eq.1&companies.name=eq.Acme");
        let pq = parse_query(&q, &|_| false).unwrap();
        assert_eq!(pq.filters[""][0], Cond::Leaf { col: "name".into(), op: "ilike".into(), value: "*x*".into(), not: true });
        assert_eq!(pq.filters[""][1], Cond::Leaf { col: "body".into(), op: "fts".into(), value: "english\u{0}cat".into(), not: false });
        assert_eq!(pq.filters[""][2], Cond::Leaf { col: "data->>k".into(), op: "eq".into(), value: "1".into(), not: false });
        assert_eq!(pq.filters["companies"][0], Cond::Leaf { col: "name".into(), op: "eq".into(), value: "Acme".into(), not: false });
        assert!(parse_query(&Query::parse("a=zz.1"), &|_| false).is_err());
        assert!(parse_query(&Query::parse("or=(nodot)"), &|_| false).is_err());
    }

    #[test]
    fn splits_outside_parentheses_and_quotes() {
        assert_eq!(split_top(r#"a,"b,c",d(e,f)"#, ','), vec!["a", r#""b,c""#, "d(e,f)"]);
        assert_eq!(split_top("", ','), Vec::<String>::new());
    }
}
