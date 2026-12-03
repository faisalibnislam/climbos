//! Phone numbers checked locally (packages/leads/src/phones.ts on libphonenumber-js/max).
//!
//! CONTRACT (native-enrich): signatures fixed; native-enrich-sources fills the bodies. JSON is phones.ts's shapes.

use serde_json::Value;

/// `phoneRegion(country, domain)`: the default region for reading numbers, None when unknown.
pub fn phone_region(country: Option<&str>, domain: Option<&str>) -> Option<String> {
    let _ = (country, domain);
    None
}

/// `checkPhone(raw, region)` -> PhoneVerdict JSON (`{ valid: true, e164, display, country, type, ext? }` or
/// `{ valid: false, raw, reason }`).
pub fn check_phone(raw: &str, region: Option<&str>) -> Value {
    let _ = region;
    serde_json::json!({ "valid": false, "raw": raw, "reason": "not checked" })
}

/// `checkPhones(raws, region)` -> PhoneCheck JSON.
pub fn check_phones(raws: &[String], region: Option<&str>) -> Value {
    let _ = region;
    serde_json::json!({ "valid": [], "invalid": raws.iter().map(|r| serde_json::json!({ "valid": false, "raw": r, "reason": "not checked" })).collect::<Vec<_>>() })
}

/// `describePhoneCheck(c)`.
pub fn describe_phone_check(c: &Value) -> String {
    let _ = c;
    String::new()
}
