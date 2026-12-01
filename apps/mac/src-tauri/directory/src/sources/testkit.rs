//! Helpers for the reader tests: scratch folders, running a reader to the end, a DuckDB, and small .xlsx workbooks.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use super::{run, Chunk, Ctx, Cursor, Field, Kind, OpenArgs, Progress};

/// A new empty folder under the system's temp folder.
pub fn tmp() -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let d = std::env::temp_dir().join(format!("climbos-src-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

pub fn write(dir: &Path, name: &str, data: impl AsRef<[u8]>) -> PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, data).unwrap();
    p
}

pub fn args(path: &Path, kind: Kind, work: &Path) -> OpenArgs {
    OpenArgs {
        db: None,
        path: path.to_path_buf(),
        kind,
        table: String::new(),
        fields: Vec::new(),
        width: 1,
        cursor: Cursor::default(),
        chunk_bytes: 1 << 20,
        first_index: 0,
        work: work.to_path_buf(),
        pg_restore: None,
    }
}

pub fn fields(paths: &[&[&str]]) -> Vec<Field> {
    paths.iter().map(|p| Field { path: p.iter().map(|s| s.to_string()).collect(), json: false }).collect()
}

/// Runs a reader to the end on this thread, returning its chunks.
pub fn collect(a: &OpenArgs) -> Result<Vec<Chunk>, String> {
    let ctx = Ctx { abort: Arc::new(AtomicBool::new(false)), progress: Arc::new(Progress::new()) };
    let mut got = Vec::new();
    run(a, &ctx, &mut |c| {
        got.push(c);
        Ok(())
    })?;
    Ok(got)
}

pub fn read(file: &str) -> String {
    std::fs::read_to_string(file).unwrap()
}

/// All the chunks' text, in order.
pub fn text_of(chunks: &[Chunk]) -> String {
    chunks.iter().map(|c| read(&c.file)).collect()
}

/// A DuckDB for the tests (one per name).
pub fn duck(name: &str) -> String {
    let host = crate::duck::host();
    if host.db(name).is_err() {
        let tmp = tmp();
        host.open(name, vec![("threads".into(), "2".into()), ("memory_limit".into(), "1GB".into()), ("temp_directory".into(), tmp.to_string_lossy().into_owned())]).unwrap();
    }
    name.to_string()
}

/// Reads chunk Parquet files in order as rows of text (booleans as "true"/"false"), with the column names.
pub fn parquet_rows(db: &str, files: &[String]) -> (Vec<String>, Vec<Vec<Option<String>>>) {
    let (_db, conn) = crate::duck::host().private(db).unwrap();
    let list = files.iter().map(|f| format!("'{f}'")).collect::<Vec<_>>().join(", ");
    let t = conn
        .read(&format!("select * exclude (filename, file_row_number) from read_parquet([{list}], filename = true, file_row_number = true) order by filename, file_row_number"), &[])
        .unwrap();
    let rows = t
        .rows
        .iter()
        .map(|r| r.iter().map(|v| if v.is_null() { None } else { Some(v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())) }).collect())
        .collect();
    (t.names, rows)
}

// ---------------------------------------------------------------- .xlsx

/// A cell of a test workbook.
#[derive(Clone)]
pub enum XC {
    /// Shared text.
    S(&'static str),
    /// Inline text.
    Inline(&'static str),
    N(f64),
    B(bool),
    /// A date serial with the built-in date style.
    Date(f64),
    /// A date serial with a custom date-time style.
    DateTime(f64),
    /// A formula with its cached text.
    Formula(&'static str, &'static str),
    Empty,
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn col_name(i: usize) -> String {
    let mut s = String::new();
    let mut n = i + 1;
    while n > 0 {
        s.insert(0, (b'A' + ((n - 1) % 26) as u8) as char);
        n = (n - 1) / 26;
    }
    s
}

/// Writes a workbook: sheets of rows (None for a row left out), shared strings, styles 1 (date) and 2 (date-time).
pub fn write_xlsx(path: &Path, sheets: &[(&str, Vec<Option<Vec<XC>>>)]) {
    let f = std::fs::File::create(path).unwrap();
    let mut z = zip::ZipWriter::new(f);
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut strings: Vec<String> = Vec::new();
    let mut sheet_xml = Vec::new();
    for (_, rows) in sheets {
        let width = rows.iter().flatten().map(Vec::len).max().unwrap_or(1).max(1);
        let mut body = String::new();
        for (r, row) in rows.iter().enumerate() {
            let Some(row) = row else { continue };
            body.push_str(&format!("<row r=\"{}\">", r + 1));
            for (c, cell) in row.iter().enumerate() {
                let rf = format!("{}{}", col_name(c), r + 1);
                match cell {
                    XC::S(s) => {
                        let i = strings.iter().position(|x| x == s).unwrap_or_else(|| {
                            strings.push(s.to_string());
                            strings.len() - 1
                        });
                        body.push_str(&format!("<c r=\"{rf}\" t=\"s\"><v>{i}</v></c>"));
                    }
                    XC::Inline(s) => body.push_str(&format!("<c r=\"{rf}\" t=\"inlineStr\"><is><t>{}</t></is></c>", esc(s))),
                    XC::N(n) => body.push_str(&format!("<c r=\"{rf}\"><v>{n}</v></c>")),
                    XC::B(b) => body.push_str(&format!("<c r=\"{rf}\" t=\"b\"><v>{}</v></c>", u8::from(*b))),
                    XC::Date(d) => body.push_str(&format!("<c r=\"{rf}\" s=\"1\"><v>{d}</v></c>")),
                    XC::DateTime(d) => body.push_str(&format!("<c r=\"{rf}\" s=\"2\"><v>{d}</v></c>")),
                    XC::Formula(f, cached) => body.push_str(&format!("<c r=\"{rf}\" t=\"str\"><f>{}</f><v>{}</v></c>", esc(f), esc(cached))),
                    XC::Empty => {}
                }
            }
            body.push_str("</row>");
        }
        sheet_xml.push(format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:{}{}"/><sheetData>{body}</sheetData></worksheet>"#,
            col_name(width - 1),
            rows.len().max(1)
        ));
    }
    let mut put = |name: &str, text: &str| {
        z.start_file(name, opts).unwrap();
        z.write_all(text.as_bytes()).unwrap();
    };
    let overrides: String = (1..=sheets.len())
        .map(|i| format!(r#"<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#))
        .collect();
    put(
        "[Content_Types].xml",
        &format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>{overrides}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>"#
        ),
    );
    put(
        "_rels/.rels",
        r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#,
    );
    let sheet_list: String = sheets.iter().enumerate().map(|(i, (n, _))| format!(r#"<sheet name="{}" sheetId="{}" r:id="rId{}"/>"#, esc(n), i + 1, i + 1)).collect();
    put(
        "xl/workbook.xml",
        &format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>{sheet_list}</sheets></workbook>"#
        ),
    );
    let rels: String = (1..=sheets.len())
        .map(|i| format!(r#"<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>"#))
        .collect();
    let n = sheets.len();
    put(
        "xl/_rels/workbook.xml.rels",
        &format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rels}<Relationship Id="rId{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>"#,
            n + 1,
            n + 2
        ),
    );
    put(
        "xl/styles.xml",
        r#"<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm"/></numFmts><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" xfId="0"/><xf numFmtId="14" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>"#,
    );
    for (i, xml) in sheet_xml.iter().enumerate() {
        put(&format!("xl/worksheets/sheet{}.xml", i + 1), xml);
    }
    let sst: String = strings.iter().map(|s| format!("<si><t xml:space=\"preserve\">{}</t></si>", esc(s))).collect();
    put(
        "xl/sharedStrings.xml",
        &format!(r#"<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{0}" uniqueCount="{0}">{sst}</sst>"#, strings.len()),
    );
    z.finish().unwrap();
}
