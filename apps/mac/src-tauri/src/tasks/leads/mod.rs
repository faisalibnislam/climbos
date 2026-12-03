//! What the lead finder's Rust ports share (packages/leads/src), used by enrichment and company profiles alike: the
//! one page-text step (models/text.ts), domhandler's tree (dom.rs), the one page extractor (extract.ts extractPage)
//! and website.ts's isHtml / looksLikeBotWall (page_facts.rs).

pub mod text;
pub mod dom;
pub mod extract;
pub mod page_facts;
/// tools.ts detectStack: climbOS's rules and the webappanalyzer fingerprints, versions and their lifecycle.
pub mod stack;
