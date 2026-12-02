//! intent_watch's `news` detector (packages/leads/src/signals-news.ts detectNews, web-search.ts newsSearch and
//! prefetch with DataForSEO's Standard queue, the worker's search.ts searchesLeft, the Mac's local headline model):
//! a news search through the one search service (paid, through the team budget) while the workspace has searches
//! left, else GDELT.
//! (intel2-B: not ported yet.)

use super::intent_watch::{DetectResult, Deps, Pacer, Target};
use crate::tasks::{TaskCtx, TaskError};

pub struct News {
    pub search_on: bool,
}

impl News {
    pub async fn load(_ctx: &TaskCtx, search_on: bool, _deps: &Deps) -> Result<News, TaskError> {
        Ok(News { search_on })
    }

    /// DataForSEO's cheaper Standard queue: the run's news searches queued per workspace, waited for, then read
    /// from the cache by each check (intent-watch.ts, before the news detector's loop).
    pub async fn prefetch(&self, _ctx: &TaskCtx, _targets: &[Target], _deadline: f64) {}

    pub async fn detect(&self, _ctx: &TaskCtx, _t: &Target, _pacer: &Pacer) -> Result<DetectResult, String> {
        Err("This detector isn't ported yet.".into())
    }
}
