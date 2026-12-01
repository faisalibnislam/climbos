//! The Directory's keyword and name search index on disk (Tantivy).

use serde_json::Value;

pub fn handle(op: &str, params: &Value, emit: &crate::Emit) -> Result<Value, String> {
    let _ = params;
    let _ = emit;
    Err(format!("The app doesn't know dir.{op}."))
}
