use super::*;
use crate::db::testing::TempCluster;
use base64::Engine as _;

pub fn ctx_with(dir: &std::path::Path, db: Option<Arc<Service>>) -> Arc<Ctx> {
    Arc::new(Ctx::new(dir.to_path_buf(), None, db))
}

pub fn req(ctx: &Arc<Ctx>, method: &str, path_and_query: &str, body: &str, caller: Caller) -> Request {
    let (path, query) = path_and_query.split_once('?').unwrap_or((path_and_query, ""));
    Request {
        method: method.into(),
        path: path.into(),
        query: url::form_urlencoded::parse(query.as_bytes()).into_owned().collect(),
        headers: BTreeMap::new(),
        body: body.as_bytes().to_vec(),
        caller,
        ctx: ctx.clone(),
    }
}

pub fn scratch(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("climbos-api-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

pub const PERSON_ID: &str = "00000000-0000-0000-0000-0000000000a1";

pub fn person() -> Caller {
    Caller::person(&auth::Person { id: PERSON_ID.into(), email: "a@example.com".into(), name: "A".into() })
}

pub fn block<F: Future>(f: F) -> F::Output {
    crate::rt::block_on(f)
}

#[test]
fn routes_by_path_method_and_prefix() {
    let mut r = Router::new();
    r.get("/__climbos/a", |_| async { Ok(Reply::ok(json!("get a"))) });
    r.any("/__climbos/a", |_| async { Ok(Reply::ok(json!("any a"))) });
    r.prefix("/__climbos/m/", |req| async move { Ok(Reply::ok(json!(format!("m {}", req.path)))) });
    r.prefix("/__climbos/m/x/", |_| async { Ok(Reply::ok(json!("longer"))) });
    r.rpc("climbos_thing", |call| async move { Ok(Some(json!({ "args": call.args }))) });
    assert!(r.find("GET", "/__climbos/nope").is_none());
    assert!(r.find("GET", "/rest/v1/rpc/other").is_none());
    assert!(r.find("GET", "/rest/v1/companies").is_none());
    assert!(r.find("POST", "/rest/v1/rpc/climbos%5Fthing").is_some());
    assert_eq!(r.rpc_names(), vec!["climbos_thing".to_string()]);
    let dir = scratch("routes");
    let c = ctx_with(&dir, None);
    let run = |m: &str, p: &str| block(r.answer(req(&c, m, p, "", Caller::anon()))).body_json();
    assert_eq!(run("GET", "/__climbos/a"), json!("get a"));
    assert_eq!(run("POST", "/__climbos/a"), json!("any a"));
    assert_eq!(run("GET", "/__climbos/m/models"), json!("m /__climbos/m/models"));
    assert_eq!(run("GET", "/__climbos/m/x/1"), json!("longer"));
    assert_eq!(run("GET", "/rest/v1/rpc/climbos_thing?a=1&select=*&limit=2"), json!({ "args": { "a": "1" } }));
    assert_eq!(run("POST", "/rest/v1/rpc/climbos_thing"), json!({ "args": {} }));
    let head = block(r.answer(req(&c, "HEAD", "/__climbos/a", "", Caller::anon())));
    assert_eq!(head.status, 200);
    assert!(head.body.is_empty());
}

#[test]
fn rpc_replies_keep_postgrest_shapes() {
    let mut r = Router::new();
    r.rpc("rows", |call| async move {
        let n = call.args.get("n").cloned().unwrap_or(json!(0));
        let count = call.args.get("count").and_then(Value::as_u64).unwrap_or(1) as usize;
        Ok(Some(json!(vec![n; count])))
    });
    r.rpc("nothing", |_| async { Ok(None) });
    r.rpc("fails", |_| async { Err(ApiError::from_db(DbError { message: "permission denied".into(), code: Some("42501".into()), more: None }, Role::Anon)) });
    let dir = scratch("rpc");
    let c = ctx_with(&dir, None);
    let mut one = req(&c, "POST", "/rest/v1/rpc/rows", r#"{"n":5}"#, Caller::anon());
    one.headers.insert("accept".into(), "application/vnd.pgrst.object+json".into());
    let out = block(r.answer(one));
    assert_eq!((out.status, out.body_json()), (200, json!(5)));
    assert_eq!(out.header("content-range"), Some("0-0/*"));
    let mut two = req(&c, "POST", "/rest/v1/rpc/rows", r#"{"n":5,"count":2}"#, Caller::anon());
    two.headers.insert("accept".into(), "application/vnd.pgrst.object+json".into());
    let out = block(r.answer(two));
    assert_eq!(out.status, 406);
    assert_eq!(out.body_json()["code"], "PGRST116");
    assert_eq!(out.body_json()["details"], "The result contains 2 rows");
    let out = block(r.answer(req(&c, "POST", "/rest/v1/rpc/nothing", "", Caller::anon())));
    assert_eq!((out.status, out.body.len()), (204, 0));
    let out = block(r.answer(req(&c, "POST", "/rest/v1/rpc/fails", "", Caller::anon())));
    assert_eq!(out.status, 401);
    assert_eq!(out.body_json(), json!({ "code": "42501", "message": "permission denied", "details": null, "hint": null }));
    let out = block(r.answer(req(&c, "POST", "/rest/v1/rpc/rows", "{oops", Caller::anon())));
    assert_eq!((out.status, out.body_json()["code"].clone()), (400, json!("PGRST102")));
}

#[test]
fn endpoint_errors_and_bodies() {
    let mut r = Router::new();
    r.post("/__climbos/echo", |req| async move {
        req.caller.signed_in()?;
        Ok(Reply::ok(req.json()?))
    });
    r.post("/__climbos/none", |_| async { Ok(Reply::no_content()) });
    let dir = scratch("endpoint");
    let c = ctx_with(&dir, None);
    let out = block(r.answer(req(&c, "POST", "/__climbos/echo", "{}", Caller::anon())));
    assert_eq!((out.status, out.body_json()), (401, json!({ "message": "Sign in first." })));
    let out = block(r.answer(req(&c, "POST", "/__climbos/echo", "nope", person())));
    assert_eq!((out.status, out.body_json()), (400, json!({ "message": "Couldn't read the JSON body" })));
    let out = block(r.answer(req(&c, "POST", "/__climbos/echo", r#"{"a":[1]}"#, person())));
    assert_eq!((out.status, out.body_json()), (200, json!({ "a": [1] })));
    assert_eq!(out.header("cache-control"), Some("no-store"));
    let out = block(r.answer(req(&c, "POST", "/__climbos/none", "", person())));
    assert_eq!((out.status, out.body.len()), (204, 0));
}

#[test]
fn pg_statuses_match_rest_ts() {
    assert_eq!(pg_status("42501", Role::Anon), 401);
    assert_eq!(pg_status("42501", Role::Authenticated), 403);
    assert_eq!(pg_status("23505", Role::Authenticated), 409);
    assert_eq!(pg_status("42883", Role::Authenticated), 404);
    assert_eq!(pg_status("P0001", Role::Authenticated), 400);
    assert_eq!(pg_status("22023", Role::Authenticated), 400);
    assert_eq!(pg_status("PT402", Role::Authenticated), 402);
    assert_eq!(pg_status("57014", Role::Authenticated), 500);
    assert_eq!(pg_status("XX000", Role::Authenticated), 400);
}

#[test]
fn session_tokens_verify_like_auth_core() {
    let jwk = auth::new_jwk();
    let key = auth::VerifyKey::from_jwk(&jwk).unwrap();
    let now = 1_900_000_000;
    let claims = json!({ "sub": "u1", "role": "authenticated", "aud": "authenticated", "iss": auth::ISSUER, "iat": now - 10, "exp": now + 3600 });
    let token = auth::sign(&jwk, &claims).unwrap();
    assert_eq!(auth::verify(&token, &key, now), Some(claims.clone()));
    // Expired, wrong issuer, wrong audience, tampered, another key.
    assert_eq!(auth::verify(&token, &key, now + 3600), None);
    let bad_iss = auth::sign(&jwk, &json!({ "sub": "u1", "aud": "authenticated", "iss": "elsewhere", "exp": now + 60 })).unwrap();
    assert_eq!(auth::verify(&bad_iss, &key, now), None);
    let bad_aud = auth::sign(&jwk, &json!({ "sub": "u1", "aud": "anon", "iss": auth::ISSUER, "exp": now + 60 })).unwrap();
    assert_eq!(auth::verify(&bad_aud, &key, now), None);
    let mut parts: Vec<String> = token.split('.').map(str::to_string).collect();
    parts[1] = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json!({ "sub": "u2", "aud": "authenticated", "iss": auth::ISSUER }).to_string());
    assert_eq!(auth::verify(&parts.join("."), &key, now), None);
    let other = auth::VerifyKey { kid: None, ..auth::VerifyKey::from_jwk(&auth::new_jwk()).unwrap() };
    assert_eq!(auth::verify(&token, &other, now), None);
}

#[test]
fn the_caller_is_the_person_signed_in() {
    let Some(cluster) = TempCluster::start() else { return };
    let dir = scratch("caller");
    let jwk = auth::new_jwk();
    std::fs::write(dir.join("auth-key.json"), jwk.to_string()).unwrap();
    block(async {
        let svc = cluster.service().await;
        let c = ctx_with(&dir, Some(svc.clone()));
        // Nobody signed in: anon.
        assert_eq!(auth::caller(&c, Some("Bearer sb_publishable_climbos_local")).await.unwrap(), Caller::anon());
        // The window keeps the person in climbos_local.settings.
        let c = ctx_with(&dir, Some(svc.clone()));
        let user = json!({ "id": PERSON_ID, "email": "a@example.com", "name": "A" });
        c.query("insert into climbos_local.settings (key, value) values ('local_user', $1)", &[json!(user.to_string())]).await.unwrap();
        assert_eq!(auth::caller(&c, Some("Bearer sb_publishable_climbos_local")).await.unwrap(), person());
        // A session token for that person: its own claims.
        let exp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() + 600;
        let claims = json!({ "sub": PERSON_ID, "email": "a@example.com", "role": "authenticated", "aud": "authenticated", "iss": auth::ISSUER, "exp": exp, "session_id": "s1" });
        let token = auth::sign(&jwk, &claims).unwrap();
        assert_eq!(auth::caller(&c, Some(&format!("Bearer {token}"))).await.unwrap().claims["session_id"], "s1");
        // A token for someone else isn't theirs here: the person signed in.
        let stranger = auth::sign(&jwk, &json!({ "sub": "00000000-0000-0000-0000-0000000000b2", "aud": "authenticated", "iss": auth::ISSUER, "exp": exp })).unwrap();
        assert_eq!(auth::caller(&c, Some(&format!("Bearer {stranger}"))).await.unwrap(), person());
        // The window signs them out: anon from then on.
        c.person.set(None);
        assert_eq!(auth::caller(&c, None).await.unwrap(), Caller::anon());
        // Row-level security as the caller.
        let rows = c.query_as(&person(), "select auth.uid()::text as uid, current_user::text as r", &[]).await.unwrap();
        assert_eq!(rows[0], json!({ "uid": PERSON_ID, "r": "authenticated" }));
    });
}

/// Every `/__climbos/…` endpoint and RPC override the TypeScript engine (engine-api.ts, desktop-api/*, models/api.ts,
/// compute/api.ts, site/index.ts, window-main.ts's overrides) and the background window (runtime.ts's local API)
/// answered in 1.2.x. 1.5.00 runs without either, so each must have a Rust handler.
#[test]
fn every_endpoint_the_typescript_engine_answered_is_answered_in_rust() {
    let r = build();
    let endpoints: &[(&str, &str)] = &[
        ("POST", "/__climbos/account/delete"),
        ("GET", "/__climbos/admin/rank-file"),
        ("POST", "/__climbos/admin/rank-file/download"),
        ("POST", "/__climbos/admin/rank-file/remove"),
        ("POST", "/__climbos/admin/status"),
        ("POST", "/__climbos/admin/ai-cap"),
        ("POST", "/__climbos/admin/ai-key"),
        ("POST", "/__climbos/admin/credits"),
        ("POST", "/__climbos/admin/domain"),
        ("POST", "/__climbos/admin/domain/check"),
        ("POST", "/__climbos/admin/domain/remove"),
        ("POST", "/__climbos/admin/seal"),
        ("POST", "/__climbos/admin/secret"),
        ("POST", "/__climbos/admin/secret/rotate"),
        ("POST", "/__climbos/admin/seed-mailbox"),
        ("POST", "/__climbos/ai/assistant/cancel"),
        ("POST", "/__climbos/ai/assistant/poll"),
        ("POST", "/__climbos/ai/assistant/step"),
        ("POST", "/__climbos/ai/run"),
        ("POST", "/__climbos/ai/status"),
        ("POST", "/__climbos/client-log"),
        ("POST", "/__climbos/connections/start"),
        ("POST", "/__climbos/connections/status"),
        ("POST", "/__climbos/connections/cancel"),
        ("POST", "/__climbos/connections/available"),
        ("GET", "/__climbos/devices"),
        ("POST", "/__climbos/devices/cloud-setup"),
        ("GET", "/__climbos/devices/compute"),
        ("POST", "/__climbos/devices/compute"),
        ("POST", "/__climbos/devices/sender"),
        ("POST", "/__climbos/engage/forget-google"),
        ("POST", "/__climbos/engage/landing-form"),
        ("GET", "/__climbos/leads/paid-lookups"),
        ("GET", "/__climbos/models"),
        ("GET", "/__climbos/models/ai"),
        ("POST", "/__climbos/models/ai"),
        ("POST", "/__climbos/models/cancel"),
        ("POST", "/__climbos/models/check"),
        ("POST", "/__climbos/models/cleanup"),
        ("POST", "/__climbos/models/gate"),
        ("POST", "/__climbos/models/install"),
        ("POST", "/__climbos/models/install-recommended"),
        ("POST", "/__climbos/models/override"),
        ("POST", "/__climbos/models/policy"),
        ("POST", "/__climbos/models/recheck"),
        ("POST", "/__climbos/models/remove"),
        ("POST", "/__climbos/models/remove-candidate"),
        ("POST", "/__climbos/models/remove-previous"),
        ("POST", "/__climbos/models/remove-unused"),
        ("POST", "/__climbos/models/retry-candidate"),
        ("POST", "/__climbos/models/rollback"),
        ("POST", "/__climbos/models/switch"),
        ("POST", "/__climbos/models/switches"),
        ("GET", "/__climbos/models/voice"),
        ("POST", "/__climbos/models/voice/cancel"),
        ("POST", "/__climbos/models/voice/install"),
        ("POST", "/__climbos/models/voice/transcribe"),
        ("POST", "/__climbos/open-url"),
        ("GET", "/__climbos/outreach/mailbox-options"),
        ("POST", "/__climbos/session/signout"),
        ("POST", "/__climbos/sites/check"),
        ("POST", "/__climbos/sites/status"),
        ("GET", "/__climbos/startup"),
        ("GET", "/__climbos/sync"),
        ("GET", "/__climbos/sync/diagnostics"),
        ("POST", "/__climbos/sync/items"),
        ("POST", "/__climbos/sync/now"),
        ("POST", "/__climbos/sync/pause"),
        ("POST", "/__climbos/sync/resume"),
        ("POST", "/__climbos/sync/retry"),
        ("POST", "/__climbos/sync/retry-failed"),
        ("POST", "/__climbos/sync/shared-work/pause"),
        ("GET", "/__climbos/sync/status"),
        ("GET", "/__climbos/team"),
        ("POST", "/__climbos/team/invite"),
        ("POST", "/__climbos/team/remove"),
        ("POST", "/__climbos/team/role"),
        ("POST", "/__climbos/team/transfer"),
        ("GET", "/__climbos/team/demo-requests"),
        ("POST", "/__climbos/team/demo-requests/check"),
        ("POST", "/__climbos/team/demo-requests/decide"),
    ];
    let missing: Vec<String> = endpoints.iter().filter(|(m, p)| r.find(m, p).is_none()).map(|(m, p)| format!("{m} {p}")).collect();
    let rpcs = [
        "admin_directory_delete_dataset", "admin_directory_erase", "admin_directory_overview", "admin_directory_stop_job",
        "climbos_data_audit", "climbos_data_backup_now", "climbos_data_backup_preview", "climbos_data_backup_restore", "climbos_data_backup_settings",
        "climbos_data_backup_test", "climbos_data_backups", "climbos_data_clear_temp", "climbos_data_compact", "climbos_data_connection_test",
        "climbos_data_connections", "climbos_data_dataset_update", "climbos_data_delete_preview", "climbos_data_empty_trash", "climbos_data_erase",
        "climbos_data_erasures", "climbos_data_export", "climbos_data_dir_export", "climbos_data_dir_export_options", "climbos_data_dir_export_estimate", "climbos_data_dir_export_reveal", "climbos_data_imports", "climbos_data_jobs", "climbos_data_licence_save", "climbos_data_licences",
        "climbos_data_overview", "climbos_data_reclean", "climbos_data_regions", "climbos_data_reimport", "climbos_data_restore", "climbos_data_retention",
        "climbos_data_retention_run", "climbos_data_retention_save", "climbos_data_role", "climbos_data_save_file", "climbos_data_stop_job",
        "climbos_data_storage", "climbos_data_suppression_add", "climbos_data_suppression_export", "climbos_data_suppression_import",
        "climbos_data_suppression_remove", "climbos_data_suppressions", "climbos_data_trash_dataset",
        "climbos_directory_ai_clean_decide", "climbos_directory_ai_clean_review", "climbos_directory_ai_clean_start", "climbos_directory_ai_clean_status",
        "climbos_directory_ai_clean_switch", "climbos_directory_ai_clean_undo", "climbos_directory_bulk_decide", "climbos_directory_candidates",
        "climbos_directory_company", "climbos_directory_db_connect", "climbos_directory_db_connections", "climbos_directory_db_forget",
        "climbos_directory_decide", "climbos_directory_delete_datasets", "climbos_directory_disk", "climbos_directory_edit", "climbos_directory_enrich_now",
        "climbos_directory_import_local", "climbos_directory_jobs", "climbos_directory_linkedin_decide", "climbos_directory_lookup",
        "climbos_directory_merge_log", "climbos_directory_pdl_check", "climbos_directory_pdl_import", "climbos_directory_person",
        "climbos_directory_pick_file", "climbos_directory_preview", "climbos_directory_rebuild", "climbos_directory_remove_failed_imports",
        "climbos_directory_remove_rejects", "climbos_directory_rename_dataset", "climbos_directory_retry_job", "climbos_directory_reveal_rejects",
        "climbos_directory_save_trust", "climbos_directory_set_working_space", "climbos_directory_trust", "climbos_directory_unmerge",
        "climbos_directory_working_space", "climbos_directory_search", "climbos_smart_palette", "climbos_smart_parse", "climbos_similar_companies", "climbos_paid_finders", "climbos_linkedin_lookup",
    ];
    let names = r.rpc_names();
    let missing_rpcs: Vec<&str> = rpcs.iter().copied().filter(|n| !names.iter().any(|x| x == n)).collect();
    assert!(missing.is_empty() && missing_rpcs.is_empty(), "endpoints without a Rust handler: {missing:?}; RPCs: {missing_rpcs:?}");
}
