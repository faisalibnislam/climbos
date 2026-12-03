//! Company profiles' shapes (packages/leads/src/profile/types.ts): every value cites the page it came from and a
//! short quote that is in that page's text.

use serde::{Deserialize, Serialize};

/// One value with where it came from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SourcedItem {
    pub value: String,
    pub url: String,
    pub quote: String,
}

/// A profile field: its items, how sure, which step and model, and whether the text says it outright.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProfileField {
    pub items: Vec<SourcedItem>,
    pub confidence: f64,
    pub method: String,
    pub model: Option<String>,
    pub stated: bool,
}

pub const PROFILE_FIELDS: [&str; 11] = ["summary", "sells", "customer_types", "industries_served", "audience", "sizes", "business_model", "locations", "markets", "certifications", "languages"];

pub const BUSINESS_MODELS: [&str; 18] = [
    "manufacturer",
    "distributor_wholesaler",
    "retailer",
    "ecommerce",
    "saas",
    "software_vendor",
    "agency",
    "consultancy",
    "professional_firm",
    "it_services_msp",
    "contractor_trades",
    "clinic_practice",
    "hospitality_venue",
    "logistics_provider",
    "marketplace",
    "financial_services",
    "education_provider",
    "nonprofit",
];

pub const SERVED_INDUSTRIES: [&str; 16] = [
    "manufacturing",
    "retail_ecommerce",
    "professional_services",
    "healthcare",
    "finance_insurance",
    "logistics_transport",
    "construction_property",
    "hospitality_leisure",
    "technology_software",
    "education",
    "public_sector",
    "energy_utilities",
    "nonprofit",
    "automotive",
    "agriculture_food",
    "media_entertainment",
];

pub const CUSTOMER_SIZES: [&str; 5] = ["small", "mid_market", "enterprise", "consumers", "public_bodies"];

/// One page as the profile steps read it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct ProfilePage {
    pub url: String,
    pub kind: String,
    pub lines: Vec<String>,
    pub headings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub footer: Option<Vec<String>>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub lang: Option<String>,
    pub hreflang: Vec<String>,
    pub address: Option<String>,
}

/// A field per key, in PROFILE_FIELDS order where it matters.
pub type Fields = std::collections::BTreeMap<String, ProfileField>;
