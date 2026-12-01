//! Excel workbooks (.xlsx, .xlsm) through calamine's streaming cell reader: a sheet's rows are never all in memory
//! (only the workbook's shared text is, which most cells point into). Dates come out as ISO text, booleans as
//! TRUE/FALSE, errors and empty cells as empty; rows with nothing in them are skipped.

use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Arc;

use calamine::{DataRef, Reader, SheetType, Xlsx, XlsxCellReader};

use super::chunk::ChunkWriter;
use super::text::js_number;
use super::{permanent, Chunk, Ctx, Cursor, OpenArgs, Progress, Sink, SourceTable};

/// The file underneath the workbook, counting how far into it the zip reader has got (the progress bar).
struct Counting {
    file: File,
    pos: u64,
    furthest: u64,
    progress: Option<Arc<Progress>>,
}

impl Read for Counting {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.file.read(buf)?;
        self.pos += n as u64;
        if self.pos > self.furthest {
            self.furthest = self.pos;
            if let Some(p) = &self.progress {
                p.bytes(self.furthest);
            }
        }
        Ok(n)
    }
}

impl Seek for Counting {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        self.pos = self.file.seek(to)?;
        Ok(self.pos)
    }
}

type Book = Xlsx<BufReader<Counting>>;

fn open(path: &Path, progress: Option<Arc<Progress>>) -> Result<Book, String> {
    let file = File::open(path).map_err(|e| format!("Couldn't open the workbook: {e}."))?;
    let r = BufReader::with_capacity(1 << 20, Counting { file, pos: 0, furthest: 0, progress });
    Xlsx::new(r).map_err(|e| permanent(format!("This file isn't an Excel workbook climbOS can read ({e}).")))
}

/// The worksheets in workbook order (chart and macro sheets have no rows).
fn sheet_names(wb: &Book) -> Vec<String> {
    wb.sheets_metadata().iter().filter(|s| s.typ == SheetType::WorkSheet).map(|s| s.name.clone()).collect()
}

/// An Excel date serial as ISO text: "2024-03-01", "14:30:00" for a time alone, or both. Excel's 1900 calendar counts
/// a 29 February 1900 that never was (serial 60).
pub(crate) fn excel_date(serial: f64, date1904: bool) -> String {
    let days = if !date1904 && serial < 60.0 { serial + 1.0 } else { serial };
    let ms = (days * 86_400_000.0).round() as i64;
    // Days from 1970-01-01 to the base: 1899-12-30, or 1904-01-01.
    let base_days: i64 = if date1904 { -24107 } else { -25569 };
    let total = base_days * 86_400_000 + ms;
    let (day, rest) = (total.div_euclid(86_400_000), total.rem_euclid(86_400_000));
    let secs = rest / 1000;
    let time = format!("{:02}:{:02}:{:02}", secs / 3600, (secs / 60) % 60, secs % 60);
    if (0.0..1.0).contains(&serial) && serial != 0.0 {
        return time;
    }
    let (y, m, d) = civil(day);
    let date = format!("{y:04}-{m:02}-{d:02}");
    if rest == 0 {
        date
    } else {
        format!("{date} {time}")
    }
}

/// The calendar date of a day number since 1970-01-01 (Howard Hinnant's algorithm).
fn civil(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// A cell as the text a person sees, or None when it's empty (or an error).
fn cell_text(v: &DataRef, date1904: bool) -> Option<String> {
    match v {
        DataRef::Empty | DataRef::Error(_) => None,
        DataRef::String(s) => (!s.is_empty()).then(|| s.clone()),
        DataRef::SharedString(s) => (!s.is_empty()).then(|| s.to_string()),
        DataRef::Int(i) => Some(i.to_string()),
        DataRef::Float(f) => Some(js_number(*f)),
        DataRef::Bool(b) => Some(if *b { "TRUE" } else { "FALSE" }.into()),
        DataRef::DateTime(d) => Some(excel_date(d.as_f64(), date1904)),
        DataRef::DateTimeIso(s) | DataRef::DurationIso(s) => Some(s.replacen('T', " ", 1).trim_end_matches('Z').to_string()),
    }
}

fn has_text(v: &DataRef) -> bool {
    match v {
        DataRef::Empty | DataRef::Error(_) => false,
        DataRef::String(s) => !s.is_empty(),
        DataRef::SharedString(s) => !s.is_empty(),
        _ => true,
    }
}

/// A sheet's rows in order, assembled from its cells.
struct Rows<'a> {
    cells: XlsxCellReader<'a, BufReader<Counting>>,
    date1904: bool,
    /// The first cell of the next row, read while finishing this one.
    pending: Option<(u32, u32, DataRef<'a>)>,
    ended: bool,
}

impl<'a> Rows<'a> {
    /// The next row with anything in it. With `text` false the cells aren't turned into text (rows being skipped):
    /// Some(empty) stands for the row.
    fn next(&mut self, text: bool) -> Result<Option<Vec<Option<String>>>, String> {
        loop {
            let mut row: Vec<Option<String>> = Vec::new();
            let mut any = false;
            let mut at: Option<u32> = None;
            loop {
                let cell = match self.pending.take() {
                    Some(c) => Some(c),
                    None if self.ended => None,
                    None => match self.cells.next_cell().map_err(|e| permanent(format!("This sheet can't be read: {e}.")))? {
                        Some(c) => {
                            let (r, col) = c.get_position();
                            Some((r, col, c.get_value().clone()))
                        }
                        None => {
                            self.ended = true;
                            None
                        }
                    },
                };
                let Some((r, col, v)) = cell else { break };
                match at {
                    None => at = Some(r),
                    Some(cur) if cur != r => {
                        self.pending = Some((r, col, v));
                        break;
                    }
                    _ => {}
                }
                if !has_text(&v) {
                    continue;
                }
                any = true;
                if text {
                    let col = col as usize;
                    if row.len() <= col {
                        row.resize(col + 1, None);
                    }
                    row[col] = cell_text(&v, self.date1904);
                }
            }
            if at.is_none() {
                return Ok(None);
            }
            if any {
                return Ok(Some(row));
            }
        }
    }
}

/// The sheets with their columns (the first row with anything in it), up to five rows under it, and the row count
/// of the used range.
pub(crate) fn tables(path: &Path) -> Result<Vec<SourceTable>, String> {
    let mut wb = open(path, None)?;
    let date1904 = wb.has_1904_epoch();
    let mut out = Vec::new();
    for name in sheet_names(&wb) {
        let cells = wb.worksheet_cells_reader(&name).map_err(|e| permanent(format!("The sheet {name} can't be read: {e}.")))?;
        let dims = cells.dimensions();
        // The used range minus the header row; a sheet that doesn't say has (0,0):(0,0).
        let rows = if dims.start == (0, 0) && dims.end == (0, 0) { None } else { Some((dims.end.0 - dims.start.0) as u64) };
        let mut it = Rows { cells, date1904, pending: None, ended: false };
        let mut got = Vec::new();
        while got.len() < 6 {
            match it.next(true)? {
                Some(r) => got.push(r),
                None => break,
            }
        }
        let width = got.iter().map(Vec::len).max().unwrap_or(0);
        let head = got.first().cloned().unwrap_or_default();
        let columns = (0..width).map(|i| head.get(i).cloned().flatten().unwrap_or_default().trim().to_string()).collect();
        let sample = got.iter().skip(1).map(|r| (0..width).map(|i| r.get(i).cloned().flatten()).collect()).collect();
        out.push(SourceTable { name, columns, sample, rows: Some(rows) });
    }
    Ok(out)
}

/// A sheet's rows under its header row as CSV chunks without a header, `cursor.rows` rows already taken passed over.
pub(crate) fn chunks(a: &OpenArgs, ctx: &Ctx, sink: &mut Sink) -> Result<(), String> {
    ctx.progress.note(Some("reading the workbook's shared text"));
    let mut wb = open(&a.path, Some(ctx.progress.clone()))?;
    ctx.progress.note(None);
    ctx.check()?;
    let date1904 = wb.has_1904_epoch();
    if !sheet_names(&wb).contains(&a.table) {
        return Err(permanent(format!("The sheet {} isn't in this workbook any more.", a.table)));
    }
    let cells = wb.worksheet_cells_reader(&a.table).map_err(|e| permanent(format!("The sheet {} can't be read: {e}.", a.table)))?;
    let mut rows = Rows { cells, date1904, pending: None, ended: false };
    let size = std::fs::metadata(&a.path).map(|m| m.len()).unwrap_or(0);
    let mut out = ChunkWriter::new(&a.work, a.first_index);
    let mut taken = a.cursor.rows.unwrap_or(0);
    // +1: the header row.
    for _ in 0..taken + 1 {
        if rows.next(false)?.is_none() {
            break;
        }
    }
    let bytes = |ctx: &Ctx| ctx.progress.bytes.load(std::sync::atomic::Ordering::Relaxed);
    while let Some(row) = rows.next(true)? {
        out.row(&row, a.width)?;
        taken += 1;
        if taken & 4095 == 0 {
            ctx.check()?;
            ctx.progress.rows(taken);
        }
        if out.size() >= a.chunk_bytes {
            let (file, parallel) = out.close_chunk()?.expect("a chunk was written");
            sink(Chunk { file, format: Some("csv"), header: false, parallel, bytes_done: bytes(ctx), next: Cursor { rows: Some(taken), ..Default::default() }, columns: None })?;
        }
    }
    ctx.progress.rows(taken);
    if let Some((file, parallel)) = out.close_chunk()? {
        sink(Chunk { file, format: Some("csv"), header: false, parallel, bytes_done: size, next: Cursor { rows: Some(taken), ..Default::default() }, columns: None })?;
    }
    Ok(())
}
