//! The local models as the AI clean-up uses them: the app's models module (crate::models, e5, GLiNER and Qwen in
//! Rust), called directly where the TypeScript called the shell's models.* commands.
//!
//! Which files are installed, their pinned versions, the language model the router picks for "directory_clean" and the
//! call slots shared with enrichment were the TypeScript models service's (service.ts cleanModels()); that service
//! isn't in Rust yet, so the app hands the job a [`ModelFiles`] (or any [`CleanModels`]) through
//! `super::set_deps`. Until it does, the clean-up runs the rules only, as the TypeScript did without the shell.

use std::path::PathBuf;

use serde_json::{json, Value};

use climbos_directory::aiclean::models::{CleanModels, Entity, Has, Versions};

/// The installed model files and their pinned versions ("e5-small@614241f").
#[derive(Clone, Debug, Default)]
pub struct ModelFiles {
    /// e5: (model.onnx, tokenizer.json, version).
    pub embed: Option<(PathBuf, PathBuf, String)>,
    /// GLiNER: (model.onnx, tokenizer.json, version).
    pub entities: Option<(PathBuf, PathBuf, String)>,
    /// Qwen: (model.gguf, version).
    pub llm: Option<(PathBuf, String)>,
}

impl CleanModels for ModelFiles {
    fn has(&self) -> Has {
        Has { embed: self.embed.is_some(), entities: self.entities.is_some(), llm: self.llm.is_some() }
    }

    fn versions(&self) -> Versions {
        Versions { embed: self.embed.as_ref().map(|e| e.2.clone()), entities: self.entities.as_ref().map(|e| e.2.clone()), llm: self.llm.as_ref().map(|e| e.1.clone()) }
    }

    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let (onnx, tok, _) = self.embed.as_ref().ok_or("The embedding model isn't installed.")?;
        let out = crate::models::handle("models.embed", &json!({ "onnx": onnx, "tokenizer": tok, "texts": texts }), &|_| {})?;
        serde_json::from_value(out.get("vectors").cloned().unwrap_or(Value::Null)).map_err(|e| e.to_string())
    }

    fn extract_entities(&self, text: &str, labels: &[&str], threshold: f64) -> Result<Vec<Entity>, String> {
        let (onnx, tok, _) = self.entities.as_ref().ok_or("The people model (GLiNER) isn't installed.")?;
        let out = crate::models::handle("models.extract_entities", &json!({ "onnx": onnx, "tokenizer": tok, "text": text, "labels": labels, "threshold": threshold }), &|_| {})?;
        Ok(out
            .get("entities")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .map(|e| Entity {
                        text: e.get("text").and_then(Value::as_str).unwrap_or_default().to_string(),
                        label: e.get("label").and_then(Value::as_str).unwrap_or_default().to_string(),
                        score: e.get("score").and_then(Value::as_f64).unwrap_or(0.0),
                        start: e.get("start").and_then(Value::as_u64).unwrap_or(0) as usize,
                        end: e.get("end").and_then(Value::as_u64).unwrap_or(0) as usize,
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    fn generate_json(&self, prompt: &str, schema: &Value, system: &str, max_tokens: usize) -> Option<Value> {
        let (gguf, _) = self.llm.as_ref()?;
        let out = crate::models::handle("models.generate_json", &json!({ "gguf": gguf, "prompt": prompt, "schema": schema, "system": system, "maxTokens": max_tokens }), &|_| {}).ok()?;
        out.get("json").cloned().filter(|v| !v.is_null())
    }
}
