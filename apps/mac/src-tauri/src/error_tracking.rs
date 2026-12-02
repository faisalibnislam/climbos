//! Error tracking (Sentry) for climbOS's Rust side: it replaces the engine's `@sentry/node` set-up
//! (src/engine/error-tracking.ts) with the same project, environment and release, baked in at build time (build.rs,
//! from the same sources as scripts/error-tracking-config.mjs). With no DSN nothing is set up or sent.
//!
//! Every report is scrubbed exactly as the web app's are (apps/web/src/lib/error-tracking.ts): no emails, secrets
//! (values under keys that look secret), headers other than user agent, content type and language, request bodies,
//! cookies, query strings, stack-frame variables or home folder names. The machine's name is "mac".
//!
//! What is reported: panics, and what other code hands to `report_error` / `report_problem` (jobs that have used
//! up their attempts, a helper that stopped on its own). Errors only: no performance tracing.
//!
//! Reports go out through the reqwest 0.12 client already in the app (`Http` below), on a thread of their own.

use std::collections::BTreeMap;
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use regex::Regex;
use sentry::protocol::{Breadcrumb, Context, Event, Frame, Map, Value};
use sentry::{ClientOptions, Envelope, Transport, TransportFactory, TransportOptions};

/// Baked in by build.rs.
const DSN: &str = env!("CLIMBOS_BAKED_SENTRY_DSN");
const ENVIRONMENT: &str = env!("CLIMBOS_BAKED_SENTRY_ENVIRONMENT");
const RELEASE: &str = env!("CLIMBOS_BAKED_SENTRY_RELEASE");

const REDACTED: &str = "[redacted]";
const KEEP_HEADERS: [&str; 3] = ["user-agent", "content-type", "accept-language"];

struct Patterns {
    email: Regex,
    url_credentials: Regex,
    url_query: Regex,
    home_dir: Regex,
    secret_key: Regex,
}

fn patterns() -> &'static Patterns {
    static P: OnceLock<Patterns> = OnceLock::new();
    P.get_or_init(|| Patterns {
        email: Regex::new(r"(?i)[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}").unwrap(),
        url_credentials: Regex::new(r"(?i)(\b[a-z][a-z0-9+.-]*://)[^/\s:@]+(:[^/\s@]*)?@").unwrap(),
        // A path or URL (any token with a slash) followed by a query string.
        url_query: Regex::new(r#"([^\s?#"'<>]*/[^\s?#"'<>]*)\?[^\s#"'<>]*"#).unwrap(),
        // A macOS or Linux home folder, which carries the person's account name (the web's `(?=\/)` lookahead,
        // written as a match of the slash that is put back).
        home_dir: Regex::new(r#"/(?:Users|home)/[^/\s"'<>]+/"#).unwrap(),
        secret_key: Regex::new(r"(?i)pass(word)?|secret|token|api[-_]?key|apikey|auth|cookie|session|credential|private|database_?url|connection_?string|dsn|email").unwrap(),
    })
}

fn without_home(s: &str) -> String {
    patterns().home_dir.replace_all(s, "~/").into_owned()
}

/// Removes emails, credentials in URLs, query strings and home folder names from free text.
pub fn scrub_text(s: &str) -> String {
    let p = patterns();
    let s = p.url_credentials.replace_all(s, format!("${{1}}{REDACTED}@").as_str()).into_owned();
    let s = p.url_query.replace_all(&s, "$1").into_owned();
    let s = p.email.replace_all(&s, "[email]").into_owned();
    without_home(&s)
}

/// Drops the query string and fragment of a URL.
pub fn strip_query(url: &str) -> String {
    let cut = url.find(['?', '#']).unwrap_or(url.len());
    scrub_text(&url[..cut])
}

fn secret_key(k: &str) -> bool {
    patterns().secret_key.is_match(k)
}

fn scrub_deep(value: &Value, depth: usize) -> Value {
    if depth > 8 {
        return Value::String("[deep]".into());
    }
    match value {
        Value::String(s) => Value::String(scrub_text(s)),
        Value::Array(a) => Value::Array(a.iter().map(|v| scrub_deep(v, depth + 1)).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), if secret_key(k) { Value::String(REDACTED.into()) } else { scrub_deep(v, depth + 1) })).collect()),
        other => other.clone(),
    }
}

fn scrub_map(m: &Map<String, Value>) -> Map<String, Value> {
    m.iter().map(|(k, v)| (k.clone(), if secret_key(k) { Value::String(REDACTED.into()) } else { scrub_deep(v, 1) })).collect()
}

pub fn scrub_breadcrumb(mut b: Breadcrumb) -> Breadcrumb {
    b.message = b.message.map(|m| scrub_text(&m));
    b.data = b
        .data
        .iter()
        .map(|(k, v)| {
            let out = if secret_key(k) {
                Value::String(REDACTED.into())
            } else if let (Value::String(s), "url" | "from" | "to") = (v, k.as_str()) {
                Value::String(strip_query(s))
            } else {
                scrub_deep(v, 1)
            };
            (k.clone(), out)
        })
        .collect();
    b
}

/// Local variables in stack frames can hold anything, so they never leave; file paths lose the home folder name.
fn without_vars(mut f: Frame) -> Frame {
    f.vars = BTreeMap::new();
    f.filename = f.filename.map(|p| without_home(&p));
    f.abs_path = f.abs_path.map(|p| without_home(&p));
    f
}

/// Contexts are typed in the Rust client: each is scrubbed as JSON and read back (one that no longer reads, or that
/// sits under a secret-looking name, is dropped).
fn scrub_contexts(contexts: Map<String, Context>) -> Map<String, Context> {
    contexts
        .into_iter()
        .filter(|(k, _)| !secret_key(k))
        .filter_map(|(k, c)| {
            let v = serde_json::to_value(&c).ok()?;
            let scrubbed = scrub_deep(&v, 1);
            serde_json::from_value::<Context>(scrubbed).ok().map(|c| (k, c))
        })
        .collect()
}

pub fn scrub_event(mut e: Event<'static>) -> Event<'static> {
    e.message = e.message.map(|m| scrub_text(&m));
    e.transaction = e.transaction.map(|t| strip_query(&t));
    e.user = e.user.map(|u| sentry::User { id: u.id, ..Default::default() });
    if let Some(r) = e.request.as_mut() {
        r.cookies = None;
        r.data = None;
        r.query_string = None;
        r.env = BTreeMap::new();
        r.url = r.url.as_ref().and_then(|u| url::Url::parse(&strip_query(u.as_str())).ok());
        r.headers.retain(|k, _| KEEP_HEADERS.contains(&k.to_ascii_lowercase().as_str()));
    }
    for v in e.exception.values.iter_mut() {
        v.value = v.value.as_ref().map(|s| scrub_text(s));
        if let Some(st) = v.stacktrace.as_mut() {
            st.frames = std::mem::take(&mut st.frames).into_iter().map(without_vars).collect();
        }
    }
    for t in e.threads.values.iter_mut() {
        if let Some(st) = t.stacktrace.as_mut() {
            st.frames = std::mem::take(&mut st.frames).into_iter().map(without_vars).collect();
        }
    }
    e.breadcrumbs.values = std::mem::take(&mut e.breadcrumbs.values).into_iter().map(scrub_breadcrumb).collect();
    e.extra = scrub_map(&e.extra);
    e.contexts = scrub_contexts(std::mem::take(&mut e.contexts));
    e.tags = e.tags.iter().map(|(k, v)| (k.clone(), if secret_key(k) { REDACTED.to_string() } else { scrub_text(v) })).collect();
    // The machine's name stays on this Mac.
    e.server_name = Some("mac".into());
    e
}

// ---------------------------------------------------------------- transport

/// Sends envelopes with the app's reqwest client, one at a time, from a thread of its own. A full queue drops the
/// newest report rather than holding up the code that reported it.
struct Http {
    queue: Mutex<Option<SyncSender<Job>>>,
}

enum Job {
    Send(Box<Envelope>),
    Flush(SyncSender<()>),
}

impl Http {
    fn new(options: TransportOptions) -> Http {
        let (tx, rx) = sync_channel::<Job>(30);
        let url = options.dsn.envelope_api_url().to_string();
        let auth = options.dsn.to_auth(Some(&options.user_agent)).to_string();
        let agent = options.user_agent.to_string();
        let _ = std::thread::Builder::new().name("error-tracking".into()).spawn(move || Http::run(rx, &url, &auth, &agent));
        Http { queue: Mutex::new(Some(tx)) }
    }

    fn run(rx: Receiver<Job>, url: &str, auth: &str, agent: &str) {
        let Ok(client) = reqwest::blocking::Client::builder().timeout(Duration::from_secs(15)).user_agent(agent).build() else { return };
        for job in rx {
            match job {
                Job::Send(envelope) => {
                    let mut body = Vec::new();
                    if envelope.to_writer(&mut body).is_err() {
                        continue;
                    }
                    // A report that can't be sent is dropped: error tracking never retries or piles up.
                    let _ = client.post(url).header("X-Sentry-Auth", auth).header("Content-Type", "application/x-sentry-envelope").body(body).send();
                }
                Job::Flush(done) => {
                    let _ = done.send(());
                }
            }
        }
    }
}

impl Transport for Http {
    fn send_envelope(&self, envelope: Envelope) {
        if let Some(tx) = self.queue.lock().unwrap().as_ref() {
            let _ = tx.try_send(Job::Send(Box::new(envelope)));
        }
    }

    fn flush(&self, timeout: Duration) -> bool {
        let Some(tx) = self.queue.lock().unwrap().clone() else { return true };
        let (done_tx, done_rx) = sync_channel(1);
        if tx.send_timeout_compat(Job::Flush(done_tx), timeout).is_err() {
            return false;
        }
        done_rx.recv_timeout(timeout).is_ok()
    }

    fn shutdown(&self, timeout: Duration) -> bool {
        let ok = self.flush(timeout);
        self.queue.lock().unwrap().take();
        ok
    }
}

/// `SyncSender` has no `send_timeout` on stable: a try, then one short wait.
trait SendTimeout {
    fn send_timeout_compat(&self, job: Job, timeout: Duration) -> Result<(), ()>;
}

impl SendTimeout for SyncSender<Job> {
    fn send_timeout_compat(&self, job: Job, timeout: Duration) -> Result<(), ()> {
        match self.try_send(job) {
            Ok(()) => Ok(()),
            Err(std::sync::mpsc::TrySendError::Full(job)) => {
                std::thread::sleep(timeout.min(Duration::from_millis(200)));
                self.try_send(job).map_err(|_| ())
            }
            Err(_) => Err(()),
        }
    }
}

struct HttpFactory;

impl TransportFactory for HttpFactory {
    fn create_transport_with_options(&self, options: TransportOptions) -> Arc<dyn Transport> {
        Arc::new(Http::new(options))
    }
}

// ---------------------------------------------------------------- the API

static GUARD: OnceLock<sentry::ClientInitGuard> = OnceLock::new();

/// Whether this build reports errors (a DSN was baked in).
pub fn on() -> bool {
    !DSN.is_empty()
}

/// The options every report goes out with (also what tests check).
fn options(dsn: &str) -> ClientOptions {
    // Errors only: no performance tracing (the default rate, 0, is set again so it stays that way).
    let mut o = ClientOptions::default().traces_sample_rate(0.0);
    o.dsn = dsn.parse().ok();
    o.release = (!RELEASE.ends_with('@')).then(|| RELEASE.into());
    o.environment = Some(if ENVIRONMENT.is_empty() { "production" } else { ENVIRONMENT }.into());
    o.server_name = Some("mac".into());
    o.send_default_pii = false;
    o.attach_stacktrace = false;
    o.before_send = Some(Arc::new(|e| Some(scrub_event(e))));
    o.before_breadcrumb = Some(Arc::new(|b| Some(scrub_breadcrumb(b))));
    o.transport = Some(Arc::new(HttpFactory));
    o
}

/// Starts error tracking (panics are reported from then on); does nothing without a DSN or when already started.
pub fn start() {
    if !on() || GUARD.get().is_some() {
        return;
    }
    let guard = sentry::init(options(DSN));
    sentry::configure_scope(|scope| {
        scope.set_tag("app", "mac");
        scope.set_tag("process", "engine");
    });
    let _ = GUARD.set(guard);
}

#[allow(dead_code)]
fn with_tags(tags: &[(&str, String)], f: impl FnOnce()) {
    sentry::with_scope(
        |scope| {
            for (k, v) in tags {
                scope.set_tag(k, v);
            }
        },
        f,
    );
}

/// Reports an error with a little context (tags only: short, non-personal values). For the Rust job runner and helpers.
#[allow(dead_code)]
pub fn report_error(error: &(dyn std::error::Error + 'static), tags: &[(&str, String)]) {
    if GUARD.get().is_none() {
        return;
    }
    with_tags(tags, || {
        sentry::capture_error(error);
    });
}

/// Reports something that went wrong without an error value, titled "Problem: <message>" as the engine's were.
#[allow(dead_code)]
pub fn report_problem(message: &str, tags: &[(&str, String)]) {
    if GUARD.get().is_none() {
        return;
    }
    with_tags(tags, || {
        let mut event = Event::new();
        event.level = sentry::Level::Error;
        event.exception.values.push(sentry::protocol::Exception { ty: "Problem".into(), value: Some(message.to_string()), ..Default::default() });
        sentry::capture_event(event);
    });
}

/// Sends what is queued before the app exits.
pub fn flush(timeout: Duration) {
    if let Some(client) = GUARD.get().and_then(|_| sentry::Hub::current().client()) {
        client.flush(Some(timeout));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sentry::protocol::{Exception, Request, Stacktrace, User};

    // The same cases as apps/web/src/lib/error-tracking.test.ts.
    #[test]
    fn text_loses_emails_credentials_queries_and_home_folders() {
        assert_eq!(scrub_text("mail jane.doe@example.com now"), "mail [email] now");
        assert_eq!(scrub_text("postgres://admin:hunter2@db.example.com/x"), "postgres://[redacted]@db.example.com/x");
        assert_eq!(scrub_text("GET /api/leads?email=a@b.co&token=x failed"), "GET /api/leads failed");
        assert_eq!(scrub_text("at /Users/faisal/Library/x.js:1"), "at ~/Library/x.js:1");
        assert_eq!(scrub_text("at /home/jane/app/x.js"), "at ~/app/x.js");
        assert_eq!(strip_query("https://climbos.app/app/x?y=1#z"), "https://climbos.app/app/x");
    }

    #[test]
    fn events_keep_nothing_personal() {
        let mut e = Event::new();
        e.message = Some("failed for jane@example.com".into());
        e.user = Some(User { id: Some("u1".into()), email: Some("jane@example.com".into()), ..Default::default() });
        e.request = Some(Request {
            url: Some("https://climbos.app/app?code=secret".parse().unwrap()),
            cookies: Some("sid=1".into()),
            data: Some("{}".into()),
            query_string: Some("code=secret".into()),
            headers: [("Authorization".to_string(), "Bearer x".to_string()), ("User-Agent".to_string(), "climbOS".to_string())].into_iter().collect(),
            ..Default::default()
        });
        let mut frame = Frame { filename: Some("/Users/jane/x.rs".into()), abs_path: Some("/Users/jane/src/x.rs".into()), ..Default::default() };
        frame.vars.insert("password".into(), "hunter2".into());
        e.exception.values.push(Exception { ty: "Error".into(), value: Some("bad /Users/jane/file?x=1".into()), stacktrace: Some(Stacktrace { frames: vec![frame], ..Default::default() }), ..Default::default() });
        e.extra.insert("api_key".into(), "k".into());
        e.extra.insert("note".into(), "from jane@example.com".into());
        e.tags.insert("session".into(), "abc".into());
        e.tags.insert("job".into(), "enrich".into());
        e.server_name = Some("Janes-MacBook-Pro".into());
        let mut b = Breadcrumb { message: Some("to jane@example.com".into()), ..Default::default() };
        b.data.insert("url".into(), "https://x.example/a?b=c".into());
        b.data.insert("token".into(), "t".into());
        e.breadcrumbs.values.push(b);

        let s = scrub_event(e);
        assert_eq!(s.message.as_deref(), Some("failed for [email]"));
        let user = s.user.unwrap();
        assert_eq!(user.id.as_deref(), Some("u1"));
        assert!(user.email.is_none());
        let r = s.request.unwrap();
        assert!(r.cookies.is_none() && r.data.is_none() && r.query_string.is_none());
        assert_eq!(r.url.unwrap().as_str(), "https://climbos.app/app");
        assert_eq!(r.headers.keys().collect::<Vec<_>>(), vec!["User-Agent"]);
        let ex = &s.exception.values[0];
        assert_eq!(ex.value.as_deref(), Some("bad ~/file"));
        let f = &ex.stacktrace.as_ref().unwrap().frames[0];
        assert!(f.vars.is_empty());
        assert_eq!(f.filename.as_deref(), Some("~/x.rs"));
        assert_eq!(f.abs_path.as_deref(), Some("~/src/x.rs"));
        assert_eq!(s.extra["api_key"], "[redacted]");
        assert_eq!(s.extra["note"], "from [email]");
        assert_eq!(s.tags["session"], "[redacted]");
        assert_eq!(s.tags["job"], "enrich");
        assert_eq!(s.server_name.as_deref(), Some("mac"));
        let b = &s.breadcrumbs.values[0];
        assert_eq!(b.message.as_deref(), Some("to [email]"));
        assert_eq!(b.data["url"], "https://x.example/a");
        assert_eq!(b.data["token"], "[redacted]");
    }

    #[test]
    fn options_report_errors_only_as_mac() {
        let o = options("https://public@errors.example.com/1");
        assert_eq!(o.server_name.as_deref(), Some("mac"));
        assert!(!o.send_default_pii);
        assert!(o.dsn.is_some());
        assert!(o.environment.is_some());
    }
}
