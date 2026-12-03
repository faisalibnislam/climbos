//! Looking up actions and recipes (actions/index.ts actionFor, recipes/index.ts recipeFor).

use super::types::{ActionDef, Recipe};

/// Every playbook's key (packages/plan/src/advisor/playbooks.ts PLAYBOOKS), in its order. A key without a recipe is a
/// guided checklist. fixtures/runs.json checks the list against the TypeScript.
pub const PLAYBOOK_KEYS: &[&str] = &[
    "fix-slowest-mobile-page",
    "rewrite-titles-for-searchers",
    "local-search-basics",
    "find-pages-losing-search-clicks",
    "plan-steady-helpful-content",
    "cap-ad-spend-while-testing",
    "one-clear-next-step",
    "test-stronger-offer",
    "shorten-enquiry-form",
    "fix-broken-links-and-contact-details",
    "follow-up-unbooked-enquiries",
    "welcome-new-customers",
    "win-back-lapsed-customers",
    "remind-clients-to-rebook",
    "guide-trial-users-to-first-win",
    "check-in-before-renewal",
    "show-a-starting-price",
    "bundle-products-for-order-value",
    "free-delivery-threshold",
    "package-services-into-tiers",
    "stop-discounting-by-default",
    "build-nearby-business-list",
    "personal-outreach-to-best-fit",
    "clear-stalled-deals",
    "import-existing-contacts",
    "partner-referrals",
    "ask-for-reviews-after-visit",
    "read-complaints-first",
    "reply-to-every-review",
    "show-testimonials-where-people-decide",
    "share-customer-stories",
    "fix-what-the-site-check-found",
];

/// The checklist recipe (fallback.ts checklistRecipe): never run by the job, so it needs no steps here.
static CHECKLIST: Recipe = Recipe { key: "checklist", parse: |v| Ok(v.clone()), steps: |_| vec![], checklist: true };

/// Every action, in the catalog's order.
pub fn actions() -> impl Iterator<Item = &'static ActionDef> {
    super::actions::ALL.iter().flat_map(|m| m.iter())
}

/// Every recipe with its own steps.
pub fn recipes() -> impl Iterator<Item = &'static Recipe> {
    super::recipes::ALL.iter().flat_map(|m| m.iter())
}

/// actionFor(): the action, or "Unknown action: x.".
pub fn action_for(key: &str) -> Result<&'static ActionDef, String> {
    actions().find(|a| a.key == key).ok_or_else(|| format!("Unknown action: {key}."))
}

/// recipeFor(): the playbook's own recipe, its checklist, or None for an unknown key.
pub fn recipe_for(key: &str) -> Option<&'static Recipe> {
    if key.is_empty() {
        return None;
    }
    recipes().find(|r| r.key == key).or_else(|| PLAYBOOK_KEYS.contains(&key).then_some(&CHECKLIST))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn keys_are_unique_and_every_recipe_has_a_playbook() {
        let mut seen = HashSet::new();
        for a in actions() {
            assert!(seen.insert(a.key), "Two actions use the key {}.", a.key);
        }
        let mut seen = HashSet::new();
        for r in recipes() {
            assert!(seen.insert(r.key), "Two recipes for {}.", r.key);
            assert!(PLAYBOOK_KEYS.contains(&r.key), "Recipe {} has no playbook.", r.key);
        }
    }
}
