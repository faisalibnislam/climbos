//! sources.test.ts and formats.test.ts in Rust, with the pg_dump archive parts of sources-e2e.test.ts: previews and
//! chunks through preview_source and open_file_source, resuming, and errors the import doesn't retry. The readers'
//! own tests (crate::sources::tests) go into each format's details.

use std::sync::atomic::AtomicU64;
use std::sync::Mutex;

use serde_json::{json, Value};

use super::*;
use crate::local::xlsx_write::{utc_ms, write_xlsx, XCell, XSheet};
use crate::local::{Boost, DuckConn, DuckOptions};
use crate::sources::testkit::{parquet_rows, read, tmp, write};

fn chunks_of(file: &Path, payload: Value, cursor: SourceCursor, chunk_bytes: u64, width: usize, first_index: u64, duck: Option<&Duck>) -> Result<(Vec<Chunk>, Option<f64>, &'static str), SourceError> {
    let payload: SourcePayload = serde_json::from_value(payload).unwrap();
    let mut o = open_file_source(Some(file), &payload, duck, OpenOptions::new(&tmp(), cursor, width, chunk_bytes, first_index))?;
    let mut out = Vec::new();
    while let Some(c) = o.next_chunk()? {
        out.push(c);
    }
    Ok((out, o.total, o.unit))
}

fn text(chunks: &[Chunk]) -> String {
    chunks.iter().map(|c| read(&c.file)).collect()
}

fn rows(cursor: u64) -> SourceCursor {
    SourceCursor { rows: Some(cursor), ..Default::default() }
}

/// A DuckDB for the JSON and Parquet chunks, kept open while the test runs.
fn duck() -> (Duck, DuckConn) {
    let d = Duck::open(DuckOptions { temp_dir: tmp(), memory_limit: Some("1GB".into()), threads: Some(2), boost: Boost::Off, ..Default::default() }).unwrap();
    let c = d.connect().unwrap();
    (d, c)
}

const PG: &str = "--
-- PostgreSQL database dump
--
SET standard_conforming_strings = on;
CREATE TABLE public.people (
    id integer NOT NULL,
    \"Email\" text,
    name character varying(200),
    note text,
    CONSTRAINT people_pkey PRIMARY KEY (id)
);
CREATE FUNCTION public.f() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
INSERT INTO public.people VALUES (99, 'nope@x.com', 'Not data', null);
$$;
COPY public.people (id, \"Email\", name, note) FROM stdin;
1\tjane@acme.com\tJane Doe\tline1\\nline2
2\t\\N\tBob\ttab\\there
\\.
INSERT INTO public.people (id, name, \"Email\", note) VALUES (3, 'O''Neill, Sarah', 'sarah@x.ie', E'back\\\\slash'), (4, 'Ann (x)', 'ann@y.com', NULL);
";

const MY: &str = "-- MySQL dump 10.13  Distrib 8.0.36
/*!40101 SET NAMES utf8mb4 */;
CREATE TABLE `contacts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `email` varchar(255) DEFAULT NULL,
  `full_name` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB;
INSERT INTO `contacts` VALUES (1,'a@b.com','It\\'s me'),(2,'c@d.com','Semi; colon, (paren)'),(3,NULL,'x\\\\y');
";

#[test]
fn previews_a_pg_dump_and_writes_a_tables_rows_as_csv_chunks_skipping_rows_already_taken() {
    let f = write(&tmp(), "dump.sql", PG);
    let pv = preview_source(&f, None, None).unwrap();
    assert_eq!((pv["kind"].as_str(), pv["table"].as_str()), (Some("sql"), Some("public.people")));
    assert_eq!(pv["headers"], json!(["id", "Email", "name", "note"]));
    assert_eq!(
        pv["sample"],
        json!([["1", "jane@acme.com", "Jane Doe", "line1\nline2"], ["2", "", "Bob", "tab\there"], ["3", "sarah@x.ie", "O'Neill, Sarah", "back\\slash"], ["4", "ann@y.com", "Ann (x)", ""]])
    );
    let (chunks, total, unit) = chunks_of(&f, json!({ "format": "sql", "table": "public.people" }), rows(1), 1, 1, 0, None).unwrap();
    assert_eq!((total, unit), (Some(PG.len() as f64), "bytes"));
    assert_eq!(text(&chunks), "2,,Bob,tab\there\n3,sarah@x.ie,\"O'Neill, Sarah\",back\\slash\n4,ann@y.com,Ann (x),\n");
    let last = chunks.last().unwrap();
    assert_eq!((last.format.as_deref(), last.header, last.next.rows), (Some("csv"), false, Some(4)));
    assert_eq!(last.columns.as_deref(), Some(&["id".to_string(), "Email".into(), "name".into(), "note".into()][..]));
}

#[test]
fn reads_mysqldump_extended_inserts_with_backslash_escapes() {
    let f = write(&tmp(), "my.sql", MY);
    let pv = preview_source(&f, None, None).unwrap();
    assert_eq!((pv["kind"].as_str(), pv["table"].as_str()), (Some("sql"), Some("contacts")));
    assert_eq!(pv["headers"], json!(["id", "email", "full_name"]));
    assert_eq!(pv["sample"], json!([["1", "a@b.com", "It's me"], ["2", "c@d.com", "Semi; colon, (paren)"], ["3", "", "x\\y"]]));
}

#[test]
fn a_table_that_isnt_in_the_file_fails_for_good() {
    let f = write(&tmp(), "dump.sql", PG);
    let e = chunks_of(&f, json!({ "format": "sql", "table": "public.gone" }), SourceCursor::default(), 1_000_000, 1, 0, None).unwrap_err();
    assert!(e.permanent, "{e:?}");
}

#[test]
fn csv_chunks_cut_only_between_rows_and_resume_from_a_saved_offset() {
    let mut lines = vec!["name,email,note".to_string()];
    for i in 0..200 {
        lines.push(if i % 7 == 0 { format!("\"Person {i}\",p{i}@x.com,\"multi\nline \"\"quoted\"\", note\"") } else { format!("Person {i},p{i}@x.com,plain") });
    }
    let body = format!("{}\n", lines.join("\n"));
    let f = write(&tmp(), "people.csv", &body);
    let (chunks, _, _) = chunks_of(&f, json!({ "format": "csv" }), SourceCursor::default(), 300, 1, 0, None).unwrap();
    assert!(chunks.len() > 5);
    assert_eq!(text(&chunks), body);
    for c in &chunks {
        assert_eq!(read(&c.file).matches('"').count() % 2, 0);
    }
    assert!(chunks[0].header && chunks[1..].iter().all(|c| !c.header));
    assert!(chunks.iter().any(|c| !c.parallel));
    // Resume after the third chunk: the rest is the same.
    let cursor = SourceCursor { offset: chunks[2].next.offset, ..Default::default() };
    let (rest, _, _) = chunks_of(&f, json!({ "format": "csv" }), cursor, 300, 1, 3, None).unwrap();
    assert!(rest[0].file.ends_with("src-000003.csv"));
    assert_eq!(text(&rest), text(&chunks[3..]));
}

#[test]
fn previews_a_csv_separator_header_sample_encoding() {
    let mut b = "\u{feff}Name;Email\n".as_bytes().to_vec();
    b.extend_from_slice(&[0x4a, 0xf6, 0x72, 0x67]);
    b.extend_from_slice(b";j@x.se\n");
    let f = write(&tmp(), "semi.csv", b);
    let pv = preview_source(&f, None, None).unwrap();
    assert_eq!(
        (pv["kind"].as_str(), pv["delimiter"].as_str(), pv["encoding"].as_str(), pv["filename"].as_str()),
        (Some("csv"), Some(";"), Some("latin-1"), Some("semi.csv"))
    );
    assert_eq!(pv["headers"], json!(["Name", "Email"]));
    assert_eq!(pv["sample"], json!([["Jörg", "j@x.se"]]));
}

#[test]
fn says_plainly_what_it_cant_read_as_errors_the_import_doesnt_retry() {
    let d = tmp();
    let xls = write(&d, "old.xls", [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]);
    let e = preview_source(&xls, None, None).unwrap_err();
    assert!(e.permanent && e.message.contains("old Excel file"), "{e:?}");
    assert!(preview_source(&d, None, None).unwrap_err().message.contains("folder"));
    let e = open_file_source(Some(&d.join("gone.csv")), &SourcePayload::default(), None, OpenOptions::new(&d, SourceCursor::default(), 1, 100, 0)).err().unwrap();
    assert!(e.permanent && e.message.starts_with("The file isn't there any more"), "{e:?}");
    let e = open_file_source(None, &SourcePayload::default(), None, OpenOptions::new(&d, SourceCursor::default(), 1, 100, 0)).err().unwrap();
    assert_eq!(e, SourceError::new("The import has no file to read."));
    let payload = SourcePayload { format: Some("postgres".into()), ..Default::default() };
    let e = open_file_source(Some(&xls), &payload, None, OpenOptions::new(&d, SourceCursor::default(), 1, 100, 0)).err().unwrap();
    assert_eq!(e.message, "climbOS can't import postgres sources.");
}

fn workbook(path: &Path) {
    let s = |x: &str| XCell::Text(x.into());
    write_xlsx(
        path,
        &[
            XSheet { name: "Notes".into(), rows: vec![Some(vec![s("Just a note")]), None, Some(vec![s("nothing to import")])] },
            XSheet {
                name: "People & Co".into(),
                rows: vec![
                    None,
                    Some(["Name", "Email", "Joined", "Last seen", "Score", "Active", "Phone"].iter().map(|x| s(x)).chain([XCell::Empty, s("Note")]).collect()),
                    Some(vec![
                        s("Jane Doe"),
                        s("jane@acme.com"),
                        XCell::Date(utc_ms(2024, 3, 1, 0, 0, 0)),
                        XCell::Date(utc_ms(2024, 3, 1, 14, 30, 0)),
                        XCell::Number(12.5),
                        XCell::Bool(true),
                        XCell::Number(4155550100.0),
                        XCell::Empty,
                        XCell::Inline("inline <b>&amp;</b>".into()),
                    ]),
                    Some(vec![
                        s("Bob"),
                        s("bob@shop.co.uk"),
                        XCell::Empty,
                        XCell::Empty,
                        XCell::Empty,
                        XCell::Bool(false),
                        XCell::Number(1.2e10),
                        XCell::Empty,
                        XCell::Formula { formula: "A3&\"!\"".into(), cached: "Bob!".into() },
                    ]),
                    Some(vec![]),
                    Some(vec![XCell::Empty, s("empty@cells.io")]),
                ],
            },
        ],
    )
    .unwrap();
}

#[test]
fn excel_lists_sheets_with_their_columns_sample_rows_and_size() {
    let f = tmp().join("book.xlsx");
    workbook(&f);
    let pv = preview_source(&f, Some("People & Co"), None).unwrap();
    assert_eq!(pv["kind"], "xlsx");
    let tables = pv["tables"].as_array().unwrap();
    assert_eq!(tables.iter().map(|t| t["name"].clone()).collect::<Vec<_>>(), [json!("Notes"), json!("People & Co")]);
    let people = &tables[1];
    assert_eq!(people["columns"], json!(["Name", "Email", "Joined", "Last seen", "Score", "Active", "Phone", "", "Note"]));
    assert_eq!(people["sample"][0], json!(["Jane Doe", "jane@acme.com", "2024-03-01", "2024-03-01 14:30:00", "12.5", "TRUE", "4155550100", null, "inline <b>&amp;</b>"]));
    assert_eq!(people["sample"][1], json!(["Bob", "bob@shop.co.uk", null, null, null, "FALSE", "12000000000", null, "Bob!"]));
    assert_eq!(people["sample"][2], json!([null, "empty@cells.io", null, null, null, null, null, null, null]));
    // The row count is read from the sheet's dimension: rust_xlsxwriter writes it from the first used row (A2:I6), as
    // Excel does, where xlsx-write.ts wrote A1:I6 (5 there).
    assert_eq!(people["rows"], 4);
    assert_eq!((pv["table"].clone(), pv["headers"].clone(), pv["rows"].clone()), (json!("People & Co"), people["columns"].clone(), json!(4)));
}

#[test]
fn excel_streams_rows_as_csv_chunks_skipping_rows_already_taken() {
    let f = tmp().join("book.xlsx");
    workbook(&f);
    let (all, _, _) = chunks_of(&f, json!({ "format": "xlsx", "table": "People & Co" }), SourceCursor::default(), 1_000_000, 9, 0, None).unwrap();
    let t = text(&all);
    assert_eq!(t.trim().split('\n').count(), 3);
    assert_eq!(t.split('\n').nth(1), Some("Bob,bob@shop.co.uk,,,,FALSE,12000000000,,Bob!"));
    let (rest, _, _) = chunks_of(&f, json!({ "format": "xlsx", "table": "People & Co" }), rows(2), 1_000_000, 9, 0, None).unwrap();
    assert_eq!(text(&rest), ",empty@cells.io,,,,,,,\n");
    assert_eq!(rest[0].next, rows(3));
}

const NDJSON: &str = "{\"email\":\"a@x.com\",\"name\":{\"first\":\"Ann\",\"last\":\"Lee\"},\"tags\":[\"vip\",\"new\"],\"age\":31,\"ok\":true}

{\"email\":\"b@x.com\",\"name\":{\"first\":\"Bo\"},\"company\":{\"name\":\"Acme\",\"address\":{\"city\":\"Austin\",\"geo\":{\"lat\":1,\"deep\":{\"x\":1}}}}}
not json at all
{\"email\":\"c@x.com\",\"name\":null,\"note\":\"line\\nbreak \\\"quoted\\\"\"}\r
{\"email\":\"d@x.com\"}";

const JSON_ARRAY: &str = "\u{feff}[
  {\"email\": \"a@x.com\", \"name\": {\"first\": \"Ann\"}, \"tags\": [\"x\", \"y]\"]},
  {\"email\": \"b@x.com\", \"note\": \"comma, and } brace\"},
  {\"email\": \"c@x.com\",
   \"name\": {\"first\": \"Cy\"}}
]
";

fn files(chunks: &[Chunk]) -> Vec<String> {
    chunks.iter().map(|c| c.file.clone()).collect()
}

fn col(rows: &[Vec<Option<String>>], names: &[String], c: &str) -> Vec<Option<String>> {
    let i = names.iter().position(|n| n == c).unwrap();
    rows.iter().map(|r| r[i].clone()).collect()
}

#[test]
fn json_previews_ndjson_nested_objects_become_dotted_columns_arrays_stay_json() {
    let (d, _c) = duck();
    let f = write(&tmp(), "people.ndjson", NDJSON);
    let p = preview_source(&f, None, Some(&d)).unwrap();
    assert_eq!(p["kind"], "json");
    assert_eq!(
        p["headers"],
        json!(["email", "name.first", "name.last", "tags", "age", "ok", "company.name", "company.address.city", "company.address.geo.lat", "company.address.geo.deep", "note"])
    );
    assert_eq!(p["sample"][0], json!(["a@x.com", "Ann", "Lee", "[\"vip\",\"new\"]", "31", "true", "", "", "", "", ""]));
    assert_eq!(p["sample"][1][7], "Austin");
    assert_eq!(p["sample"][1][8], "1");
    assert_eq!(p["sample"][1][9], "{\"x\":1}");
    assert_eq!(p["fields"][1], json!({ "path": ["name", "first"] }));
}

#[test]
fn json_writes_parquet_chunks_keeps_unreadable_lines_as_rejects_and_resumes() {
    let (d, _c) = duck();
    let f = write(&tmp(), "people.ndjson", NDJSON);
    let p = preview_source(&f, None, Some(&d)).unwrap();
    let fields = p["fields"].clone();
    let width = fields.as_array().unwrap().len();
    let (chunks, _, _) = chunks_of(&f, json!({ "format": "json", "fields": fields }), SourceCursor::default(), 60, width, 0, Some(&d)).unwrap();
    assert!(chunks.len() > 1);
    assert!(chunks.iter().all(|c| c.format.as_deref() == Some("parquet") && c.parallel));
    assert_eq!(chunks.last().unwrap().bytes_done, NDJSON.len() as u64);
    let (names, all) = parquet_rows(d.id(), &files(&chunks));
    assert_eq!(col(&all, &names, "c0"), [Some("a@x.com"), Some("b@x.com"), None, Some("c@x.com"), Some("d@x.com")].map(|x| x.map(String::from)));
    assert_eq!((col(&all, &names, "ok")[2].as_deref(), col(&all, &names, "line")[2].as_deref()), (Some("false"), Some("not json at all")));
    assert_eq!((col(&all, &names, "c1")[1].as_deref(), col(&all, &names, "c7")[1].as_deref(), col(&all, &names, "c3")[1].as_deref()), (Some("Bo"), Some("Austin"), None));
    assert_eq!((col(&all, &names, "c1")[3].as_deref(), col(&all, &names, "c10")[3].as_deref()), (None, Some("line\nbreak \"quoted\"")));
    let work = Path::new(&chunks[0].file).parent().unwrap();
    assert!(std::fs::read_dir(work).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".ndjson")));
    // From the first chunk's boundary: the rest only.
    let (rest, _, _) = chunks_of(&f, json!({ "format": "json", "fields": fields }), chunks[0].next.clone(), 1_000_000, width, 5, Some(&d)).unwrap();
    let (names2, after) = parquet_rows(d.id(), &files(&rest));
    let c0 = col(&all, &names, "c0");
    assert_eq!(col(&after, &names2, "c0"), c0[c0.len() - after.len()..]);
    assert!(after.len() < all.len());
}

#[test]
fn json_reads_an_array_file_the_same_way_resuming_mid_array() {
    let (d, _c) = duck();
    let f = write(&tmp(), "people.json", JSON_ARRAY);
    let p = preview_source(&f, None, Some(&d)).unwrap();
    assert_eq!(p["headers"], json!(["email", "name.first", "tags", "note"]));
    let fields = p["fields"].clone();
    let (chunks, _, _) = chunks_of(&f, json!({ "format": "json", "fields": fields }), SourceCursor::default(), 40, 4, 0, Some(&d)).unwrap();
    let (names, all) = parquet_rows(d.id(), &files(&chunks));
    let got: Vec<Vec<Option<String>>> = (0..all.len()).map(|i| ["c0", "c1", "c2", "c3"].iter().map(|c| col(&all, &names, c)[i].clone()).collect()).collect();
    let s = |x: &str| Some(x.to_string());
    assert_eq!(got, vec![vec![s("a@x.com"), s("Ann"), s("[\"x\",\"y]\"]"), None], vec![s("b@x.com"), None, None, s("comma, and } brace")], vec![s("c@x.com"), s("Cy"), None, None]]);
    assert_eq!(chunks.len(), 3);
    let (rest, _, _) = chunks_of(&f, json!({ "format": "json", "fields": fields }), chunks[0].next.clone(), 1_000_000, 4, 0, Some(&d)).unwrap();
    let (n2, r2) = parquet_rows(d.id(), &files(&rest));
    assert_eq!(col(&r2, &n2, "c0"), [s("b@x.com"), s("c@x.com")]);
}

#[test]
fn parquet_flattens_structs_keeps_lists_as_json_and_reads_chunks_by_row_number() {
    let (d, c) = duck();
    let f = tmp().join("people.parquet");
    c.run(&format!(
        "copy (select 'p' || i || '@x.com' as email, {{'first': 'F' || i, 'geo': {{'city': 'C' || i}}}} as name, [i, i + 1] as nums,
           date '2024-01-01' + i::int as joined, i * 1.5 as score, 'blob'::blob as raw from range(10) t(i)) to '{}' (format parquet, row_group_size 3)",
        f.display()
    ))
    .unwrap();
    let p = preview_source(&f, None, Some(&d)).unwrap();
    assert_eq!(p["kind"], "parquet");
    assert_eq!(p["headers"], json!(["email", "name.first", "name.geo.city", "nums", "joined", "score"]));
    assert_eq!(p["rows"], 10);
    assert_eq!(p["sample"][1], json!(["p1@x.com", "F1", "C1", "[1,2]", "2024-01-02", "1.5"]));
    let fields = p["fields"].clone();
    let (chunks, _, _) = chunks_of(&f, json!({ "format": "parquet", "fields": fields }), SourceCursor::default(), 200, 6, 0, Some(&d)).unwrap();
    assert!(chunks.len() > 1);
    let (names, all) = parquet_rows(d.id(), &files(&chunks));
    assert_eq!(col(&all, &names, "c0"), (0..10).map(|i| Some(format!("p{i}@x.com"))).collect::<Vec<_>>());
    let (rest, _, _) = chunks_of(&f, json!({ "format": "parquet", "fields": fields }), chunks[0].next.clone(), 1_000_000_000, 6, 0, Some(&d)).unwrap();
    let (n2, r2) = parquet_rows(d.id(), &files(&rest));
    let taken = chunks[0].next.rows.unwrap() as usize;
    assert_eq!(col(&r2, &n2, "c0"), col(&all, &names, "c0")[taken..]);
}

#[test]
fn converts_a_pg_dump_archive_with_pg_restore_as_a_stream_or_says_how_to_get_it() {
    let d = tmp();
    let plain: String = format!(
        "--\n-- PostgreSQL database dump\n--\nCREATE TABLE public.people (\n    id integer NOT NULL,\n    email text,\n    name text\n);\nCOPY public.people (id, email, name) FROM stdin;\n{}\n\\.\n",
        (0..50).map(|i| format!("{i}\tarch{i}@dump.io\tArchive {i}")).collect::<Vec<_>>().join("\n")
    );
    let plain_file = write(&d, "plain.sql", &plain);
    // Prints the plain dump whatever it's asked (the dump reader skips what it doesn't need).
    let bin = write(&d, "pg_restore", format!("#!/bin/sh\ncat '{}'\n", plain_file.display()));
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let archive = write(&d, "people.dump", "PGDMP\u{1}\u{e}\u{0}binary archive stand-in");
    let bin_s = bin.to_string_lossy().into_owned();
    let pv = preview_source_with(&archive, None, None, Some(&bin_s)).unwrap();
    assert_eq!((pv["kind"].as_str(), pv["table"].as_str()), (Some("pgdump"), Some("public.people")));
    assert_eq!(pv["headers"], json!(["id", "email", "name"]));
    assert_eq!(pv["sample"][0], json!(["0", "arch0@dump.io", "Archive 0"]));
    let payload = SourcePayload { format: Some("pgdump".into()), table: Some("public.people".into()), ..Default::default() };
    let mut opts = OpenOptions::new(&tmp(), SourceCursor::default(), 3, 1_000_000, 0);
    opts.pg_restore = Some(bin_s);
    let mut o = open_file_source(Some(&archive), &payload, None, opts).unwrap();
    assert_eq!((o.total, o.unit), (None, "bytes"));
    let got: Vec<Chunk> = o.by_ref().collect::<Result<_, _>>().unwrap();
    assert_eq!(text(&got).lines().count(), 50);
    assert_eq!(got.last().unwrap().next.rows, Some(50));

    let e = preview_source_with(&write(&d, "x.dump", "PGDMP\u{1}\u{e}\u{0}"), None, None, None).unwrap_err();
    assert!(e.permanent && e.message.contains("pg_restore") && e.message.contains("--format=plain"), "{e:?}");
}

#[test]
fn hands_chunks_over_one_at_a_time_reports_progress_and_stops_when_closed() {
    let body: String = (0..2000).map(|i| format!("Person {i},p{i}@x.com\n")).collect();
    let f = write(&tmp(), "big.csv", &body);
    let seen = Arc::new(AtomicU64::new(0));
    let notes = Arc::new(Mutex::new(0u32));
    let mut opts = OpenOptions::new(&tmp(), SourceCursor::default(), 2, 1000, 0);
    let (s, n) = (seen.clone(), notes.clone());
    opts.on_bytes = Some(Arc::new(move |b, _, _| {
        s.store(b, Ordering::Relaxed);
        *n.lock().unwrap() += 1;
    }));
    let mut o = open_file_source(Some(&f), &SourcePayload::default(), None, opts).unwrap();
    let first = o.next_chunk().unwrap().unwrap();
    assert!(first.header && std::path::Path::new(&first.file).exists());
    std::thread::sleep(Duration::from_millis(600));
    assert!(*notes.lock().unwrap() > 0 && seen.load(Ordering::Relaxed) > 0);
    let work = Path::new(&first.file).parent().unwrap().to_path_buf();
    o.close();
    assert_eq!(o.next_chunk().unwrap(), None);
    // The reader's waiting chunk is deleted once it sees nobody wants it.
    std::thread::sleep(Duration::from_millis(300));
    let left: Vec<_> = std::fs::read_dir(&work).unwrap().flatten().map(|e| e.file_name()).collect();
    assert!(left.len() <= 2, "{left:?}");
}
