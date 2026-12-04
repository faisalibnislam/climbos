//! Smart search in Rust (docs/native-rust-plan.md sections 3-4; docs/intelligence-reference.md "Search"): the rules
//! that read a query as filter chips (parse.rs, checked against the TypeScript's readings in data/parse-golden.json),
//! meaning (e5 nearest values) and the small Qwen for leftover words, ⌘K's meaning results, the value-vector indexer,
//! and similar companies. The RPC names and JSON are the TypeScript's (apps/mac/src/engine/search/rpc.ts,
//! apps/mac/src/engine/topics-rpc.ts), so the interface calls them unchanged.
//!
//! Wiring (the app's, once the Node engine stops answering these):
//!   - `search::register(r)` in api::register_all: climbos_smart_parse, climbos_smart_palette, climbos_similar_companies,
//!     climbos_directory_suggest and climbos_directory_fit_meaning (directory_ai.rs).
//!   - `search::configure(SearchDeps { values, embed, generate, .. })` when the models are known (rules only before).
//!   - `search::start_indexer(..)` to fill the value stores in the background.

pub mod cache;
pub mod directory_ai;
pub mod directory_titles;
pub mod js;
pub mod lexicon;
pub mod llm;
pub mod meaning;
pub mod parse;
pub mod places;
pub mod rpc;
pub mod topics;
pub mod types;
pub mod values;

#[cfg(test)]
mod tests;

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use serde_json::Value;

use crate::api::{ApiError, BoxFuture, Ctx, Router};
use crate::db::{QueryRequest, Role};

pub use rpc::{qwen_generate, DirectorySearch, Generate, Search, SearchDeps};
pub use values::{e5_embed, CanRun, Embed, SmallSource, TitleSource, ValueIndexer, ValueSources, ValueVectors};

/// The database as the search RPCs use it: one statement as a role with the caller's claims (tests give a fake).
pub trait Db: Send + Sync {
    fn query(&self, role: Role, claims: Value, sql: &'static str, params: Vec<Value>) -> BoxFuture<Result<Vec<Value>, ApiError>>;
}

/// The app's database through the API context.
pub struct CtxDb(pub Arc<Ctx>);

impl Db for CtxDb {
    fn query(&self, role: Role, claims: Value, sql: &'static str, params: Vec<Value>) -> BoxFuture<Result<Vec<Value>, ApiError>> {
        let ctx = self.0.clone();
        Box::pin(async move {
            let req = QueryRequest { sql: sql.into(), params, role: Some(role), claims: Some(claims), ..Default::default() };
            ctx.db()?.query(&req).await.map(|r| r.rows).map_err(|e| ApiError::from_db(e, role))
        })
    }
}

/// The search RPCs' state (caches, wiring), one for the app.
pub fn search() -> &'static Search {
    static S: OnceLock<Search> = OnceLock::new();
    S.get_or_init(Search::default)
}

/// Gives the search RPCs the models and the Directory's search (any part may stay None).
pub fn configure(deps: SearchDeps) {
    search().configure(deps);
}

/// Adds smart search's RPCs to the router.
pub fn register(r: &mut Router) {
    r.rpc("climbos_smart_parse", |call| async move { search().parse(&CtxDb(call.ctx.clone()), &call.args, &call.caller).await.map(Some) });
    r.rpc("climbos_smart_palette", |call| async move { search().palette(&CtxDb(call.ctx.clone()), &call.args, &call.caller).await.map(Some) });
    r.rpc("climbos_directory_suggest", |call| async move { search().directory_suggest(&CtxDb(call.ctx.clone()), &call.args, &call.caller).await.map(Some) });
    r.rpc("climbos_directory_fit_meaning", |call| async move { search().directory_fit_meaning(&CtxDb(call.ctx.clone()), &call.args, &call.caller).await.map(Some) });
    r.rpc("climbos_similar_companies", |call| async move { topics::similar_companies(&CtxDb(call.ctx.clone()), &call.args, &call.caller).await.map(Some) });
}

/// The workspaces' small lists for the indexer: contacts' roles, signal and tender titles (read as the app).
pub fn small_from_db(ctx: Arc<Ctx>) -> SmallSource {
    Arc::new(move || {
        let ctx = ctx.clone();
        Box::pin(async move {
            let q = |sql: &'static str| {
                let ctx = ctx.clone();
                async move { ctx.query(sql, &[]).await.map(|rows| rows.iter().map(|r| js::string(Some(&r["v"]))).collect::<Vec<_>>()).map_err(|e| e.text().to_string()) }
            };
            Ok(vec![
                ("title".to_string(), q("select distinct role as v from public.contacts where role is not null and length(role) between 2 and 120 limit 200000").await?),
                ("signal".to_string(), q("select distinct title as v from public.company_signals limit 200000").await?),
                ("tender".to_string(), q("select distinct title as v from public.tenders limit 200000").await?),
            ])
        })
    })
}

/// Starts the value indexer: its first pass a minute from now, then every 15 minutes. `embed` is the background e5
/// (e.g. [`e5_embed`] with the installed e5-small files); `can_run` says whether background model work may run now
/// (see [`may_index`]); `titles` is the Directory's titles source (directory_titles.rs), None until the Directory
/// provides one; `small` is usually [`small_from_db`].
pub fn start_indexer(data_dir: PathBuf, embed: Embed, can_run: CanRun, titles: Option<Arc<dyn TitleSource>>, small: Option<SmallSource>, log: Option<values::Log>) -> Arc<ValueIndexer> {
    let vv = Arc::new(ValueVectors::new(data_dir, embed));
    let ix = ValueIndexer::new(vv, ValueSources { titles, small }, can_run, None, log);
    ix.start(Duration::from_secs(60));
    ix
}

/// Whether the indexer may run now (what main.ts's canRun checked): the background gate lets it
/// (models/manager/background_gate.rs background_model_wait is None), the models aren't paused, smart search's
/// switch is on and e5 is installed.
pub fn may_index(gate_wait: Option<&str>, paused: Option<&str>, search_on: bool, e5_installed: bool) -> bool {
    gate_wait.is_none() && paused.is_none() && search_on && e5_installed
}
