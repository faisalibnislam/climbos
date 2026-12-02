//! The live-database parts of sources-e2e.test.ts in Rust: a real Postgres 19 server (the test cluster, skipped
//! when there's no build) stands in for PGlite, and MySQL runs against a recorded client (a real server only when
//! CLIMBOS_TEST_MYSQL_URL is set, as mysql://user:password@host:port/database).

use std::sync::Mutex;

use climbos_directory::local::sources::{OpenOptions, SourcePayload};
use serde_json::json;

use super::*;
use crate::directory::secrets::MemorySecrets;
use crate::directory::sources::{open_source, preview_database};
use crate::directory::testing::TestDb;

const N: u64 = 300;

fn scratch(name: &str) -> PathBuf {
    static K: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let d = std::env::temp_dir().join(format!("climbos-db-{}-{name}-{}", std::process::id(), K.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn read_all(chunks: &[Chunk]) -> String {
    chunks.iter().map(|c| std::fs::read_to_string(&c.file).unwrap()).collect()
}

/// The test cluster with a "remote" database like the TypeScript test's PGlite one.
fn remote() -> Option<(TestDb, PathBuf)> {
    let db = TestDb::start()?;
    let socket = db.cluster.socket().to_path_buf();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let connect = |database: &str| {
            let mut cfg = tokio_postgres::Config::new();
            cfg.host_path(&socket).port(crate::postgres::PORT).user(crate::postgres::OWNER).dbname(database);
            cfg
        };
        let (c, conn) = connect(crate::postgres::DATABASE).connect(tokio_postgres::NoTls).await.unwrap();
        tokio::spawn(conn);
        c.batch_execute("create database remote").await.unwrap();
        let (c, conn) = connect("remote").connect(tokio_postgres::NoTls).await.unwrap();
        tokio::spawn(conn);
        c.batch_execute(&format!(
            r#"create table people (id serial primary key, email text, full_name text, company text, joined date, profile jsonb);
            insert into people (email, full_name, company, joined, profile)
              select 'pg' || i || '@remote.io', 'PG Person ' || i, 'Co ' || (i % 7), date '2024-01-01' + i, jsonb_build_object('n', i)
              from generate_series(1, {N}) i;
            create table loose (email text, note text);
            insert into loose select 'loose' || i || '@remote.io', 'note ' || i from generate_series(1, {N}) i;
            create schema crm;
            create table crm."Contacts" ("E-mail" text primary key, "Full name" text);
            insert into crm."Contacts" values ('z@crm.io', 'Zed'), ('a@crm.io', 'Ann');"#
        ))
        .await
        .unwrap();
    });
    Some((db, socket))
}

/// Saved connections whose connector reaches the test cluster whatever host was saved (the password must be "s3cret").
fn connections(dir: &Path, socket: &Path) -> DbConnections {
    let socket = socket.to_string_lossy().into_owned();
    let connector: Connector = Arc::new(move |info: &DbConnectionInfo, password: &str| {
        if password != "s3cret" {
            return Err(SourceError::retry(format!("{} refused the user {} with that password.", info.engine.label(), info.user)));
        }
        let mut real = info.clone();
        (real.host, real.port, real.database, real.user, real.ssl) = (socket.clone(), crate::postgres::PORT, "remote".into(), crate::postgres::OWNER.into(), SslMode::Off);
        connect_postgres(&real, "")
    });
    DbConnections::with_connector(&dir.join("connections.json"), Arc::new(MemorySecrets::default()), connector)
}

fn opts(dir: &Path, cursor: SourceCursor, chunk_bytes: u64) -> OpenOptions {
    OpenOptions::new(dir, cursor, 6, chunk_bytes, 0)
}

fn collect(mut o: climbos_directory::local::sources::OpenedSource) -> Result<Vec<Chunk>, SourceError> {
    let mut out = Vec::new();
    while let Some(c) = o.next_chunk()? {
        out.push(c);
    }
    Ok(out)
}

#[test]
fn live_postgres_connects_previews_imports_resumes_and_never_writes() {
    let Some((_db, socket)) = remote() else { return };
    let dir = scratch("pg");
    let conns = connections(&dir, &socket);
    let input = json!({ "engine": "postgres", "host": "db.example.com", "database": "crm", "user": "reader" });

    // Connects, keeps the password only in the secret store, and lists tables with row counts.
    let bad = conns.save(&input, Some("wrong")).and_then(|c| conns.open(&c, None)).err().unwrap();
    assert!(bad.message.contains("refused the user reader"));
    let saved = conns.save(&input, Some("s3cret")).unwrap();
    assert_eq!((saved.port, saved.ssl), (5432, SslMode::Verify));
    let mut client = conns.open(&saved, None).unwrap();
    let tables = list_tables(client.as_mut()).unwrap();
    assert_eq!(tables.iter().map(|t| t.label.as_str()).collect::<Vec<_>>(), ["loose", "people", "crm.Contacts"]);
    client.close();
    assert_eq!(conns.secrets.get(&saved.id).unwrap().as_deref(), Some("s3cret"));
    let file = std::fs::read_to_string(dir.join("connections.json")).unwrap();
    assert!(!file.contains("s3cret") && file.contains("\"created_at\""));
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(std::fs::metadata(dir.join("connections.json")).unwrap().permissions().mode() & 0o777, 0o600);
    // Reconnecting with the saved password works without sending it again.
    let mut again = input.clone();
    again["id"] = json!(saved.id);
    assert_eq!(conns.save(&again, None).unwrap().id, saved.id);
    assert_eq!(conns.list().len(), 1);

    // Previews a table, a quoted name in another schema, and a custom query.
    let t = preview_database(&conns, &saved.id, Some("people"), None).unwrap();
    assert_eq!(t["kind"], "postgres");
    assert_eq!(t["headers"], json!(["id", "email", "full_name", "company", "joined", "profile"]));
    assert_eq!((t["sample"][0][0].as_str(), t["sample"][0][1].as_str()), (Some("1"), Some("pg1@remote.io")));
    // As the server writes them: a date as text, JSON as Postgres prints it.
    assert_eq!((t["sample"][0][4].as_str(), t["sample"][0][5].as_str()), (Some("2024-01-02"), Some("{\"n\": 1}")));
    assert_eq!(t["db_table"], json!({ "schema": "public", "name": "people" }));
    let q = preview_database(&conns, &saved.id, Some("crm.Contacts"), None).unwrap();
    assert_eq!(q["headers"], json!(["E-mail", "Full name"]));
    let custom = preview_database(&conns, &saved.id, None, Some("select email as \"Email\", note from loose where note like 'note 1%' order by email;")).unwrap();
    assert_eq!(custom["headers"], json!(["Email", "note"]));
    assert!(custom["query"].as_str().unwrap().starts_with("select email"));
    assert_eq!((custom["table"].clone(), custom["db_table"].clone()), (Value::Null, Value::Null));

    // Imports a table by primary key, a chunk at a time, and resumes from the last key.
    let payload = SourcePayload { format: Some("postgres".into()), connection_id: Some(saved.id.clone()), db_table: Some(TableRef { schema: Some("public".into()), name: "people".into() }), ..Default::default() };
    let all = collect(open_source(None, &payload, None, Some(&conns), opts(&scratch("w"), SourceCursor::default(), 4000)).unwrap()).unwrap();
    assert!(all.len() > 2);
    assert_eq!(read_all(&all).lines().count() as u64, N);
    assert_eq!(all.last().unwrap().next, SourceCursor { key: Some(vec![Some(N.to_string())]), rows: Some(N), ..Default::default() });
    assert!(read_all(&all).starts_with("1,pg1@remote.io,PG Person 1,Co 1,2024-01-02,\"{\"\"n\"\": 1}\"\n"));
    let rest = collect(open_source(None, &payload, None, Some(&conns), opts(&scratch("w"), all[1].next.clone(), 4000)).unwrap()).unwrap();
    assert_eq!(read_all(&rest), read_all(&all[2..]));
    assert_eq!(all[0].next.key.as_ref().unwrap().len(), 1);

    // A custom query through a cursor, skipping rows already taken on resume.
    let q = SourcePayload { format: Some("postgres".into()), connection_id: Some(saved.id.clone()), query: Some("select email, note from loose".into()), ..Default::default() };
    let rows = collect(open_source(None, &q, None, Some(&conns), opts(&scratch("w"), SourceCursor { rows: Some(250), ..Default::default() }, 1_000_000)).unwrap()).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].next, SourceCursor { rows: Some(N), ..Default::default() });
    assert_eq!(read_all(&rows).lines().count() as u64, N - 250);

    // Never writes: custom queries that write are refused, and every read runs in a read-only transaction.
    for bad in [
        "delete from people",
        "select 1; delete from people",
        "with gone as (delete from people returning *) select * from gone",
        "select * into stolen from people",
        "select * from people for update",
        "select pg_terminate_backend(1)",
        "select nextval('people_id_seq')",
        "SELECT * FROM people INTO OUTFILE '/tmp/x'",
    ] {
        assert!(check_read_query(Some(bad)).unwrap_err().permanent, "{bad}");
        assert!(preview_database(&conns, &saved.id, None, Some(bad)).unwrap_err().permanent, "{bad}");
    }
    assert!(check_read_query(Some("select 'delete' as \"update\", $$ insert $$ -- drop\nfrom people;")).unwrap().starts_with("select"));
    let mut client = conns.open(&saved, None).unwrap();
    let e = client.read("insert into people (email) values ('x@y.z')", &[]).unwrap_err();
    assert!(e.message.contains("read-only"), "{e:?}");
    let mut pages = 0;
    client
        .stream("select * from people", 0, 10, &mut |r| {
            pages += 1;
            assert_eq!(r.columns.len(), 6);
            if pages == 2 {
                return Err(SourceError::retry("enough"));
            }
            Ok(())
        })
        .unwrap_err();
    assert_eq!(client.read("select count(*)::int as n from people", &[]).unwrap().rows, vec![vec![Some(N.to_string())]]);
    // A parameter goes in as a literal, quotes and backslashes and all.
    let r = client.read("select $1::text as a, $2::text as b", &[Some("o'neil \\ x".into()), None]).unwrap();
    assert_eq!(r.rows, vec![vec![Some("o'neil \\ x".to_string()), None]]);
    client.close();

    // A missing password fails the import for good with a clear message.
    conns.secrets.delete(&saved.id).unwrap();
    let e = open_source(None, &payload, None, Some(&conns), opts(&scratch("w"), SourceCursor::default(), 4000)).err().unwrap();
    assert!(e.permanent && e.message.contains("Keychain"), "{e:?}");
    // And connections go when forgotten.
    conns.forget(&saved.id).unwrap();
    assert!(conns.list().is_empty());
    let e = preview_database(&conns, &saved.id, None, None).unwrap_err();
    assert_eq!(e.message, "That connection isn't saved on this Mac any more. Connect again.");
}

/// A MySQL client that answers from a fixed table and records what it's asked (the TypeScript's fakeMysql).
struct FakeMysql {
    log: Arc<Mutex<Vec<String>>>,
}

fn my_rows() -> Vec<Vec<Option<String>>> {
    (0..N).map(|i| vec![Some((i + 1).to_string()), Some(format!("my{i}@mysql.io")), Some(format!("My Person {i}")), if i % 2 == 1 { Some("2024-01-02 03:04:05".into()) } else { None }]).collect()
}

impl DbClient for FakeMysql {
    fn engine(&self) -> DbEngine {
        DbEngine::Mysql
    }
    fn read(&mut self, sql: &str, params: &[Option<String>]) -> Result<DbRows, SourceError> {
        let sql = with_params(DbEngine::Mysql, sql, params);
        let mut log = self.log.lock().unwrap();
        log.push("start transaction read only".into());
        log.push(sql.clone());
        log.push("commit".into());
        let cols = |c: &[&str]| c.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        if sql.contains("information_schema.TABLES") {
            return Ok(DbRows { columns: cols(&["TABLE_NAME", "TABLE_ROWS"]), rows: vec![vec![Some("contacts".into()), Some(N.to_string())], vec![Some("notes".into()), None]] });
        }
        if sql.contains("KEY_COLUMN_USAGE") {
            return Ok(DbRows { columns: cols(&["COLUMN_NAME"]), rows: if sql.contains("'contacts'") { vec![vec![Some("id".into())]] } else { vec![] } });
        }
        let limit: usize = Regex::new(r"limit (\d+)\s*$").unwrap().captures(&sql).map(|m| m[1].parse().unwrap()).unwrap_or(usize::MAX);
        let mut rows = my_rows();
        if let Some(m) = Regex::new(r"where \(`id`\) > \('(\d+)'\)").unwrap().captures(&sql) {
            let after: u64 = m[1].parse().unwrap();
            rows.retain(|r| r[0].as_ref().unwrap().parse::<u64>().unwrap() > after);
        }
        rows.truncate(limit);
        Ok(DbRows { columns: cols(&["id", "email", "full_name", "seen_at"]), rows })
    }
    fn stream(&mut self, sql: &str, skip: u64, page: u64, each: &mut dyn FnMut(DbRows) -> Result<(), SourceError>) -> Result<(), SourceError> {
        self.log.lock().unwrap().push(format!("stream: {sql}"));
        let rows: Vec<_> = my_rows().into_iter().skip(skip as usize).collect();
        for part in rows.chunks(page as usize) {
            each(DbRows { columns: ["id", "email", "full_name", "seen_at"].map(String::from).to_vec(), rows: part.to_vec() })?;
        }
        Ok(())
    }
    fn close(&mut self) {}
}

#[test]
fn mysql_reads_by_primary_key_resumes_from_the_last_key_and_streams_custom_queries() {
    let log = Arc::new(Mutex::new(Vec::new()));
    let mut c = FakeMysql { log: log.clone() };
    let tables = list_tables(&mut c).unwrap();
    assert_eq!(
        tables,
        [DbTable { schema: None, name: "contacts".into(), rows: Some(N as f64), label: "contacts".into() }, DbTable { schema: None, name: "notes".into(), rows: None, label: "notes".into() }]
    );
    log.lock().unwrap().clear();
    let out = scratch("my");
    let o = DbChunkOptions {
        source: DbSource { table: Some(TableRef { schema: None, name: "contacts".into() }), query: None },
        width: 4,
        cursor: SourceCursor::default(),
        chunk_bytes: 3000,
        first_index: 0,
        page: None,
    };
    let mut chunks = Vec::new();
    db_chunks(&mut c, &out, &o, &|| false, &mut |ch| {
        chunks.push(ch);
        Ok(())
    })
    .unwrap();
    assert!(chunks.len() > 2);
    assert_eq!(read_all(&chunks).lines().count() as u64, N);
    assert_eq!(read_all(&chunks).lines().nth(1), Some("2,my1@mysql.io,My Person 1,2024-01-02 03:04:05"));
    assert_eq!(chunks.last().unwrap().next, SourceCursor { key: Some(vec![Some(N.to_string())]), rows: Some(N), ..Default::default() });
    let log1 = log.lock().unwrap().clone();
    let selects: Vec<(usize, &String)> = log1.iter().enumerate().filter(|(_, s)| s.starts_with("select * from `contacts`") && s.contains(" order by")).collect();
    assert!(selects.len() > 2);
    let paged = Regex::new(r"order by `id` limit \d+$").unwrap();
    for (i, s) in &selects {
        assert_eq!(log1[i - 1], "start transaction read only");
        assert!(paged.is_match(s), "{s}");
    }
    assert_eq!(selects.iter().filter(|(_, s)| !s.contains("where")).count(), 1);
    // Resumed after the second chunk: the rest only, starting after the saved key.
    log.lock().unwrap().clear();
    let mut rest = Vec::new();
    let o2 = DbChunkOptions { cursor: chunks[1].next.clone(), ..o.clone() };
    db_chunks(&mut c, &scratch("my"), &o2, &|| false, &mut |ch| {
        rest.push(ch);
        Ok(())
    })
    .unwrap();
    assert_eq!(read_all(&rest), read_all(&chunks[2..]));
    assert!(log.lock().unwrap().iter().filter(|s| s.starts_with("select * from `contacts`") && s.contains(" order by")).all(|s| s.contains("where (`id`) > ('")));

    // A custom query streams, skipping rows already taken.
    let q = DbChunkOptions { source: DbSource { query: Some("select * from contacts".into()), table: None }, cursor: SourceCursor { rows: Some(250), ..Default::default() }, chunk_bytes: 1_000_000, ..o };
    let mut files = Vec::new();
    db_chunks(&mut c, &scratch("my"), &q, &|| false, &mut |ch| {
        files.push(ch);
        Ok(())
    })
    .unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].next, SourceCursor { rows: Some(N), ..Default::default() });
    assert_eq!(read_all(&files).trim().split('\n').count(), 50);
    assert!(log.lock().unwrap().contains(&"stream: select * from (select * from contacts) as climbos_query".to_string()));
}

#[test]
fn checks_connections_and_says_connection_errors_plainly() {
    let e = |v: Value| validate_connection(&v).unwrap_err().message;
    assert_eq!(e(json!({})), "Choose Postgres or MySQL.");
    assert_eq!(e(json!({ "engine": "postgres", "host": "a b" })), "Enter the database's host name or IP address.");
    assert_eq!(e(json!({ "engine": "postgres", "host": "h", "port": 70000 })), "The port is a number from 1 to 65535.");
    assert_eq!(e(json!({ "engine": "postgres", "host": "h", "port": "5x" })), "The port is a number from 1 to 65535.");
    assert_eq!(e(json!({ "engine": "postgres", "host": "h" })), "Enter the database name.");
    assert_eq!(e(json!({ "engine": "postgres", "host": "h", "database": "d" })), "Enter the user name.");
    let ok = validate_connection(&json!({ "engine": "mysql", "host": " [::1] ", "port": "3307", "database": " crm ", "user": "r", "ssl": "off", "id": "not-a-uuid" })).unwrap();
    assert_eq!(ok, ValidConnection { id: None, engine: DbEngine::Mysql, host: "[::1]".into(), port: 3307, database: "crm".into(), user: "r".into(), ssl: SslMode::Off });
    assert_eq!(validate_connection(&json!({ "engine": "mysql", "host": "h", "database": "d", "user": "u" })).unwrap().port, 3306);
    let id = random_uuid();
    assert!(Regex::new(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$").unwrap().is_match(&id), "{id}");

    let info = DbConnectionInfo { id: "x".into(), engine: DbEngine::Postgres, host: "db.example.com".into(), port: 5432, database: "crm".into(), user: "reader".into(), ssl: SslMode::Verify, created_at: String::new() };
    assert_eq!(connection_label(&info), "reader@db.example.com:5432/crm");
    assert_eq!(connect_error(Some("ECONNREFUSED"), "x", &info), "Nothing answered at db.example.com:5432. Check the host and port, and that Postgres is running.");
    assert_eq!(connect_error(Some("ENOTFOUND"), "x", &info), "The host db.example.com wasn't found.");
    assert_eq!(connect_error(None, "Connection timeout", &info), "db.example.com:5432 didn't answer in time. Check the host, port and any firewall.");
    assert_eq!(connect_error(Some("28P01"), "password authentication failed for user \"reader\"", &info), "Postgres refused the user reader with that password.");
    assert_eq!(connect_error(Some("3D000"), "database \"crm\" does not exist", &info), "The database crm isn't on that server.");
    assert!(connect_error(None, "invalid peer certificate: UnknownIssuer", &info).starts_with("The secure connection failed (invalid peer certificate: UnknownIssuer)."));
    assert_eq!(connect_error(None, "odd", &info), "Couldn't connect: odd");

    // Nothing listening: said plainly, for both engines, and worth retrying.
    let local = DbConnectionInfo { host: "127.0.0.1".into(), port: 1, ssl: SslMode::Off, ..info.clone() };
    let e = connect_postgres(&local, "pw").err().unwrap();
    assert_eq!((e.message.as_str(), e.permanent), ("Nothing answered at 127.0.0.1:1. Check the host and port, and that Postgres is running.", false));
    let e = connect_mysql(&DbConnectionInfo { engine: DbEngine::Mysql, ..local }, "pw").err().unwrap();
    assert_eq!(e.message, "Nothing answered at 127.0.0.1:1. Check the host and port, and that MySQL is running.");
    assert!(pg_tls::config(true).is_ok() && pg_tls::config(false).is_ok());

    assert_eq!(with_params(DbEngine::Mysql, "a = ? and b = ? and c = ?", &[Some("it's \\ \"x\"\n".into()), None, Some("?".into())]), "a = 'it\\'s \\\\ \\\"x\\\"\\n' and b = NULL and c = '?'");
    assert_eq!(with_params(DbEngine::Postgres, "($1, $2, $10)", &(1..=10).map(|i| Some(i.to_string())).collect::<Vec<_>>()), "(E'1', E'2', E'10')");
    assert_eq!(relation(DbEngine::Postgres, &TableRef { schema: Some("crm".into()), name: "Con\"tacts".into() }), "\"crm\".\"Con\"\"tacts\"");
    assert_eq!(relation(DbEngine::Mysql, &TableRef { schema: None, name: "a`b".into() }), "`a``b`");
}

/// A real MySQL or MariaDB server, only when CLIMBOS_TEST_MYSQL_URL names one (mysql://user:password@host:port/db,
/// with a user that may create a table there).
#[test]
fn live_mysql_when_a_server_is_given() {
    let Ok(url) = std::env::var("CLIMBOS_TEST_MYSQL_URL") else { return };
    let m = Regex::new(r"^mysql://([^:@]+):([^@]*)@([^:/]+)(?::(\d+))?/(.+)$").unwrap().captures(&url).expect("mysql://user:password@host:port/database");
    let info = DbConnectionInfo {
        id: "x".into(),
        engine: DbEngine::Mysql,
        host: m[3].into(),
        port: m.get(4).map_or(3306, |p| p.as_str().parse().unwrap()),
        database: m[5].into(),
        user: m[1].into(),
        ssl: SslMode::Off,
        created_at: String::new(),
    };
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        use mysql_async::prelude::Queryable;
        let mut c = mysql_async::Conn::new(mysql_async::Opts::from_url(&url).unwrap()).await.unwrap();
        c.query_drop("drop table if exists climbos_test_contacts").await.unwrap();
        c.query_drop("create table climbos_test_contacts (id int primary key, email varchar(100), seen datetime)").await.unwrap();
        c.query_drop("insert into climbos_test_contacts values (1, 'a@x.io', '2024-01-02 03:04:05'), (2, 'it''s@x.io', null), (3, 'c@x.io', null)").await.unwrap();
        c.disconnect().await.unwrap();
    });
    let mut client = connect_mysql(&info, &m[2]).unwrap();
    assert!(list_tables(client.as_mut()).unwrap().iter().any(|t| t.name == "climbos_test_contacts"));
    let o = DbChunkOptions {
        source: DbSource { table: Some(TableRef { schema: None, name: "climbos_test_contacts".into() }), query: None },
        width: 3,
        cursor: SourceCursor { key: Some(vec![Some("1".into())]), rows: Some(1), ..Default::default() },
        chunk_bytes: 1_000_000,
        first_index: 0,
        page: Some(1),
    };
    let mut chunks = Vec::new();
    db_chunks(client.as_mut(), &scratch("mysql"), &o, &|| false, &mut |ch| {
        chunks.push(ch);
        Ok(())
    })
    .unwrap();
    assert_eq!(read_all(&chunks), "2,it's@x.io,\n3,c@x.io,\n");
    assert!(client.read("insert into climbos_test_contacts values (9, 'no', null)", &[]).is_err());
    let r = client.read("select seen from climbos_test_contacts where id = ?", &[Some("1".into())]).unwrap();
    assert_eq!(r.rows, vec![vec![Some("2024-01-02 03:04:05".to_string())]]);
    client.close();
}
