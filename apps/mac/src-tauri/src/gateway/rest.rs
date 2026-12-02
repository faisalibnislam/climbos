//! The local PostgREST (rest.ts): selects with embedded related tables (including `rel(count)` and `!hint`/`!inner`),
//! filters (eq, neq, gt, gte, lt, lte, like, ilike, match, imatch, is, isdistinct, in, cs, cd, ov, the full-text
//! ones, not., or=, and=), order, limit/offset, counts, single objects, insert/upsert/update/delete with returning,
//! and RPC. Every query runs as the caller's role with their JWT claims, so row-level security applies exactly as on
//! Supabase.
//!
//! SQL safety: every value goes in as a parameter (sent as text and cast in SQL, as PGlite did); every name is
//! checked as a plain identifier and quoted, and table, column and function names come from the schema cache; type
//! names come from the catalog, except a select list's `::cast`, which must be a plain type name.

use std::collections::HashSet;

use tokio_postgres::types::{ToSql, Type};
use tokio_postgres::Client;

use super::json::{self, js_number, number_to_string, Js};
use super::parse::{parse_query, split_top, Cond, ParsedQuery, Query, SelectNode};
use super::schema::{ForeignKey, Function, SchemaCache};
use super::RestError;

pub const JSON_TYPE: &str = "application/json; charset=utf-8";

/// One request under /rest/v1 (RestRequest in rest.ts).
pub struct RestRequest<'a> {
    pub method: &'a str,
    /// The path after /rest/v1/, e.g. "contacts" or "rpc/find_leads".
    pub path: &'a str,
    pub query: &'a Query,
    /// Lowercase names.
    pub headers: &'a [(String, String)],
    /// None when the request had no body.
    pub body: Option<&'a Js>,
}

impl RestRequest<'_> {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

/// What a handler answers: `body` Null is JavaScript's null (written "null" unless the status has no body).
#[derive(Debug)]
pub struct RestResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Js,
}

// ---------------------------------------------------------------- SQL building

const IDENT_START: fn(char) -> bool = |c| c.is_ascii_alphabetic() || c == '_';
const IDENT_REST: fn(char) -> bool = |c| c.is_ascii_alphanumeric() || c == '_' || c == '$';

/// A quoted identifier, after checking it's a plain name.
pub fn q(name: &str) -> Result<String, RestError> {
    let mut chars = name.chars();
    if !chars.next().is_some_and(IDENT_START) || !chars.all(IDENT_REST) {
        return Err(RestError::new(400, "PGRST100", format!("\"{name}\" isn't a valid name")));
    }
    Ok(format!("\"{name}\""))
}

/// A select list's `::type`: a plain (optionally schema-qualified) type name, maybe an array. rest.ts put it into the
/// SQL unchecked; here anything else is refused.
fn check_cast(cast: &str) -> Result<&str, RestError> {
    let base = cast.trim_end_matches("[]");
    let ok = !base.is_empty() && base.split('.').count() <= 2 && base.split('.').all(|p| p.chars().next().is_some_and(IDENT_START) && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
    if ok {
        Ok(cast)
    } else {
        Err(RestError::new(400, "PGRST100", format!("\"{cast}\" isn't a valid type")))
    }
}

/// A statement's text being built and its parameters (all sent as text).
#[derive(Default)]
pub struct Sql {
    pub params: Vec<Option<String>>,
    aliases: u32,
}

impl Sql {
    pub fn bind(&mut self, v: Option<String>, cast: &str) -> String {
        self.params.push(v);
        format!("${}::{cast}", self.params.len())
    }

    fn alias(&mut self) -> String {
        self.aliases += 1;
        format!("t{}", self.aliases)
    }
}

struct ColExpr {
    sql: String,
    base: String,
    json_text: bool,
    json: bool,
}

/// `payload->>audit_id` → `"t0"."payload"->>$n::text` (a key that's all digits is an array index).
fn col_expr(sql: &mut Sql, alias: &str, path: &str) -> Result<ColExpr, RestError> {
    let mut parts: Vec<(&str, &str)> = Vec::new();
    let mut rest = path;
    let base;
    match rest.find("->") {
        None => base = rest,
        Some(i) => {
            base = &rest[..i];
            rest = &rest[i..];
            while !rest.is_empty() {
                let arrow = if rest.starts_with("->>") { "->>" } else { "->" };
                rest = &rest[arrow.len()..];
                let end = rest.find("->").unwrap_or(rest.len());
                parts.push((arrow, &rest[..end]));
                rest = &rest[end..];
            }
        }
    }
    let mut out = format!("\"{alias}\".{}", q(base)?);
    let (mut json_text, mut json) = (false, false);
    for (arrow, key) in parts {
        if !key.is_empty() && key.bytes().all(|b| b.is_ascii_digit()) {
            out.push_str(&format!("{arrow}{}", sql.bind(Some(key.to_string()), "int")));
        } else {
            out.push_str(&format!("{arrow}{}", sql.bind(Some(key.to_string()), "text")));
        }
        json_text = arrow == "->>";
        json = arrow == "->";
    }
    Ok(ColExpr { sql: out, base: base.to_string(), json_text, json })
}

fn unquote(v: &str) -> String {
    if v.len() >= 2 && v.starts_with('"') && v.ends_with('"') {
        v[1..v.len() - 1].replace("\\\"", "\"")
    } else {
        v.to_string()
    }
}

/// A Postgres array literal of strings (as PGlite wrote a JavaScript array parameter).
fn array_literal<'a>(items: impl IntoIterator<Item = Option<&'a str>>) -> String {
    let inner: Vec<String> = items
        .into_iter()
        .map(|x| match x {
            None => "NULL".to_string(),
            Some(s) => format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"")),
        })
        .collect();
    format!("{{{}}}", inner.join(","))
}

/// One filter (`col`, operator `op`, `value`, maybe negated) on the table at `alias`.
struct Leaf<'a> {
    col: &'a str,
    op: &'a str,
    value: &'a str,
    not: bool,
}

fn leaf_sql(sql: &mut Sql, schema: &SchemaCache, table: &str, alias: &str, leaf: Leaf) -> Result<String, RestError> {
    let Leaf { col, op, value, not } = leaf;
    let e = col_expr(sql, alias, col)?;
    let ty = if e.json_text {
        "text".to_string()
    } else if e.json {
        "jsonb".to_string()
    } else {
        schema.col_type(table, &e.base).unwrap_or("text").to_string()
    };
    let value = unquote(value);
    let out = match op {
        "eq" => format!("{} = {}", e.sql, sql.bind(Some(value), &ty)),
        "neq" => format!("{} <> {}", e.sql, sql.bind(Some(value), &ty)),
        "gt" | "gte" | "lt" | "lte" => {
            let sym = match op {
                "gt" => ">",
                "gte" => ">=",
                "lt" => "<",
                _ => "<=",
            };
            format!("{} {sym} {}", e.sql, sql.bind(Some(value), &ty))
        }
        "like" | "ilike" => format!("{}::text {op} {}", e.sql, sql.bind(Some(value.replace('*', "%")), "text")),
        "match" | "imatch" => format!("{}::text {} {}", e.sql, if op == "match" { "~" } else { "~*" }, sql.bind(Some(value), "text")),
        "is" => {
            let v = value.to_lowercase();
            if !["null", "true", "false", "unknown"].contains(&v.as_str()) {
                return Err(RestError::new(400, "PGRST100", "\"is\" only takes null, true, false or unknown"));
            }
            format!("{} is {v}", e.sql)
        }
        "isdistinct" => format!("{} is distinct from {}", e.sql, sql.bind(Some(value), &ty)),
        "in" => {
            let inner = if value.starts_with('(') && value.ends_with(')') && value.len() >= 2 { &value[1..value.len() - 1] } else { value.as_str() };
            let items: Vec<String> = if inner.is_empty() { Vec::new() } else { split_top(inner, ',').iter().map(|s| unquote(s)).collect() };
            if items.is_empty() {
                "false".to_string()
            } else {
                let lit = array_literal(items.iter().map(|s| Some(s.as_str())));
                format!("{} = any({}::{ty}[])", e.sql, sql.bind(Some(lit), "text[]"))
            }
        }
        "cs" | "cd" | "ov" => {
            let sym = match op {
                "cs" => "@>",
                "cd" => "<@",
                _ => "&&",
            };
            let lit = if ty == "jsonb" || ty == "json" {
                sql.bind(Some(value), "jsonb")
            } else if value.starts_with('(') {
                // JavaScript's value.slice(1, -1): without the first and the last character.
                let mut inner: Vec<char> = value.chars().skip(1).collect();
                inner.pop();
                sql.bind(Some(format!("{{{}}}", inner.into_iter().collect::<String>())), &ty)
            } else {
                sql.bind(Some(value), &ty)
            };
            format!("{} {sym} {lit}", e.sql)
        }
        "fts" | "plfts" | "phfts" | "wfts" => {
            let (cfg, term) = match value.split_once('\u{0}') {
                Some((c, t)) => (Some(c.to_string()), t.split('\u{0}').next().unwrap_or("").to_string()),
                None => (None, value),
            };
            let f = match op {
                "fts" => "to_tsquery",
                "plfts" => "plainto_tsquery",
                "phfts" => "phraseto_tsquery",
                _ => "websearch_to_tsquery",
            };
            let vec = if ty == "tsvector" { e.sql.clone() } else { format!("to_tsvector({}::text)", e.sql) };
            let cfg = match cfg {
                Some(c) => format!("{}, ", sql.bind(Some(c), "regconfig")),
                None => String::new(),
            };
            format!("{vec} @@ {f}({cfg}{})", sql.bind(Some(term), "text"))
        }
        other => return Err(RestError::new(400, "PGRST100", format!("The filter \"{other}\" isn't supported here"))),
    };
    Ok(if not { format!("not ({out})") } else { out })
}

fn cond_sql(sql: &mut Sql, schema: &SchemaCache, table: &str, alias: &str, c: &Cond) -> Result<String, RestError> {
    match c {
        Cond::Leaf { col, op, value, not } => leaf_sql(sql, schema, table, alias, Leaf { col, op, value, not: *not }),
        Cond::Group { op, not, items } => {
            let parts = items.iter().map(|i| cond_sql(sql, schema, table, alias, i)).collect::<Result<Vec<_>, _>>()?;
            let joined = if parts.is_empty() {
                (if *op == "and" { "true" } else { "false" }).to_string()
            } else {
                format!("({})", parts.join(&format!(" {op} ")))
            };
            Ok(if *not { format!("not {joined}") } else { joined })
        }
    }
}

struct Rel<'a> {
    table: String,
    one: bool,
    fk: &'a ForeignKey,
    parent_refs: bool,
}

impl Rel<'_> {
    /// The join condition between the parent's alias and the embedded table's.
    fn on(&self, parent: &str, child: &str) -> Result<String, RestError> {
        let mut out = Vec::new();
        for (c, r) in self.fk.columns.iter().zip(self.fk.ref_columns.iter()) {
            out.push(if self.parent_refs { format!("\"{child}\".{} = \"{parent}\".{}", q(r)?, q(c)?) } else { format!("\"{child}\".{} = \"{parent}\".{}", q(c)?, q(r)?) });
        }
        Ok(out.join(" and "))
    }
}

fn find_relation<'a>(schema: &'a SchemaCache, parent: &str, embed: &str, hint: Option<&str>) -> Result<Rel<'a>, RestError> {
    let mut matches = Vec::new();
    for fk in &schema.foreign_keys {
        let hint_ok = hint.is_none_or(|h| h == fk.name || (fk.columns.len() == 1 && fk.columns[0] == h));
        // Many-to-one: the parent row points at one row of `embed`.
        if fk.table == parent && fk.ref_table == embed && hint_ok {
            matches.push(Rel { table: embed.to_string(), one: true, fk, parent_refs: true });
        }
        // One-to-many: rows of `embed` point at the parent row.
        if fk.table == embed && fk.ref_table == parent && hint_ok {
            matches.push(Rel { table: embed.to_string(), one: false, fk, parent_refs: false });
        }
    }
    // An embed may also be named after the foreign key column (`approver:approved_by(...)` style).
    if matches.is_empty() {
        for fk in &schema.foreign_keys {
            if fk.table == parent && fk.columns.len() == 1 && (fk.columns[0] == embed || fk.name == embed) {
                matches.push(Rel { table: fk.ref_table.clone(), one: true, fk, parent_refs: true });
            }
        }
    }
    match matches.len() {
        0 => Err(RestError::new(400, "PGRST200", format!("Could not find a relationship between '{parent}' and '{embed}' in the schema cache"))),
        1 => Ok(matches.remove(0)),
        _ => Err(RestError::new(300, "PGRST201", format!("Could not embed because more than one relationship was found for '{parent}' and '{embed}'"))),
    }
}

#[derive(Default)]
struct BuildOpts {
    source: Option<String>,
    alias: Option<String>,
    extra_where: Option<Vec<String>>,
    no_limit: bool,
}

/// `select <list> from <source> as <alias> where … order … limit …` for a table (or a function call or CTE when
/// `source` is given) and its embeds. Returns the SQL and the alias.
fn build_rows(sql: &mut Sql, schema: &SchemaCache, table: &str, nodes: &[SelectNode], pq: &ParsedQuery, embed_path: &str, opts: BuildOpts) -> Result<(String, String), RestError> {
    let alias = opts.alias.clone().unwrap_or_else(|| sql.alias());
    let mut items = Vec::new();
    let mut wh: Vec<String> = opts.extra_where.clone().unwrap_or_default();
    for n in nodes {
        match n {
            SelectNode::Star => items.push(format!("\"{alias}\".*")),
            SelectNode::Col { path, alias: a, cast } => {
                let e = col_expr(sql, &alias, path)?;
                let cast = match cast {
                    Some(c) => format!("::{}", check_cast(c)?),
                    None => String::new(),
                };
                items.push(format!("{}{cast} as {}", e.sql, q(a)?));
            }
            SelectNode::Count { alias: a } => items.push(format!("count(*) over () as {}", q(a)?)),
            SelectNode::Embed { name, alias: a, hint, inner, children } => {
                let rel = find_relation(schema, table, name, hint.as_deref())?;
                let child_path = if embed_path.is_empty() { a.clone() } else { format!("{embed_path}.{a}") };
                let child_alias = sql.alias();
                let mut child_filters: Vec<&Cond> = pq.filters.get(&child_path).map(|v| v.iter().collect()).unwrap_or_default();
                if a != name {
                    let by_name = if embed_path.is_empty() { name.clone() } else { format!("{embed_path}.{name}") };
                    child_filters.extend(pq.filters.get(&by_name).into_iter().flatten());
                }
                let mut child_where = vec![rel.on(&alias, &child_alias)?];
                for c in child_filters {
                    child_where.push(cond_sql(sql, schema, &rel.table, &child_alias, c)?);
                }
                let expr = if let [SelectNode::Count { alias: count_alias }] = children.as_slice() {
                    let key = sql.bind(Some(count_alias.clone()), "text");
                    format!("(select jsonb_build_array(jsonb_build_object({key}, count(*))) from public.{} as \"{child_alias}\" where {})", q(&rel.table)?, child_where.join(" and "))
                } else {
                    let (inner_sql, _) = build_rows(sql, schema, &rel.table, children, pq, &child_path, BuildOpts { alias: Some(child_alias.clone()), extra_where: Some(child_where.clone()), ..Default::default() })?;
                    let r = sql.alias();
                    if rel.one {
                        format!("(select to_jsonb(\"{r}\") from ({inner_sql}) as \"{r}\" limit 1)")
                    } else {
                        format!("(select coalesce(jsonb_agg(to_jsonb(\"{r}\")), '[]'::jsonb) from ({inner_sql}) as \"{r}\")")
                    }
                };
                items.push(format!("{expr} as {}", q(a)?));
                if *inner {
                    wh.push(format!("exists (select 1 from public.{} as \"{child_alias}\" where {})", q(&rel.table)?, child_where.join(" and ")));
                }
            }
        }
    }
    if embed_path.is_empty() {
        for c in pq.filters.get("").into_iter().flatten() {
            wh.push(cond_sql(sql, schema, table, &alias, c)?);
        }
    }
    let from = match &opts.source {
        Some(s) => format!("{s} as \"{alias}\""),
        None => format!("public.{} as \"{alias}\"", q(table)?),
    };
    let list = if items.is_empty() { format!("\"{alias}\".*") } else { items.join(", ") };
    let mut text = format!("select {list} from {from}");
    if !wh.is_empty() {
        text.push_str(&format!(" where {}", wh.join(" and ")));
    }
    if let Some(order) = pq.order.get(embed_path).filter(|o| !o.is_empty()) {
        let mut parts = Vec::new();
        for o in order {
            let e = col_expr(sql, &alias, &o.col)?;
            parts.push(format!("{} {}{}", e.sql, if o.desc { "desc" } else { "asc" }, o.nulls.map(|n| format!(" nulls {n}")).unwrap_or_default()));
        }
        text.push_str(&format!(" order by {}", parts.join(", ")));
    }
    if !opts.no_limit {
        if let Some(l) = pq.limit.get(embed_path).filter(|l| l.is_finite()) {
            text.push_str(&format!(" limit {}", number_to_string(l.floor().max(0.0))));
        }
        if let Some(o) = pq.offset.get(embed_path).filter(|o| o.is_finite()) {
            text.push_str(&format!(" offset {}", number_to_string(o.floor().max(0.0))));
        }
    }
    Ok((text, alias))
}

// ---------------------------------------------------------------- running statements

/// Runs a statement with every parameter sent as text (one round trip, no prepare).
async fn rows(client: &Client, text: &str, params: &[Option<String>]) -> Result<Vec<tokio_postgres::Row>, tokio_postgres::Error> {
    let typed: Vec<(&(dyn ToSql + Sync), Type)> = params.iter().map(|p| (p as &(dyn ToSql + Sync), Type::TEXT)).collect();
    client.query_typed(text, &typed).await
}

async fn one_text(client: &Client, text: &str, params: &[Option<String>]) -> Result<Option<String>, RestError> {
    let r = rows(client, text, params).await?;
    Ok(r.first().and_then(|row| row.get::<_, Option<String>>(0)))
}

async fn one_int(client: &Client, text: &str, params: &[Option<String>]) -> Result<i64, RestError> {
    let r = rows(client, text, params).await?;
    Ok(r.first().map(|row| row.get::<_, i32>(0) as i64).unwrap_or(0))
}

fn parse_db_json(text: Option<String>) -> Result<Js, RestError> {
    match text {
        None => Ok(Js::Null),
        Some(t) => json::parse(&t).map_err(|_| RestError::new(500, "XX000", "The database answered JSON that couldn't be read")),
    }
}

async fn run_rows(client: &Client, text: &str, params: &[Option<String>]) -> Result<Vec<Js>, RestError> {
    let t = one_text(client, &rows_json_sql(text), params).await?;
    match parse_db_json(t)? {
        Js::Arr(a) => Ok(a),
        _ => Ok(Vec::new()),
    }
}

// ---------------------------------------------------------------- handlers

/// The Prefer header as a map (`return=representation, count=exact`).
fn prefer(req: &RestRequest) -> Vec<(String, String)> {
    let mut m: Vec<(String, String)> = Vec::new();
    for part in req.header("prefer").unwrap_or("").split(',') {
        let mut kv = part.trim().split('=');
        let k = kv.next().unwrap_or("");
        if k.is_empty() {
            continue;
        }
        let v = kv.next().unwrap_or("true").to_string();
        match m.iter_mut().find(|(x, _)| x == k) {
            Some(e) => e.1 = v,
            None => m.push((k.to_string(), v)),
        }
    }
    m
}

fn pref<'a>(p: &'a [(String, String)], key: &str) -> Option<&'a str> {
    p.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
}

pub fn wants_object(req: &RestRequest) -> bool {
    req.header("accept").unwrap_or("").contains("application/vnd.pgrst.object+json")
}

fn not_found_table(table: &str) -> RestError {
    RestError::new(404, "PGRST205", format!("Could not find the table 'public.{table}' in the schema cache"))
}

pub fn finish(req: &RestRequest, rows: Vec<Js>, total: Option<i64>, status: u16) -> Result<RestResponse, RestError> {
    let offset = js_number(req.query.get("offset").unwrap_or("0"));
    let offset = if offset.is_nan() { 0.0 } else { offset };
    let total = total.map(|t| t.to_string()).unwrap_or_else(|| "*".into());
    let range = if rows.is_empty() {
        format!("*/{total}")
    } else {
        format!("{}-{}/{total}", number_to_string(offset), number_to_string(offset + rows.len() as f64 - 1.0))
    };
    let headers = vec![("content-type".to_string(), JSON_TYPE.to_string()), ("content-range".to_string(), range)];
    if wants_object(req) {
        if rows.len() != 1 {
            return Err(RestError::new(406, "PGRST116", "JSON object requested, multiple (or no) rows returned").details(format!("The result contains {} rows", rows.len())));
        }
        return Ok(RestResponse { status, headers, body: rows.into_iter().next().unwrap_or(Js::Null) });
    }
    Ok(RestResponse { status, headers, body: Js::Arr(rows) })
}

/// What a read runs: the count (when Prefer asks for one) and the rows (not for HEAD), each with its parameters.
pub struct ReadPlan {
    pub count: Option<(String, Vec<Option<String>>)>,
    pub rows: Option<(String, Vec<Option<String>>)>,
}

/// Builds a GET or HEAD on a table (no database calls, so the gateway can send it all at once).
pub fn plan_read(schema: &SchemaCache, req: &RestRequest, table: &str) -> Result<ReadPlan, RestError> {
    if !schema.columns.contains_key(table) {
        return Err(not_found_table(table));
    }
    let pq = parse_query(req.query, &|_| false)?;
    let mut sql = Sql::default();
    let (text, _) = build_rows(&mut sql, schema, table, &pq.select, &pq, "", BuildOpts::default())?;
    let p = prefer(req);
    let count = if pref(&p, "count").is_some_and(|v| !v.is_empty()) {
        let mut cs = Sql::default();
        let (counted, _) = build_rows(&mut cs, schema, table, &[SelectNode::Star], &pq, "", BuildOpts { no_limit: true, ..Default::default() })?;
        Some((format!("select count(*)::int as n from ({counted}) as c"), cs.params))
    } else {
        None
    };
    let rows = (req.method != "HEAD").then(|| (rows_json_sql(&text), sql.params));
    Ok(ReadPlan { count, rows })
}

/// A read's answer from its count and its rows' JSON text.
pub fn finish_read(req: &RestRequest, total: Option<i64>, rows_json: Option<String>) -> Result<RestResponse, RestError> {
    if req.method == "HEAD" {
        let mut out = finish(req, Vec::new(), total, 200)?;
        out.body = Js::Null;
        return Ok(out);
    }
    let rows = match parse_db_json(rows_json)? {
        Js::Arr(a) => a,
        _ => Vec::new(),
    };
    finish(req, rows, total, 200)
}

fn rows_json_sql(text: &str) -> String {
    format!("select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text as j from ({text}) as r")
}

/// Runs a statement with every parameter sent as text: the future to await (for sending several at once).
pub fn query_text<'a>(client: &'a Client, text: &'a str, params: &'a [Option<String>]) -> impl std::future::Future<Output = Result<Vec<tokio_postgres::Row>, tokio_postgres::Error>> + 'a {
    rows(client, text, params)
}

/// The first column of a statement's first row, read as a whole number.
pub fn first_int(r: &[tokio_postgres::Row]) -> i64 {
    r.first().map(|row| row.get::<_, i32>(0) as i64).unwrap_or(0)
}

/// The first column of a statement's first row, as text.
pub fn first_text(r: &[tokio_postgres::Row]) -> Option<String> {
    r.first().and_then(|row| row.get::<_, Option<String>>(0))
}

async fn handle_read(client: &Client, schema: &SchemaCache, req: &RestRequest<'_>, table: &str) -> Result<RestResponse, RestError> {
    let plan = plan_read(schema, req, table)?;
    let total = match &plan.count {
        Some((text, params)) => Some(one_int(client, text, params).await?),
        None => None,
    };
    let rows = match &plan.rows {
        Some((text, params)) => one_text(client, text, params).await?,
        None => None,
    };
    finish_read(req, total, rows)
}

fn body_rows(body: Option<&Js>) -> Result<Vec<&Js>, RestError> {
    match body {
        Some(Js::Arr(a)) => Ok(a.iter().collect()),
        Some(o @ Js::Obj(_)) => Ok(vec![o]),
        _ => Err(RestError::new(400, "PGRST102", "Empty or invalid JSON body")),
    }
}

fn keys_of(v: &Js) -> Vec<String> {
    match v {
        Js::Obj(m) => m.iter().map(|(k, _)| k.clone()).collect(),
        Js::Str(s) => (0..s.encode_utf16().count()).map(|i| i.to_string()).collect(),
        Js::Arr(a) => (0..a.len()).map(|i| i.to_string()).collect(),
        _ => Vec::new(),
    }
}

/// Answers a write: its row count, or (Prefer: return=representation) its rows through the select list.
async fn returning(client: &Client, schema: &SchemaCache, req: &RestRequest<'_>, table: &str, cte: &str, params: Vec<Option<String>>, status: u16) -> Result<RestResponse, RestError> {
    let p = prefer(req);
    if pref(&p, "return") != Some("representation") {
        let n = one_int(client, &format!("with w as ({cte}) select count(*)::int as n from w"), &params).await?;
        return Ok(RestResponse { status: if status == 201 { 201 } else { 204 }, headers: vec![("content-range".into(), format!("*/{n}"))], body: Js::Null });
    }
    let pq = parse_query(req.query, &|k| k != "select" && k != "order")?;
    let mut sql = Sql { params, aliases: 0 };
    let (built, _) = build_rows(&mut sql, schema, table, &pq.select, &pq, "", BuildOpts { source: Some("w".into()), ..Default::default() })?;
    let t = one_text(client, &format!("with w as ({cte}) select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)::text as j from ({built}) as r"), &sql.params).await?;
    let rows = match parse_db_json(t)? {
        Js::Arr(a) => a,
        _ => Vec::new(),
    };
    finish(req, rows, None, status)
}

async fn handle_insert(client: &Client, schema: &SchemaCache, req: &RestRequest<'_>, table: &str) -> Result<RestResponse, RestError> {
    let Some(cols) = schema.columns.get(table) else { return Err(not_found_table(table)) };
    let rows = body_rows(req.body)?;
    if rows.is_empty() {
        let p = prefer(req);
        return Ok(RestResponse { status: 201, headers: Vec::new(), body: if pref(&p, "return") == Some("representation") { Js::Arr(Vec::new()) } else { Js::Null } });
    }
    let known: HashSet<&str> = cols.iter().map(|c| c.name.as_str()).collect();
    // supabase-js quotes each name in ?columns= ("a","b") for multi-row inserts.
    let keys: Vec<String> = match req.query.get("columns") {
        Some(c) => c
            .split(',')
            .map(|c| {
                let t = c.trim();
                if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') && !t.contains('\n') {
                    t[1..t.len() - 1].to_string()
                } else {
                    t.to_string()
                }
            })
            .collect(),
        None => {
            let mut seen: Vec<String> = Vec::new();
            for r in &rows {
                for k in keys_of(r) {
                    if !seen.contains(&k) {
                        seen.push(k);
                    }
                }
            }
            seen
        }
    };
    for k in &keys {
        if !known.contains(k.as_str()) {
            return Err(RestError::new(400, "PGRST204", format!("Could not find the '{k}' column of '{table}' in the schema cache")));
        }
    }
    let list = keys.iter().map(|k| q(k)).collect::<Result<Vec<_>, _>>()?.join(", ");
    let qt = q(table)?;
    let p = prefer(req);
    let mut text = format!("insert into public.{qt} as \"t\" ({list}) select {list} from jsonb_populate_recordset(null::public.{qt}, $1::jsonb)");
    if let Some(resolution) = pref(&p, "resolution").filter(|r| !r.is_empty()) {
        let target: Vec<String> = match req.query.get("on_conflict") {
            Some(c) => c.split(',').map(str::to_string).collect(),
            None => schema.primary_keys.get(table).cloned().unwrap_or_default(),
        };
        if target.is_empty() {
            return Err(RestError::new(400, "PGRST100", "Upsert needs a primary key or on_conflict"));
        }
        text.push_str(&format!(" on conflict ({}) ", target.iter().map(|t| q(t)).collect::<Result<Vec<_>, _>>()?.join(", ")));
        let updatable: Vec<&String> = keys.iter().filter(|k| !target.contains(k)).collect();
        if resolution == "ignore-duplicates" || updatable.is_empty() {
            text.push_str("do nothing");
        } else {
            let sets = updatable.iter().map(|k| q(k).map(|qk| format!("{qk} = excluded.{qk}"))).collect::<Result<Vec<_>, _>>()?;
            text.push_str(&format!("do update set {}", sets.join(", ")));
        }
    }
    text.push_str(" returning *");
    let body = Js::Arr(rows.into_iter().cloned().collect()).stringify();
    returning(client, schema, req, table, &text, vec![Some(body)], 201).await
}

fn main_where(schema: &SchemaCache, req: &RestRequest, table: &str, sql: &mut Sql) -> Result<String, RestError> {
    let pq = parse_query(req.query, &|_| false)?;
    let conds = pq.filters.get("").into_iter().flatten().map(|c| cond_sql(sql, schema, table, "t", c)).collect::<Result<Vec<_>, _>>()?;
    Ok(if conds.is_empty() { "true".into() } else { conds.join(" and ") })
}

async fn handle_update(client: &Client, schema: &SchemaCache, req: &RestRequest<'_>, table: &str) -> Result<RestResponse, RestError> {
    let Some(cols) = schema.columns.get(table) else { return Err(not_found_table(table)) };
    let patch = body_rows(req.body)?.first().map(|v| (*v).clone()).unwrap_or_else(Js::obj);
    let keys = keys_of(&patch);
    let known: HashSet<&str> = cols.iter().map(|c| c.name.as_str()).collect();
    for k in &keys {
        if !known.contains(k.as_str()) {
            return Err(RestError::new(400, "PGRST204", format!("Could not find the '{k}' column of '{table}' in the schema cache")));
        }
    }
    let mut sql = Sql::default();
    let body = sql.bind(Some(patch.stringify()), "jsonb");
    let wh = main_where(schema, req, table, &mut sql)?;
    if keys.is_empty() {
        return Ok(RestResponse { status: 204, headers: Vec::new(), body: Js::Null });
    }
    let qt = q(table)?;
    let sets = keys.iter().map(|k| q(k).map(|qk| format!("{qk} = \"x\".{qk}"))).collect::<Result<Vec<_>, _>>()?;
    let text = format!("update public.{qt} as \"t\" set {} from (select * from jsonb_populate_record(null::public.{qt}, {body})) as \"x\" where {wh} returning \"t\".*", sets.join(", "));
    returning(client, schema, req, table, &text, sql.params, 200).await
}

async fn handle_delete(client: &Client, schema: &SchemaCache, req: &RestRequest<'_>, table: &str) -> Result<RestResponse, RestError> {
    if !schema.columns.contains_key(table) {
        return Err(not_found_table(table));
    }
    let mut sql = Sql::default();
    let wh = main_where(schema, req, table, &mut sql)?;
    let text = format!("delete from public.{} as \"t\" where {wh} returning \"t\".*", q(table)?);
    returning(client, schema, req, table, &text, sql.params, 200).await
}

fn pick_function<'a>(schema: &'a SchemaCache, name: &str, arg_names: &[String]) -> Result<&'a Function, RestError> {
    let fns = schema.functions.get(name).filter(|f| !f.is_empty()).ok_or_else(|| RestError::new(404, "PGRST202", format!("Could not find the function public.{name} in the schema cache")))?;
    let fit = fns.iter().find(|f| arg_names.iter().all(|a| f.args.iter().any(|x| &x.name == a)) && f.args.iter().all(|x| x.has_default || arg_names.contains(&x.name)));
    // A single unnamed json/jsonb argument takes the whole body (PostgREST's single-object call).
    let single = fns.iter().find(|f| f.args.len() == 1 && f.args[0].name.is_empty() && f.args[0].ty.contains("json"));
    fit.or(single).ok_or_else(|| RestError::new(404, "PGRST202", format!("Could not find the function public.{name}({}) in the schema cache", arg_names.join(", "))))
}

/// An RPC argument as PGlite got it: text, JSON for json types and objects, an array literal for arrays.
fn arg_text(v: &Js, ty: &str) -> Option<String> {
    match v {
        Js::Null => None,
        _ if ty.contains("json") => Some(v.stringify()),
        Js::Arr(items) => Some(array_literal_owned(items)),
        Js::Obj(_) => Some(v.stringify()),
        _ => Some(v.js_string()),
    }
}

fn array_literal_owned(items: &[Js]) -> String {
    let strings: Vec<Option<String>> = items.iter().map(|x| if x.is_null() { None } else { Some(x.js_string()) }).collect();
    array_literal(strings.iter().map(|s| s.as_deref()))
}

/// The arguments of an RPC call: the query's (GET, only the function's argument names) or the body object's.
pub fn rpc_args(req: &RestRequest, schema: Option<&SchemaCache>, name: &str) -> Js {
    let mut args = Js::obj();
    if req.method == "GET" || req.method == "HEAD" {
        let names: Vec<&str> = match schema {
            Some(s) => s.functions.get(name).map(|fs| fs.iter().flat_map(|f| f.args.iter().map(|a| a.name.as_str())).collect()).unwrap_or_default(),
            None => Vec::new(),
        };
        for (k, v) in req.query.iter() {
            if ["select", "order", "limit", "offset"].contains(&k) {
                continue;
            }
            if schema.is_none() || names.contains(&k) {
                args.set(k, Js::str(v));
            }
        }
    } else if let Some(o @ Js::Obj(_)) = req.body {
        args = o.clone();
    }
    args
}

async fn handle_rpc(client: &Client, schema: &SchemaCache, req: &RestRequest<'_>, name: &str) -> Result<RestResponse, RestError> {
    let args = rpc_args(req, Some(schema), name);
    let arg_names = keys_of(&args);
    let f = pick_function(schema, name, &arg_names)?;
    let mut sql = Sql::default();
    let qn = q(name)?;
    let call = if f.args.len() == 1 && f.args[0].name.is_empty() {
        format!("public.{qn}({})", sql.bind(Some(args.stringify()), &f.args[0].ty))
    } else {
        let mut named = Vec::new();
        if let Js::Obj(members) = &args {
            for (k, v) in members {
                let ty = f.args.iter().find(|a| &a.name == k).map(|a| a.ty.as_str()).unwrap_or("text");
                named.push(format!("{} => {}", q(k)?, sql.bind(arg_text(v, ty), ty)));
            }
        }
        format!("public.{qn}({})", named.join(", "))
    };
    if f.returns_void {
        rows(client, &format!("select {call}"), &sql.params).await?;
        return Ok(RestResponse { status: 204, headers: Vec::new(), body: Js::Null });
    }
    if !f.returns_set {
        let v = parse_db_json(one_text(client, &format!("select to_jsonb({call})::text as v"), &sql.params).await?)?;
        if wants_object(req) && matches!(v, Js::Null | Js::Arr(_)) {
            let rows = if let Js::Arr(a) = v { a } else { Vec::new() };
            return finish(req, rows, None, 200);
        }
        return Ok(RestResponse { status: 200, headers: vec![("content-type".into(), JSON_TYPE.into())], body: v });
    }
    // Set-returning: select/filter/order/limit apply to its rows like a table's.
    let arg_set: Vec<&str> = f.args.iter().map(|a| a.name.as_str()).collect();
    let pq = parse_query(req.query, &|k| arg_set.contains(&k))?;
    let source = if f.returns_row { call } else { format!("(select v from {call} as f(v))") };
    let v_node = [SelectNode::Col { path: "v".into(), alias: "v".into(), cast: None }];
    let nodes: &[SelectNode] = if f.returns_row { &pq.select } else { &v_node };
    // A function returning a table's rows (`setof public.contacts`) embeds that table's relations, as PostgREST does.
    let rt = f.return_type.strip_prefix("public.").unwrap_or(&f.return_type);
    let rt = if rt.len() >= 2 && rt.starts_with('"') && rt.ends_with('"') { &rt[1..rt.len() - 1] } else { rt };
    let table = if f.returns_row && schema.columns.contains_key(rt) { rt.to_string() } else { format!("__fn_{name}") };
    let (built, _) = build_rows(&mut sql, schema, &table, nodes, &pq, "", BuildOpts { source: Some(source), ..Default::default() })?;
    let mut out = run_rows(client, &built, &sql.params).await?;
    if !f.returns_row {
        out = out.into_iter().map(|r| r.get("v").cloned().unwrap_or(Js::Null)).collect();
    }
    finish(req, out, None, 200)
}

/// Answers one /rest/v1 request on `client`, which is inside a transaction acting as the caller.
pub async fn handle(client: &Client, schema: &SchemaCache, req: &RestRequest<'_>) -> Result<RestResponse, RestError> {
    let mut parts = req.path.split('/');
    let first = parts.next().unwrap_or("");
    let second = parts.next().unwrap_or("");
    if first == "rpc" && !second.is_empty() {
        return handle_rpc(client, schema, req, second).await;
    }
    if first.is_empty() {
        return Err(RestError::new(404, "PGRST125", "Invalid path"));
    }
    match req.method {
        "GET" | "HEAD" => handle_read(client, schema, req, first).await,
        "POST" => handle_insert(client, schema, req, first).await,
        "PATCH" => handle_update(client, schema, req, first).await,
        "DELETE" => handle_delete(client, schema, req, first).await,
        m => Err(RestError::new(405, "PGRST117", format!("Unsupported HTTP method: {m}"))),
    }
}

/// Whether an error means the schema cache may be out of date (a table or function created since it was read).
pub fn schema_miss(e: &RestError) -> bool {
    matches!(e.code.as_str(), "PGRST202" | "PGRST205" | "PGRST200" | "PGRST204")
}

#[cfg(test)]
mod tests {
    use super::super::parse::parse_select;
    use super::super::schema::{Column, ForeignKey};
    use super::*;

    fn schema() -> SchemaCache {
        let mut s = SchemaCache::default();
        let cols = |names: &[(&str, &str)]| names.iter().map(|(n, t)| Column { name: n.to_string(), ty: t.to_string() }).collect::<Vec<_>>();
        s.columns.insert("contacts".into(), cols(&[("id", "uuid"), ("full_name", "text"), ("company_id", "uuid"), ("tags", "text[]"), ("data", "jsonb"), ("rank", "integer")]));
        s.columns.insert("companies".into(), cols(&[("id", "uuid"), ("name", "text")]));
        s.foreign_keys.push(ForeignKey { name: "contacts_company_id_fkey".into(), table: "contacts".into(), columns: vec!["company_id".into()], ref_table: "companies".into(), ref_columns: vec!["id".into()] });
        s
    }

    fn build(query: &str) -> Result<(String, Vec<Option<String>>), RestError> {
        let s = schema();
        let q = Query::parse(query);
        let pq = parse_query(&q, &|_| false)?;
        let mut sql = Sql::default();
        let (text, _) = build_rows(&mut sql, &s, "contacts", &pq.select, &pq, "", BuildOpts::default())?;
        Ok((text, sql.params))
    }

    #[test]
    fn every_value_is_a_parameter() {
        let evil = "x'); drop table contacts; --";
        let quiet = "x' or 1=1; drop table contacts; --";
        let (text, params) = build(&format!("select=full_name,data->>{}&full_name=eq.{}&or=(full_name.ilike.*{}*,rank.gt.3)&tags=cs.{{a,b}}&id=in.(\"{}\",b)", "k", urlenc(evil), urlenc(quiet), urlenc(evil))).unwrap();
        assert!(!text.contains("drop table"), "{text}");
        assert!(params.iter().flatten().any(|p| p == evil));
        assert!(params.iter().flatten().any(|p| p == "%x' or 1=1; drop table contacts; --%"));
        assert!(text.contains("\"t1\".\"full_name\" = $2::text"), "{text}");
        assert!(text.contains("= any($") && text.contains("::text[]::uuid[])"), "{text}");
    }

    fn urlenc(s: &str) -> String {
        url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
    }

    #[test]
    fn json_path_keys_are_parameters_too() {
        let (text, params) = build("select=v:data->'x->>y&order=data->>z.desc").unwrap();
        assert!(!text.contains("'x"), "{text}");
        assert_eq!(params, vec![Some("'x".into()), Some("y".into()), Some("z".into())]);
        assert!(build("select=data->0").is_err(), "\"0\" isn't a name for a column");
        let (text, _) = build("select=v:data->0").unwrap();
        assert!(text.contains("\"t1\".\"data\"->$1::int as \"v\""), "{text}");
    }

    #[test]
    fn names_are_checked_and_quoted() {
        assert!(build("select=full_name\"").is_err());
        assert!(build("select=a;b").is_err());
        assert!(build("order=rank;drop.desc").is_err());
        assert_eq!(q("ok_name1").unwrap(), "\"ok_name1\"");
        assert!(q("1bad").is_err() && q("").is_err() && q("a b").is_err());
    }

    #[test]
    fn casts_must_be_plain_type_names() {
        assert!(build("select=rank::text").is_ok());
        assert!(build("select=tags::text[]").is_ok());
        assert!(build("select=rank::int/**/from/**/x").is_err());
        assert!(build("select=rank::pg_catalog.text").is_ok());
    }

    #[test]
    fn builds_embeds_counts_inner_joins_order_and_limits() {
        let (text, params) = build("select=full_name,companies!inner(name),n:count()&companies.name=eq.Acme&order=rank.desc.nullslast&limit=2.7&offset=-3").unwrap();
        assert!(text.contains("(select to_jsonb(\"t3\") from (select \"t2\".\"name\" as \"name\" from public.\"companies\" as \"t2\" where \"t2\".\"id\" = \"t1\".\"company_id\" and \"t2\".\"name\" = $1::text) as \"t3\" limit 1) as \"companies\""), "{text}");
        assert!(text.contains("count(*) over () as \"n\""));
        assert!(text.contains(" where exists (select 1 from public.\"companies\" as \"t2\" where \"t2\".\"id\" = \"t1\".\"company_id\" and \"t2\".\"name\" = $1::text)"), "{text}");
        assert!(text.ends_with(" order by \"t1\".\"rank\" desc nulls last limit 2 offset 0"), "{text}");
        assert_eq!(params, vec![Some("Acme".into())]);
        let (text, _) = build("select=companies(count)").unwrap();
        assert!(text.contains("jsonb_build_object($1::text, count(*))"), "{text}");
    }

    #[test]
    fn explains_unknown_relations_and_operators() {
        let e = build("select=nothing(id)").unwrap_err();
        assert_eq!((e.status, e.code.as_str()), (400, "PGRST200"));
        let e = build("rank=sl.1").unwrap_err();
        assert_eq!(e.message, "The filter \"sl\" isn't supported here");
        let e = build("rank=is.maybe").unwrap_err();
        assert_eq!(e.code, "PGRST100");
        assert_eq!(build("id=in.()").unwrap().0.matches(" where false").count(), 1);
    }

    #[test]
    fn literal_arrays_and_rpc_arguments_read_as_pglite_wrote_them() {
        assert_eq!(array_literal([Some("a"), None, Some("b\"c\\")]), r#"{"a",NULL,"b\"c\\"}"#);
        let v = json::parse(r#"[1, null, "x", true]"#).unwrap();
        assert_eq!(arg_text(&v, "text[]").unwrap(), r#"{"1",NULL,"x","true"}"#);
        assert_eq!(arg_text(&v, "jsonb").unwrap(), r#"[1,null,"x",true]"#);
        assert_eq!(arg_text(&json::parse("2.50").unwrap(), "numeric").unwrap(), "2.5");
        assert_eq!(arg_text(&json::parse(r#"{"a":1}"#).unwrap(), "text").unwrap(), r#"{"a":1}"#);
        assert_eq!(parse_select("x")[0], SelectNode::Col { path: "x".into(), alias: "x".into(), cast: None });
    }
}
