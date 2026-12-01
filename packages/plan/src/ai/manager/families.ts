// The model families the manager watches for new models (owner, 2026-12-02:
// "best and latest local AI models … updated when a new version is
// released"): Qwen, Gemma, Phi, Llama and SmolLM for the language models,
// e5 and bge for embeddings, GLiNER for entities and Parakeet for speech. Each
// family says where its prebuilt files are published, which repositories count
// (instruct models, not base, vision, coder or speculative-decoding variants)
// and which file a Mac downloads. A new model is only ever offered after it
// passed the same per-feature gate on the Mac (decide.ts).

import type { MemoryTier } from "../local/features";
import type { ModelRole } from "./types";

export type ModelFamily = {
  family: string;
  role: ModelRole;
  /** Hugging Face searches: models by `author` whose name contains `search`. */
  searches: { author: string; search: string }[];
  /** Repositories that count (the whole id, e.g. unsloth/Qwen3.5-4B-GGUF). */
  match: RegExp;
  /** Variants left out even when they match. */
  exclude?: RegExp;
  /** The files to download from a repository's file list, as [name in the data folder, path in the repository]. */
  files(siblings: readonly string[], repo: string): [string, string][] | null;
};

/** Licences a model may have to be offered automatically; others are listed and held (an Owner decides). */
export const ALLOWED_LICENCES = ["apache-2.0", "mit"];

const NOT_CHAT = /(-|_)(base|vl|coder|mtp|thinking|reasoning|asr|tts|omni|embedding|reranker|math|guard|audio|vision|flash-next)(-|_|$)/i;

/** The Q4_K_M file at the repository's root (the quantisation every shipped language model uses). */
function q4(siblings: readonly string[]): [string, string][] | null {
  const f = siblings.find((s) => !s.includes("/") && /-Q4_K_M\.gguf$/i.test(s) && !/mmproj/i.test(s));
  return f ? [["model.gguf", f]] : null;
}

/** An int8 ONNX model and its tokenizer. */
function onnx(siblings: readonly string[]): [string, string][] | null {
  const model = ["onnx/model_int8.onnx", "onnx/model_qint8_avx512_vnni.onnx", "onnx/model_quantized.onnx", "onnx/model_uint8.onnx"].find((p) => siblings.includes(p));
  return model && siblings.includes("tokenizer.json") ? [["model.onnx", model], ["tokenizer.json", "tokenizer.json"]] : null;
}

export const MODEL_FAMILIES: ModelFamily[] = [
  { family: "Qwen", role: "llm", searches: [{ author: "unsloth", search: "Qwen3" }, { author: "ggml-org", search: "Qwen3" }], match: /^(unsloth|ggml-org|Qwen)\/Qwen\d+(\.\d+)?-\d+(\.\d+)?B(-A\d+(\.\d+)?B)?(-Instruct(-\d+)?)?-GGUF$/i, exclude: NOT_CHAT, files: q4 },
  { family: "Gemma", role: "llm", searches: [{ author: "unsloth", search: "gemma" }], match: /^unsloth\/gemma-\d+(n)?-(E)?\d+(\.\d+)?B-it-GGUF$/i, exclude: NOT_CHAT, files: q4 },
  { family: "Phi", role: "llm", searches: [{ author: "unsloth", search: "Phi-4" }], match: /^unsloth\/Phi-\d+(\.\d+)?-mini(-instruct)?-GGUF$/i, exclude: NOT_CHAT, files: q4 },
  { family: "Llama", role: "llm", searches: [{ author: "unsloth", search: "Llama" }], match: /^unsloth\/Llama-\d+(\.\d+)?-\d+B-Instruct-GGUF$/i, exclude: NOT_CHAT, files: q4 },
  { family: "SmolLM", role: "llm", searches: [{ author: "unsloth", search: "SmolLM" }], match: /^unsloth\/SmolLM\d+-\d+(\.\d+)?B-GGUF$/i, exclude: NOT_CHAT, files: q4 },
  { family: "e5", role: "embed", searches: [{ author: "intfloat", search: "multilingual-e5" }], match: /^intfloat\/multilingual-e5-(small|base)(-instruct)?$/i, files: onnx },
  { family: "bge", role: "embed", searches: [{ author: "BAAI", search: "bge-m3" }, { author: "BAAI", search: "bge-small" }], match: /^BAAI\/bge-(m3|small-en-v\d(\.\d)?)$/i, files: onnx },
  { family: "GLiNER", role: "entities", searches: [{ author: "onnx-community", search: "gliner" }], match: /^onnx-community\/gliner[_-]multi[\w.-]*$/i, files: onnx },
  // Voice (the assistant's Parakeet TDT v3, an ONNX export): watched and listed, always held (no gate on a Mac).
  { family: "Parakeet", role: "speech", searches: [{ author: "istupakov", search: "parakeet" }, { author: "nvidia", search: "parakeet" }], match: /^(istupakov\/parakeet-tdt-[\d.]+b-v\d+-onnx|nvidia\/parakeet-tdt-[\d.]+b-v\d+)$/i, files: () => null },
];

/** Parameters in billions from a repository name: "Qwen3.5-9B" → 9; "Qwen3.6-35B-A3B" → 35, 3 active; "gemma-4-E4B" → 4. */
export function paramsOf(repo: string): { params: number; activeParams: number } | null {
  const base = repo.split("/").pop() ?? repo;
  const m = base.match(/-E?(\d+(?:\.\d+)?)B(?:-A(\d+(?:\.\d+)?)B)?(?=-|$)/i);
  if (!m) return null;
  const params = Number(m[1]);
  return { params, activeParams: m[2] ? Number(m[2]) : params };
}

/** The catalogue name for a new model's repository: "unsloth/Qwen3.8-27B-GGUF" → "qwen3.8-27b". */
export function nameOf(repo: string): string {
  return (repo.split("/").pop() ?? repo)
    .replace(/-GGUF$/i, "")
    .replace(/-Instruct(-\d+)?$/i, "")
    .toLowerCase()
    .slice(0, 60);
}

/**
 * The smallest memory tier that may load a model of this size (the ceiling rule, same as the manifest): language
 * models up to 3.5 GB from 16 GB Macs (the 4B class), up to 8 GB from 24 GB (the 9B class), up to 24 GB from 32 GB
 * (the 35B mixture of experts); embeddings and entity models on every Mac. Null: too big for any Mac tier.
 */
export function tierFor(role: ModelRole, bytes: number): MemoryTier | null {
  if (role !== "llm") return bytes <= 1.5e9 ? "8gb" : bytes <= 4e9 ? "16gb" : null;
  if (bytes <= 3.5e9) return "16gb";
  if (bytes <= 8e9) return "24gb";
  if (bytes <= 24e9) return "32gb";
  return null;
}

/** Memory while running, roughly: a GGUF model is read into memory plus its context and buffers; ONNX about twice its size. */
export function memoryFor(role: ModelRole, bytes: number): number {
  return role === "llm" ? Math.round(bytes * 1.07 + 512 * 2 ** 20) : Math.round(bytes * 2 + 350 * 2 ** 20);
}

/** "Qwen3.8 27B" from "qwen3.8-27b". */
export function labelOf(repo: string): string {
  const base = (repo.split("/").pop() ?? repo).replace(/-GGUF$/i, "").replace(/-Instruct(-\d+)?$/i, "");
  return base.replace(/-(?=E?\d+(\.\d+)?B)/i, " ").replace(/-it$/i, "").replace(/-/g, " ").slice(0, 60);
}
