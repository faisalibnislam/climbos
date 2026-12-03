//! The recipe registry (packages/runs/src/recipes): playbook key -> recipe. Playbooks without a recipe get the guided
//! checklist (fallback.ts), which the job never runs.

pub mod ads;
pub mod content;
pub mod experiments;
pub mod insights;
pub mod journeys;
pub mod leads;
pub mod measure;
pub mod money;
pub mod pages;
pub mod partners;
pub mod site;

use super::types::Recipe;

/// Every module's recipes, in recipes/index.ts's order.
pub static ALL: &[&[Recipe]] = &[
    leads::RECIPES,
    partners::RECIPES,
    journeys::RECIPES,
    pages::RECIPES,
    money::RECIPES,
    site::RECIPES,
    measure::RECIPES,
    content::RECIPES,
    insights::RECIPES,
    ads::RECIPES,
    experiments::RECIPES,
];
