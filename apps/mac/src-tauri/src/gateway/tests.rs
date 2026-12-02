//! The gateway against the real migrations on a throwaway native cluster (rest.test.ts's cases, plus auth and
//! storage). Skipped when there's no Postgres build (node apps/mac/scripts/build-postgres.mjs).

use super::json::{self, Js};
use super::*;
use crate::db::testing::TempCluster;

struct T {
    g: Gateway,
    user: String,
    other: String,
    data: PathBuf,
}

fn person(id: &str) -> Caller {
    Caller::person(&Person { id: id.into(), email: "owner@example.com".into() })
}

impl T {
    async fn call(&self, method: &str, url: &str, body: Option<&str>, headers: &[(&str, &str)], caller: Option<Caller>) -> (u16, Vec<(String, String)>, String) {
        let r = self
            .g
            .handle(
                GwRequest { method: method.into(), url: url.into(), headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), body: body.unwrap_or("").as_bytes().to_vec() },
                caller,
            )
            .await;
        (r.status, r.headers, String::from_utf8_lossy(&r.body).to_string())
    }

    async fn as_user(&self, method: &str, url: &str, body: Option<&str>, headers: &[(&str, &str)]) -> (u16, Vec<(String, String)>, String) {
        self.call(method, url, body, headers, Some(person(&self.user))).await
    }
}

fn header<'a>(h: &'a [(String, String)], k: &str) -> Option<&'a str> {
    h.iter().find(|(x, _)| x == k).map(|(_, v)| v.as_str())
}

async fn setup(c: &TempCluster) -> T {
    let svc = c.service().await;
    let data = c.dir.join("gw-data");
    std::fs::create_dir_all(&data).unwrap();
    let client = svc.client().await.unwrap();
    let mut ids = Vec::new();
    for email in ["owner@example.com", "other@example.com"] {
        let r = client.query_one("insert into auth.users (email, raw_user_meta_data) values ($1, '{\"name\": \"N\", \"10\": 1}') returning id::text", &[&email]).await.unwrap();
        ids.push(r.get::<_, String>(0));
    }
    drop(client);
    let g = Gateway::open(svc, Options { data: data.clone(), restrict_sessions: false }).await.unwrap();
    T { g, other: ids.pop().unwrap(), user: ids.pop().unwrap(), data }
}

fn company_at(v: &Js) -> String {
    match v {
        Js::Arr(a) => a[0].get("id").and_then(Js::as_str).unwrap().to_string(),
        other => panic!("{other:?}"),
    }
}

#[test]
fn answers_postgrest_requests_against_the_migrations() {
    let Some(c) = TempCluster::start() else { return };
    tauri::async_runtime::block_on(async {
        let t = setup(&c).await;
        let rep = [("prefer", "return=representation")];

        let (s, _, ws) = t.as_user("POST", "/rest/v1/rpc/create_workspace", Some(r#"{"ws_name":"Formkit","ws_slug":"formkit"}"#), &[]).await;
        assert_eq!(s, 200, "{ws}");
        let ws: String = match json::parse(&ws).unwrap() {
            Js::Str(s) => s,
            other => panic!("{other:?}"),
        };

        let (s, h, body) = t.as_user("POST", "/rest/v1/companies?select=id,name", Some(&format!(r#"{{"workspace_id":"{ws}","name":"Acme Dental","domain":"acme.example"}}"#)), &rep).await;
        assert_eq!(s, 201, "{body}");
        assert_eq!(header(&h, "content-range"), Some("0-0/*"));
        let company_id = company_at(&json::parse(&body).unwrap());

        let (s, h, body) = t
            .as_user("POST", "/rest/v1/contacts", Some(&format!(r#"[{{"workspace_id":"{ws}","full_name":"Ana Diaz","email":"ana@acme.example","company_id":"{company_id}"}},{{"workspace_id":"{ws}","full_name":"Ben Ito","email":"ben@acme.example","company_id":"{company_id}"}}]"#)), &[])
            .await;
        assert_eq!((s, body.as_str(), header(&h, "content-range")), (201, "null", Some("*/2")));

        let (s, h, body) = t.as_user("GET", &format!("/rest/v1/contacts?select=full_name,email,companies(name,domain)&workspace_id=eq.{ws}&order=full_name.asc"), None, &[]).await;
        assert_eq!(s, 200);
        assert_eq!(body, r#"[{"email":"ana@acme.example","companies":{"name":"Acme Dental","domain":"acme.example"},"full_name":"Ana Diaz"},{"email":"ben@acme.example","companies":{"name":"Acme Dental","domain":"acme.example"},"full_name":"Ben Ito"}]"#);
        assert_eq!(header(&h, "content-type"), Some(JSON_TYPE));
        assert_eq!(header(&h, "content-range"), Some("0-1/*"));

        let (_, _, body) = t.as_user("GET", &format!("/rest/v1/companies?select=name,contacts(count)&id=eq.{company_id}"), None, &[("accept", "application/vnd.pgrst.object+json")]).await;
        assert_eq!(body, r#"{"name":"Acme Dental","contacts":[{"count":2}]}"#);

        let (_, h, body) = t.as_user("GET", "/rest/v1/contacts?select=full_name&or=(full_name.ilike.*ana*,email.eq.nobody@x.example)&email=in.(%22ana@acme.example%22,%22zed@x.example%22)", None, &[("prefer", "count=exact")]).await;
        assert_eq!(body, r#"[{"full_name":"Ana Diaz"}]"#);
        assert_eq!(header(&h, "content-range"), Some("0-0/1"));

        // HEAD: the count, no rows.
        let (s, h, body) = t.as_user("HEAD", "/rest/v1/contacts?select=id", None, &[("prefer", "count=exact")]).await;
        assert_eq!((s, body.as_str(), header(&h, "content-range")), (200, "", Some("*/2")));

        // supabase-js's quoted ?columns= on a multi-row insert.
        let (s, _, body) = t.as_user("POST", "/rest/v1/companies?columns=%22workspace_id%22,%22name%22&select=name", Some(&format!(r#"[{{"workspace_id":"{ws}","name":"Quoted One"}},{{"workspace_id":"{ws}","name":"Quoted Two"}}]"#)), &rep).await;
        assert_eq!((s, body.as_str()), (201, r#"[{"name":"Quoted One"},{"name":"Quoted Two"}]"#));
        let (s, _, _) = t.as_user("DELETE", "/rest/v1/companies?name=like.Quoted*", None, &[]).await;
        assert_eq!(s, 204);

        // Keys come in jsonb's order (shorter first), as JSON.parse of the database's jsonb gave them.
        // A table's relations in a function's rows.
        let (_, _, body) = t.as_user("POST", "/rest/v1/rpc/contacts_not_suppressed?select=full_name,companies(name,domain)&order=full_name.asc", Some(&format!(r#"{{"ws":"{ws}"}}"#)), &[]).await;
        assert_eq!(body, r#"[{"companies":{"name":"Acme Dental","domain":"acme.example"},"full_name":"Ana Diaz"},{"companies":{"name":"Acme Dental","domain":"acme.example"},"full_name":"Ben Ito"}]"#);

        let (_, _, body) = t.as_user("PATCH", "/rest/v1/contacts?email=eq.ben@acme.example&select=full_name,role", Some(r#"{"role":"Owner"}"#), &rep).await;
        assert_eq!(body, r#"[{"role":"Owner","full_name":"Ben Ito"}]"#);
        let (s, h, body) = t.as_user("DELETE", "/rest/v1/contacts?email=eq.ben@acme.example", None, &[]).await;
        assert_eq!((s, body.as_str(), header(&h, "content-range"), header(&h, "content-type")), (204, "", Some("*/1"), None));
        let (_, _, body) = t.as_user("GET", "/rest/v1/contacts?select=email", None, &[]).await;
        assert_eq!(body, r#"[{"email":"ana@acme.example"}]"#);

        // Upsert on the primary key.
        let (s, _, body) = t.as_user("POST", "/rest/v1/companies?select=name", Some(&format!(r#"{{"id":"{company_id}","workspace_id":"{ws}","name":"Acme Dental Group"}}"#)), &[("prefer", "return=representation,resolution=merge-duplicates")]).await;
        assert_eq!((s, body.as_str()), (201, r#"[{"name":"Acme Dental Group"}]"#));

        // Row-level security: another person sees nothing and can't write; anon is refused.
        let (_, _, body) = t.call("GET", "/rest/v1/contacts?select=id", None, &[], Some(person(&t.other))).await;
        assert_eq!(body, "[]");
        let (s, _, body) = t.call("POST", "/rest/v1/contacts", Some(&format!(r#"{{"workspace_id":"{ws}","full_name":"Intruder"}}"#)), &[], Some(person(&t.other))).await;
        assert_eq!(s, 403, "{body}");
        assert!(body.starts_with(r#"{"code":"42501","message":"new row violates row-level security policy"#), "{body}");
        let (s, _, _) = t.call("POST", "/rest/v1/contacts", Some(&format!(r#"{{"workspace_id":"{ws}","full_name":"Intruder"}}"#)), &[], Some(Caller::anon())).await;
        assert_eq!(s, 401);

        // single() with no row: 406 and PostgREST's body; a write that fails it is rolled back.
        let (s, _, body) = t.as_user("GET", "/rest/v1/contacts?email=eq.none@x.example", None, &[("accept", "application/vnd.pgrst.object+json")]).await;
        assert_eq!((s, body.as_str()), (406, r#"{"code":"PGRST116","message":"JSON object requested, multiple (or no) rows returned","details":"The result contains 0 rows","hint":null}"#));
        let (s, _, _) = t.as_user("POST", "/rest/v1/companies?select=name", Some(&format!(r#"[{{"workspace_id":"{ws}","name":"Two A"}},{{"workspace_id":"{ws}","name":"Two B"}}]"#)), &[("prefer", "return=representation"), ("accept", "application/vnd.pgrst.object+json")]).await;
        assert_eq!(s, 406);
        let (_, _, body) = t.as_user("GET", "/rest/v1/companies?select=name&name=like.Two*", None, &[]).await;
        assert_eq!(body, "[]");

        // Error shapes.
        let (s, _, body) = t.as_user("GET", "/rest/v1/nothing_here", None, &[]).await;
        assert_eq!((s, body.as_str()), (404, r#"{"code":"PGRST205","message":"Could not find the table 'public.nothing_here' in the schema cache","details":null,"hint":null}"#));
        let (s, _, body) = t.as_user("POST", "/rest/v1/companies", Some("{"), &[]).await;
        assert_eq!((s, body.as_str()), (400, r#"{"code":"PGRST102","message":"Couldn't read the JSON body","details":null,"hint":null}"#));
        let (s, _, body) = t.as_user("POST", "/rest/v1/companies", Some(r#"{"nope":1}"#), &[]).await;
        assert_eq!((s, body.as_str()), (400, r#"{"code":"PGRST204","message":"Could not find the 'nope' column of 'companies' in the schema cache","details":null,"hint":null}"#));
        let (s, _, body) = t.as_user("POST", "/rest/v1/rpc/no_such_function", Some("{}"), &[]).await;
        assert_eq!((s, &body[..19]), (404, r#"{"code":"PGRST202","#));
        let (s, _, _) = t.as_user("PUT", "/rest/v1/companies", Some("{}"), &[]).await;
        assert_eq!(s, 405);

        // A table created after the cache was read is found (the cache reads the schema again).
        let client = c.service().await.client().await.unwrap();
        client.batch_execute("create table public.gw_late (id int primary key, note text); grant all on public.gw_late to authenticated").await.unwrap();
        std::thread::sleep(SCHEMA_RELOAD_AFTER);
        let (s, _, body) = t.as_user("GET", "/rest/v1/gw_late?select=id", None, &[]).await;
        assert_eq!((s, body.as_str()), (200, "[]"));
    });
}

#[test]
fn signs_people_in_refreshes_and_signs_them_out() {
    let Some(c) = TempCluster::start() else { return };
    tauri::async_runtime::block_on(async {
        let t = setup(&c).await;
        let (s, _, body) = t.call("GET", "/auth/v1/settings", None, &[], Some(Caller::anon())).await;
        assert_eq!((s, body.as_str()), (200, r#"{"external":{},"disable_signup":true,"mailer_autoconfirm":true}"#));
        let (_, _, jwks) = t.call("GET", "/auth/v1/.well-known/jwks.json", None, &[], None).await;
        assert!(jwks.starts_with(r#"{"keys":[{"kty":"EC","#) && !jwks.contains("\"d\""), "{jwks}");

        let client = c.service().await.client().await.unwrap();
        let session = t.g.auth().create_session(&client, &t.user).await.unwrap();
        let access = session.get("access_token").and_then(Js::as_str).unwrap().to_string();
        let refresh = session.get("refresh_token").and_then(Js::as_str).unwrap().to_string();
        assert_eq!(refresh.len(), 32);

        // The token makes the request the person's; a bad one leaves it anon.
        let bearer = format!("Bearer {access}");
        let (s, _, user) = t.call("GET", "/auth/v1/user", None, &[("authorization", &bearer)], None).await;
        assert_eq!(s, 200);
        assert!(user.starts_with(&format!(r#"{{"id":"{}","aud":"authenticated","role":"authenticated","email":"owner@example.com","email_confirmed_at":"#, t.user)), "{user}");
        assert!(user.contains(r#""user_metadata":{"10":1,"name":"N"}"#), "{user}");
        let (s, _, body) = t.call("GET", "/auth/v1/user", None, &[("authorization", "Bearer nonsense")], None).await;
        assert_eq!((s, body.as_str()), (401, r#"{"code":401,"error_code":"bad_jwt","msg":"Invalid or expired session"}"#));
        assert_eq!(t.g.who(&[("apikey".into(), t.g.secret_key().into())]).role, Role::ServiceRole);
        assert_eq!(t.g.who(&[("authorization".into(), format!("bearer  {}", t.g.secret_key()))]).role, Role::ServiceRole);
        assert_eq!(t.g.who(&[("authorization".into(), bearer.clone())]).role, Role::Authenticated);

        // A refresh token works once.
        let body = format!(r#"{{"refresh_token":"{refresh}"}}"#);
        let (s, _, fresh) = t.call("POST", "/auth/v1/token?grant_type=refresh_token", Some(&body), &[], None).await;
        assert_eq!(s, 200, "{fresh}");
        assert!(fresh.starts_with(r#"{"access_token":"#) && fresh.contains(r#","token_type":"bearer","expires_in":3600,"expires_at":"#));
        let (s, _, again) = t.call("POST", "/auth/v1/token?grant_type=refresh_token", Some(&body), &[], None).await;
        assert_eq!((s, again.as_str()), (400, r#"{"code":400,"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token"}"#));

        // Signing out ends the person's refresh tokens; only the person signed in keeps a working session.
        let (s, _, body) = t.call("POST", "/auth/v1/logout", None, &[("authorization", &bearer)], None).await;
        assert_eq!((s, body.as_str()), (204, ""));
        let fresh_refresh = json::parse(&fresh).unwrap().get("refresh_token").and_then(Js::as_str).unwrap().to_string();
        let (s, _, _) = t.call("POST", "/auth/v1/token?grant_type=refresh_token", Some(&format!(r#"{{"refresh_token":"{fresh_refresh}"}}"#)), &[], None).await;
        assert_eq!(s, 400);
        let strict = Gateway::open(c.service().await, Options { data: t.data.clone(), restrict_sessions: true }).await.unwrap();
        assert_eq!(strict.who(&[("authorization".into(), bearer.clone())]).role, Role::Anon);
        strict.set_person(Some(Person { id: t.user.clone(), email: String::new() }));
        assert_eq!(strict.who(&[("authorization".into(), bearer.clone())]).role, Role::Authenticated);

        let (s, h, _) = t.call("GET", "/auth/v1/authorize?provider=google", None, &[], None).await;
        assert_eq!((s, header(&h, "location")), (302, Some("/app")));
        let (s, _, body) = t.call("GET", "/auth/v1/signup", None, &[], None).await;
        assert_eq!((s, body.as_str()), (404, r#"{"code":404,"msg":"Not available in the Mac app: /auth/v1/signup"}"#));
        let (s, _, _) = t.call("DELETE", &format!("/auth/v1/admin/users/{}", t.other), None, &[], Some(person(&t.user))).await;
        assert_eq!(s, 403);
        let (s, _, body) = t.call("DELETE", &format!("/auth/v1/admin/users/{}", t.other), None, &[], Some(Caller::service())).await;
        assert_eq!((s, body.as_str()), (200, "{}"));
        let (s, _, body) = t.call("GET", "/elsewhere", None, &[], None).await;
        assert_eq!((s, body.as_str()), (404, r#"{"message":"Not part of the local Supabase: /elsewhere"}"#));
    });
}

#[test]
fn keeps_files_and_signed_links() {
    let Some(c) = TempCluster::start() else { return };
    tauri::async_runtime::block_on(async {
        let t = setup(&c).await;
        let me = || Some(person(&t.user));
        let (s, _, body) = t.call("POST", "/storage/v1/object/exports/a/report.csv", Some("x,y\n1,2"), &[("content-type", "text/csv")], me()).await;
        assert_eq!((s, body.as_str()), (200, r#"{"Key":"exports/a/report.csv","Id":"exports/a/report.csv"}"#));
        let (s, _, body) = t.call("POST", "/storage/v1/object/exports/a/report.csv", Some("again"), &[("content-type", "text/csv")], me()).await;
        assert_eq!((s, body.as_str()), (409, r#"{"statusCode":"409","error":"Error","message":"The resource already exists"}"#));
        let (s, h, body) = t.call("GET", "/storage/v1/object/exports/a/report.csv", None, &[], me()).await;
        assert_eq!((s, body.as_str(), header(&h, "content-type"), header(&h, "cache-control")), (200, "x,y\n1,2", Some("text/csv"), Some("private, max-age=60")));
        let (s, _, _) = t.call("GET", "/storage/v1/object/exports/a/report.csv", None, &[], Some(Caller::anon())).await;
        assert_eq!(s, 401);

        // A browser's multipart upload: the file part is the object.
        let form = "--XyZ\r\nContent-Disposition: form-data; name=\"cacheControl\"\r\n\r\n3600\r\n--XyZ\r\nContent-Disposition: form-data; name=\"\"; filename=\"logo.png\"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--XyZ--\r\n";
        let (s, _, _) = t.call("PUT", "/storage/v1/object/media/logo.png", Some(form), &[("content-type", "multipart/form-data; boundary=XyZ")], me()).await;
        assert_eq!(s, 200);
        let (_, h, body) = t.call("GET", "/storage/v1/object/authenticated/media/logo.png", None, &[], me()).await;
        assert_eq!((body.as_str(), header(&h, "content-type")), ("PNGDATA", Some("image/png")));

        let (_, _, signed) = t.call("POST", "/storage/v1/object/sign/exports/a/report.csv", Some(r#"{"expiresIn":60}"#), &[], me()).await;
        let url = json::parse(&signed).unwrap().get("signedURL").and_then(Js::as_str).unwrap().to_string();
        assert!(url.starts_with("/object/sign/exports/a/report.csv?token="), "{url}");
        let (s, _, body) = t.call("GET", &format!("/storage/v1{url}"), None, &[], Some(Caller::anon())).await;
        assert_eq!((s, body.as_str()), (200, "x,y\n1,2"));
        let (s, _, body) = t.call("GET", "/storage/v1/object/sign/exports/a/report.csv?token=1.abc", None, &[], None).await;
        assert_eq!((s, body.as_str()), (400, r#"{"message":"Invalid or expired link"}"#));
        let (_, _, many) = t.call("POST", "/storage/v1/object/sign/exports", Some(r#"{"expiresIn":60,"paths":["a/report.csv"]}"#), &[], me()).await;
        assert!(many.starts_with(r#"[{"error":null,"path":"a/report.csv","signedURL":"/object/sign/exports/a/report.csv?token="#), "{many}");

        let (_, _, up) = t.call("POST", "/storage/v1/object/upload/sign/exports/b.txt", None, &[], me()).await;
        let token = json::parse(&up).unwrap().get("token").and_then(Js::as_str).unwrap().to_string();
        let (s, _, body) = t.call("PUT", &format!("/storage/v1/object/upload/sign/exports/b.txt?token={token}"), Some("hello"), &[("content-type", "text/plain")], Some(Caller::anon())).await;
        assert_eq!((s, body.as_str()), (200, r#"{"Key":"exports/b.txt"}"#));

        let (_, _, listed) = t.call("POST", "/storage/v1/object/list/exports", Some(r#"{"prefix":"a"}"#), &[], me()).await;
        assert!(listed.starts_with(r#"[{"name":"report.csv","id":"exports/a/report.csv","updated_at":""#) && listed.contains(r#""metadata":{"size":7,"mimetype":"text/csv"}"#), "{listed}");
        let (_, _, listed) = t.call("POST", "/storage/v1/object/list/exports", Some(r#"{"prefix":"","limit":1,"offset":5}"#), &[], me()).await;
        assert_eq!(listed, "[]");

        let (s, _, body) = t.call("GET", "/storage/v1/object/exports/x%2F..%2F..%2Fsecret", None, &[], me()).await;
        assert_eq!((s, body.as_str()), (400, r#"{"statusCode":"400","error":"Error","message":"Invalid object path"}"#));
        let (s, _, body) = t.call("DELETE", "/storage/v1/object/exports", Some(r#"{"prefixes":["a/report.csv"]}"#), &[], me()).await;
        assert_eq!((s, body.as_str()), (200, r#"[{"name":"a/report.csv"}]"#));
        let (s, _, _) = t.call("GET", "/storage/v1/object/exports/a/report.csv", None, &[], me()).await;
        assert_eq!(s, 404);
        let (s, _, body) = t.call("GET", "/storage/v1/object/public/exports/b.txt", None, &[], None).await;
        assert_eq!((s, body.as_str()), (404, r#"{"message":"Not found"}"#));
    });
}

#[test]
fn packs_replies_as_the_window_did() {
    let r = GwResponse::json(201, Some(&Js::Null), vec![("Content-Range".into(), "*/1".into())]);
    assert_eq!(r.headers, vec![("content-range".to_string(), "*/1".to_string()), ("content-type".to_string(), JSON_TYPE.to_string())]);
    let packed = r.pack();
    let len = u32::from_le_bytes([packed[0], packed[1], packed[2], packed[3]]) as usize;
    assert_eq!(std::str::from_utf8(&packed[4..4 + len]).unwrap(), r#"{"status":201,"headers":{"content-range":"*/1","content-type":"application/json; charset=utf-8"}}"#);
    assert_eq!(&packed[4 + len..], b"null");
    assert_eq!(decode_component("a%20b%2F"), Some("a b/".into()));
    assert_eq!(decode_component("bad%2"), None);
    assert_eq!(decode_component("%E0%A4%A"), None);
    assert_eq!(slice_bound(-1.0, 5), 4);
    assert_eq!(slice_bound(f64::NAN, 5), 0);
}
