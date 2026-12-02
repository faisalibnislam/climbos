//! Tool detection on a home page (packages/leads/src/tools.ts detectTools with fingerprints.ts, tech.ts
//! detectTech/detectTechEvidence, tech-rules.ts, tech-versions.ts, tech-lifecycle.ts and webappanalyzer's
//! fingerprints from packages/leads/data/webappanalyzer).
//! (intel2-D: not ported yet.)

use super::tools::DetectedTool;

/// tools.ts detectTools: climbOS's rules plus webappanalyzer's, with versions and their lifecycle status.
pub fn detect_tools(_html: &str, _headers: &[(String, String)]) -> Vec<DetectedTool> {
    Vec::new()
}
