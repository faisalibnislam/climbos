use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::protocol::{self, Session};
use super::tools::{Fut, ToolHost};
use super::*;
use crate::api::{ApiError, Ctx};
use crate::db::testing::TempCluster;

fn block<F: std::future::Future>(f: F) -> F::Output {
    tauri::async_runtime::block_on(f)
}

fn scratch(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("climbos-mcp-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

// ------------------------------------------------------------------------------------------------ protocol

/// A host with no database: answers `allowed` as told and fails every call.
struct Fake {
    allowed: Result<(), String>,
}

impl ToolHost for Fake {
    fn allowed(&self) -> Fut<'_, Result<(), String>> {
        let a = self.allowed.clone();
        Box::pin(async move { a })
    }
    fn workspace(&self) -> &str {
        "00000000-0000-0000-0000-000000000001"
    }
    fn query(&self, _: &str, _: Vec<Value>) -> Fut<'_, Result<Vec<Value>, ApiError>> {
        Box::pin(async { Err(ApiError::message(503, "no database")) })
    }
    fn rpc(&self, _: &str, _: Map<String, Value>) -> Fut<'_, Result<Value, ApiError>> {
        Box::pin(async { Err(ApiError::message(503, "no database")) })
    }
}

fn ask(s: &mut Session, host: &dyn ToolHost, msg: Value) -> Option<Value> {
    block(protocol::handle(s, msg, host))
}

fn modern(method: &str, id: i64, extra: Value) -> Value {
    let mut params = json!({ "_meta": { "io.modelcontextprotocol/protocolVersion": protocol::MODERN, "io.modelcontextprotocol/clientInfo": { "name": "t", "version": "1" }, "io.modelcontextprotocol/clientCapabilities": {} } });
    if let Value::Object(e) = extra {
        for (k, v) in e {
            params[k] = v;
        }
    }
    json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
}

#[test]
fn legacy_clients_initialize_and_list_tools() {
    let host = Fake { allowed: Ok(()) };
    let mut s = Session::default();
    let r = ask(&mut s, &host, json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "claude-ai", "version": "0.1" } } })).unwrap();
    assert_eq!(r["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(r["result"]["serverInfo"]["name"], "climbos");
    assert!(r["result"]["capabilities"]["tools"].is_object());
    assert!(r["result"]["instructions"].as_str().unwrap().contains("approval"));
    // An unknown older version gets our newest legacy one.
    let mut s2 = Session::default();
    let r = ask(&mut s2, &host, json!({ "jsonrpc": "2.0", "id": "a", "method": "initialize", "params": { "protocolVersion": "2099-01-01" } })).unwrap();
    assert_eq!(r["result"]["protocolVersion"], protocol::LEGACY[0]);
    assert_eq!(r["id"], "a");
    // Notifications get no answer.
    assert!(ask(&mut s, &host, json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).is_none());
    let r = ask(&mut s, &host, json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" })).unwrap();
    let names: Vec<&str> = r["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    for want in ["search_people", "search_companies", "search_directory", "get_person", "get_company", "get_deal", "add_to_leads", "add_to_list", "create_task", "add_note", "list_campaigns", "list_replies", "draft_reply", "send_reply", "request_campaign_approval", "enrich"] {
        assert!(names.contains(&want), "{want} missing");
    }
    assert!(r["result"].get("resultType").is_none(), "legacy results have no resultType");
    // Every tool has an object schema and no tool takes a key or password.
    for t in r["result"]["tools"].as_array().unwrap() {
        assert_eq!(t["inputSchema"]["type"], "object");
        let text = t["inputSchema"].to_string().to_lowercase();
        assert!(!text.contains("api_key") && !text.contains("password") && !text.contains("token"), "{}", t["name"]);
    }
    let r = ask(&mut s, &host, json!({ "jsonrpc": "2.0", "id": 3, "method": "ping" })).unwrap();
    assert_eq!(r["result"], json!({}));
}

#[test]
fn modern_clients_discover_and_get_version_errors() {
    let host = Fake { allowed: Ok(()) };
    let mut s = Session::default();
    let r = ask(&mut s, &host, modern("server/discover", 1, json!({}))).unwrap();
    assert_eq!(r["result"]["resultType"], "complete");
    assert_eq!(r["result"]["supportedVersions"][0], protocol::MODERN);
    assert_eq!(r["result"]["_meta"]["io.modelcontextprotocol/serverInfo"]["name"], "climbos");
    let r = ask(&mut s, &host, modern("tools/list", 2, json!({}))).unwrap();
    assert_eq!(r["result"]["resultType"], "complete");
    assert!(r["result"]["tools"].as_array().unwrap().len() >= 16);
    // Another modern version: UnsupportedProtocolVersion with what we support.
    let mut m = modern("tools/list", 3, json!({}));
    m["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"] = json!("2027-01-01");
    let r = ask(&mut s, &host, m).unwrap();
    assert_eq!(r["error"]["code"], -32022);
    assert_eq!(r["error"]["data"]["requested"], "2027-01-01");
    assert!(r["error"]["data"]["supported"].as_array().unwrap().contains(&json!("2025-11-25")));
    // Unknown tool and unknown method.
    let r = ask(&mut s, &host, modern("tools/call", 4, json!({ "name": "delete_everything", "arguments": {} }))).unwrap();
    assert_eq!(r["error"]["code"], -32602);
    let r = ask(&mut s, &host, modern("resources/list", 5, json!({}))).unwrap();
    assert_eq!(r["error"]["code"], -32601);
    // Bad envelopes.
    let r = ask(&mut s, &host, json!({ "id": 6, "method": "ping" })).unwrap();
    assert_eq!(r["error"]["code"], -32600);
    assert!(ask(&mut s, &host, json!({ "jsonrpc": "2.0", "id": 7, "result": {} })).is_none(), "stray responses are ignored");
    // Tool input problems come back as tool errors the model can fix.
    let r = ask(&mut s, &host, modern("tools/call", 8, json!({ "name": "get_person", "arguments": { "id": "nope" } }))).unwrap();
    assert_eq!(r["result"]["isError"], true);
    assert!(r["result"]["content"][0]["text"].as_str().unwrap().contains("UUID"));
}

#[test]
fn a_connection_that_may_not_act_gets_a_protocol_error() {
    let host = Fake { allowed: Err(REVOKED_MESSAGE.into()) };
    let mut s = Session::default();
    for m in [modern("tools/list", 1, json!({})), modern("tools/call", 2, json!({ "name": "search_people", "arguments": {} }))] {
        let r = ask(&mut s, &host, m).unwrap();
        assert_eq!(r["error"]["code"], protocol::NOT_ALLOWED);
        assert_eq!(r["error"]["message"], REVOKED_MESSAGE);
    }
    // Discovery and initialize still answer, so Claude can show why.
    assert!(ask(&mut s, &host, modern("server/discover", 3, json!({}))).unwrap()["result"].is_object());
}

// ------------------------------------------------------------------------------------------------ transport

#[test]
fn the_server_listens_on_loopback_only() {
    let l = server::bind().unwrap();
    let addr = l.local_addr().unwrap();
    assert!(addr.ip().is_loopback(), "{addr}");
    assert_eq!(addr.ip().to_string(), "127.0.0.1");
    assert_ne!(addr.port(), 0);
}

#[test]
fn the_socket_refuses_anything_without_a_live_token() {
    let dir = scratch("sock");
    // No database: a malformed token is refused before any lookup.
    let engine = Engine { ctx: Arc::new(Ctx::new(dir, None, None)), router: None };
    let l = server::bind().unwrap();
    let port = l.local_addr().unwrap().port();
    std::thread::spawn(move || server::serve(l, engine));
    let talk = |first: &str| -> Option<String> {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s.write_all(first.as_bytes()).unwrap();
        let mut line = String::new();
        let n = BufReader::new(s).read_line(&mut line).unwrap_or(0);
        (n > 0).then_some(line)
    };
    // A browser's request: closed with nothing said.
    assert_eq!(talk("POST /mcp HTTP/1.1\r\nHost: localhost\r\n\r\n"), None);
    // A token that isn't one: refused with the reason.
    let r: Value = serde_json::from_str(&talk("{\"climbos_token\":\"cmcp_nope\"}\n").unwrap()).unwrap();
    assert_eq!(r["climbos"], "refused");
    assert_eq!(r["message"], REVOKED_MESSAGE);
}

#[test]
fn the_bridge_says_why_when_climbos_is_closed() {
    let dir = scratch("bridge");
    assert_eq!(bridge::connect(&dir, "cmcp_x").unwrap_err(), bridge::NOT_RUNNING);
    let r = bridge::offline_reply(r#"{"jsonrpc":"2.0","id":4,"method":"initialize","params":{}}"#, bridge::NOT_RUNNING).unwrap();
    assert_eq!(r["id"], 4);
    assert_eq!(r["error"]["code"], protocol::NOT_ALLOWED);
    assert!(bridge::offline_reply(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, "x").is_none());
    assert!(bridge::wanted(&["climbOS".into(), "mcp".into()]));
    assert!(!bridge::wanted(&["climbOS".into()]));
}

#[test]
fn tokens_and_snippets() {
    let t = tokens::new_token();
    assert!(tokens::well_formed(&t), "{t}");
    assert_ne!(t, tokens::new_token());
    assert_eq!(tokens::hash(&t).len(), 64);
    assert!(!tokens::well_formed("cmcp_short"));
    let (desktop, code) = routes::snippets("/Applications/climbOS.app/Contents/MacOS/climbOS", std::path::Path::new("/Users/a/Library/Application Support/app.climbos.climbOS"), &t);
    let d: Value = serde_json::from_str(&desktop).unwrap();
    assert_eq!(d["mcpServers"]["climbos"]["args"], json!(["mcp"]));
    assert_eq!(d["mcpServers"]["climbos"]["env"]["CLIMBOS_MCP_TOKEN"], json!(t));
    assert!(code.starts_with("claude mcp add climbos --scope user -e CLIMBOS_MCP_TOKEN="), "{code}");
    assert!(code.contains("'/Users/a/Library/Application Support/app.climbos.climbOS'"), "{code}");
    assert!(code.ends_with("-- /Applications/climbOS.app/Contents/MacOS/climbOS mcp"), "{code}");
    assert_eq!(routes::sh_quote("it's"), "'it'\\''s'");
}

// ------------------------------------------------------------------------------------------------ against the database

struct World {
    _cluster: TempCluster,
    owner_db: Arc<crate::db::Service>,
    ctx: Arc<Ctx>,
    ws: String,
    other_ws: String,
    owner: String,
    member: String,
    outsider: String,
}

fn owner_sql(w: &World, sql: &str, params: &[Value]) -> Vec<Value> {
    block(w.owner_db.query(&crate::db::QueryRequest { sql: sql.into(), params: params.to_vec(), ..Default::default() })).unwrap_or_else(|e| panic!("{sql}: {}", e.message)).rows
}

fn id(rows: Vec<Value>) -> String {
    rows[0]["id"].as_str().unwrap().to_string()
}

fn world(name: &str) -> Option<World> {
    let cluster = TempCluster::start()?;
    let (app, owner_db) = block(async {
        let app = cluster.service().await;
        let owner = crate::db::open_standalone(None, cluster.owner_target(), 2).await.expect("owner service");
        (app, owner)
    });
    let ctx = Arc::new(Ctx::new(scratch(name), None, Some(app)));
    let mut w = World { _cluster: cluster, owner_db, ctx, ws: String::new(), other_ws: String::new(), owner: String::new(), member: String::new(), outsider: String::new() };
    let user = |w: &World, email: &str| id(owner_sql(w, "insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id::text as id", &[json!(email)]));
    w.owner = user(&w, "owner@example.test");
    w.member = user(&w, "member@example.test");
    w.outsider = user(&w, "outsider@example.test");
    owner_sql(&w, "insert into public.team_members (user_id, role) values ($1::uuid, 'owner'), ($2::uuid, 'member')", &[json!(w.owner), json!(w.member)]);
    w.ws = id(owner_sql(&w, "insert into public.workspaces (name, slug, created_by) values ('Acme', 'acme', $1::uuid) returning id::text as id", &[json!(w.owner)]));
    w.other_ws = id(owner_sql(&w, "insert into public.workspaces (name, slug, created_by) values ('Other', 'other', $1::uuid) returning id::text as id", &[json!(w.owner)]));
    Some(w)
}

fn caller_of(w: &World, user: &str) -> Caller {
    let email = owner_sql(w, "select email from auth.users where id = $1::uuid", &[json!(user)])[0]["email"].as_str().unwrap().to_string();
    Caller::person(&auth::Person { id: user.into(), email, name: String::new() })
}

fn connect_as(w: &World, user: &str) -> (Conn, String) {
    let (tid, token) = block(tokens::create(&w.ctx, &w.ws, user, "Claude")).unwrap();
    let t = block(tokens::find(&w.ctx, &token)).unwrap().expect("live token");
    assert_eq!(t.id, tid);
    let engine = Engine { ctx: w.ctx.clone(), router: None };
    (block(Conn::open(engine, t)).unwrap(), token)
}

fn sign_in(w: &World, user: &str) {
    w.ctx.person.set(Some(auth::Person { id: user.into(), email: String::new(), name: String::new() }));
}

fn tool(conn: &Conn, name: &str, args: Value) -> Value {
    let mut s = Session::default();
    let r = block(protocol::handle(&mut s, modern("tools/call", 1, json!({ "name": name, "arguments": args })), conn)).unwrap();
    if let Some(e) = r.get("error") {
        return json!({ "protocol_error": e });
    }
    r["result"].clone()
}

fn enable(w: &World) {
    let r = block(crate::api::endpoints::admin::call_as(&w.ctx, &caller_of(w, &w.owner), "set_mcp_enabled", &[("ws", json!(w.ws)), ("on_in", json!(true))]));
    r.expect("the Owner turns Claude on");
}

#[test]
fn tools_act_as_the_person_within_their_role() {
    let Some(w) = world("roles") else { return };
    // Only an Owner or Admin can turn Claude on.
    let member_try = block(crate::api::endpoints::admin::call_as(&w.ctx, &caller_of(&w, &w.member), "set_mcp_enabled", &[("ws", json!(w.ws)), ("on_in", json!(true))]));
    assert_eq!(member_try.unwrap_err().code(), Some("42501"));
    let (conn, _) = connect_as(&w, &w.member);
    sign_in(&w, &w.member);
    // Off for the workspace: nothing runs.
    assert_eq!(tool(&conn, "search_people", json!({}))["protocol_error"]["message"], OFF_MESSAGE);
    enable(&w);

    let co = id(owner_sql(&w, "insert into public.companies (workspace_id, name, domain) values ($1::uuid, 'Bright Dental', 'brightdental.com') returning id::text as id", &[json!(w.ws)]));
    let p = id(owner_sql(&w, "insert into public.contacts (workspace_id, company_id, full_name, email, phone) values ($1::uuid, $2::uuid, 'Dana Lee', 'dana@brightdental.com', '+15125550100') returning id::text as id", &[json!(w.ws), json!(co)]));
    let theirs = id(owner_sql(&w, "insert into public.companies (workspace_id, name) values ($1::uuid, 'Hidden Co') returning id::text as id", &[json!(w.other_ws)]));

    // Reads: full contact details, as the app shows them.
    let r = tool(&conn, "search_people", json!({ "query": "dana" }));
    assert_eq!(r["isError"], false, "{r}");
    assert_eq!(r["structuredContent"]["people"][0]["email"], "dana@brightdental.com");
    assert_eq!(r["structuredContent"]["people"][0]["phone"], "+15125550100");
    let r = tool(&conn, "get_company", json!({ "id": co }));
    assert_eq!(r["structuredContent"]["company"]["name"], "Bright Dental", "{r}");
    assert_eq!(r["structuredContent"]["people"][0]["id"], json!(p));
    // Another workspace's company is out of reach: the connection acts on its own workspace only.
    let r = tool(&conn, "get_company", json!({ "id": theirs }));
    assert_eq!(r["isError"], true, "{r}");

    // Writes go through as the person.
    let r = tool(&conn, "add_note", json!({ "contact_id": p, "text": "Asked for pricing" }));
    assert_eq!(r["isError"], false, "{r}");
    let notes = owner_sql(&w, "select actor_id::text as a, company_id::text as c from public.activities where kind = 'note' and contact_id = $1::uuid", &[json!(p)]);
    assert_eq!(notes[0]["a"], json!(w.member), "the note is the member's own");
    assert_eq!(notes[0]["c"], json!(co), "a person's note shows on their company");
    let r = tool(&conn, "create_task", json!({ "title": "Call Dana", "contact_id": p, "due_at": "2026-12-09T09:00:00Z" }));
    assert_eq!(r["isError"], false, "{r}");
    let r = tool(&conn, "add_to_list", json!({ "list_name": "Dentists", "company_ids": [co] }));
    assert_eq!(r["isError"], false, "{r}");
    assert_eq!(owner_sql(&w, "select count(*)::int as n from public.lead_lists where workspace_id = $1::uuid and name = 'Dentists'", &[json!(w.ws)])[0]["n"], 1);

    // A person removed from the team can't use their connection any more.
    owner_sql(&w, "delete from public.team_members where user_id = $1::uuid", &[json!(w.member)]);
    assert_eq!(tool(&conn, "search_people", json!({}))["protocol_error"]["message"], OFF_TEAM_MESSAGE);

    // Someone not on the team never gets a connection that works, even signed in.
    let (stranger, _) = connect_as(&w, &w.outsider);
    sign_in(&w, &w.outsider);
    assert_eq!(tool(&stranger, "search_people", json!({}))["protocol_error"]["message"], OFF_TEAM_MESSAGE);
}

#[test]
fn spending_and_sending_create_approvals_instead() {
    let Some(w) = world("approvals") else { return };
    enable(&w);
    let (conn, _) = connect_as(&w, &w.member);
    sign_in(&w, &w.member);
    let co = id(owner_sql(&w, "insert into public.companies (workspace_id, name, domain) values ($1::uuid, 'Bright Dental', 'brightdental.com') returning id::text as id", &[json!(w.ws)]));
    let jobs_before = owner_sql(&w, "select count(*)::int as n from public.job_requests", &[])[0]["n"].clone();

    // Paid lookups: an approval, no job.
    let r = tool(&conn, "enrich", json!({ "company_ids": [co], "include_paid": true }));
    assert_eq!(r["isError"], false, "{r}");
    assert_eq!(r["structuredContent"]["status"], "pending");
    let appr = r["structuredContent"]["approval_id"].as_str().unwrap().to_string();
    let a = owner_sql(&w, "select kind, status::text as status, requested_by::text as by, payload from public.approvals where id = $1::uuid", &[json!(appr)]);
    assert_eq!((a[0]["kind"].clone(), a[0]["status"].clone(), a[0]["by"].clone()), (json!("leads.paid_lookup"), json!("pending"), json!(w.member)));
    assert_eq!(a[0]["payload"]["run_payload"]["include_paid"], true);
    assert_eq!(owner_sql(&w, "select count(*)::int as n from public.job_requests", &[])[0]["n"], jobs_before, "nothing paid runs before approval");

    // A reply: saved as the draft, and an approval; nothing queued to send.
    let mb = id(owner_sql(&w, "insert into public.outreach_mailboxes (workspace_id, provider, address) values ($1::uuid, 'gmail', 'sales@acme.test') returning id::text as id", &[json!(w.ws)]));
    let th = id(owner_sql(
        &w,
        "insert into public.outreach_threads (workspace_id, mailbox_id, subject, counterpart, counterpart_name, last_inbound_at) values ($1::uuid, $2::uuid, 'Pricing', 'dana@brightdental.com', 'Dana', now()) returning id::text as id",
        &[json!(w.ws), json!(mb)],
    ));
    let r = tool(&conn, "list_replies", json!({}));
    assert_eq!(r["structuredContent"]["replies"][0]["thread_id"], json!(th), "{r}");
    let r = tool(&conn, "send_reply", json!({ "thread_id": th, "body": "Hi Dana, here are our prices." }));
    assert_eq!(r["isError"], false, "{r}");
    assert_eq!(r["structuredContent"]["sent"], false);
    let appr = r["structuredContent"]["approval_id"].as_str().unwrap().to_string();
    let t = owner_sql(&w, "select draft_body from public.outreach_threads where id = $1::uuid", &[json!(th)]);
    assert_eq!(t[0]["draft_body"], "Hi Dana, here are our prices.");
    let out = || owner_sql(&w, "select count(*)::int as n from public.outreach_messages where thread_id = $1::uuid and direction = 'out'", &[json!(th)])[0]["n"].clone();
    assert_eq!(out(), json!(0), "nothing is sent before approval");
    let a = owner_sql(&w, "select kind, status::text as status from public.approvals where id = $1::uuid", &[json!(appr)]);
    assert_eq!((a[0]["kind"].clone(), a[0]["status"].clone()), (json!("outreach.reply"), json!("pending")));

    // The member can't approve their own request; the Owner's approval queues exactly that reply.
    let member_ok = block(crate::api::endpoints::admin::call_as(&w.ctx, &caller_of(&w, &w.member), "decide_approval", &[("approval_id", json!(appr)), ("approve", json!(true))]));
    assert_eq!(member_ok.unwrap_err().code(), Some("42501"));
    block(crate::api::endpoints::admin::call_as(&w.ctx, &caller_of(&w, &w.owner), "decide_approval", &[("approval_id", json!(appr)), ("approve", json!(true))])).expect("the Owner approves");
    let sent = owner_sql(&w, "select status::text as s, to_address, body_text from public.outreach_messages where thread_id = $1::uuid and direction = 'out'", &[json!(th)]);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["to_address"], "dana@brightdental.com");
    assert!(sent[0]["body_text"].as_str().unwrap().starts_with("Hi Dana, here are our prices."));

    // Free lookups run directly, as with "Include paid lookups" off.
    let r = tool(&conn, "enrich", json!({ "company_ids": [co] }));
    assert_eq!(r["isError"], false, "{r}");
    assert_eq!(r["structuredContent"]["paid"], false);
}

#[test]
fn revoked_tokens_and_other_people_fail() {
    let Some(w) = world("revoke") else { return };
    enable(&w);
    let (conn, token) = connect_as(&w, &w.member);
    sign_in(&w, &w.member);
    assert_eq!(tool(&conn, "list_campaigns", json!({}))["isError"], false);
    // Signed in as someone else on this Mac: the connection waits for its own person.
    sign_in(&w, &w.owner);
    assert_eq!(tool(&conn, "list_campaigns", json!({}))["protocol_error"]["message"], SIGN_IN_MESSAGE);
    sign_in(&w, &w.member);
    // Revoked: refused at once, and the token no longer opens a connection.
    assert!(block(tokens::revoke(&w.ctx, &conn.token.id)).unwrap());
    let r = tool(&conn, "list_campaigns", json!({}));
    assert_eq!(r["protocol_error"]["code"], protocol::NOT_ALLOWED);
    assert_eq!(r["protocol_error"]["message"], REVOKED_MESSAGE);
    assert!(block(tokens::find(&w.ctx, &token)).unwrap().is_none());
    // Turned off for the workspace: every connection stops.
    let (conn2, _) = connect_as(&w, &w.member);
    assert_eq!(tool(&conn2, "list_campaigns", json!({}))["isError"], false);
    block(crate::api::endpoints::admin::call_as(&w.ctx, &caller_of(&w, &w.owner), "set_mcp_enabled", &[("ws", json!(w.ws)), ("on_in", json!(false))])).unwrap();
    assert_eq!(tool(&conn2, "list_campaigns", json!({}))["protocol_error"]["message"], OFF_MESSAGE);
}

#[test]
fn settings_endpoints_make_and_revoke_connections() {
    let Some(w) = world("routes") else { return };
    let router: &'static crate::api::Router = Box::leak(Box::new({
        let mut r = crate::api::Router::new();
        routes::register(&mut r);
        r
    }));
    let post = |user: &str, path: &str, body: Value| -> (u16, Value) {
        let req = crate::api::Request {
            method: "POST".into(),
            path: path.into(),
            query: vec![],
            headers: Default::default(),
            body: body.to_string().into_bytes(),
            caller: caller_of(&w, user),
            ctx: w.ctx.clone(),
        };
        let r = block(router.answer(req));
        (r.status, r.body_json())
    };
    // A Member can't turn it on; the Owner can.
    assert_eq!(post(&w.member, "/__climbos/mcp/enable", json!({ "slug": "acme", "on": true })).0, 403);
    assert_eq!(post(&w.member, "/__climbos/mcp/create", json!({ "slug": "acme" })).0, 409);
    let (s, v) = post(&w.owner, "/__climbos/mcp/enable", json!({ "slug": "acme", "on": true }));
    assert_eq!((s, v["enabled"].clone()), (200, json!(true)), "{v}");
    // The member makes a connection: the snippet carries the token once; the list never shows it again.
    let (s, made) = post(&w.member, "/__climbos/mcp/create", json!({ "slug": "acme", "name": "Claude Desktop" }));
    assert_eq!(s, 200, "{made}");
    let token = made["token"].as_str().unwrap();
    assert!(made["desktopConfig"].as_str().unwrap().contains(token));
    assert!(made["codeCommand"].as_str().unwrap().contains(token));
    assert!(!made["view"].to_string().contains(token));
    let tid = made["id"].as_str().unwrap().to_string();
    // The Owner sees it among others' and can revoke it; an outsider can't even see the workspace.
    let (_, ov) = post(&w.owner, "/__climbos/mcp/view", json!({ "slug": "acme" }));
    assert_eq!(ov["others"][0]["id"], json!(tid), "{ov}");
    assert_eq!(post(&w.outsider, "/__climbos/mcp/view", json!({ "slug": "acme" })).0, 404);
    let (s, after) = post(&w.owner, "/__climbos/mcp/revoke", json!({ "slug": "acme", "id": tid }));
    assert_eq!(s, 200);
    assert_eq!(after["others"], json!([]));
    assert!(block(tokens::find(&w.ctx, token)).unwrap().is_none());
}
