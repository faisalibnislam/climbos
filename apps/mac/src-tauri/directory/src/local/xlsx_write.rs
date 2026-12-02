//! A small .xlsx writer for tests and benchmarks (src/engine/directory/xlsx-write.ts; the app only reads Excel
//! files), on rust_xlsxwriter: shared strings, dates (a whole day as a built-in date format, with a time as a custom
//! date-time format), booleans, formulas with their cached result, and empty cells and rows. The TypeScript wrote
//! "inline" cells as inline strings; here they're ordinary strings (a reader sees the same text).
//!
//! Built with the `xlsx-write` feature, and for this crate's tests.

use std::path::Path;

use rust_xlsxwriter::{Format, Formula, Workbook, Worksheet, XlsxError};

/// One cell.
#[derive(Clone, Debug, PartialEq)]
pub enum XCell {
    Empty,
    Text(String),
    Number(f64),
    Bool(bool),
    /// A moment as milliseconds since 1970-01-01 UTC (a JavaScript Date).
    Date(i64),
    /// Text the TypeScript wrote as an inline string.
    Inline(String),
    Formula { formula: String, cached: String },
}

impl From<&str> for XCell {
    fn from(s: &str) -> XCell {
        XCell::Text(s.into())
    }
}

impl From<f64> for XCell {
    fn from(n: f64) -> XCell {
        XCell::Number(n)
    }
}

impl From<bool> for XCell {
    fn from(b: bool) -> XCell {
        XCell::Bool(b)
    }
}

/// One sheet: rows that are None are left out (an empty row).
pub struct XSheet {
    pub name: String,
    pub rows: Vec<Option<Vec<XCell>>>,
}

/// Milliseconds since 1970-01-01 UTC of a date and time (Date.UTC; `month` 1-12).
pub fn utc_ms(year: i64, month: i64, day: i64, hour: i64, minute: i64, second: i64) -> i64 {
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    ((days * 24 + hour) * 60 + minute) * 60_000 + second * 1000
}

/// Excel's day number of a moment (1900 system: day 0 is 1899-12-30).
fn serial(ms: i64) -> f64 {
    (ms - utc_ms(1899, 12, 30, 0, 0, 0)) as f64 / 86_400_000.0
}

struct Formats {
    date: Format,
    date_time: Format,
}

fn formats() -> Formats {
    Formats { date: Format::new().set_num_format_index(14), date_time: Format::new().set_num_format("yyyy\\-mm\\-dd\\ hh:mm") }
}

fn write_row(ws: &mut Worksheet, r: u32, cells: &[XCell], f: &Formats) -> Result<(), XlsxError> {
    for (i, v) in cells.iter().enumerate() {
        let c = i as u16;
        match v {
            XCell::Empty => {}
            XCell::Text(s) | XCell::Inline(s) => {
                ws.write_string(r, c, s)?;
            }
            XCell::Number(n) => {
                ws.write_number(r, c, *n)?;
            }
            XCell::Bool(b) => {
                ws.write_boolean(r, c, *b)?;
            }
            XCell::Date(ms) => {
                let s = serial(*ms);
                ws.write_number_with_format(r, c, s, if s.fract() == 0.0 { &f.date } else { &f.date_time })?;
            }
            XCell::Formula { formula, cached } => {
                ws.write_formula(r, c, Formula::new(formula).set_result(cached))?;
            }
        }
    }
    Ok(())
}

fn err(e: XlsxError) -> String {
    format!("Couldn't write the workbook: {e}.")
}

/// writeXlsx(): writes a small workbook.
pub fn write_xlsx(path: &Path, sheets: &[XSheet]) -> Result<(), String> {
    let mut wb = Workbook::new();
    let f = formats();
    for s in sheets {
        let ws = wb.add_worksheet();
        ws.set_name(&s.name).map_err(err)?;
        for (i, row) in s.rows.iter().enumerate() {
            if let Some(cells) = row {
                write_row(ws, i as u32, cells, &f).map_err(err)?;
            }
        }
    }
    wb.save(path).map_err(err)
}

/// writeXlsxStream(): one big sheet ("People") written as it goes (benchmarks): `row(i)` gives row i's cells.
pub fn write_xlsx_stream(path: &Path, header: &[&str], count: u32, mut row: impl FnMut(u32) -> Vec<XCell>) -> Result<(), String> {
    let mut wb = Workbook::new();
    let f = formats();
    let ws = wb.add_worksheet_with_constant_memory().map_err(err)?;
    ws.set_name("People").map_err(err)?;
    let head: Vec<XCell> = header.iter().map(|h| XCell::Text(h.to_string())).collect();
    write_row(ws, 0, &head, &f).map_err(err)?;
    for i in 0..count {
        write_row(ws, i + 1, &row(i), &f).map_err(err)?;
    }
    wb.save(path).map_err(err)
}
