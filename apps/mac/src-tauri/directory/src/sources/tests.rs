//! The readers, format by format, and the open/next/close commands.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::dump::{copy_value, looks_like_dump, table_name, DumpReader};
use super::json::{Layout, Splitter};
use super::testkit::*;
use super::xlsx::excel_date;
use super::*;

fn preview_of(path: &Path, table: Option<&str>) -> Value {
    preview(&json!({ "path": path.to_string_lossy(), "table": table })).unwrap()
}

// ---------------------------------------------------------------- CSV

#[test]
fn csv_chunks_cut_between_rows_never_inside_quotes_and_resume() {
    let d = tmp();
    let mut text = String::from("name,email,note\n");
    for i in 0..200 {
        if i % 7 == 0 {
            text.push_str(&format!("\"Person {i}\",p{i}@x.com,\"multi\nline \"\"quoted\"\", note\"\n"));
        } else {
            text.push_str(&format!("Person {i},p{i}@x.com,plain\n"));
        }
    }
    let f = write(&d, "people.csv", &text);
    let mut a = args(&f, Kind::Csv, &d);
    a.chunk_bytes = 300;
    let parts = collect(&a).unwrap();
    assert!(parts.len() > 5);
    assert_eq!(text_of(&parts), text);
    for p in &parts {
        assert_eq!(read(&p.file).matches('"').count() % 2, 0);
    }
    assert!(parts[0].header);
    assert!(parts[1..].iter().all(|p| !p.header));
    assert!(parts.iter().any(|p| !p.parallel));
    assert_eq!(parts.last().unwrap().bytes_done, text.len() as u64);
    // Resume after the third chunk: the rest is the same.
    let d2 = tmp();
    let mut b = args(&f, Kind::Csv, &d2);
    b.chunk_bytes = 300;
    b.cursor.offset = parts[2].next.offset;
    b.first_index = 3;
    let rest = collect(&b).unwrap();
    assert!(rest[0].file.ends_with("src-000003.csv"));
    assert_eq!(text_of(&rest), parts[3..].iter().map(|p| read(&p.file)).collect::<String>());
}

#[test]
fn csv_file_with_unbalanced_quotes_is_still_cut() {
    let d = tmp();
    let text = format!("a,b\n\"open,{}\n", "x,y\n".repeat(500));
    let f = write(&d, "broken.csv", &text);
    let mut a = args(&f, Kind::Csv, &d);
    a.chunk_bytes = 100;
    let parts = collect(&a).unwrap();
    assert!(parts.len() > 1);
    assert_eq!(text_of(&parts), text);
}

#[test]
fn csv_preview_separator_header_sample_encoding_and_bom() {
    let d = tmp();
    let mut bytes = b"\xef\xbb\xbfName;Email\n".to_vec();
    bytes.extend_from_slice(&[0x4a, 0xf6, 0x72, 0x67]);
    bytes.extend_from_slice(b";j@x.se\n");
    let f = write(&d, "semi.csv", &bytes);
    let pv = preview_of(&f, None);
    assert_eq!(pv["kind"], "csv");
    assert_eq!(pv["delimiter"], ";");
    assert_eq!(pv["encoding"], "latin-1");
    assert_eq!(pv["headers"], json!(["Name", "Email"]));
    assert_eq!(pv["sample"], json!([["Jörg", "j@x.se"]]));
    assert_eq!(csv::guess_encoding("héllo".as_bytes()), "utf-8");
    // A character cut off at the end of the sample is still UTF-8.
    assert_eq!(csv::guess_encoding(&"hé".as_bytes()[..2]), "utf-8");

    let tsv = write(&d, "t.tsv", "a\tb\tc\n1\t\"two\nlines\"\t3\r\n\n4\t5\t6");
    let pv = preview_of(&tsv, None);
    assert_eq!(pv["delimiter"], "\t");
    assert_eq!(pv["encoding"], "utf-8");
    assert_eq!(pv["sample"], json!([["1", "two\nlines", "3"], ["4", "5", "6"]]));

    let empty = write(&d, "empty.csv", "\n\n");
    assert!(preview(&json!({ "path": empty.to_string_lossy() })).unwrap_err().contains("header row"));
}

#[test]
fn csv_stream_reads_the_same_in_pieces() {
    let text = "a,b\r\n\"x,\"\"y\"\"\",2\r\n  3 ,4\r\n";
    for size in [1, 2, 5, text.len()] {
        let mut s = csv::CsvStream::default();
        let mut rows = Vec::new();
        let chars: Vec<char> = text.chars().collect();
        for piece in chars.chunks(size) {
            rows.extend(s.push(&piece.iter().collect::<String>()).unwrap());
        }
        rows.extend(s.end().unwrap());
        assert_eq!(rows, vec![vec!["a", "b"], vec!["x,\"y\"", "2"], vec!["3", "4"]], "pieces of {size}");
    }
}

// ---------------------------------------------------------------- SQL dumps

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
DROP TABLE IF EXISTS `contacts`;
CREATE TABLE `contacts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `email` varchar(255) DEFAULT NULL,
  `full_name` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `email` (`email`)
) ENGINE=InnoDB;
INSERT INTO `contacts` VALUES (1,'a@b.com','It\\'s me'),(2,'c@d.com','Semi; colon, (paren)'),(3,NULL,'x\\\\y');
";

type Rows = Vec<(String, Vec<Option<String>>)>;

fn read_all(text: &str, piece: usize) -> (Rows, Vec<(String, Vec<String>)>) {
    let mut r = DumpReader::new(None, None);
    let mut rows = Vec::new();
    for p in text.as_bytes().chunks(piece.max(1)) {
        r.push(p);
        rows.extend(r.take().into_iter().map(|x| (x.table.to_string(), x.values)));
    }
    r.end();
    rows.extend(r.take().into_iter().map(|x| (x.table.to_string(), x.values)));
    (rows, r.tables.clone())
}

fn v(xs: &[Option<&str>]) -> Vec<Option<String>> {
    xs.iter().map(|x| x.map(str::to_string)).collect()
}

#[test]
fn pg_dump_copy_blocks_and_inserts_never_function_bodies() {
    for size in [1, 3, 64, PG.len()] {
        let (rows, tables) = read_all(PG, size);
        assert_eq!(tables, vec![("public.people".to_string(), vec!["id".into(), "Email".into(), "name".into(), "note".into()])]);
        assert_eq!(
            rows.into_iter().map(|r| r.1).collect::<Vec<_>>(),
            vec![
                v(&[Some("1"), Some("jane@acme.com"), Some("Jane Doe"), Some("line1\nline2")]),
                v(&[Some("2"), None, Some("Bob"), Some("tab\there")]),
                v(&[Some("3"), Some("O'Neill, Sarah"), Some("sarah@x.ie"), Some("back\\slash")]),
                v(&[Some("4"), Some("Ann (x)"), Some("ann@y.com"), None]),
            ],
            "pieces of {size}"
        );
    }
}

#[test]
fn mysqldump_extended_inserts_with_backslash_escapes_in_pieces_of_any_size() {
    for size in [1, 7, 64, MY.len()] {
        let (rows, tables) = read_all(MY, size);
        assert_eq!(tables, vec![("contacts".to_string(), vec!["id".into(), "email".into(), "full_name".into()])]);
        assert_eq!(
            rows.into_iter().map(|r| r.1).collect::<Vec<_>>(),
            vec![v(&[Some("1"), Some("a@b.com"), Some("It's me")]), v(&[Some("2"), Some("c@d.com"), Some("Semi; colon, (paren)")]), v(&[Some("3"), None, Some("x\\y")])],
            "pieces of {size}"
        );
    }
}

#[test]
fn dump_values_keep_their_text_whatever_it_starts_or_ends_with() {
    // The engine's reader cut a leading N (Nancy → ancy) and anything after :: inside quotes.
    let sql = "CREATE TABLE my_values (a text, b text, c text, d text, e text);\nINSERT INTO my_values VALUES ('Nancy', ' padded ', 'a::b', '_x'::text, ST_GeomFromText('POINT(1 2)'));\nINSERT INTO my_values\n  (e, a)\nVALUES\n  (1.5, N'Nora');\n";
    let (rows, tables) = read_all(sql, 5);
    assert_eq!(tables[0].0, "my_values");
    assert_eq!(rows[0].0, "my_values");
    assert_eq!(rows[0].1, v(&[Some("Nancy"), Some(" padded "), Some("a::b"), Some("_x"), Some("ST_GeomFromText('POINT(1 2)')")]));
    assert_eq!(rows[1].1, v(&[Some("1.5"), Some("Nora")]));
}

#[test]
fn dump_names_values_and_detection() {
    assert_eq!(table_name("\"public\".\"People\""), "public.People");
    assert_eq!(table_name("`db`.`t`"), "db.t");
    assert_eq!(copy_value(b"a\\tb\\\\c\\101").as_deref(), Some("a\tb\\cA"));
    assert_eq!(copy_value(b"\\N"), None);
    assert_eq!(copy_value(b"caf\\303\\251").as_deref(), Some("café"));
    assert_eq!(looks_like_dump(MY), Some("mysql"));
    assert_eq!(looks_like_dump(PG), Some("pg"));
    assert_eq!(looks_like_dump("name,email\n"), None);
}

#[test]
fn dump_chunks_in_the_tables_column_order_skipping_rows_already_taken() {
    let d = tmp();
    let f = write(&d, "dump.sql", PG);
    assert_eq!(detect_kind(&f).unwrap(), Kind::Sql);
    let pv = preview_of(&f, None);
    assert_eq!(pv["table"], "public.people");
    assert_eq!(pv["headers"], json!(["id", "Email", "name", "note"]));
    assert_eq!(pv["sample"][1], json!(["2", "", "Bob", "tab\there"]));
    // An INSERT naming its columns in another order is shown in the table's order.
    assert_eq!(pv["sample"][2], json!(["3", "sarah@x.ie", "O'Neill, Sarah", "back\\slash"]));
    assert!(pv.get("rows").is_none());
    let mut a = args(&f, Kind::Sql, &d);
    a.table = "public.people".into();
    a.cursor.rows = Some(1);
    a.chunk_bytes = 1;
    let got = collect(&a).unwrap();
    assert_eq!(text_of(&got), "2,,Bob,tab\there\n3,sarah@x.ie,\"O'Neill, Sarah\",back\\slash\n4,ann@y.com,Ann (x),\n");
    assert_eq!(got.last().unwrap().next.rows, Some(4));
    assert_eq!(got[0].columns.as_deref(), Some(&["id".to_string(), "Email".into(), "name".into(), "note".into()][..]));
    a.table = "public.gone".into();
    assert!(collect(&a).unwrap_err().starts_with(PERMANENT));
}

// ---------------------------------------------------------------- pg_dump archives

const ARCHIVE_PLAIN: &str = "--\n-- PostgreSQL database dump\n--\nCREATE TABLE public.people (\n    id integer NOT NULL,\n    email text\n);\nCOPY public.people (id, email) FROM stdin;\n0\ta0@dump.io\n1\ta1@dump.io\n2\ta2@dump.io\n\\.\n";

#[test]
fn pg_dump_archives_through_a_pg_restore() {
    let d = tmp();
    let plain = write(&d, "plain.sql", ARCHIVE_PLAIN);
    let bin = write(&d, "pg_restore", format!("#!/bin/sh\ncat '{}'\n", plain.display()));
    std::fs::set_permissions(&bin, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let archive = write(&d, "people.dump", "PGDMP\u{1}\u{e}\u{0}binary archive stand-in");
    assert_eq!(detect_kind(&archive).unwrap(), Kind::Pgdump);
    let pv = preview(&json!({ "path": archive.to_string_lossy(), "pgRestore": bin.to_string_lossy() })).unwrap();
    assert_eq!(pv["table"], "public.people");
    assert_eq!(pv["headers"], json!(["id", "email"]));
    assert_eq!(pv["sample"][0], json!(["0", "a0@dump.io"]));
    let mut a = args(&archive, Kind::Pgdump, &d);
    a.table = "public.people".into();
    a.pg_restore = Some(bin.to_string_lossy().into_owned());
    a.cursor.rows = Some(1);
    assert_eq!(text_of(&collect(&a).unwrap()), "1,a1@dump.io\n2,a2@dump.io\n");

    // Without pg_restore: how to get it, or export plain format.
    let e = preview(&json!({ "path": archive.to_string_lossy() })).unwrap_err();
    assert!(e.contains("pg_restore") && e.contains("--format=plain"));
    // pg_restore's own failure, said plainly.
    let failing = write(&d, "pg_restore_fails", "#!/bin/sh\necho 'pg_restore: error: unsupported version (1.16) in file header' >&2\nexit 1\n");
    std::fs::set_permissions(&failing, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    a.pg_restore = Some(failing.to_string_lossy().into_owned());
    let e = collect(&a).unwrap_err();
    assert!(e.contains("newer PostgreSQL"), "{e}");
    assert_eq!(pgdump::split_table("\"crm\".\"Contacts\""), (Some("crm".into()), "Contacts".into()));
    assert_eq!(pgdump::split_table("people"), (None, "people".into()));
}

// ---------------------------------------------------------------- SQLite

#[test]
fn sqlite_tables_and_rowid_resume() {
    let d = tmp();
    let f = d.join("people.db");
    {
        let db = rusqlite::Connection::open(&f).unwrap();
        db.execute_batch("create table people (id integer primary key, email text, score real, photo blob); create table notes (body text);").unwrap();
        for i in 1..=50 {
            db.execute("insert into people (id, email, score, photo) values (?1, ?2, ?3, x'00')", rusqlite::params![i * 2, format!("p{i}@x.com"), i as f64 / 2.0]).unwrap();
        }
    }
    assert_eq!(detect_kind(&f).unwrap(), Kind::Sqlite);
    let pv = preview_of(&f, Some("people"));
    assert_eq!(pv["tables"].as_array().unwrap().iter().map(|t| t["name"].clone()).collect::<Vec<_>>(), vec![json!("notes"), json!("people")]);
    assert_eq!(pv["headers"], json!(["id", "email", "score", "photo"]));
    assert_eq!(pv["sample"][0], json!(["2", "p1@x.com", "0.5", ""]));
    assert_eq!(pv["rows"], 100);
    let mut a = args(&f, Kind::Sqlite, &d);
    a.table = "people".into();
    a.chunk_bytes = 200;
    let all = collect(&a).unwrap();
    assert!(all.len() > 2);
    let text = text_of(&all);
    assert_eq!(text.lines().count(), 50);
    assert!(text.starts_with("2,p1@x.com,0.5,\n"));
    // From the second chunk's last rowid: the rest only.
    let mut b = args(&f, Kind::Sqlite, &tmp());
    b.table = "people".into();
    b.cursor.rowid = all[1].next.rowid;
    let rest = text_of(&collect(&b).unwrap());
    assert_eq!(rest, all[2..].iter().map(|c| read(&c.file)).collect::<String>());
    a.table = "gone".into();
    assert!(collect(&a).unwrap_err().contains("isn't in this file"));
}

// ---------------------------------------------------------------- Excel

fn workbook(path: &Path) {
    use XC::*;
    write_xlsx(
        path,
        &[
            ("Notes", vec![Some(vec![S("Just a note")]), None, Some(vec![S("nothing to import")])]),
            (
                "People & Co",
                vec![
                    None,
                    Some(vec![S("Name"), S("Email"), S("Joined"), S("Last seen"), S("Score"), S("Active"), S("Phone"), Empty, S("Note")]),
                    Some(vec![S("Jane Doe"), S("jane@acme.com"), Date(45352.0), DateTime(45352.604166666664), N(12.5), B(true), N(4155550100.0), Empty, Inline("inline <b>&amp;</b>")]),
                    Some(vec![S("Bob"), S("bob@shop.co.uk"), Empty, Empty, Empty, B(false), N(1.2e10), Empty, Formula("A3&\"!\"", "Bob!")]),
                    Some(vec![]),
                    Some(vec![Empty, S("empty@cells.io")]),
                ],
            ),
        ],
    );
}

#[test]
fn xlsx_lists_sheets_with_columns_samples_and_size() {
    let d = tmp();
    let f = d.join("book.xlsx");
    workbook(&f);
    assert_eq!(detect_kind(&f).unwrap(), Kind::Xlsx);
    let pv = preview_of(&f, None);
    assert_eq!(pv["tables"].as_array().unwrap().iter().map(|t| t["name"].clone()).collect::<Vec<_>>(), vec![json!("Notes"), json!("People & Co")]);
    // The sheet with columns and rows under them is chosen.
    assert_eq!(pv["table"], "Notes");
    let pv = preview_of(&f, Some("People & Co"));
    let people = &pv["tables"][1];
    assert_eq!(people["columns"], json!(["Name", "Email", "Joined", "Last seen", "Score", "Active", "Phone", "", "Note"]));
    assert_eq!(people["sample"][0], json!(["Jane Doe", "jane@acme.com", "2024-03-01", "2024-03-01 14:30:00", "12.5", "TRUE", "4155550100", null, "inline <b>&amp;</b>"]));
    assert_eq!(people["sample"][1], json!(["Bob", "bob@shop.co.uk", null, null, null, "FALSE", "12000000000", null, "Bob!"]));
    assert_eq!(people["sample"][2], json!([null, "empty@cells.io", null, null, null, null, null, null, null]));
    assert_eq!(people["rows"], 5);
    assert_eq!(pv["rows"], 5);
    assert_eq!(pv["headers"], people["columns"]);
}

#[test]
fn xlsx_chunks_skip_rows_already_taken() {
    let d = tmp();
    let f = d.join("book.xlsx");
    workbook(&f);
    let mut a = args(&f, Kind::Xlsx, &d);
    a.table = "People & Co".into();
    a.width = 9;
    let all = text_of(&collect(&a).unwrap());
    assert_eq!(
        all,
        "Jane Doe,jane@acme.com,2024-03-01,2024-03-01 14:30:00,12.5,TRUE,4155550100,,inline <b>&amp;</b>\nBob,bob@shop.co.uk,,,,FALSE,12000000000,,Bob!\n,empty@cells.io,,,,,,,\n"
    );
    a.cursor.rows = Some(2);
    a.width = 2;
    let rest = collect(&a).unwrap();
    assert_eq!(text_of(&rest), ",empty@cells.io\n");
    assert_eq!(rest[0].next.rows, Some(3));
    a.table = "Gone".into();
    assert!(collect(&a).unwrap_err().contains("isn't in this workbook"));
}

#[test]
fn xlsx_many_rows_in_several_chunks() {
    let d = tmp();
    let f = d.join("big.xlsx");
    let mut rows = vec![Some(vec![XC::S("Email"), XC::S("Note")])];
    for i in 0..2000 {
        rows.push(Some(vec![XC::N(i as f64), if i % 3 == 0 { XC::Inline("two\nlines") } else { XC::S("plain") }]));
    }
    write_xlsx(&f, &[("Sheet1", rows)]);
    let mut a = args(&f, Kind::Xlsx, &d);
    a.table = "Sheet1".into();
    a.width = 2;
    a.chunk_bytes = 2000;
    let chunks = collect(&a).unwrap();
    assert!(chunks.len() > 3);
    assert!(chunks.iter().all(|c| !c.parallel));
    let mut b = args(&f, Kind::Xlsx, &tmp());
    b.table = "Sheet1".into();
    b.width = 2;
    b.cursor.rows = chunks[1].next.rows;
    assert_eq!(text_of(&collect(&b).unwrap()), chunks[2..].iter().map(|c| read(&c.file)).collect::<String>());
    assert_eq!(chunks.last().unwrap().next.rows, Some(2000));
}

#[test]
fn excel_dates() {
    assert_eq!(excel_date(45352.0, false), "2024-03-01");
    assert_eq!(excel_date(0.5, false), "12:00:00");
    assert_eq!(excel_date(1.0, true), "1904-01-02");
    assert_eq!(excel_date(59.0, false), "1900-02-28");
    assert_eq!(excel_date(61.0, false), "1900-03-01");
    assert_eq!(excel_date(45352.75, false), "2024-03-01 18:00:00");
}

// ---------------------------------------------------------------- JSON

const NDJSON: &str = concat!(
    r#"{"email":"a@x.com","name":{"first":"Ann","last":"Lee"},"tags":["vip","new"],"age":31,"ok":true}"#,
    "\n\n",
    r#"{"email":"b@x.com","name":{"first":"Bo"},"company":{"name":"Acme","address":{"city":"Austin","geo":{"lat":1,"deep":{"x":1}}}}}"#,
    "\nnot json at all\n",
    r#"{"email":"c@x.com","name":null,"note":"line\nbreak \"quoted\""}"#,
    "\r\n",
    r#"{"email":"d@x.com"}"#
);

const JSON_ARRAY: &str = "\u{feff}[\n  {\"email\": \"a@x.com\", \"name\": {\"first\": \"Ann\"}, \"tags\": [\"x\", \"y]\"]},\n  {\"email\": \"b@x.com\", \"note\": \"comma, and } brace\"},\n  {\"email\": \"c@x.com\",\n   \"name\": {\"first\": \"Cy\"}}\n]\n";

#[test]
fn json_preview_nested_objects_become_dotted_columns_arrays_stay_json() {
    let d = tmp();
    let f = write(&d, "people.ndjson", NDJSON);
    assert_eq!(detect_kind(&f).unwrap(), Kind::Json);
    let pv = preview_of(&f, None);
    assert_eq!(
        pv["headers"],
        json!(["email", "name.first", "name.last", "tags", "age", "ok", "company.name", "company.address.city", "company.address.geo.lat", "company.address.geo.deep", "note"])
    );
    assert_eq!(pv["sample"][0], json!(["a@x.com", "Ann", "Lee", "[\"vip\",\"new\"]", "31", "true", "", "", "", "", ""]));
    assert_eq!(pv["sample"][1][7], "Austin");
    assert_eq!(pv["sample"][1][8], "1");
    assert_eq!(pv["sample"][1][9], "{\"x\":1}");
    assert_eq!(pv["fields"][1], json!({ "path": ["name", "first"] }));
    assert!(pv["rows"].as_u64().unwrap() >= 5);
}

#[test]
fn json_splitter_reads_a_pretty_printed_array_in_pieces_of_any_size() {
    let text = JSON_ARRAY.as_bytes();
    for size in [1, 3, 7, text.len()] {
        let mut got: Vec<String> = Vec::new();
        let mut s = Splitter::new(Layout::Array, true);
        let mut pos = 0;
        for piece in text.chunks(size) {
            s.push(piece, pos, &mut |r, _| got.push(String::from_utf8(r.to_vec()).unwrap())).unwrap();
            pos += piece.len() as u64;
        }
        let emails: Vec<String> = got.iter().map(|g| serde_json::from_str::<Value>(g).unwrap()["email"].as_str().unwrap().to_string()).collect();
        assert_eq!(emails, vec!["a@x.com", "b@x.com", "c@x.com"], "pieces of {size}");
        assert!(got.iter().all(|g| !g.contains('\n')));
    }
}

#[test]
fn json_chunks_with_mapped_columns_unreadable_lines_as_rejects_and_resume() {
    let db = duck("json-tests");
    let d = tmp();
    let f = write(&d, "people.ndjson", NDJSON);
    let pv = preview_of(&f, None);
    let flds: Vec<Field> = pv["fields"].as_array().unwrap().iter().map(Field::from_json).collect();
    let mut a = args(&f, Kind::Json, &d);
    a.db = Some(db.clone());
    a.width = flds.len();
    a.fields = flds.clone();
    a.chunk_bytes = 60;
    let chunks = collect(&a).unwrap();
    assert!(chunks.len() > 1);
    assert_eq!(chunks.last().unwrap().bytes_done, NDJSON.len() as u64);
    let files: Vec<String> = chunks.iter().map(|c| c.file.clone()).collect();
    let (names, rows) = parquet_rows(&db, &files);
    let col = |n: &str| names.iter().position(|x| x == n).unwrap();
    assert_eq!(rows.iter().map(|r| r[col("c0")].clone()).collect::<Vec<_>>(), vec![Some("a@x.com".into()), Some("b@x.com".into()), None, Some("c@x.com".into()), Some("d@x.com".into())]);
    assert_eq!(rows[2][col("ok")].as_deref(), Some("false"));
    assert_eq!(rows[2][col("line")].as_deref(), Some("not json at all"));
    assert_eq!(rows[1][col("c1")].as_deref(), Some("Bo"));
    assert_eq!(rows[1][col("c7")].as_deref(), Some("Austin"));
    assert_eq!(rows[1][col("c3")], None);
    assert_eq!(rows[3][col("c1")], None);
    assert_eq!(rows[3][col("c10")].as_deref(), Some("line\nbreak \"quoted\""));
    assert!(std::fs::read_dir(&d).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".ndjson") || e.path() == f));
    // From the first chunk's boundary: the rest only.
    let mut b = args(&f, Kind::Json, &tmp());
    b.db = Some(db.clone());
    b.width = flds.len();
    b.fields = flds;
    b.cursor.offset = chunks[0].next.offset;
    b.first_index = 5;
    let rest = collect(&b).unwrap();
    let (_, after) = parquet_rows(&db, &rest.iter().map(|c| c.file.clone()).collect::<Vec<_>>());
    assert!(after.len() < rows.len());
    assert_eq!(after.iter().map(|r| r[0].clone()).collect::<Vec<_>>(), rows[rows.len() - after.len()..].iter().map(|r| r[0].clone()).collect::<Vec<_>>());
}

#[test]
fn json_array_file_read_the_same_way_resuming_mid_array() {
    let db = duck("json-tests");
    let d = tmp();
    let f = write(&d, "people.json", JSON_ARRAY);
    let pv = preview_of(&f, None);
    assert_eq!(pv["headers"], json!(["email", "name.first", "tags", "note"]));
    let mut a = args(&f, Kind::Json, &d);
    a.db = Some(db.clone());
    a.width = 4;
    a.fields = fields(&[&["email"], &["name", "first"], &["tags"], &["note"]]);
    a.chunk_bytes = 40;
    let chunks = collect(&a).unwrap();
    assert_eq!(chunks.len(), 3);
    let (_, rows) = parquet_rows(&db, &chunks.iter().map(|c| c.file.clone()).collect::<Vec<_>>());
    let s = |x: &str| Some(x.to_string());
    assert_eq!(
        rows.iter().map(|r| r[..4].to_vec()).collect::<Vec<_>>(),
        vec![vec![s("a@x.com"), s("Ann"), s("[\"x\",\"y]\"]"), None], vec![s("b@x.com"), None, None, s("comma, and } brace")], vec![s("c@x.com"), s("Cy"), None, None]]
    );
    let mut b = args(&f, Kind::Json, &tmp());
    b.db = Some(db.clone());
    b.width = 4;
    b.fields = a.fields.clone();
    b.cursor.offset = chunks[0].next.offset;
    let (_, rest) = parquet_rows(&db, &collect(&b).unwrap().iter().map(|c| c.file.clone()).collect::<Vec<_>>());
    assert_eq!(rest.iter().map(|r| r[0].clone()).collect::<Vec<_>>(), vec![s("b@x.com"), s("c@x.com")]);
}

#[test]
fn json_that_isnt_records_is_refused() {
    let d = tmp();
    let f = write(&d, "x.json", "\"just a string\"");
    assert!(preview_of_err(&f).contains("isn't a list of records"));
    let f = write(&d, "y.json", "[1, 2]");
    assert!(preview_of_err(&f).contains("no fields"));
}

fn preview_of_err(path: &Path) -> String {
    preview(&json!({ "path": path.to_string_lossy() })).unwrap_err()
}

// ---------------------------------------------------------------- Parquet

#[test]
fn parquet_flattens_structs_keeps_lists_as_json_and_reads_chunks_by_row_number() {
    let db = duck("parquet-tests");
    let d = tmp();
    let f = d.join("people.parquet");
    let (_h, conn) = crate::duck::host().private(&db).unwrap();
    conn.run(&format!(
        "copy (select 'p' || i || '@x.com' as email, {{'first': 'F' || i, 'geo': {{'city': 'C' || i}}}} as name, [i, i + 1] as nums,
           date '2024-01-01' + i::int as joined, i * 1.5 as score, 'blob'::blob as raw from range(10) t(i)) to '{}' (format parquet, row_group_size 3)",
        f.display()
    ))
    .unwrap();
    assert_eq!(detect_kind(&f).unwrap(), Kind::Parquet);
    let pv = preview(&json!({ "path": f.to_string_lossy(), "db": db })).unwrap();
    assert_eq!(pv["headers"], json!(["email", "name.first", "name.geo.city", "nums", "joined", "score"]));
    assert_eq!(pv["rows"], 10);
    assert_eq!(pv["sample"][1], json!(["p1@x.com", "F1", "C1", "[1,2]", "2024-01-02", "1.5"]));
    assert_eq!(pv["fields"][3], json!({ "path": ["nums"], "json": true }));
    let flds: Vec<Field> = pv["fields"].as_array().unwrap().iter().map(Field::from_json).collect();
    let mut a = args(&f, Kind::Parquet, &d);
    a.db = Some(db.clone());
    a.width = 6;
    a.fields = flds.clone();
    a.chunk_bytes = 200;
    let chunks = collect(&a).unwrap();
    assert!(chunks.len() > 1);
    let (_, all) = parquet_rows(&db, &chunks.iter().map(|c| c.file.clone()).collect::<Vec<_>>());
    assert_eq!(all.iter().map(|r| r[0].clone().unwrap()).collect::<Vec<_>>(), (0..10).map(|i| format!("p{i}@x.com")).collect::<Vec<_>>());
    let mut b = args(&f, Kind::Parquet, &tmp());
    b.db = Some(db.clone());
    b.width = 6;
    b.fields = flds;
    b.chunk_bytes = 1 << 30;
    b.cursor.rows = chunks[0].next.rows;
    let (_, rest) = parquet_rows(&db, &collect(&b).unwrap().iter().map(|c| c.file.clone()).collect::<Vec<_>>());
    let from = chunks[0].next.rows.unwrap() as usize;
    assert_eq!(rest.iter().map(|r| r[0].clone()).collect::<Vec<_>>(), all[from..].iter().map(|r| r[0].clone()).collect::<Vec<_>>());
}

// ---------------------------------------------------------------- detection

#[test]
fn detection_refuses_folders_zips_and_old_excel() {
    let d = tmp();
    assert!(detect_kind(&d).unwrap_err().contains("folder"));
    let zip = write(&d, "x.zip", b"PK\x03\x04nothing here");
    assert!(detect_kind(&zip).unwrap_err().contains("zip file"));
    let xls = write(&d, "x.xls", b"\xd0\xcf\x11\xe0\xa1\xb1");
    assert!(detect_kind(&xls).unwrap_err().contains(".xls"));
    let dir_archive = d.join("archive");
    std::fs::create_dir_all(&dir_archive).unwrap();
    std::fs::write(dir_archive.join("toc.dat"), b"PGDMP").unwrap();
    assert_eq!(detect_kind(&dir_archive).unwrap(), Kind::Pgdump);
    assert_eq!(detect_kind(&write(&d, "a.txt", "name,email\n")).unwrap(), Kind::Csv);
    assert_eq!(detect_kind(&write(&d, "b.txt", "  {\"a\":1}\n")).unwrap(), Kind::Json);
}

// ---------------------------------------------------------------- open, next, close

#[test]
fn open_next_close_hand_chunks_over_one_at_a_time() {
    let d = tmp();
    let mut text = String::from("name,email\n");
    for i in 0..5000 {
        text.push_str(&format!("Person {i},p{i}@x.com\n"));
    }
    let f = write(&d, "people.csv", &text);
    let events: Arc<Mutex<Vec<Value>>> = Arc::default();
    let emit: crate::Emit = {
        let events = events.clone();
        Arc::new(move |v| events.lock().unwrap().push(v))
    };
    let open = |work: &Path| handle("source.open", &json!({ "path": f.to_string_lossy(), "kind": "csv", "work": work.to_string_lossy(), "chunkBytes": 10_000, "cursor": {} }), &emit).unwrap();
    let o = open(&d);
    assert_eq!(o["unit"], "bytes");
    assert_eq!(o["total"], text.len());
    let h = o["handle"].clone();
    let mut got = String::new();
    loop {
        let c = handle("source.next", &json!({ "handle": h }), &emit).unwrap();
        if c.is_null() {
            break;
        }
        assert!(c["next"]["offset"].as_u64().is_some());
        got.push_str(&read(c["file"].as_str().unwrap()));
    }
    assert_eq!(got, text);
    handle("source.close", &json!({ "handle": h }), &emit).unwrap();

    // Closed after the first chunk: the reader stops and the chunk it had ready is deleted.
    let d2 = tmp();
    let o = open(&d2);
    let first = handle("source.next", &json!({ "handle": o["handle"] }), &emit).unwrap();
    handle("source.close", &json!({ "handle": o["handle"] }), &emit).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(400));
    let left: Vec<String> = std::fs::read_dir(&d2).unwrap().flatten().map(|e| e.path().to_string_lossy().into_owned()).collect();
    assert!(left.len() <= 1, "{left:?}");
    assert!(left.iter().all(|l| l == first["file"].as_str().unwrap()));
    assert!(handle("source.next", &json!({ "handle": o["handle"] }), &emit).unwrap().is_null());

    // A missing table is an error the import doesn't retry.
    let e = handle("source.open", &json!({ "path": "/nonexistent/file.csv", "kind": "csv", "work": d.to_string_lossy() }), &emit).unwrap_err();
    assert!(e.starts_with(PERMANENT));
}

// ---------------------------------------------------------------- reading speed

/// The read step alone on bench-formats.ts's files (1M rows):
/// CLIMBOS_BENCH_DIR=<its work folder> cargo test --release -p climbos-directory read_speed -- --ignored --nocapture
#[test]
#[ignore]
fn read_speed() {
    let Ok(dir) = std::env::var("CLIMBOS_BENCH_DIR") else { return };
    let dir = PathBuf::from(dir);
    let db = duck("bench");
    for (name, kind) in [("people-1000000.xlsx", Kind::Xlsx), ("people-1000000.ndjson", Kind::Json)] {
        let f = dir.join(name);
        if !f.exists() {
            continue;
        }
        let t = std::time::Instant::now();
        let pv = preview(&json!({ "path": f.to_string_lossy(), "db": db })).unwrap();
        let preview_ms = t.elapsed().as_millis();
        let work = tmp();
        let mut a = args(&f, kind, &work);
        a.db = Some(db.clone());
        a.table = pv["table"].as_str().unwrap_or("").to_string();
        a.width = pv["headers"].as_array().unwrap().len();
        a.fields = pv.get("fields").and_then(Value::as_array).map(|x| x.iter().map(Field::from_json).collect()).unwrap_or_default();
        a.chunk_bytes = 64 << 20;
        let t = std::time::Instant::now();
        let chunks = collect(&a).unwrap();
        let secs = t.elapsed().as_secs_f64();
        let bytes: u64 = chunks.iter().map(|c| std::fs::metadata(&c.file).map(|m| m.len()).unwrap_or(0)).sum();
        println!("{name}: preview {preview_ms} ms; read {secs:.2} s into {} chunks ({:.0} MB), {:.0} rows/s", chunks.len(), bytes as f64 / 1e6, 1e6 / secs);
        let _ = std::fs::remove_dir_all(&work);
    }
}
