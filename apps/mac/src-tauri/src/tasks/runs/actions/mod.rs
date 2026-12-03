//! The action catalog (packages/runs/src/actions): each module keeps its actions in its own file; keys are
//! "<module>.<verb>" and never change once used (runs store them).

pub mod ads;
pub mod common;
pub mod content;
pub mod experiments;
pub mod insights;
pub mod journeys;
pub mod leads;
pub mod measure;
pub mod money;
pub mod outreach;
pub mod pages;
pub mod partners;
pub mod site;

use super::types::ActionDef;

/// Every module's actions, in actions/index.ts's order.
pub static ALL: &[&[ActionDef]] = &[
    leads::ACTIONS,
    outreach::ACTIONS,
    partners::ACTIONS,
    journeys::ACTIONS,
    common::ACTIONS,
    pages::ACTIONS,
    money::ACTIONS,
    site::ACTIONS,
    measure::ACTIONS,
    content::ACTIONS,
    insights::ACTIONS,
    ads::ACTIONS,
    experiments::ACTIONS,
];
