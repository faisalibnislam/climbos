//! Cloud and local AI in Rust (the engine's /__climbos/ai/* endpoints, apps/mac/src/engine/desktop-api/ai.ts and
//! assistant.ts): the provider calls, the router and its accounting, the team's spending limits, the assistant's
//! steps and the AI tasks the window asks for.

pub mod assistant;
pub mod assistant_settings;
pub mod brief;
pub mod check;
pub mod cloud;
pub mod data;
pub mod endpoints;
pub mod local;
#[cfg(feature = "app")]
pub mod local_models;
pub mod models;
pub mod ports;
pub mod prices;
pub mod provider;
pub mod run;
pub mod spend;
pub mod tasks;

use std::sync::Arc;

/// The team's cloud budget, when there is one.
pub type CloudBudgetRef = Option<Arc<dyn cloud::CloudBudget>>;
