//! The local AI models manager on this Mac (Admin › Local AI models), moved from the engine
//! (src/engine/models/manager.ts and packages/plan/src/ai/manager): the catalogue of pinned versions, the router's
//! decisions, downloads, staging, switches and rollbacks, removal and clean-up, and the `/__climbos/models*` answers.

pub mod ai_admin;
pub mod api;
pub mod background_gate;
pub mod core;
pub mod decide;
pub mod downloads;
pub mod families;
pub mod gate;
pub mod hf;
pub mod iso;
pub mod service;
pub mod types;
pub mod updates;
pub mod view;
