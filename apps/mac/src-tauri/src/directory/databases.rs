//! Live Postgres and MySQL/MariaDB connections for importing into the Directory (src/engine/directory/databases.ts,
//! docs/Plan.md 10.14). Read only, three ways over: every query runs in a READ ONLY transaction (Postgres also
//! defaults the whole session to read only), custom queries must be a single SELECT with nothing that writes, locks
//! or reaches outside the database, and the connection details are saved without the password, which stays in the
//! Keychain (secrets.rs).
//!
//! Tables with a primary key are read in key order a page at a time (keyset pagination), so an import resumes after
//! the last key it saved. Tables without one and custom queries are read through a cursor (Postgres) or a streamed
//! result (MySQL); resuming skips the rows already taken (on the server for Postgres).
//!
//! Every value arrives as the server's own text: Postgres through the simple query protocol, MySQL through its text
//! protocol, with the few parameters written into the SQL as quoted literals (as mysql2 did for MySQL). Each client
//! runs its driver on a small runtime of its own, so the calls here block (jobs run on their own threads).

use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use climbos_directory::clean::js;
use climbos_directory::local::chunks::{Chunk, ChunkWriter, SourceCursor, SourceError};
use climbos_directory::local::sources::{SourceSink, TableRef};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

use super::secrets::SecretStore;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DbEngine {
    Postgres,
    Mysql,
}

impl DbEngine {
    pub fn as_str(self) -> &'static str {
        match self {
            DbEngine::Postgres => "postgres",
            DbEngine::Mysql => "mysql",
        }
    }

    /// ENGINE_LABEL.
    pub fn label(self) -> &'static str {
        match self {
            DbEngine::Postgres => "Postgres",
            DbEngine::Mysql => "MySQL",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SslMode {
    Off,
    Require,
    Verify,
}

/// A saved connection (connections.json, without the password).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DbConnectionInfo {
    pub id: String,
    pub engine: DbEngine,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
    pub ssl: SslMode,
    pub created_at: String,
}

/// connectionLabel(): "user@host:port/database".
pub fn connection_label(c: &DbConnectionInfo) -> String {
    format!("{}@{}:{}/{}", c.user, c.host, c.port, c.database)
}

// ---------------------------------------------------------------- saved connections

/// Opens a client for a connection with a password (tests pass their own).
pub type Connector = Arc<dyn Fn(&DbConnectionInfo, &str) -> Result<Box<dyn DbClient>, SourceError> + Send + Sync>;

/// Connection details on this computer (a JSON file without passwords); passwords in the secret store.
#[derive(Clone)]
pub struct DbConnections {
    file: PathBuf,
    pub secrets: Arc<dyn SecretStore>,
    connector: Connector,
}

impl DbConnections {
    pub fn new(file: &Path, secrets: Arc<dyn SecretStore>) -> DbConnections {
        DbConnections::with_connector(file, secrets, Arc::new(connect_db))
    }

    pub fn with_connector(file: &Path, secrets: Arc<dyn SecretStore>, connector: Connector) -> DbConnections {
        DbConnections { file: file.to_path_buf(), secrets, connector }
    }

    /// A read-only client for a connection, with the saved password unless one is given.
    pub fn open(&self, info: &DbConnectionInfo, password: Option<&str>) -> Result<Box<dyn DbClient>, SourceError> {
        let pw = match password {
            Some(p) => p.to_string(),
            None => self.password(&info.id)?,
        };
        (self.connector)(info, &pw)
    }

    pub fn list(&self) -> Vec<DbConnectionInfo> {
        let Ok(text) = std::fs::read_to_string(&self.file) else { return Vec::new() };
        match serde_json::from_str::<Value>(&text) {
            Ok(Value::Array(all)) => all.into_iter().filter_map(|v| serde_json::from_value(v).ok()).collect(),
            _ => Vec::new(),
        }
    }

    pub fn get(&self, id: &str) -> Option<DbConnectionInfo> {
        self.list().into_iter().find(|c| c.id == id)
    }

    fn write(&self, all: &[DbConnectionInfo]) -> Result<(), SourceError> {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let tmp = PathBuf::from(format!("{}.tmp", self.file.display()));
        let text = serde_json::to_string_pretty(all).unwrap_or_else(|_| "[]".into());
        let save = || -> io::Result<()> {
            let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
            f.write_all(text.as_bytes())?;
            drop(f);
            std::fs::rename(&tmp, &self.file)
        };
        save().map_err(|e| SourceError::retry(format!("Couldn't save the connection: {e}.")))
    }

    /// Saves the details (and the password, when given) and returns the saved connection.
    pub fn save(&self, input: &Value, password: Option<&str>) -> Result<DbConnectionInfo, SourceError> {
        let c = validate_connection(input)?;
        let all = self.list();
        let same = c
            .id
            .as_ref()
            .and_then(|id| all.iter().find(|x| &x.id == id))
            .or_else(|| all.iter().find(|x| x.engine == c.engine && x.host == c.host && x.port == c.port && x.database == c.database && x.user == c.user));
        let saved = DbConnectionInfo {
            id: same.map(|s| s.id.clone()).unwrap_or_else(random_uuid),
            engine: c.engine,
            host: c.host,
            port: c.port,
            database: c.database,
            user: c.user,
            ssl: c.ssl,
            created_at: same.map(|s| s.created_at.clone()).unwrap_or_else(super::types::iso_now),
        };
        if let Some(pw) = password {
            self.secrets.set(&saved.id, pw).map_err(SourceError::retry)?;
        }
        let mut next = vec![saved.clone()];
        next.extend(all.into_iter().filter(|x| x.id != saved.id));
        next.truncate(50);
        self.write(&next)?;
        Ok(saved)
    }

    pub fn forget(&self, id: &str) -> Result<(), SourceError> {
        let _ = self.secrets.delete(id);
        let rest: Vec<DbConnectionInfo> = self.list().into_iter().filter(|c| c.id != id).collect();
        self.write(&rest)
    }

    pub fn password(&self, id: &str) -> Result<String, SourceError> {
        match self.secrets.get(id).map_err(SourceError::retry)? {
            Some(pw) => Ok(pw),
            None => Err(SourceError::new("The password for this database isn't in the Keychain any more. Connect to it again on Admin › Directory.")),
        }
    }
}

/// A version 4 UUID, as randomUUID() makes them.
fn random_uuid() -> String {
    let mut b = [0u8; 16];
    let _ = rustls::crypto::ring::default_provider().secure_random.fill(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// A connection's details as checked (validateConnection()).
#[derive(Clone, Debug, PartialEq)]
pub struct ValidConnection {
    pub id: Option<String>,
    pub engine: DbEngine,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
    pub ssl: SslMode,
}

/// String(x) of a JSON value, as the TypeScript reads form fields.
fn js_text(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => n.as_f64().map(climbos_directory::local::fields::js_number).unwrap_or_default(),
        Some(Value::Array(a)) => a.iter().map(|x| if x.is_null() { String::new() } else { js_text(Some(x)) }).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// Number(x) of a JSON value.
fn js_num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::String(s) => {
            let t = js::trim(s);
            if t.is_empty() {
                0.0
            } else if t.bytes().all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b)) {
                t.parse().unwrap_or(f64::NAN)
            } else {
                f64::NAN
            }
        }
        _ => f64::NAN,
    }
}

pub fn validate_connection(input: &Value) -> Result<ValidConnection, SourceError> {
    let empty = serde_json::Map::new();
    let o = input.as_object().unwrap_or(&empty);
    let engine = match o.get("engine").and_then(Value::as_str) {
        Some("postgres") => DbEngine::Postgres,
        Some("mysql") => DbEngine::Mysql,
        _ => return Err(SourceError::new("Choose Postgres or MySQL.")),
    };
    let host = js::trim(&js_text(o.get("host"))).to_string();
    let host_ok = Regex::new(r"^[A-Za-z0-9._:\[\]-]{1,255}$").unwrap();
    if !host_ok.is_match(&host) {
        return Err(SourceError::new("Enter the database's host name or IP address."));
    }
    let port = match o.get("port") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(v) => Some(js_num(v)),
    };
    let port = port.unwrap_or(if engine == DbEngine::Postgres { 5432.0 } else { 3306.0 });
    if port.fract() != 0.0 || !(1.0..=65535.0).contains(&port) {
        return Err(SourceError::new("The port is a number from 1 to 65535."));
    }
    let database = js::trim(&js_text(o.get("database"))).to_string();
    if database.is_empty() || js::len16(&database) > 128 {
        return Err(SourceError::new("Enter the database name."));
    }
    let user = js::trim(&js_text(o.get("user"))).to_string();
    if user.is_empty() || js::len16(&user) > 128 {
        return Err(SourceError::new("Enter the user name."));
    }
    let ssl = match o.get("ssl").and_then(Value::as_str) {
        Some("off") => SslMode::Off,
        Some("require") => SslMode::Require,
        _ => SslMode::Verify,
    };
    let id = o.get("id").and_then(Value::as_str).filter(|s| s.len() == 36 && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')).map(str::to_string);
    Ok(ValidConnection { id, engine, host, port: port as u16, database, user, ssl })
}

// ---------------------------------------------------------------- clients

/// A query's columns and rows, every value as text (None for NULL).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DbRows {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
}

/// A read-only client (DbClient). Parameters are text (None for NULL), written into the SQL as quoted literals
/// (Postgres `$1`, MySQL `?`).
pub trait DbClient: Send {
    fn engine(&self) -> DbEngine;
    /// One query in its own read-only transaction.
    fn read(&mut self, sql: &str, params: &[Option<String>]) -> Result<DbRows, SourceError>;
    /// A query's rows a page at a time in one read-only transaction, after skipping `skip` rows. `each` may stop
    /// the reading by returning an error (the transaction is then rolled back).
    fn stream(&mut self, sql: &str, skip: u64, page: u64, each: &mut dyn FnMut(DbRows) -> Result<(), SourceError>) -> Result<(), SourceError>;
    fn close(&mut self);
}

/// A Postgres string literal that reads the same whatever standard_conforming_strings says.
fn pg_literal(v: &Option<String>) -> String {
    match v {
        None => "NULL".into(),
        Some(s) => format!("E'{}'", s.replace('\\', "\\\\").replace('\'', "''")),
    }
}

/// A MySQL string literal, escaped as mysql2 (sqlstring) did.
fn my_literal(v: &Option<String>) -> String {
    let Some(s) = v else { return "NULL".into() };
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        match c {
            '\0' => out.push_str("\\0"),
            '\u{8}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\u{1a}' => out.push_str("\\Z"),
            '"' => out.push_str("\\\""),
            '\'' => out.push_str("\\'"),
            '\\' => out.push_str("\\\\"),
            c => out.push(c),
        }
    }
    out.push('\'');
    out
}

/// The SQL with its parameters written in.
pub fn with_params(engine: DbEngine, sql: &str, params: &[Option<String>]) -> String {
    if params.is_empty() {
        return sql.to_string();
    }
    match engine {
        DbEngine::Postgres => {
            let mut out = sql.to_string();
            // $10 before $1.
            for (i, p) in params.iter().enumerate().rev() {
                out = out.replace(&format!("${}", i + 1), &pg_literal(p));
            }
            out
        }
        DbEngine::Mysql => {
            let mut it = params.iter();
            let mut out = String::with_capacity(sql.len());
            for c in sql.chars() {
                match (c, it.len()) {
                    ('?', n) if n > 0 => out.push_str(&my_literal(it.next().unwrap())),
                    _ => out.push(c),
                }
            }
            out
        }
    }
}

fn runtime() -> Result<tokio::runtime::Runtime, SourceError> {
    tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|e| SourceError::retry(format!("Couldn't start the database client: {e}.")))
}

/// A Postgres error as node-postgres said it: the server's own message when it sent one.
fn pg_message(e: &tokio_postgres::Error) -> String {
    match e.as_db_error() {
        Some(d) => d.message().to_string(),
        None => e.to_string(),
    }
}

pub struct PgClient {
    rt: tokio::runtime::Runtime,
    client: Option<tokio_postgres::Client>,
}

impl PgClient {
    async fn simple(client: &tokio_postgres::Client, sql: &str) -> Result<DbRows, tokio_postgres::Error> {
        use tokio_postgres::SimpleQueryMessage as M;
        let mut out = DbRows::default();
        for m in client.simple_query(sql).await? {
            match m {
                M::RowDescription(cols) => out.columns = cols.iter().map(|c| c.name().to_string()).collect(),
                M::Row(r) => {
                    if out.columns.is_empty() {
                        out.columns = r.columns().iter().map(|c| c.name().to_string()).collect();
                    }
                    out.rows.push((0..r.len()).map(|i| r.get(i).map(str::to_string)).collect());
                }
                _ => {}
            }
        }
        Ok(out)
    }

    fn client(&self) -> Result<&tokio_postgres::Client, SourceError> {
        self.client.as_ref().ok_or_else(|| SourceError::retry("The database connection is closed."))
    }
}

impl DbClient for PgClient {
    fn engine(&self) -> DbEngine {
        DbEngine::Postgres
    }

    fn read(&mut self, sql: &str, params: &[Option<String>]) -> Result<DbRows, SourceError> {
        let sql = with_params(DbEngine::Postgres, sql, params);
        let client = self.client()?;
        self.rt.block_on(async {
            client.batch_execute("begin transaction isolation level repeatable read read only").await.map_err(|e| SourceError::retry(pg_message(&e)))?;
            match Self::simple(client, &sql).await {
                Ok(r) => {
                    client.batch_execute("commit").await.map_err(|e| SourceError::retry(pg_message(&e)))?;
                    Ok(r)
                }
                Err(e) => {
                    let _ = client.batch_execute("rollback").await;
                    Err(SourceError::retry(pg_message(&e)))
                }
            }
        })
    }

    fn stream(&mut self, sql: &str, skip: u64, page: u64, each: &mut dyn FnMut(DbRows) -> Result<(), SourceError>) -> Result<(), SourceError> {
        let client = self.client()?;
        self.rt.block_on(async {
            let err = |e: tokio_postgres::Error| SourceError::retry(pg_message(&e));
            client.batch_execute("begin transaction isolation level repeatable read read only").await.map_err(err)?;
            let run = async {
                // A table scan then starts at the table's beginning every time, so skipping rows on resume skips the same rows.
                client.batch_execute("set local synchronize_seqscans = off").await.map_err(err)?;
                client.batch_execute(&format!("declare climbos_rows no scroll cursor for {sql}")).await.map_err(err)?;
                if skip > 0 {
                    client.batch_execute(&format!("move forward {skip} in climbos_rows")).await.map_err(err)?;
                }
                loop {
                    let r = Self::simple(client, &format!("fetch forward {page} from climbos_rows")).await.map_err(err)?;
                    let n = r.rows.len() as u64;
                    if n > 0 {
                        each(r)?;
                    }
                    if n < page {
                        break;
                    }
                }
                client.batch_execute("close climbos_rows").await.map_err(err)?;
                client.batch_execute("commit").await.map_err(err)
            };
            let out = run.await;
            if out.is_err() {
                let _ = client.batch_execute("rollback").await;
            }
            out
        })
    }

    fn close(&mut self) {
        self.client = None;
    }
}

// TLS for tokio-postgres on the app's rustls (node-postgres's `ssl: { rejectUnauthorized }`).
mod pg_tls {
    use super::*;
    use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
    use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
    use rustls::{DigitallySignedStruct, SignatureScheme};
    use tokio_postgres::tls::{ChannelBinding, MakeTlsConnect, TlsConnect, TlsStream};

    /// "Encrypted, don't check the certificate": signatures are still checked, the certificate's issuer and name not.
    #[derive(Debug)]
    struct AnyCert(Arc<rustls::crypto::CryptoProvider>);

    impl ServerCertVerifier for AnyCert {
        fn verify_server_cert(&self, _: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, rustls::Error> {
            Ok(ServerCertVerified::assertion())
        }
        fn verify_tls12_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls12_signature(m, c, d, &self.0.signature_verification_algorithms)
        }
        fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls13_signature(m, c, d, &self.0.signature_verification_algorithms)
        }
        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            self.0.signature_verification_algorithms.supported_schemes()
        }
    }

    pub fn config(verify: bool) -> Result<Arc<rustls::ClientConfig>, String> {
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let b = rustls::ClientConfig::builder_with_provider(provider.clone()).with_safe_default_protocol_versions().map_err(|e| e.to_string())?;
        let c = if verify {
            b.with_root_certificates(rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() }).with_no_client_auth()
        } else {
            b.dangerous().with_custom_certificate_verifier(Arc::new(AnyCert(provider))).with_no_client_auth()
        };
        Ok(Arc::new(c))
    }

    #[derive(Clone)]
    pub struct MakeRustls(pub Arc<rustls::ClientConfig>);

    pub struct Connect {
        name: ServerName<'static>,
        connector: tokio_rustls::TlsConnector,
    }

    pub struct Stream<S>(tokio_rustls::client::TlsStream<S>);

    impl<S: AsyncRead + AsyncWrite + Unpin + Send + 'static> MakeTlsConnect<S> for MakeRustls {
        type Stream = Stream<S>;
        type TlsConnect = Connect;
        type Error = io::Error;
        fn make_tls_connect(&mut self, domain: &str) -> Result<Connect, io::Error> {
            let name = ServerName::try_from(domain.to_string()).map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
            Ok(Connect { name, connector: tokio_rustls::TlsConnector::from(self.0.clone()) })
        }
    }

    impl<S: AsyncRead + AsyncWrite + Unpin + Send + 'static> TlsConnect<S> for Connect {
        type Stream = Stream<S>;
        type Error = io::Error;
        type Future = Pin<Box<dyn Future<Output = io::Result<Stream<S>>> + Send>>;
        fn connect(self, stream: S) -> Self::Future {
            Box::pin(async move { Ok(Stream(self.connector.connect(self.name, stream).await?)) })
        }
    }

    impl<S: AsyncRead + AsyncWrite + Unpin> AsyncRead for Stream<S> {
        fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
            Pin::new(&mut self.0).poll_read(cx, buf)
        }
    }

    impl<S: AsyncRead + AsyncWrite + Unpin> AsyncWrite for Stream<S> {
        fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
            Pin::new(&mut self.0).poll_write(cx, buf)
        }
        fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
            Pin::new(&mut self.0).poll_flush(cx)
        }
        fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
            Pin::new(&mut self.0).poll_shutdown(cx)
        }
    }

    impl<S: AsyncRead + AsyncWrite + Unpin> TlsStream for Stream<S> {
        fn channel_binding(&self) -> ChannelBinding {
            ChannelBinding::none()
        }
    }
}

/// What a connection error says, as Node's error code and message (connectError's input).
fn io_code(e: &(dyn std::error::Error + 'static)) -> Option<&'static str> {
    let mut cur: Option<&(dyn std::error::Error + 'static)> = Some(e);
    while let Some(x) = cur {
        if let Some(io) = x.downcast_ref::<io::Error>() {
            let msg = io.to_string();
            return Some(match io.kind() {
                io::ErrorKind::ConnectionRefused => "ECONNREFUSED",
                io::ErrorKind::TimedOut => "ETIMEDOUT",
                _ if msg.contains("failed to lookup address") || msg.contains("nodename nor servname") => "ENOTFOUND",
                _ => return None,
            });
        }
        cur = x.source();
    }
    None
}

pub fn connect_postgres(c: &DbConnectionInfo, password: &str) -> Result<Box<dyn DbClient>, SourceError> {
    let rt = runtime()?;
    let mut cfg = tokio_postgres::Config::new();
    cfg.host(&c.host)
        .port(c.port)
        .dbname(&c.database)
        .user(&c.user)
        .password(password)
        .connect_timeout(Duration::from_secs(15))
        .application_name("climbOS directory import (read only)")
        // Read only for the whole session, and times in UTC so every import reads them the same way.
        .options("-c default_transaction_read_only=on -c TimeZone=UTC");
    let fail = |e: tokio_postgres::Error| {
        // Node's code for a socket error, else the server's SQLSTATE (28P01: wrong password).
        let code = io_code(&e).map(str::to_string).or_else(|| e.code().map(|s| s.code().to_string()));
        let msg = match e.as_db_error() {
            Some(d) => d.message().to_string(),
            None => e.to_string(),
        };
        SourceError::retry(connect_error(code.as_deref(), &msg, c))
    };
    let client = rt.block_on(async {
        if c.ssl == SslMode::Off {
            cfg.ssl_mode(tokio_postgres::config::SslMode::Disable);
            let (client, conn) = cfg.connect(tokio_postgres::NoTls).await.map_err(fail)?;
            tokio::spawn(async move {
                let _ = conn.await;
            });
            Ok::<_, SourceError>(client)
        } else {
            cfg.ssl_mode(tokio_postgres::config::SslMode::Require);
            let tls = pg_tls::config(c.ssl == SslMode::Verify).map_err(|e| SourceError::retry(connect_error(None, &format!("TLS: {e}"), c)))?;
            let (client, conn) = cfg.connect(pg_tls::MakeRustls(tls)).await.map_err(fail)?;
            tokio::spawn(async move {
                let _ = conn.await;
            });
            Ok(client)
        }
    })?;
    Ok(Box::new(PgClient { rt, client: Some(client) }))
}

pub struct MyClient {
    rt: tokio::runtime::Runtime,
    conn: Option<mysql_async::Conn>,
}

/// A MySQL value as text (the text protocol sends every value as the server's text).
fn my_text(v: mysql_async::Value) -> Option<String> {
    use mysql_async::Value as V;
    match v {
        V::NULL => None,
        V::Bytes(b) => Some(String::from_utf8_lossy(&b).into_owned()),
        V::Int(n) => Some(n.to_string()),
        V::UInt(n) => Some(n.to_string()),
        V::Float(f) => Some(f.to_string()),
        V::Double(f) => Some(f.to_string()),
        other => Some(other.as_sql(true).trim_matches('\'').to_string()),
    }
}

fn my_message(e: &mysql_async::Error) -> String {
    match e {
        mysql_async::Error::Server(s) => s.message.clone(),
        other => other.to_string(),
    }
}

impl DbClient for MyClient {
    fn engine(&self) -> DbEngine {
        DbEngine::Mysql
    }

    fn read(&mut self, sql: &str, params: &[Option<String>]) -> Result<DbRows, SourceError> {
        use mysql_async::prelude::Queryable;
        let sql = with_params(DbEngine::Mysql, sql, params);
        let rt = &self.rt;
        let conn = self.conn.as_mut().ok_or_else(|| SourceError::retry("The database connection is closed."))?;
        rt.block_on(async {
            let err = |e: mysql_async::Error| SourceError::retry(my_message(&e));
            conn.query_drop("start transaction read only").await.map_err(err)?;
            let run = async {
                let mut r = conn.query_iter(sql.as_str()).await?;
                let columns: Vec<String> = r.columns_ref().iter().map(|c| c.name_str().into_owned()).collect();
                let mut rows = Vec::new();
                while let Some(row) = r.next().await? {
                    rows.push(row.unwrap().into_iter().map(my_text).collect());
                }
                drop(r);
                Ok::<_, mysql_async::Error>(DbRows { columns, rows })
            };
            match run.await {
                Ok(r) => {
                    conn.query_drop("commit").await.map_err(err)?;
                    Ok(r)
                }
                Err(e) => {
                    let _ = conn.query_drop("rollback").await;
                    Err(err(e))
                }
            }
        })
    }

    fn stream(&mut self, sql: &str, skip: u64, page: u64, each: &mut dyn FnMut(DbRows) -> Result<(), SourceError>) -> Result<(), SourceError> {
        use mysql_async::prelude::Queryable;
        let rt = &self.rt;
        let conn = self.conn.as_mut().ok_or_else(|| SourceError::retry("The database connection is closed."))?;
        rt.block_on(async {
            let err = |e: mysql_async::Error| SourceError::retry(my_message(&e));
            conn.query_drop("start transaction read only").await.map_err(err)?;
            let run = async {
                let mut r = conn.query_iter(sql).await.map_err(err)?;
                let columns: Vec<String> = r.columns_ref().iter().map(|c| c.name_str().into_owned()).collect();
                let mut left = skip;
                let mut batch: Vec<Vec<Option<String>>> = Vec::new();
                while let Some(row) = r.next().await.map_err(err)? {
                    if left > 0 {
                        left -= 1;
                        continue;
                    }
                    batch.push(row.unwrap().into_iter().map(my_text).collect());
                    if batch.len() as u64 >= page {
                        each(DbRows { columns: columns.clone(), rows: std::mem::take(&mut batch) })?;
                    }
                }
                if !batch.is_empty() {
                    each(DbRows { columns, rows: batch })?;
                }
                Ok::<_, SourceError>(())
            };
            let out = run.await;
            let _ = conn.query_drop(if out.is_ok() { "commit" } else { "rollback" }).await;
            out
        })
    }

    fn close(&mut self) {
        if let Some(c) = self.conn.take() {
            let _ = self.rt.block_on(c.disconnect());
        }
    }
}

pub fn connect_mysql(c: &DbConnectionInfo, password: &str) -> Result<Box<dyn DbClient>, SourceError> {
    use mysql_async::prelude::Queryable;
    let rt = runtime()?;
    let mut opts = mysql_async::OptsBuilder::default()
        .ip_or_hostname(c.host.clone())
        .tcp_port(c.port)
        .user(Some(c.user.clone()))
        .pass(Some(password.to_string()))
        .db_name(Some(c.database.clone()));
    if c.ssl != SslMode::Off {
        let verify = c.ssl == SslMode::Verify;
        opts = opts.ssl_opts(Some(mysql_async::SslOpts::default().with_danger_accept_invalid_certs(!verify).with_danger_skip_domain_validation(!verify)));
    }
    let conn = rt.block_on(async {
        let fail = |code: Option<&str>, msg: String| SourceError::retry(connect_error(code, &msg, c));
        let mut conn = match tokio::time::timeout(Duration::from_secs(15), mysql_async::Conn::new(opts)).await {
            Err(_) => return Err(fail(Some("ETIMEDOUT"), "connect ETIMEDOUT".into())),
            Ok(Err(e)) => {
                let code = match &e {
                    mysql_async::Error::Io(_) => io_code(&e),
                    mysql_async::Error::Server(s) if s.code == 1045 => Some("ER_ACCESS_DENIED_ERROR"),
                    mysql_async::Error::Server(s) if s.code == 1049 => Some("ER_BAD_DB_ERROR"),
                    _ => None,
                };
                return Err(fail(code, my_message(&e)));
            }
            Ok(Ok(conn)) => conn,
        };
        conn.query_drop("set session transaction read only").await.map_err(|e| SourceError::retry(my_message(&e)))?;
        Ok(conn)
    })?;
    Ok(Box::new(MyClient { rt, conn: Some(conn) }))
}

/// connectError(): a connection error, said plainly. `code` is Node's error code or the driver's (ECONNREFUSED,
/// ENOTFOUND, ETIMEDOUT, 28P01, ER_ACCESS_DENIED_ERROR...), `msg` the driver's message.
pub fn connect_error(code: Option<&str>, msg: &str, c: &DbConnectionInfo) -> String {
    let both = format!("{msg}{}", code.unwrap_or(""));
    let re = |p: &str| Regex::new(&format!("(?i){p}")).unwrap();
    match code {
        Some("ECONNREFUSED") => return format!("Nothing answered at {}:{}. Check the host and port, and that {} is running.", c.host, c.port, c.engine.label()),
        Some("ENOTFOUND") | Some("EAI_AGAIN") => return format!("The host {} wasn't found.", c.host),
        _ => {}
    }
    if code == Some("ETIMEDOUT") || re("timeout").is_match(msg) {
        return format!("{}:{} didn't answer in time. Check the host, port and any firewall.", c.host, c.port);
    }
    if re("password authentication failed|Access denied|28P01|ER_ACCESS_DENIED").is_match(&both) {
        return format!("{} refused the user {} with that password.", c.engine.label(), c.user);
    }
    if re("does not exist|Unknown database|ER_BAD_DB_ERROR").is_match(&both) {
        return format!("The database {} isn't on that server.", c.database);
    }
    if re(r"self[- ]signed|certificate|SSL|TLS").is_match(msg) {
        return format!("The secure connection failed ({msg}). If the server uses its own certificate, choose \"Encrypted, don't check the certificate\".");
    }
    format!("Couldn't connect: {msg}")
}

/// connectDb(): a read-only client for the connection's engine.
pub fn connect_db(c: &DbConnectionInfo, password: &str) -> Result<Box<dyn DbClient>, SourceError> {
    match c.engine {
        DbEngine::Postgres => connect_postgres(c, password),
        DbEngine::Mysql => connect_mysql(c, password),
    }
}

// ---------------------------------------------------------------- tables and queries

/// A table a connection can read.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DbTable {
    pub schema: Option<String>,
    pub name: String,
    pub rows: Option<f64>,
    pub label: String,
}

fn qpg(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

fn qmy(s: &str) -> String {
    format!("`{}`", s.replace('`', "``"))
}

pub fn quote_name(engine: DbEngine, s: &str) -> String {
    match engine {
        DbEngine::Postgres => qpg(s),
        DbEngine::Mysql => qmy(s),
    }
}

pub fn relation(engine: DbEngine, t: &TableRef) -> String {
    match &t.schema {
        Some(s) if !s.is_empty() => format!("{}.{}", quote_name(engine, s), quote_name(engine, &t.name)),
        _ => quote_name(engine, &t.name),
    }
}

fn number(v: &Option<String>) -> Option<f64> {
    v.as_ref().map(|s| s.trim().parse().unwrap_or(f64::NAN))
}

pub fn list_tables(c: &mut dyn DbClient) -> Result<Vec<DbTable>, SourceError> {
    if c.engine() == DbEngine::Postgres {
        let r = c.read(
            r"select n.nspname, c.relname, case when c.reltuples < 0 then null else c.reltuples::bigint end
         from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname <> 'information_schema' and n.nspname not like 'pg\_%'
          and pg_catalog.has_table_privilege(c.oid, 'SELECT')
        order by n.nspname = 'public' desc, 1, 2 limit 5000",
            &[],
        )?;
        return Ok(r
            .rows
            .into_iter()
            .map(|row| {
                let schema = row.first().cloned().flatten().unwrap_or_default();
                let name = row.get(1).cloned().flatten().unwrap_or_default();
                let label = if schema == "public" { name.clone() } else { format!("{schema}.{name}") };
                DbTable { rows: number(row.get(2).unwrap_or(&None)), schema: Some(schema), name, label }
            })
            .collect());
    }
    let r = c.read("select TABLE_NAME, TABLE_ROWS from information_schema.TABLES where TABLE_SCHEMA = database() order by TABLE_NAME limit 5000", &[])?;
    Ok(r
        .rows
        .into_iter()
        .map(|row| {
            let name = row.first().cloned().flatten().unwrap_or_default();
            DbTable { schema: None, rows: number(row.get(1).unwrap_or(&None)), label: name.clone(), name }
        })
        .collect())
}

pub fn primary_key(c: &mut dyn DbClient, t: &TableRef) -> Result<Vec<String>, SourceError> {
    let r = if c.engine() == DbEngine::Postgres {
        c.read(
            "select a.attname from pg_catalog.pg_index i
         join pg_catalog.pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
        where i.indrelid = $1::regclass and i.indisprimary order by array_position(i.indkey::int2[], a.attnum)",
            &[Some(relation(DbEngine::Postgres, t))],
        )?
    } else {
        c.read(
            "select COLUMN_NAME from information_schema.KEY_COLUMN_USAGE where TABLE_SCHEMA = database() and TABLE_NAME = ? and CONSTRAINT_NAME = 'PRIMARY' order by ORDINAL_POSITION",
            &[Some(t.name.clone())],
        )?
    };
    Ok(r.rows.into_iter().map(|x| x.into_iter().next().flatten().unwrap_or_default()).collect())
}

const FORBIDDEN: &str = r"\b(insert|update|delete|merge|truncate|drop|alter|create|grant|revoke|into|outfile|dumpfile|for\s+(?:update|share|no\s+key\s+update|key\s+share)|lock\s+in\s+share\s+mode|pg_sleep\w*|sleep|benchmark|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|set_config|lo_import|lo_export|lo_\w+|pg_read_file|pg_read_binary_file|pg_ls_\w+|pg_stat_file|dblink\w*|nextval|setval|pg_advisory\w*|load_file|get_lock|release_lock|sys_exec|sys_eval)\b";

/// A JavaScript pattern, case-insensitive (the TypeScript's /…/i).
fn jsi(p: &str) -> Regex {
    Regex::new(&format!("(?i){}", js::translate(p))).unwrap()
}

/// Postgres dollar-quoted strings ($$…$$, $tag$…$tag$) as '' (the TypeScript's /\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g).
fn blank_dollar_quotes(s: &str) -> String {
    let tag = Regex::new(r"\$([A-Za-z_][0-9A-Za-z_]*)?\$").unwrap();
    let mut out = String::with_capacity(s.len());
    let mut at = 0;
    while let Some(m) = tag.find_at(s, at) {
        let close = &s[m.start()..m.end()];
        match s[m.end()..].find(close) {
            Some(end) => {
                out.push_str(&s[at..m.start()]);
                out.push_str("''");
                at = m.end() + end + close.len();
            }
            None => {
                // No closing tag from here: this $ isn't a string's start (the pattern tries the next $).
                out.push_str(&s[at..m.start() + 1]);
                at = m.start() + 1;
            }
        }
    }
    out.push_str(&s[at..]);
    out
}

/// checkReadQuery(): a custom query, checked: one SELECT (or WITH … SELECT) that only reads. Returns it without a
/// trailing semicolon.
pub fn check_read_query(sql: Option<&str>) -> Result<String, SourceError> {
    let q = js::trim(sql.unwrap_or(""));
    let q = Regex::new(&format!(";{}*$", js::WS_CLASS)).unwrap().replace(q, "");
    let q = js::trim(&q).to_string();
    if q.is_empty() {
        return Err(SourceError::new("Write a SELECT query."));
    }
    if js::len16(&q) > 10_000 {
        return Err(SourceError::new("The query can be at most 10,000 characters."));
    }
    // Comments, strings and quoted names are blanked first, so words inside them don't count.
    let bare = js::re(r"--[^\n]*").replace_all(&q, " ").into_owned();
    let bare = Regex::new(r"/\*[\s\S]*?\*/").unwrap().replace_all(&bare, " ").into_owned();
    let bare = blank_dollar_quotes(&bare);
    let bare = js::re(r"'(?:[^'\\]|\\.|'')*'").replace_all(&bare, "''").into_owned();
    let bare = Regex::new(r#""(?:[^"]|"")*""#).unwrap().replace_all(&bare, "\"\"").into_owned();
    let bare = Regex::new(r"`(?:[^`]|``)*`").unwrap().replace_all(&bare, "``").into_owned();
    if bare.contains(';') {
        return Err(SourceError::new("Use one query only."));
    }
    if !jsi(r"^[\s(]*(select|with|values|table)\b").is_match(&bare) {
        return Err(SourceError::new("Only SELECT queries can be used."));
    }
    if let Some(bad) = jsi(FORBIDDEN).find(&bare) {
        let word = js::re(r"\s+").replace_all(bad.as_str(), " ");
        return Err(SourceError::new(format!("Only queries that read can be used (\"{word}\" isn't allowed).")));
    }
    Ok(q)
}

/// A table or a custom query to read.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DbSource {
    pub table: Option<TableRef>,
    pub query: Option<String>,
}

pub fn source_sql(engine: DbEngine, src: &DbSource) -> Result<String, SourceError> {
    if let Some(t) = &src.table {
        return Ok(format!("select * from {}", relation(engine, t)));
    }
    Ok(format!("select * from ({}) as climbos_query", check_read_query(src.query.as_deref())?))
}

/// dbPreview(): a table's or query's columns and up to five rows.
pub fn db_preview(c: &mut dyn DbClient, src: &DbSource) -> Result<DbRows, SourceError> {
    let sql = format!("{} limit 5", source_sql(c.engine(), src)?);
    c.read(&sql, &[])
}

/// What db_chunks reads and where it starts.
#[derive(Clone, Debug)]
pub struct DbChunkOptions {
    pub source: DbSource,
    pub width: usize,
    pub cursor: SourceCursor,
    pub chunk_bytes: u64,
    pub first_index: u64,
    /// Rows per page (None: up to 5,000, smaller when chunks are small).
    pub page: Option<u64>,
}

/// dbChunks(): the rows of a table or query as CSV chunks without a header, handed to `sink` (None from `sink`
/// stops the reading). Uses the primary key when the table has one (the cursor saves the last key), else a
/// cursor/stream that skips `cursor.rows` rows already taken.
pub fn db_chunks(c: &mut dyn DbClient, dir: &Path, opts: &DbChunkOptions, aborted: &dyn Fn() -> bool, sink: &mut dyn FnMut(Chunk) -> Result<(), SourceError>) -> Result<(), SourceError> {
    // Pages of up to 5,000 rows (smaller when chunks are small, so a chunk never waits on a page much bigger than itself).
    let page = opts.page.unwrap_or_else(|| (opts.chunk_bytes / 200).clamp(50, 5000));
    let mut out = ChunkWriter::new(dir, opts.first_index);
    let mut taken = opts.cursor.rows.unwrap_or(0);
    let mut key = opts.cursor.key.clone();
    let pk = match &opts.source.table {
        Some(t) => primary_key(c, t)?,
        None => Vec::new(),
    };
    let w = |e: String| SourceError::retry(e);
    let emit = |out: &mut ChunkWriter, taken: u64, key: &Option<Vec<Option<String>>>| -> Result<Option<Chunk>, SourceError> {
        Ok(out.close_chunk().map_err(w)?.map(|(file, parallel)| Chunk {
            file,
            format: Some("csv".into()),
            header: false,
            parallel,
            bytes_done: taken,
            next: SourceCursor { key: key.clone(), rows: Some(taken), ..Default::default() },
            columns: None,
        }))
    };
    let result = (|| -> Result<(), SourceError> {
        match (&opts.source.table, pk.is_empty()) {
            (Some(t), false) => {
                let engine = c.engine();
                let rel = relation(engine, t);
                let cols = pk.iter().map(|k| quote_name(engine, k)).collect::<Vec<_>>().join(", ");
                let ph = |i: usize| if engine == DbEngine::Postgres { format!("${}", i + 1) } else { "?".to_string() };
                loop {
                    if aborted() {
                        return Ok(());
                    }
                    let wh = if key.is_some() { format!("where ({cols}) > ({})", (0..pk.len()).map(ph).collect::<Vec<_>>().join(", ")) } else { String::new() };
                    let r = c.read(&format!("select * from {rel} {wh} order by {cols} limit {page}"), key.as_deref().unwrap_or(&[]))?;
                    let at: Vec<Option<usize>> = pk.iter().map(|k| r.columns.iter().position(|x| x == k)).collect();
                    if at.iter().any(Option::is_none) {
                        return Err(SourceError::new("The table's primary key columns weren't in its rows."));
                    }
                    for row in &r.rows {
                        out.row(row, opts.width).map_err(w)?;
                    }
                    if let Some(last) = r.rows.last() {
                        key = Some(at.iter().map(|i| last.get(i.unwrap()).cloned().flatten()).collect());
                        taken += r.rows.len() as u64;
                    }
                    if out.size() >= opts.chunk_bytes {
                        if let Some(ch) = emit(&mut out, taken, &key)? {
                            sink(ch)?;
                        }
                    }
                    if (r.rows.len() as u64) < page {
                        break;
                    }
                }
            }
            _ => {
                let sql = source_sql(c.engine(), &opts.source)?;
                let mut stopped = false;
                c.stream(&sql, taken, page, &mut |r: DbRows| {
                    if aborted() {
                        stopped = true;
                        return Err(SourceError::retry("stopped"));
                    }
                    for row in &r.rows {
                        out.row(row, opts.width).map_err(w)?;
                    }
                    taken += r.rows.len() as u64;
                    if out.size() >= opts.chunk_bytes {
                        if let Some(ch) = emit(&mut out, taken, &key)? {
                            sink(ch)?;
                        }
                    }
                    Ok(())
                })
                .or_else(|e| if stopped { Ok(()) } else { Err(e) })?;
                if stopped {
                    return Ok(());
                }
            }
        }
        if let Some(ch) = emit(&mut out, taken, &key)? {
            sink(ch)?;
        }
        Ok(())
    })();
    let _ = out.close();
    result
}

/// db_chunks into an opened source's sink (OpenedSource::spawn), stopping when the import closes it.
pub fn db_chunks_to(c: &mut dyn DbClient, dir: &Path, opts: &DbChunkOptions, sink: &SourceSink) -> Result<(), SourceError> {
    db_chunks(c, dir, opts, &|| sink.aborted(), &mut |ch| sink.send(ch))
}

#[cfg(test)]
mod tests;
