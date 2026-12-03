//! The providers over HTTP against a local fake (no real provider is ever called): answers shaped like each
//! provider's, and the follow-up requests checked for what must come back unchanged (Gemini's thoughtSignature,
//! Anthropic's signed thinking blocks, OpenRouter's reasoning_details).

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::*;
use crate::api::ai::assistant::{parse_step_request, run_step};
use crate::api::ai::run::Outcome;

/// One request the fake received.
#[derive(Debug, Clone)]
pub struct Seen {
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub body: Value,
}

/// A local HTTP server answering each request with the next scripted answer (content type, body), then closing.
pub struct FakeHttp {
    pub url: String,
    pub seen: Arc<Mutex<Vec<Seen>>>,
}

impl FakeHttp {
    pub fn start(answers: Vec<(&'static str, String)>) -> FakeHttp {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let seen: Arc<Mutex<Vec<Seen>>> = Default::default();
        let log = seen.clone();
        std::thread::spawn(move || {
            for (kind, body) in answers {
                let Ok((mut s, _)) = listener.accept() else { return };
                let mut buf = Vec::new();
                let mut chunk = [0u8; 8192];
                let head_end = loop {
                    let n = s.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        break None;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        break Some(i);
                    }
                };
                let Some(head_end) = head_end else { continue };
                let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
                let mut lines = head.split("\r\n");
                let path = lines.next().unwrap_or("").split(' ').nth(1).unwrap_or("").to_string();
                let headers: Vec<(String, String)> = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_lowercase(), v.trim().to_string())).collect();
                let len: usize = headers.iter().find(|(k, _)| k == "content-length").and_then(|(_, v)| v.parse().ok()).unwrap_or(0);
                let mut rest = buf[head_end + 4..].to_vec();
                while rest.len() < len {
                    let n = s.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    rest.extend_from_slice(&chunk[..n]);
                }
                let body_in: Value = serde_json::from_slice(&rest).unwrap_or(Value::Null);
                log.lock().unwrap().push(Seen { path, headers, body: body_in });
                let reply = format!("HTTP/1.1 200 OK\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                let _ = s.write_all(reply.as_bytes());
            }
        });
        FakeHttp { url, seen }
    }

    pub fn seen(&self) -> Vec<Seen> {
        self.seen.lock().unwrap().clone()
    }
}

fn sse(events: &[Value]) -> String {
    events.iter().map(|e| format!("data: {e}\n\n")).collect()
}

fn endpoints(url: &str) -> Endpoints {
    Endpoints { anthropic: url.into(), openai: url.into(), google: url.into(), gateway: url.into(), openrouter: url.into() }
}

fn header<'a>(s: &'a Seen, k: &str) -> Option<&'a str> {
    s.headers.iter().find(|(h, _)| h == k).map(|(_, v)| v.as_str())
}

fn tools() -> Vec<Value> {
    vec![json!({ "name": "find_leads", "description": "Finds leads.", "parameters": { "type": "object", "properties": { "q": { "type": "string" } } } }), json!({ "name": "count_leads", "description": "Counts leads.", "parameters": { "type": "object", "properties": {} } })]
}

/// The window's next request after a step, as loop.ts builds it: the step's text, tool calls and replay, then the
/// tools' results.
fn next_request(first: &Value, step: &Value, results: Vec<Value>) -> Value {
    let mut messages = first["messages"].as_array().cloned().unwrap();
    messages.push(json!({ "role": "assistant", "text": step["text"], "toolCalls": step["toolCalls"], "replay": step["replay"] }));
    messages.push(json!({ "role": "tool", "results": results }));
    json!({ "messages": messages, "tools": first["tools"] })
}

fn ok_output(o: Outcome) -> Value {
    match o {
        Outcome::Ok { output, .. } => output,
        Outcome::Failed { reason, .. } => panic!("the step failed: {reason}"),
    }
}

/// Gemini 3 streams its function calls with a thoughtSignature (and a closing signature-only part); the follow-up
/// steps of the same turn, through the window's JSON and the masking, send those parts back exactly.
#[test]
fn gemini_thought_signatures_go_back_unchanged_across_steps() {
    tauri::async_runtime::block_on(async {
        let first_answer = sse(&[
            json!({ "candidates": [{ "content": { "role": "model", "parts": [{ "text": "Let me " }] } }] }),
            json!({ "candidates": [{ "content": { "role": "model", "parts": [{ "text": "look." }] } }] }),
            json!({ "candidates": [{ "content": { "role": "model", "parts": [
                { "functionCall": { "name": "find_leads", "args": { "q": "dentists in Leeds" } }, "thoughtSignature": "CiQBVKhc7mSIG_A+/==" },
                { "functionCall": { "name": "count_leads", "args": {} } }
            ] } }] }),
            json!({ "candidates": [{ "content": { "role": "model", "parts": [{ "text": "", "thoughtSignature": "EpcBCpQBAdHtim9SIG_T==" }] }, "finishReason": "STOP" }], "usageMetadata": { "promptTokenCount": 900, "candidatesTokenCount": 30, "thoughtsTokenCount": 120 } }),
        ]);
        let second_answer = sse(&[
            json!({ "candidates": [{ "content": { "role": "model", "parts": [{ "functionCall": { "name": "count_leads", "args": { "q": "dentists" } }, "thoughtSignature": "SIG_STEP_2" }] }, "finishReason": "STOP" }], "usageMetadata": { "promptTokenCount": 1000, "candidatesTokenCount": 10 } }),
        ]);
        let third_answer = sse(&[json!({ "candidates": [{ "content": { "role": "model", "parts": [{ "text": "There are 12 dentists.", "thoughtSignature": "SIG_END" }] }, "finishReason": "STOP" }], "usageMetadata": { "promptTokenCount": 1100, "candidatesTokenCount": 8 } })]);
        let fake = FakeHttp::start(vec![("text/event-stream", first_answer), ("text/event-stream", second_answer), ("text/event-stream", third_answer)]);
        let model: Arc<dyn Model> = Arc::new(HttpModel::new(Provider::Google, "gemini-3.8-flash", "test-key", endpoints(&fake.url)));

        let first = json!({ "messages": [{ "role": "user", "text": "How many dentists in Leeds? Mail jane@acme.com" }], "tools": tools() });
        let step1 = ok_output(run_step(model.clone(), &parse_step_request(&first).unwrap(), Some(Arc::new(|_: &str| {})), Abort::default()).await);
        assert_eq!(step1["text"], "Let me look.");
        assert_eq!(step1["toolCalls"][0]["name"], "find_leads");
        // In the order they came: the streamed text joined, the calls verbatim, the closing signature on its own part.
        let expected_parts = json!([
            { "text": "Let me look." },
            { "functionCall": { "name": "find_leads", "args": { "q": "dentists in Leeds" } }, "thoughtSignature": "CiQBVKhc7mSIG_A+/==" },
            { "functionCall": { "name": "count_leads", "args": {} } },
            { "text": "", "thoughtSignature": "EpcBCpQBAdHtim9SIG_T==" }
        ]);
        assert_eq!(step1["replay"], json!({ "provider": "google", "model": "gemini-3.8-flash", "parts": expected_parts }));

        // Step 2: the window sends the step back (as JSON) with the tools' results.
        let second = next_request(&first, &step1, vec![json!({ "id": step1["toolCalls"][0]["id"], "name": "find_leads", "output": "{\"ok\":true,\"summary\":\"12 found\"}" }), json!({ "id": step1["toolCalls"][1]["id"], "name": "count_leads", "output": "{\"ok\":true}" })]);
        let step2 = ok_output(run_step(model.clone(), &parse_step_request(&second).unwrap(), Some(Arc::new(|_: &str| {})), Abort::default()).await);
        let sent = fake.seen();
        assert_eq!(sent[1].path, "/models/gemini-3.8-flash:streamGenerateContent?alt=sse");
        assert_eq!(header(&sent[1], "x-goog-api-key"), Some("test-key"));
        let contents = &sent[1].body["contents"];
        assert_eq!(contents[1], json!({ "role": "model", "parts": expected_parts }), "the model's parts go back exactly, signatures on their own parts");
        assert_eq!(contents[2]["parts"][0]["functionResponse"]["name"], "find_leads");
        // The person's email was masked one way before it left; the replay was not touched by the masking.
        assert!(!contents[0].to_string().contains("jane@acme.com"));

        // Step 3: both earlier steps of the turn keep their own signatures.
        let third = next_request(&second, &step2, vec![json!({ "id": step2["toolCalls"][0]["id"], "name": "count_leads", "output": "{\"ok\":true,\"data\":12}" })]);
        let step3 = ok_output(run_step(model, &parse_step_request(&third).unwrap(), Some(Arc::new(|_: &str| {})), Abort::default()).await);
        assert_eq!(step3["text"], "There are 12 dentists.");
        let contents = &fake.seen()[2].body["contents"];
        assert_eq!(contents[1]["parts"], expected_parts);
        assert_eq!(contents[3]["parts"], json!([{ "functionCall": { "name": "count_leads", "args": { "q": "dentists" } }, "thoughtSignature": "SIG_STEP_2" }]));
    });
}

/// Gemini's function call ids, when it gives them, go back on the function responses.
#[test]
fn gemini_function_call_ids_are_echoed() {
    let parts = json!([{ "functionCall": { "id": "fc-7", "name": "find_leads", "args": {} }, "thoughtSignature": "S" }]);
    let o = CallOptions {
        messages: vec![
            Msg::User("hi".into()),
            Msg::Assistant { text: String::new(), tool_calls: vec![ToolCall { id: "fc-7".into(), name: "find_leads".into(), input: json!({}) }], replay: Some(json!({ "provider": "google", "model": "g", "parts": parts })) },
            Msg::Tool(vec![ToolResult { id: "fc-7".into(), name: "find_leads".into(), output: "ok".into() }]),
        ],
        max_tokens: 10,
        ..Default::default()
    };
    let b = google_body("g", &o);
    assert_eq!(b["contents"][1]["parts"], parts);
    assert_eq!(b["contents"][2]["parts"][0]["functionResponse"]["id"], "fc-7");
}

/// A replay from another model, or one that no longer matches the message, isn't used: the message is rebuilt and
/// Gemini's first function call carries the documented placeholder signature instead of none.
#[test]
fn gemini_without_a_usable_replay_gets_the_placeholder_signature() {
    let call = ToolCall { id: "call_0".into(), name: "find_leads".into(), input: json!({ "q": "x" }) };
    let parts = json!([{ "functionCall": { "name": "find_leads", "args": { "q": "x" } }, "thoughtSignature": "REAL" }]);
    let body = |replay: Option<Value>| {
        let o = CallOptions { messages: vec![Msg::User("hi".into()), Msg::Assistant { text: String::new(), tool_calls: vec![call.clone(), ToolCall { id: "call_1".into(), name: "count_leads".into(), input: json!({}) }], replay }], max_tokens: 10, ..Default::default() };
        google_body("gemini-3.8-flash", &o)["contents"][1]["parts"].clone()
    };
    let rebuilt = json!([
        { "functionCall": { "name": "find_leads", "args": { "q": "x" } }, "thoughtSignature": GEMINI_SKIP_SIGNATURE },
        { "functionCall": { "name": "count_leads", "args": {} } }
    ]);
    // Another model's signature.
    assert_eq!(body(Some(json!({ "provider": "google", "model": "gemini-3.6-flash", "parts": parts }))), rebuilt);
    // Changed since (one call fewer than the message).
    assert_eq!(body(Some(json!({ "provider": "google", "model": "gemini-3.8-flash", "parts": parts }))), rebuilt);
    // Before 1.5.01 there was no replay at all.
    assert_eq!(body(None), rebuilt);
    // Another provider's replay.
    assert_eq!(body(Some(json!({ "provider": "anthropic", "model": "gemini-3.8-flash", "content": [] }))), rebuilt);
}

/// Anthropic's thinking blocks (with their signatures) and redacted thinking come back first and unchanged.
#[test]
fn anthropic_thinking_blocks_go_back_unchanged() {
    tauri::async_runtime::block_on(async {
        let first_answer = sse(&[
            json!({ "type": "message_start", "message": { "usage": { "input_tokens": 500 } } }),
            json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "thinking", "thinking": "", "signature": "" } }),
            json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "thinking_delta", "thinking": "The person wants " } }),
            json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "thinking_delta", "thinking": "dentists." } }),
            json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "signature_delta", "signature": "EqQBCgIYAhIM1gbcDa9GJwZA2b3h" } }),
            json!({ "type": "content_block_stop", "index": 0 }),
            json!({ "type": "content_block_start", "index": 1, "content_block": { "type": "redacted_thinking", "data": "EmwKAhgBEgy3va3pzix" } }),
            json!({ "type": "content_block_stop", "index": 1 }),
            json!({ "type": "content_block_start", "index": 2, "content_block": { "type": "text", "text": "" } }),
            json!({ "type": "content_block_delta", "index": 2, "delta": { "type": "text_delta", "text": "Looking." } }),
            json!({ "type": "content_block_stop", "index": 2 }),
            json!({ "type": "content_block_start", "index": 3, "content_block": { "type": "tool_use", "id": "toolu_01", "name": "find_leads", "input": {} } }),
            json!({ "type": "content_block_delta", "index": 3, "delta": { "type": "input_json_delta", "partial_json": "{\"q\":\"den" } }),
            json!({ "type": "content_block_delta", "index": 3, "delta": { "type": "input_json_delta", "partial_json": "tists\"}" } }),
            json!({ "type": "content_block_stop", "index": 3 }),
            json!({ "type": "message_delta", "delta": { "stop_reason": "tool_use" }, "usage": { "output_tokens": 60 } }),
        ]);
        let second_answer = json!({ "content": [{ "type": "text", "text": "12 found." }], "usage": { "input_tokens": 700, "output_tokens": 5 }, "stop_reason": "end_turn" }).to_string();
        let fake = FakeHttp::start(vec![("text/event-stream", first_answer), ("application/json", second_answer)]);
        let m = HttpModel::new(Provider::Anthropic, "claude-sonnet-5-5", "test-key", endpoints(&fake.url));
        let user = Msg::User("Find dentists".into());
        let g = m.generate(CallOptions { messages: vec![user.clone()], max_tokens: 100, ..Default::default() }, Some(Arc::new(|_: &str| {})), Abort::default()).await.unwrap();
        assert_eq!(g.text, "Looking.");
        let blocks = json!([
            { "type": "thinking", "thinking": "The person wants dentists.", "signature": "EqQBCgIYAhIM1gbcDa9GJwZA2b3h" },
            { "type": "redacted_thinking", "data": "EmwKAhgBEgy3va3pzix" },
            { "type": "text", "text": "Looking." },
            { "type": "tool_use", "id": "toolu_01", "name": "find_leads", "input": { "q": "dentists" } }
        ]);
        assert_eq!(g.replay, Some(json!({ "provider": "anthropic", "model": "claude-sonnet-5-5", "content": blocks })));
        let follow = CallOptions {
            messages: vec![user, Msg::Assistant { text: g.text.clone(), tool_calls: g.tool_calls.clone(), replay: g.replay.clone() }, Msg::Tool(vec![ToolResult { id: "toolu_01".into(), name: "find_leads".into(), output: "12".into() }])],
            max_tokens: 100,
            ..Default::default()
        };
        let g2 = m.generate(follow, None, Abort::default()).await.unwrap();
        assert_eq!(g2.text, "12 found.");
        let sent = fake.seen();
        assert_eq!(sent[1].path, "/messages");
        assert_eq!(sent[1].body["messages"][1], json!({ "role": "assistant", "content": blocks }));
        assert_eq!(sent[1].body["messages"][2]["content"][0]["tool_use_id"], "toolu_01");
    });
}

/// OpenRouter: OpenAI-compatible chat completions with tools at /chat/completions, the app named, max_tokens, and
/// the streamed reasoning_details put together and sent back on the assistant message.
#[test]
fn openrouter_requests_take_its_shape() {
    tauri::async_runtime::block_on(async {
        let first_answer = sse(&[
            json!({ "choices": [{ "delta": { "reasoning_details": [{ "type": "reasoning.text", "text": "Need to ", "signature": null, "id": "r1", "format": "anthropic-claude-v1", "index": 0 }] } }] }),
            json!({ "choices": [{ "delta": { "reasoning_details": [{ "type": "reasoning.text", "text": "search.", "signature": "SIGR", "index": 0 }] } }] }),
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "id": "call_a", "type": "function", "function": { "name": "find_leads", "arguments": "{\"q\":\"x\"}" } }] }, "finish_reason": "tool_calls" }] }),
            json!({ "choices": [], "usage": { "prompt_tokens": 40, "completion_tokens": 9 } }),
        ]);
        let second_answer = json!({ "choices": [{ "message": { "role": "assistant", "content": "Done." }, "finish_reason": "stop" }], "usage": { "prompt_tokens": 60, "completion_tokens": 2 } }).to_string();
        let fake = FakeHttp::start(vec![("text/event-stream", first_answer), ("application/json", second_answer)]);
        let m = HttpModel::new(Provider::Openrouter, "anthropic/claude-haiku-5.5", "or-test-key", endpoints(&fake.url));
        let tool = ToolSpec { name: "find_leads".into(), description: "Finds leads.".into(), parameters: json!({ "type": "object" }) };
        let opts = CallOptions { system: Some("sys".into()), messages: vec![Msg::User("hi".into())], tools: vec![tool.clone()], max_tokens: 50, ..Default::default() };
        let g = m.generate(opts, Some(Arc::new(|_: &str| {})), Abort::default()).await.unwrap();
        assert_eq!(g.tool_calls, vec![ToolCall { id: "call_a".into(), name: "find_leads".into(), input: json!({ "q": "x" }) }]);
        let details = json!([{ "type": "reasoning.text", "text": "Need to search.", "signature": "SIGR", "id": "r1", "format": "anthropic-claude-v1", "index": 0 }]);
        assert_eq!(g.replay, Some(json!({ "provider": "openrouter", "model": "anthropic/claude-haiku-5.5", "reasoning_details": details })));
        let follow = CallOptions {
            messages: vec![Msg::User("hi".into()), Msg::Assistant { text: g.text.clone(), tool_calls: g.tool_calls.clone(), replay: g.replay.clone() }, Msg::Tool(vec![ToolResult { id: "call_a".into(), name: "find_leads".into(), output: "ok".into() }])],
            tools: vec![tool],
            max_tokens: 50,
            ..Default::default()
        };
        assert_eq!(m.generate(follow, None, Abort::default()).await.unwrap().text, "Done.");
        let sent = fake.seen();
        let first = &sent[0];
        assert_eq!(first.path, "/chat/completions");
        assert_eq!(header(first, "authorization"), Some("Bearer or-test-key"));
        assert_eq!(header(first, "x-title"), Some("climbOS"));
        assert_eq!(first.body["model"], "anthropic/claude-haiku-5.5");
        assert_eq!(first.body["max_tokens"], 50);
        assert!(first.body.get("max_completion_tokens").is_none());
        assert_eq!(first.body["messages"][0], json!({ "role": "system", "content": "sys" }));
        assert_eq!(first.body["tools"][0], json!({ "type": "function", "function": { "name": "find_leads", "description": "Finds leads.", "parameters": { "type": "object" } } }));
        assert_eq!(first.body["stream"], true);
        // The follow-up has no system message: user, assistant (with its reasoning), tool.
        let assistant = &sent[1].body["messages"][1];
        assert_eq!(assistant["reasoning_details"], details);
        assert_eq!(assistant["tool_calls"][0]["id"], "call_a");
        assert_eq!(sent[1].body["messages"][2], json!({ "role": "tool", "tool_call_id": "call_a", "content": "ok" }));
    });
}

/// OpenAI's Chat Completions has no reasoning to pass back: its request shape is unchanged and keeps
/// max_completion_tokens.
#[test]
fn openai_keeps_its_shape() {
    let o = CallOptions { messages: vec![Msg::User("hi".into()), Msg::Assistant { text: "a".into(), tool_calls: vec![], replay: Some(json!({ "provider": "openrouter", "model": "m", "reasoning_details": [{ "type": "reasoning.text" }] })) }], max_tokens: 9, ..Default::default() };
    let b = openai_body(Provider::Openai, "m", &o, false);
    assert_eq!(b["max_completion_tokens"], 9);
    assert!(b["messages"][1].get("reasoning_details").is_none(), "another provider's reasoning isn't sent");
}
