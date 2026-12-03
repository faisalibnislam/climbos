use std::sync::Mutex;

use super::*;
use crate::api::ai::assistant::run_assistant;
use crate::api::ai::local::{LocalAi, Route};
use crate::api::ai::provider::{CallError, FakeModel, Generated, ToolCall};
use crate::api::ai::run::{Choice, FinishRun, RunResult, StartRun};
use crate::api::BoxFuture;

#[test]
fn the_curated_list_reads_and_checks_choices() {
    let c = curated();
    let names: Vec<&str> = c.providers.iter().map(|p| p.provider.as_str()).collect();
    assert_eq!(names, ["google", "anthropic", "openai", "openrouter"]);
    for p in &c.providers {
        assert!(Provider::parse(&p.provider).is_some(), "{}", p.provider);
        assert!(!p.models.is_empty());
    }
    assert!(curated_provider(Provider::Anthropic).unwrap().models.iter().any(|m| m.id == "claude-sonnet-5-5"));
    assert_eq!(parse_choice(&json!({ "provider": "openrouter", "model": "anthropic/claude-haiku-5.5" })), Ok(Some(ModelChoice { provider: Provider::Openrouter, model: "anthropic/claude-haiku-5.5".into() })));
    assert_eq!(parse_choice(&Value::Null), Ok(None));
    assert!(parse_choice(&json!({ "provider": "google", "model": "gemini-1.0-pro" })).is_err());
    assert!(parse_choice(&json!({ "provider": "gateway", "model": "x" })).is_err());
    assert_eq!(key_problem("short"), Some("That doesn't look like an API key. Copy the whole key and paste it again."));
    assert_eq!(key_problem("sk-or-v1-0123456789abcdef"), None);
}

#[test]
fn the_assistant_key_overrides_the_shared_one() {
    let all = SealedKeys { assistant: Some("A".into()), shared: Some("S".into()), workspace: Some("W".into()) };
    assert_eq!(pick_key(&all), Some((KeySource::Assistant, "A")));
    assert_eq!(pick_key(&SealedKeys { assistant: None, ..all.clone() }), Some((KeySource::Shared, "S")));
    assert_eq!(pick_key(&SealedKeys { assistant: None, shared: None, ..all }), Some((KeySource::Workspace, "W")));
    assert_eq!(pick_key(&SealedKeys::default()), None);
}

/// Ports that record runs and route-log lines; nothing real is called.
#[derive(Default)]
struct FakePorts {
    runs: Mutex<Vec<StartRun>>,
    events: Mutex<Vec<Value>>,
}

impl Ports for FakePorts {
    fn chain(&self) -> BoxFuture<Vec<Choice>> {
        Box::pin(async { vec![] })
    }
    fn api_key(&self, _: &Choice) -> BoxFuture<Result<Option<String>, String>> {
        Box::pin(async { Ok(None) })
    }
    fn start(&self, run: StartRun) -> BoxFuture<Result<String, String>> {
        self.runs.lock().unwrap().push(run);
        Box::pin(async { Ok("6f1c2a4e-0000-4000-8000-00000000c3c3".into()) })
    }
    fn finish(&self, _: FinishRun) -> BoxFuture<Option<f64>> {
        Box::pin(async { Some(0.0) })
    }
    fn create_model(&self, p: Provider, _: &str, _: Tier) -> Arc<dyn Model> {
        Arc::new(FakeModel::new(p, "x", vec![]))
    }
    fn record(&self, e: Value) -> BoxFuture<()> {
        self.events.lock().unwrap().push(e);
        Box::pin(async {})
    }
}

/// A local model port whose stand-in answers in text.
struct FakeLocal(FakeModel);

impl LocalAi for FakeLocal {
    fn route(&self, _: &str) -> BoxFuture<Route> {
        Box::pin(async { Route::Local { model: "qwen-local".into(), why: "test".into() } })
    }
    fn model(&self, _: &str, _: &str) -> Arc<dyn Model> {
        Arc::new(self.0.clone())
    }
    fn tier(&self) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
    }
}

fn opts(model_calls: Arc<Mutex<u32>>) -> RunOpts {
    let call: super::super::run::Call = Arc::new(move |model: Arc<dyn Model>| {
        let n = model_calls.clone();
        Box::pin(async move {
            *n.lock().unwrap() += 1;
            match model.generate(CallOptions { messages: vec![Msg::User("hi".into())], max_tokens: 10, ..Default::default() }, None, Abort::default()).await {
                Ok(g) => Outcome::Ok { usage: g.usage, output: json!({ "text": g.text, "provider": model.provider().name(), "model": model.model_id() }) },
                Err(e) => Outcome::failed(format!("call failed: {}", e.message), TokenUsage::default()),
            }
        })
    });
    let mut messages = Messages::for_feature("assistant_chat");
    messages.off = "no cloud".into();
    messages.no_cloud = Some("no cloud".into());
    RunOpts { feature: "assistant_chat".into(), target: Some("assistant".into()), tier: Tier::Rewrite, call, messages, workspace_id: None }
}

fn candidate(role: &'static str, m: Option<FakeModel>) -> Candidate {
    let (provider, model_id) = m.as_ref().map_or((Provider::Openai, "gpt-6-luna".to_string()), |m| (m.provider, m.model.clone()));
    Candidate { provider, model_id, own: false, role, model: Ok(m.map(|m| Arc::new(m) as Arc<dyn Model>)) }
}

fn said(text: &str) -> Result<Generated, CallError> {
    Ok(Generated { text: text.into(), usage: TokenUsage { input_tokens: 10, output_tokens: 5 }, finish_reason: "stop".into(), ..Default::default() })
}

/// The 1.5.00 failure on the main model (any failure, a 400 too) moves the step to the backup, another provider.
#[test]
fn the_backup_answers_when_the_main_model_fails() {
    tauri::async_runtime::block_on(async {
        let main = FakeModel::new(Provider::Google, "gemini-3.8-flash", vec![Err(CallError::new(Some(400), "google answered 400: Function call is missing a thought_signature in functionCall parts."))]);
        let backup = FakeModel::new(Provider::Anthropic, "claude-haiku-5-5", vec![said("Here you go.")]);
        let ports = FakePorts::default();
        let calls = Arc::new(Mutex::new(0));
        let out = run_assistant(&ports, vec![candidate("main", Some(main.clone())), candidate("backup", Some(backup.clone()))], None, None, &opts(calls.clone()), &Abort::default()).await;
        let RunResult::Ok { output, .. } = out else { panic!("{out:?}") };
        assert_eq!((output["text"].clone(), output["provider"].clone()), (json!("Here you go."), json!("anthropic")));
        let runs = ports.runs.lock().unwrap();
        assert_eq!(runs.iter().map(|r| (r.provider.as_str(), r.model.as_str())).collect::<Vec<_>>(), [("google", "gemini-3.8-flash"), ("anthropic", "claude-haiku-5-5")]);
        let events = ports.events.lock().unwrap();
        assert_eq!(events[0]["outcome"], "failed");
        assert!(events[0]["detail"].as_str().unwrap().starts_with("main: call failed: google answered 400"));
        assert_eq!(events[1]["outcome"], "succeeded");
    });
}

/// Both cloud models failing (or no key at all) fall to this Mac's model; without one the message says nothing of
/// credits.
#[test]
fn local_answers_last_and_failures_never_mention_credits() {
    tauri::async_runtime::block_on(async {
        let bad = || FakeModel::new(Provider::Openai, "gpt-6-luna", vec![Err(CallError::new(Some(500), "openai answered 500: overloaded"))]);
        let local = FakeModel::new(Provider::Local, "qwen-local", vec![said("From this Mac.")]);
        let ports = FakePorts::default();
        let out = run_assistant(&ports, vec![candidate("main", Some(bad())), candidate("backup", Some(bad()))], Some(Arc::new(FakeLocal(local))), None, &opts(Default::default()), &Abort::default()).await;
        let RunResult::Ok { output, .. } = out else { panic!("{out:?}") };
        assert_eq!((output["text"].clone(), output["local"].clone()), (json!("From this Mac."), json!(true)));
        assert_eq!(ports.runs.lock().unwrap().last().unwrap().provider, "local");

        // No key anywhere, no local model: the "no cloud" message.
        let out = run_assistant(&FakePorts::default(), vec![candidate("main", None)], None, None, &opts(Default::default()), &Abort::default()).await;
        assert_eq!(out, RunResult::Err("no cloud".into()));
        // A failure with nothing left.
        let out = run_assistant(&FakePorts::default(), vec![candidate("main", Some(bad()))], None, None, &opts(Default::default()), &Abort::default()).await;
        let RunResult::Err(e) = out else { panic!() };
        assert_eq!(e, "The AI provider didn't answer, so nothing changed. Please try again.");
        assert!(!e.contains("credit"));
    });
}

/// The test exchange: one message, one tool call answered, and the replay sent back with the follow-up.
#[test]
fn the_test_makes_one_tool_round_trip() {
    tauri::async_runtime::block_on(async {
        let replay = json!({ "provider": "google", "model": "gemini-3.8-flash", "parts": [{ "functionCall": { "name": "climbos_ping", "args": { "word": "ok" } }, "thoughtSignature": "SIG" }] });
        let first = Generated { tool_calls: vec![ToolCall { id: "call_0".into(), name: "climbos_ping".into(), input: json!({ "word": "ok" }) }], replay: Some(replay.clone()), usage: TokenUsage { input_tokens: 50, output_tokens: 5 }, ..Default::default() };
        let m = FakeModel::new(Provider::Google, "gemini-3.8-flash", vec![Ok(first), said("OK")]);
        let out = test_exchange(Arc::new(m.clone()), Abort::default()).await;
        let Outcome::Ok { output, usage } = out else { panic!("{out:?}") };
        assert_eq!(output, json!({ "reply": "OK", "toolRoundTrip": true }));
        assert_eq!(usage, TokenUsage { input_tokens: 60, output_tokens: 10 });
        let seen = m.seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        let Msg::Assistant { replay: sent, .. } = &seen[1].messages[1] else { panic!() };
        assert_eq!(sent.as_ref(), Some(&replay));
    });
}

mod end_to_end {
    use std::sync::Arc;

    use serde_json::{json, Value};

    use crate::api::ai::endpoints::AiDeps;
    use crate::api::ai::models::{Provider, Tier};
    use crate::api::ai::provider::{FakeModel, Generated, Model, ToolCall};
    use crate::api::tests::{block, ctx_with, person, req, scratch, PERSON_ID};
    use crate::api::{Caller, Reply, Router};
    use crate::db::testing::TempCluster;

    const ADMIN_ID: &str = "00000000-0000-0000-0000-0000000000a2";
    const MEMBER_ID: &str = "00000000-0000-0000-0000-0000000000a3";

    fn router() -> Router {
        let mut r = Router::new();
        crate::api::ai::endpoints::register(&mut r);
        crate::api::endpoints::register(&mut r);
        r
    }

    fn as_user(id: &str) -> Caller {
        Caller { claims: json!({ "sub": id, "role": "authenticated" }), ..person() }
    }

    async fn post(r: &Router, c: &Arc<crate::api::Ctx>, who: Caller, path: &str, body: Value) -> Reply {
        r.answer(req(c, "POST", path, &body.to_string(), who)).await
    }

    #[test]
    fn owners_and_admins_set_it_members_cant_and_the_test_is_accounted() {
        let Some(cluster) = TempCluster::start() else { return };
        let dir = scratch("assistant-admin");
        block(async {
            let c = ctx_with(&dir, Some(cluster.service().await));
            for (id, email, role) in [(PERSON_ID, "o@example.com", "owner"), (ADMIN_ID, "a@example.com", "admin"), (MEMBER_ID, "m@example.com", "member")] {
                c.query("insert into auth.users (id, email) values ($1, $2)", &[json!(id), json!(email)]).await.unwrap();
                c.query("insert into public.team_members (user_id, role) values ($1, $2)", &[json!(id), json!(role)]).await.unwrap();
            }
            let key = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [7u8; 32]);
            std::fs::write(dir.join("local-keys.json"), json!({ "secretKey": "s", "storageSecret": "s", "connectionsKey": key, "unsubscribeSecret": "u" }).to_string()).unwrap();
            let ws = c.query("insert into public.workspaces (name, slug) values ('Acme', 'acme') returning id::text as id", &[]).await.unwrap()[0]["id"].as_str().unwrap().to_string();
            let r = router();
            let base = "/__climbos/ai/assistant-admin";

            // Members: refused everywhere, nothing changed.
            for path in ["view", "save", "test"] {
                let res = post(&r, &c, as_user(MEMBER_ID), &format!("{base}/{path}"), json!({ "main": { "provider": "google", "model": "gemini-3.8-flash" } })).await;
                assert_eq!(res.status, 403, "{path}");
                assert_eq!(res.body_json()["error"], "Only an Owner or Admin can change the assistant.");
            }
            assert!(c.query("select 1 from public.platform_settings where key = 'assistant_ai'", &[]).await.unwrap().is_empty());

            // The Owner sees the curated list; the Admin saves a main and backup.
            let v = post(&r, &c, person(), &format!("{base}/view"), json!({})).await;
            assert_eq!(v.status, 200);
            let v = v.body_json();
            assert_eq!(v["providers"].as_array().unwrap().len(), 4);
            assert_eq!((v["main"].clone(), v["backup"].clone()), (Value::Null, Value::Null));
            let saved = post(&r, &c, as_user(ADMIN_ID), &format!("{base}/save"), json!({ "main": { "provider": "google", "model": "gemini-3.8-flash" }, "backup": { "provider": "anthropic", "model": "claude-haiku-5-5" } })).await;
            assert_eq!(saved.status, 200, "{:?}", saved.body_json());
            assert_eq!(saved.body_json()["backup"], json!({ "provider": "anthropic", "model": "claude-haiku-5-5" }));
            let same = post(&r, &c, person(), &format!("{base}/save"), json!({ "backup": { "provider": "google", "model": "gemini-3.8-flash" } })).await;
            assert_eq!((same.status, same.body_json()["error"].clone()), (400, json!("Pick a different backup model, or none.")));
            let odd = post(&r, &c, person(), &format!("{base}/save"), json!({ "main": { "provider": "google", "model": "gemini-0" } })).await;
            assert_eq!(odd.status, 400);

            // Keys: the shared Admin › API keys key, then an assistant-only key that overrides it (last four only).
            assert_eq!(post(&r, &c, person(), "/__climbos/admin/secret", json!({ "provider": "google_ai", "label": "Main", "key": "AIza-shared-key-0000000000001111" })).await.status, 200);
            assert_eq!(super::open_key(&c, Provider::Google, Some(&ws)).await.unwrap(), Some(("AIza-shared-key-0000000000001111".into(), super::KeySource::Shared)));
            let k = post(&r, &c, as_user(ADMIN_ID), &format!("{base}/save"), json!({ "key": { "provider": "google", "value": "AIza-assistant-only-000000002222" } })).await;
            assert_eq!(k.status, 200, "{:?}", k.body_json());
            let g = k.body_json()["providers"].as_array().unwrap().iter().find(|p| p["provider"] == "google").cloned().unwrap();
            assert_eq!((g["assistantKey"]["last4"].clone(), g["sharedKey"]["last4"].clone()), (json!("2222"), json!("1111")));
            assert!(!k.body_json().to_string().contains("AIza-assistant-only"), "never the key itself");
            let stored = c.query("select value::text as v from public.platform_settings where key = 'assistant_ai_keys'", &[]).await.unwrap()[0]["v"].as_str().unwrap().to_string();
            assert!(stored.contains("\"ciphertext\": \"v2.") && !stored.contains("AIza-assistant-only"), "sealed: {stored}");
            assert_eq!(super::open_key(&c, Provider::Google, Some(&ws)).await.unwrap(), Some(("AIza-assistant-only-000000002222".into(), super::KeySource::Assistant)));
            // OpenRouter is a slot in Admin › API keys too.
            assert_eq!(post(&r, &c, person(), "/__climbos/admin/secret", json!({ "provider": "openrouter", "label": "Main", "key": "sk-or-v1-000000000000003333" })).await.status, 200);
            assert_eq!(super::open_key(&c, Provider::Openrouter, None).await.unwrap().map(|k| k.1), Some(super::KeySource::Shared));

            // The test: a fake Gemini that calls the tool, then answers; one run recorded, its cost shown.
            let call = Generated { tool_calls: vec![ToolCall { id: "call_0".into(), name: "climbos_ping".into(), input: json!({ "word": "ok" }) }], usage: crate::api::ai::data::TokenUsage { input_tokens: 80, output_tokens: 6 }, ..Default::default() };
            let fake = FakeModel::new(Provider::Google, "gemini-3.8-flash", vec![Ok(call), Ok(Generated { text: "OK".into(), usage: crate::api::ai::data::TokenUsage { input_tokens: 90, output_tokens: 1 }, ..Default::default() })]);
            let f = fake.clone();
            c.set_ext("ai", AiDeps { make_model: Some(Arc::new(move |p: Provider, k: &str, _t: Tier| { assert_eq!((p, k), (Provider::Google, "AIza-assistant-only-000000002222")); Arc::new(f.clone()) as Arc<dyn Model> })), budget: Some(None) });
            let t = post(&r, &c, as_user(ADMIN_ID), &format!("{base}/test"), json!({ "which": "main" })).await.body_json();
            assert_eq!((t["ok"].clone(), t["reply"].clone(), t["toolRoundTrip"].clone(), t["keySource"].clone()), (json!(true), json!("OK"), json!(true), json!("assistant")), "{t}");
            assert!(t["costUsd"].as_f64().unwrap() > 0.0);
            let runs = c.query("select feature, provider, model, target from public.ai_runs", &[]).await.unwrap();
            assert_eq!(runs, vec![json!({ "feature": "assistant_chat", "provider": "google", "model": "gemini-3.8-flash", "target": "assistant_test" })]);
            // The provider's exact words on a failure.
            let failing = FakeModel::new(Provider::Anthropic, "claude-haiku-5-5", vec![Err(crate::api::ai::provider::CallError::new(Some(401), "anthropic answered 401: invalid x-api-key"))]);
            let f = failing.clone();
            c.set_ext("ai", AiDeps { make_model: Some(Arc::new(move |_p: Provider, _k: &str, _t: Tier| Arc::new(f.clone()) as Arc<dyn Model>)), budget: Some(None) });
            assert_eq!(post(&r, &c, person(), "/__climbos/admin/secret", json!({ "provider": "anthropic", "label": "Main", "key": "sk-ant-test-1234567890" })).await.status, 200);
            let t = post(&r, &c, person(), &format!("{base}/test"), json!({ "which": "backup" })).await.body_json();
            assert_eq!((t["ok"].clone(), t["error"].clone()), (json!(false), json!("anthropic answered 401: invalid x-api-key")), "{t}");
        });
    }
}
