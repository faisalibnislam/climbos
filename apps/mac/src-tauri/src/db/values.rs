//! Values between native Postgres and JSON, the way climbOS's TypeScript has always seen them: PGlite 0.6.1's rules
//! (apps/mac/src/engine/local-supabase/pg-values.ts), carried as JSON with apps/mac/src/engine/wire.ts's tags.
//!
//! Results come from Postgres in binary and become:
//! - bool → true/false; int2, int4, oid → numbers; int8 → a number when it fits a JS number exactly, else
//!   `{"$bigint": "…"}`; float4, float8 → numbers (NaN and infinities → null, as JSON.stringify writes them)
//! - json, jsonb → the JSON itself; bytea → `{"$bytes": base64}`
//! - date, timestamptz → `{"$date": ISO}`; timestamp (no zone) → read as the Mac's local time, as WebKit's
//!   `new Date("2026-12-02 10:00:00")` does in PGlite
//! - text, varchar, bpchar → strings; every array → an array of its elements by these rules
//! - everything else (numeric, uuid, interval, time, enums, inet, records…) → Postgres's own text for it
//!
//! Parameters go to Postgres as text, written by the type Postgres inferred for each (PGlite's serializers): a JSON
//! array or object for a json/jsonb parameter is JSON, an array elsewhere is an array literal.

use base64::Engine as _;
use bytes::BytesMut;
use serde_json::{json, Map, Number, Value};
use std::error::Error;
use tokio_postgres::types::{FromSql, Format, IsNull, Kind, ToSql, Type};

type BoxError = Box<dyn Error + Sync + Send>;

/// The anonymous row type (`select row(1, 'a')`, a function returning `record`).
const RECORD: u32 = 2249;

/// Postgres's epoch (2000-01-01) in Unix seconds.
const PG_EPOCH_SECS: i64 = 946_684_800;

pub mod oid {
    pub const BOOL: u32 = 16;
    pub const BYTEA: u32 = 17;
    pub const CHAR: u32 = 18;
    pub const NAME: u32 = 19;
    pub const INT8: u32 = 20;
    pub const INT2: u32 = 21;
    pub const INT4: u32 = 23;
    pub const TEXT: u32 = 25;
    pub const OID: u32 = 26;
    pub const JSON: u32 = 114;
    pub const XML: u32 = 142;
    pub const CIDR: u32 = 650;
    pub const FLOAT4: u32 = 700;
    pub const FLOAT8: u32 = 701;
    pub const UNKNOWN: u32 = 705;
    pub const INET: u32 = 869;
    pub const BPCHAR: u32 = 1042;
    pub const VARCHAR: u32 = 1043;
    pub const DATE: u32 = 1082;
    pub const TIME: u32 = 1083;
    pub const TIMESTAMP: u32 = 1114;
    pub const TIMESTAMPTZ: u32 = 1184;
    pub const INTERVAL: u32 = 1186;
    pub const TIMETZ: u32 = 1266;
    pub const NUMERIC: u32 = 1700;
    pub const UUID: u32 = 2950;
    pub const JSONB: u32 = 3802;
}

/// The element type of a json/jsonb array type, or of any array (by the type's own description).
pub fn array_element(t: &Type) -> Option<Type> {
    match t.kind() {
        Kind::Array(el) => Some(el.clone()),
        _ => None,
    }
}

/// A result value as it came off the wire, for any type.
pub struct Raw<'a> {
    pub ty: Type,
    pub bytes: &'a [u8],
}

impl<'a> FromSql<'a> for Raw<'a> {
    fn from_sql(ty: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        Ok(Raw { ty: ty.clone(), bytes: raw })
    }
    fn accepts(_: &Type) -> bool {
        true
    }
}

// ---------------------------------------------------------------- reading binary values

struct Rd<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Rd<'a> {
    fn new(b: &'a [u8]) -> Self {
        Rd { b, at: 0 }
    }
    fn take(&mut self, n: usize) -> Result<&'a [u8], BoxError> {
        if self.at + n > self.b.len() {
            return Err("value cut short".into());
        }
        let s = &self.b[self.at..self.at + n];
        self.at += n;
        Ok(s)
    }
    fn i16(&mut self) -> Result<i16, BoxError> {
        Ok(i16::from_be_bytes(self.take(2)?.try_into()?))
    }
    fn i32(&mut self) -> Result<i32, BoxError> {
        Ok(i32::from_be_bytes(self.take(4)?.try_into()?))
    }
    fn u32(&mut self) -> Result<u32, BoxError> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into()?))
    }
    fn i64(&mut self) -> Result<i64, BoxError> {
        Ok(i64::from_be_bytes(self.take(8)?.try_into()?))
    }
    fn u8(&mut self) -> Result<u8, BoxError> {
        Ok(self.take(1)?[0])
    }
}

fn utf8(b: &[u8]) -> Result<String, BoxError> {
    Ok(std::str::from_utf8(b)?.to_string())
}

fn safe_int(n: i64) -> Value {
    const MAX: i64 = 9_007_199_254_740_991;
    if (-MAX..=MAX).contains(&n) {
        Value::Number(n.into())
    } else {
        json!({ "$bigint": n.to_string() })
    }
}

fn float(f: f64) -> Value {
    Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null)
}

/// Days since 1970-01-01 → (year, month, day) (Howard Hinnant's civil_from_days).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Unix milliseconds → JavaScript's Date.prototype.toISOString().
pub fn iso_from_unix_ms(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    let (h, mi, s, milli) = (rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000);
    let year = if (0..=9999).contains(&y) { format!("{y:04}") } else if y < 0 { format!("-{:06}", -y) } else { format!("+{y:06}") };
    format!("{year}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{milli:03}Z")
}

fn date_value(ms: i64) -> Value {
    json!({ "$date": iso_from_unix_ms(ms) })
}

/// The Mac's UTC offset, in seconds, for a wall-clock time (what `new Date("YYYY-MM-DD hh:mm:ss")` assumes).
#[cfg(unix)]
fn local_offset_secs(wall_unix_secs: i64) -> i64 {
    // SAFETY: localtime_r and mktime only read and fill the tm we own; TZ is the process's own.
    unsafe {
        let t: libc::time_t = wall_unix_secs as libc::time_t;
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::gmtime_r(&t, &mut tm).is_null() {
            return 0;
        }
        tm.tm_isdst = -1;
        let local = libc::mktime(&mut tm);
        if local == -1 {
            return 0;
        }
        (wall_unix_secs - local as i64) as i64
    }
}
#[cfg(not(unix))]
fn local_offset_secs(_: i64) -> i64 {
    0
}

fn numeric_text(b: &[u8]) -> Result<String, BoxError> {
    let mut r = Rd::new(b);
    let ndigits = r.i16()? as i32;
    let weight = r.i16()? as i32;
    let sign = r.i16()? as u16;
    let dscale = r.i16()? as i32;
    match sign {
        0xC000 => return Ok("NaN".into()),
        0xD000 => return Ok("Infinity".into()),
        0xF000 => return Ok("-Infinity".into()),
        _ => {}
    }
    let mut digits = Vec::with_capacity(ndigits as usize);
    for _ in 0..ndigits {
        digits.push(r.i16()? as i32);
    }
    let mut out = String::new();
    if sign == 0x4000 {
        out.push('-');
    }
    // Integer part: groups weight..=0.
    if weight < 0 {
        out.push('0');
    } else {
        for i in 0..=weight {
            let d = digits.get(i as usize).copied().unwrap_or(0);
            if i == 0 {
                out.push_str(&d.to_string());
            } else {
                out.push_str(&format!("{d:04}"));
            }
        }
    }
    if dscale > 0 {
        out.push('.');
        let mut frac = String::new();
        let mut i = weight + 1;
        while (frac.len() as i32) < dscale {
            let d = if i >= 0 { digits.get(i as usize).copied().unwrap_or(0) } else { 0 };
            frac.push_str(&format!("{d:04}"));
            i += 1;
        }
        frac.truncate(dscale as usize);
        out.push_str(&frac);
    }
    Ok(out)
}

fn time_text(micros: i64) -> String {
    let (h, m, s, us) = (micros / 3_600_000_000, micros / 60_000_000 % 60, micros / 1_000_000 % 60, micros % 1_000_000);
    let mut t = format!("{h:02}:{m:02}:{s:02}");
    if us != 0 {
        let f = format!("{us:06}");
        t.push('.');
        t.push_str(f.trim_end_matches('0'));
    }
    t
}

/// IntervalStyle "postgres", Postgres's default and PGlite's.
fn interval_text(micros: i64, days: i32, months: i32) -> String {
    let mut out = String::new();
    let mut is_before = false;
    let mut is_zero = true;
    let mut add = |v: i64, unit: &str, out: &mut String| {
        if v == 0 {
            return;
        }
        out.push_str(&format!("{}{}{} {}{}", if is_zero { "" } else { " " }, if is_before && v > 0 { "+" } else { "" }, v, unit, if v != 1 { "s" } else { "" }));
        is_before = v < 0;
        is_zero = false;
    };
    add((months / 12) as i64, "year", &mut out);
    add((months % 12) as i64, "mon", &mut out);
    add(days as i64, "day", &mut out);
    if is_zero || micros != 0 {
        let minus = micros < 0;
        let t = micros.unsigned_abs() as i64;
        let sign = if minus { "-" } else if is_before { "+" } else { "" };
        out.push_str(&format!("{}{}{}", if is_zero { "" } else { " " }, sign, time_text(t)));
    }
    out
}

fn inet_text(b: &[u8], cidr: bool) -> Result<String, BoxError> {
    let mut r = Rd::new(b);
    let family = r.u8()?;
    let bits = r.u8()?;
    let _is_cidr = r.u8()?;
    let nb = r.u8()? as usize;
    let addr = r.take(nb)?;
    let (text, max) = if family == 2 {
        (std::net::Ipv4Addr::new(addr[0], addr[1], addr[2], addr[3]).to_string(), 32)
    } else {
        let a: [u8; 16] = addr.try_into()?;
        (std::net::Ipv6Addr::from(a).to_string(), 128)
    };
    Ok(if cidr || bits != max { format!("{text}/{bits}") } else { text })
}

fn uuid_text(b: &[u8]) -> String {
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    if h.len() != 32 {
        return h;
    }
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

fn needs_quote_array(s: &str) -> bool {
    s.is_empty() || s.eq_ignore_ascii_case("null") || s.chars().any(|c| matches!(c, '{' | '}' | '"' | ',' | '\\') || c.is_whitespace())
}

/// Postgres's text for any binary value (what `::text` would print), for values PGlite leaves as text.
pub fn text_of(ty: &Type, b: &[u8]) -> Result<String, BoxError> {
    let o = ty.oid();
    Ok(match o {
        oid::BOOL => if b.first() == Some(&1) { "t" } else { "f" }.into(),
        oid::INT2 => Rd::new(b).i16()?.to_string(),
        oid::INT4 => Rd::new(b).i32()?.to_string(),
        oid::INT8 => Rd::new(b).i64()?.to_string(),
        oid::OID => Rd::new(b).u32()?.to_string(),
        oid::FLOAT4 => f32::from_be_bytes(b.try_into()?).to_string(),
        oid::FLOAT8 => f64::from_be_bytes(b.try_into()?).to_string(),
        oid::NUMERIC => numeric_text(b)?,
        oid::UUID => uuid_text(b),
        oid::JSONB => utf8(b.get(1..).unwrap_or_default())?,
        oid::BYTEA => format!("\\x{}", b.iter().map(|x| format!("{x:02x}")).collect::<String>()),
        oid::TIME => time_text(Rd::new(b).i64()?),
        oid::TIMETZ => {
            let mut r = Rd::new(b);
            let t = r.i64()?;
            let west = r.i32()?;
            let east = -west;
            let (h, m) = (east.abs() / 3600, east.abs() / 60 % 60);
            format!("{}{}{:02}{}", time_text(t), if east < 0 { "-" } else { "+" }, h, if m != 0 { format!(":{m:02}") } else { String::new() })
        }
        oid::INTERVAL => {
            let mut r = Rd::new(b);
            let us = r.i64()?;
            let days = r.i32()?;
            let months = r.i32()?;
            interval_text(us, days, months)
        }
        oid::DATE => {
            let d = Rd::new(b).i32()?;
            match d {
                i32::MAX => "infinity".into(),
                i32::MIN => "-infinity".into(),
                _ => {
                    let (y, m, dd) = civil_from_days(d as i64 + PG_EPOCH_SECS / 86_400);
                    format!("{y:04}-{m:02}-{dd:02}")
                }
            }
        }
        oid::TIMESTAMP | oid::TIMESTAMPTZ => {
            let us = Rd::new(b).i64()?;
            if us == i64::MAX {
                "infinity".into()
            } else if us == i64::MIN {
                "-infinity".into()
            } else {
                let iso = iso_from_unix_ms(us.div_euclid(1000) + PG_EPOCH_SECS * 1000);
                let frac = us.rem_euclid(1_000_000);
                let base = &iso[..19].replace('T', " ");
                let f = if frac != 0 { format!(".{}", format!("{frac:06}").trim_end_matches('0')) } else { String::new() };
                format!("{base}{f}{}", if o == oid::TIMESTAMPTZ { "+00" } else { "" })
            }
        }
        oid::INET => inet_text(b, false)?,
        oid::CIDR => inet_text(b, true)?,
        _ => match ty.kind() {
            Kind::Array(el) => array_text(el, b)?,
            Kind::Composite(_) => record_text(b)?,
            Kind::Pseudo if o == RECORD => record_text(b)?,
            Kind::Domain(base) => text_of(base, b)?,
            // Text-like in binary: text, varchar, bpchar, name, "char", unknown, xml, json, citext, enums.
            _ => utf8(b)?,
        },
    })
}

fn array_dims(r: &mut Rd) -> Result<(u32, Vec<i32>), BoxError> {
    let ndim = r.i32()?;
    let _has_null = r.i32()?;
    let el = r.u32()?;
    let mut dims = Vec::new();
    for _ in 0..ndim {
        dims.push(r.i32()?);
        let _lbound = r.i32()?;
    }
    Ok((el, dims))
}

fn array_text(el: &Type, b: &[u8]) -> Result<String, BoxError> {
    let mut r = Rd::new(b);
    let (_, dims) = array_dims(&mut r)?;
    if dims.is_empty() {
        return Ok("{}".into());
    }
    fn level(r: &mut Rd, el: &Type, dims: &[i32]) -> Result<String, BoxError> {
        let mut parts = Vec::new();
        for _ in 0..dims[0] {
            if dims.len() > 1 {
                parts.push(level(r, el, &dims[1..])?);
            } else {
                let len = r.i32()?;
                if len < 0 {
                    parts.push("NULL".into());
                } else {
                    let s = text_of(el, r.take(len as usize)?)?;
                    parts.push(if needs_quote_array(&s) { format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"")) } else { s });
                }
            }
        }
        Ok(format!("{{{}}}", parts.join(",")))
    }
    level(&mut r, el, &dims)
}

fn record_text(b: &[u8]) -> Result<String, BoxError> {
    let mut r = Rd::new(b);
    let n = r.i32()?;
    let mut parts = Vec::new();
    for _ in 0..n {
        let o = r.u32()?;
        let len = r.i32()?;
        if len < 0 {
            parts.push(String::new());
            continue;
        }
        let bytes = r.take(len as usize)?;
        let s = match Type::from_oid(o) {
            Some(t) => text_of(&t, bytes)?,
            None => utf8(bytes).unwrap_or_default(),
        };
        let quote = s.is_empty() || s.chars().any(|c| matches!(c, ',' | '(' | ')' | '"' | '\\') || c.is_whitespace());
        parts.push(if quote { format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\"\"")) } else { s });
    }
    Ok(format!("({})", parts.join(",")))
}

/// One result value as JSON (see the module comment for the rules).
pub fn to_json(ty: &Type, b: Option<&[u8]>) -> Result<Value, BoxError> {
    let Some(b) = b else { return Ok(Value::Null) };
    let o = ty.oid();
    Ok(match o {
        oid::BOOL => Value::Bool(b.first() == Some(&1)),
        oid::BYTEA => json!({ "$bytes": base64::engine::general_purpose::STANDARD.encode(b) }),
        oid::INT2 => Value::Number(Rd::new(b).i16()?.into()),
        oid::INT4 => Value::Number(Rd::new(b).i32()?.into()),
        oid::OID => Value::Number(Rd::new(b).u32()?.into()),
        oid::INT8 => safe_int(Rd::new(b).i64()?),
        // As PGlite reads Postgres's text for a real: its shortest form, then as a double.
        oid::FLOAT4 => float(f32::from_be_bytes(b.try_into()?).to_string().parse::<f64>().unwrap_or(f64::NAN)),
        oid::FLOAT8 => float(f64::from_be_bytes(b.try_into()?)),
        oid::JSON => serde_json::from_slice(b)?,
        oid::JSONB => serde_json::from_slice(b.get(1..).unwrap_or_default())?,
        oid::TEXT | oid::VARCHAR | oid::BPCHAR => Value::String(utf8(b)?),
        oid::DATE => {
            let d = Rd::new(b).i32()?;
            if d == i32::MAX || d == i32::MIN {
                Value::Null
            } else {
                date_value((d as i64 * 86_400 + PG_EPOCH_SECS) * 1000)
            }
        }
        oid::TIMESTAMPTZ | oid::TIMESTAMP => {
            let us = Rd::new(b).i64()?;
            if us == i64::MAX || us == i64::MIN {
                Value::Null
            } else {
                let mut ms = us.div_euclid(1000) + PG_EPOCH_SECS * 1000;
                if o == oid::TIMESTAMP {
                    ms -= local_offset_secs(ms.div_euclid(1000)) * 1000;
                }
                date_value(ms)
            }
        }
        _ => match ty.kind() {
            // Every array becomes an array (PGlite reads all of a database's array types when it opens it); elements
            // follow the same rules.
            Kind::Array(el) => array_json(el, b)?,
            Kind::Domain(base) => to_json(base, Some(b))?,
            _ => Value::String(text_of(ty, b)?),
        },
    })
}

fn array_json(el: &Type, b: &[u8]) -> Result<Value, BoxError> {
    let mut r = Rd::new(b);
    let (_, dims) = array_dims(&mut r)?;
    if dims.is_empty() {
        return Ok(Value::Array(vec![]));
    }
    fn level(r: &mut Rd, el: &Type, dims: &[i32]) -> Result<Value, BoxError> {
        let mut out = Vec::with_capacity(dims[0].max(0) as usize);
        for _ in 0..dims[0] {
            if dims.len() > 1 {
                out.push(level(r, el, &dims[1..])?);
            } else {
                let len = r.i32()?;
                out.push(if len < 0 { Value::Null } else { to_json(el, Some(r.take(len as usize)?))? });
            }
        }
        Ok(Value::Array(out))
    }
    level(&mut r, el, &dims)
}

// ---------------------------------------------------------------- parameters

/// A parameter written as text for whatever type Postgres inferred.
#[derive(Debug)]
pub struct TextParam(pub Option<String>);

impl ToSql for TextParam {
    fn to_sql(&self, _ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        match &self.0 {
            None => Ok(IsNull::Yes),
            Some(s) => {
                out.extend_from_slice(s.as_bytes());
                Ok(IsNull::No)
            }
        }
    }
    fn accepts(_: &Type) -> bool {
        true
    }
    fn encode_format(&self, _ty: &Type) -> Format {
        Format::Text
    }
    tokio_postgres::types::to_sql_checked!();
}

fn is_json(t: &Type) -> bool {
    matches!(t.oid(), oid::JSON | oid::JSONB) || matches!(t.kind(), Kind::Domain(b) if is_json(b))
}

fn untag(v: &Value) -> Option<String> {
    let o = v.as_object()?;
    if o.len() != 1 {
        return None;
    }
    if let Some(s) = o.get("$date").and_then(Value::as_str) {
        return Some(s.to_string());
    }
    if let Some(s) = o.get("$bigint").and_then(Value::as_str) {
        return Some(s.to_string());
    }
    if let Some(s) = o.get("$bytes").and_then(Value::as_str) {
        let bytes = base64::engine::general_purpose::STANDARD.decode(s).unwrap_or_default();
        return Some(format!("\\x{}", bytes.iter().map(|x| format!("{x:02x}")).collect::<String>()));
    }
    None
}

/// JSON with wire.ts's tags turned back into plain JSON (dates as ISO strings, bigints as numbers' text).
fn plain_json(v: &Value) -> Value {
    if let Some(s) = untag(v) {
        // PGlite writes a bigint inside JSON as its digits in a string.
        return Value::String(s);
    }
    match v {
        Value::Array(a) => Value::Array(a.iter().map(plain_json).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, x)| (k.clone(), plain_json(x))).collect::<Map<_, _>>()),
        _ => v.clone(),
    }
}

/// A parameter's text for a parameter of type `ty` (PGlite's serializers; wire.ts's tags understood).
pub fn param_text(v: &Value, ty: &Type) -> Option<String> {
    if v.is_null() {
        return None;
    }
    if is_json(ty) {
        return Some(match v {
            Value::String(s) => s.clone(),
            _ => plain_json(v).to_string(),
        });
    }
    if let Some(s) = untag(v) {
        return Some(s);
    }
    Some(match v {
        Value::Bool(b) => {
            if ty.oid() == oid::BOOL {
                if *b { "t" } else { "f" }.into()
            } else {
                b.to_string()
            }
        }
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        Value::Array(a) => {
            let el = array_element(ty).unwrap_or(Type::TEXT);
            array_literal(a, &el)
        }
        Value::Object(_) => plain_json(v).to_string(),
        Value::Null => return None,
    })
}

fn array_literal(a: &[Value], el: &Type) -> String {
    let parts: Vec<String> = a
        .iter()
        .map(|x| match x {
            Value::Null => "null".to_string(),
            Value::Array(inner) => array_literal(inner, el),
            _ => {
                let s = param_text(x, el).unwrap_or_default();
                format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
            }
        })
        .collect();
    format!("{{{}}}", parts.join(","))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_match_javascripts_iso_strings() {
        assert_eq!(iso_from_unix_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_from_unix_ms(1_764_673_200_123), "2025-12-02T11:00:00.123Z");
        assert_eq!(iso_from_unix_ms(-1), "1969-12-31T23:59:59.999Z");
    }

    #[test]
    fn intervals_print_like_postgres() {
        assert_eq!(interval_text(0, 0, 0), "00:00:00");
        assert_eq!(interval_text(0, 1, 0), "1 day");
        assert_eq!(interval_text(3_600_000_000, 0, 14), "1 year 2 mons 01:00:00");
        assert_eq!(interval_text(7_200_000_000, -1, 0), "-1 days +02:00:00");
        assert_eq!(interval_text(1_500_000, 0, 0), "00:00:01.5");
    }

    #[test]
    fn numerics_print_like_postgres() {
        // 1234.5600: ndigits 2, weight 0, sign +, dscale 4, digits [1234, 5600]
        let b = [0, 2, 0, 0, 0, 0, 0, 4, 0x04, 0xD2, 0x15, 0xE0];
        assert_eq!(numeric_text(&b).unwrap(), "1234.5600");
        // -0.05: ndigits 1, weight -1, sign -, dscale 2, digits [500]
        let b = [0, 1, 0xFF, 0xFF, 0x40, 0, 0, 2, 0x01, 0xF4];
        assert_eq!(numeric_text(&b).unwrap(), "-0.05");
        // 100000: ndigits 1, weight 1, dscale 0, digits [10]
        let b = [0, 1, 0, 1, 0, 0, 0, 0, 0, 10];
        assert_eq!(numeric_text(&b).unwrap(), "100000");
    }

    #[test]
    fn parameters_follow_pglites_serializers() {
        assert_eq!(param_text(&json!([1, 2]), &Type::JSONB).as_deref(), Some("[1,2]"));
        assert_eq!(param_text(&json!(["a", "b c"]), &Type::TEXT_ARRAY).as_deref(), Some("{\"a\",\"b c\"}"));
        assert_eq!(param_text(&json!(true), &Type::BOOL).as_deref(), Some("t"));
        assert_eq!(param_text(&json!({"$date": "2026-01-01T00:00:00.000Z"}), &Type::TIMESTAMPTZ).as_deref(), Some("2026-01-01T00:00:00.000Z"));
        assert_eq!(param_text(&json!({"$bytes": "AAE="}), &Type::BYTEA).as_deref(), Some("\\x0001"));
        assert_eq!(param_text(&json!({"a": {"$bigint": "9007199254740993"}}), &Type::JSONB).as_deref(), Some("{\"a\":\"9007199254740993\"}"));
        assert_eq!(param_text(&Value::Null, &Type::TEXT), None);
    }

    #[test]
    fn big_integers_keep_their_digits() {
        assert_eq!(safe_int(5), json!(5));
        assert_eq!(safe_int(9_007_199_254_740_993), json!({"$bigint": "9007199254740993"}));
    }
}
