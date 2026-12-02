//! site_audit (apps/worker/src/tasks/site-audit.ts). This branch holds the growth plan's parts only; the crawl and the
//! task itself come from the crawl branch.

pub mod plan;
pub mod profile;

#[cfg(test)]
mod plan_tests;
