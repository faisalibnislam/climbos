// The local AI models climbOS can download (docs/mac-architecture-plan.md
// stage 2b). Not in the app download: each file comes on first use straight
// from Hugging Face, pinned to a commit (owner decision 2026-12-01), is
// checked against its size and SHA-256, and is kept in
// <data folder>/models/<name>/<sha256>/. CLIMBOS_MODELS_URL points at a
// mirror laid out as <base>/<name>/<sha256>/<file> instead (tests, offline).
//
// Sources (Hugging Face, pinned to a commit), checked 2026-12-01:
// - e5-small: intfloat/multilingual-e5-small @614241f6, onnx/model_qint8_avx512_vnni.onnx (the authors' own int8
//   ONNX) and tokenizer.json. MIT.
// - gliner-multi: onnx-community/gliner_multi-v2.1 @6ddaeb94, onnx/model_int8.onnx and tokenizer.json, an ONNX
//   conversion of urchade/gliner_multi-v2.1 (Apache-2.0).
// - qwen3-1.7b: unsloth/Qwen3-1.7B-GGUF @d7f544ee, Qwen3-1.7B-Q4_K_M.gguf (Qwen publishes only Q8_0 at this size).
//   Apache-2.0 (Qwen/Qwen3-1.7B).
// - qwen3-4b: Qwen/Qwen3-4B-GGUF @bc640142, Qwen3-4B-Q4_K_M.gguf (Qwen's own). Apache-2.0.
// - parakeet-tdt-v3: istupakov/parakeet-tdt-0.6b-v3-onnx @8f23f0c0, an int8 ONNX export of NVIDIA's
//   nvidia/parakeet-tdt-0.6b-v3 (CC-BY-4.0, attribution in NOTICE): the assistant's voice input, on this Mac only
//   (apps/mac/src-tauri/src/models/speech.rs). Downloaded by whoever first presses the mic, not by tier.
// - For the AI features (2026-12-01), all Q4_K_M, Apache-2.0 (licences of Qwen/Qwen3.5-* and Qwen/Qwen3.6-35B-A3B):
//   unsloth/Qwen3.5-2B-GGUF @f6d5376b, unsloth/Qwen3.5-4B-GGUF @e87f1764, unsloth/Qwen3.5-9B-GGUF @3885219b, and
//   ggml-org/Qwen3.6-35B-A3B-GGUF @52f9f9b8 (llama.cpp's own conversion). Architectures qwen35 and qwen35moe, both in
//   the pinned llama-cpp-2 0.1.161.

export type ModelTier = "8gb" | "16gb" | "24gb" | "32gb";
export type ModelKind = "embed" | "entities" | "llm" | "speech";
export type ModelFile = {
  path: string;
  sha256: string;
  size: number;
  /** Where Hugging Face keeps it: repository, pinned commit, and the file's path in the repository. */
  hf: { repo: string; revision: string; file: string };
};
export type ModelEntry = {
  name: string;
  label: string;
  /** One line for Admin › Settings. */
  purpose: string;
  kind: ModelKind;
  licence: "MIT" | "Apache-2.0" | "CC-BY-4.0";
  source: string;
  files: ModelFile[];
  /** The smallest memory tier that may load it: the tier is a ceiling, never a target. */
  minTier: ModelTier;
  /**
   * Tiers that download it for enrichment by default: embeddings and GLiNER everywhere, Qwen3-1.7B at 16 GB and
   * Qwen3-4B from 24 GB, as stage 2b gated them. The AI features' models download when their gate chose them.
   */
  defaultFor: ModelTier[];
  /** Billions of parameters, and those active per token (a mixture of experts activates a few). */
  params: number;
  activeParams: number;
  /** Memory while running, roughly (bytes). */
  memory: number;
};

/** The default source: Hugging Face (files resolve to `<base>/<repo>/resolve/<revision>/<file>`). */
export const MODELS_BASE_URL = "https://huggingface.co";

const MB = 1024 * 1024;

export const MODELS: readonly ModelEntry[] = [
  {
    name: "e5-small",
    label: "Multilingual E5 small",
    purpose: "Meaning of titles, industries, news and company names (about 100 languages).",
    kind: "embed",
    licence: "MIT",
    source: "https://huggingface.co/intfloat/multilingual-e5-small/tree/614241f622f53c4eeff9890bdc4f31cfecc418b3",
    files: [
      { path: "model.onnx", sha256: "dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88", size: 118_346_824, hf: { repo: "intfloat/multilingual-e5-small", revision: "614241f622f53c4eeff9890bdc4f31cfecc418b3", file: "onnx/model_qint8_avx512_vnni.onnx" } },
      { path: "tokenizer.json", sha256: "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39", size: 17_082_730, hf: { repo: "intfloat/multilingual-e5-small", revision: "614241f622f53c4eeff9890bdc4f31cfecc418b3", file: "tokenizer.json" } },
    ],
    minTier: "8gb",
    defaultFor: ["8gb", "16gb", "24gb", "32gb"],
    params: 0.118,
    activeParams: 0.118,
    memory: 300 * MB,
  },
  {
    name: "gliner-multi",
    label: "GLiNER multilingual",
    purpose: "Finds people and job titles in page text that the rules can't read.",
    kind: "entities",
    licence: "Apache-2.0",
    source: "https://huggingface.co/onnx-community/gliner_multi-v2.1/tree/6ddaeb9413b0e71ad8457da1aab378a165b24058",
    files: [
      { path: "model.onnx", sha256: "995058c82c5f570601dd8a0ba74ee60a392f764268bc5f628455e44dd3b476ec", size: 349_120_924, hf: { repo: "onnx-community/gliner_multi-v2.1", revision: "6ddaeb9413b0e71ad8457da1aab378a165b24058", file: "onnx/model_int8.onnx" } },
      { path: "tokenizer.json", sha256: "914bd3c8fb7b525af9e23b60d0ec7b1248ddb2b99014efd9c02ebeb022f8cab7", size: 16_331_948, hf: { repo: "onnx-community/gliner_multi-v2.1", revision: "6ddaeb9413b0e71ad8457da1aab378a165b24058", file: "tokenizer.json" } },
    ],
    minTier: "8gb",
    defaultFor: ["8gb", "16gb", "24gb", "32gb"],
    params: 0.3,
    activeParams: 0.3,
    memory: 500 * MB,
  },
  {
    name: "qwen3-1.7b",
    label: "Qwen3 1.7B",
    purpose: "Reads messy team pages and writes one-line company summaries.",
    kind: "llm",
    licence: "Apache-2.0",
    source: "https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/tree/d7f544eead698dbd1f15126ef60b45a1e1933222",
    files: [{ path: "model.gguf", sha256: "b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897", size: 1_107_409_472, hf: { repo: "unsloth/Qwen3-1.7B-GGUF", revision: "d7f544eead698dbd1f15126ef60b45a1e1933222", file: "Qwen3-1.7B-Q4_K_M.gguf" } }],
    minTier: "16gb",
    defaultFor: ["16gb"],
    params: 1.7,
    activeParams: 1.7,
    memory: 2048 * MB,
  },
  {
    name: "qwen3-4b",
    label: "Qwen3 4B",
    purpose: "Reads messy team pages and writes one-line company summaries (Macs with 24 GB or more).",
    kind: "llm",
    licence: "Apache-2.0",
    source: "https://huggingface.co/Qwen/Qwen3-4B-GGUF/tree/bc640142c66e1fdd12af0bd68f40445458f3869b",
    files: [{ path: "model.gguf", sha256: "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5", size: 2_497_280_256, hf: { repo: "Qwen/Qwen3-4B-GGUF", revision: "bc640142c66e1fdd12af0bd68f40445458f3869b", file: "Qwen3-4B-Q4_K_M.gguf" } }],
    minTier: "16gb",
    defaultFor: ["24gb", "32gb"],
    params: 4,
    activeParams: 4,
    memory: 4096 * MB,
  },
  // Language models for the AI features (docs/mac-architecture-plan.md stage 2b, "Local AI for every feature").
  // Not downloaded by default: the engine downloads the one a feature's gate chose for this Mac (smallest that
  // passed), within the Mac's memory tier, which is only a ceiling.
  {
    name: "qwen3.5-2b",
    label: "Qwen3.5 2B",
    purpose: "Short answers for the AI features on smaller Macs (labels, first lines).",
    kind: "llm",
    licence: "Apache-2.0",
    source: "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/tree/f6d5376be1edb4d416d56da11e5397a961aca8ae",
    files: [{ path: "model.gguf", sha256: "aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223", size: 1_280_835_840, hf: { repo: "unsloth/Qwen3.5-2B-GGUF", revision: "f6d5376be1edb4d416d56da11e5397a961aca8ae", file: "Qwen3.5-2B-Q4_K_M.gguf" } }],
    minTier: "16gb",
    defaultFor: [],
    params: 2,
    activeParams: 2,
    memory: 2048 * MB,
  },
  {
    name: "qwen3.5-4b",
    label: "Qwen3.5 4B",
    purpose: "The AI features on Macs with 16 GB or more.",
    kind: "llm",
    licence: "Apache-2.0",
    source: "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/tree/e87f176479d0855a907a41277aca2f8ee7a09523",
    files: [{ path: "model.gguf", sha256: "00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4", size: 2_740_937_888, hf: { repo: "unsloth/Qwen3.5-4B-GGUF", revision: "e87f176479d0855a907a41277aca2f8ee7a09523", file: "Qwen3.5-4B-Q4_K_M.gguf" } }],
    minTier: "16gb",
    defaultFor: [],
    params: 4,
    activeParams: 4,
    memory: 3584 * MB,
  },
  {
    name: "qwen3.5-9b",
    label: "Qwen3.5 9B",
    purpose: "Longer writing (briefs, drafts, answers) on Macs with 24 GB or more.",
    kind: "llm",
    licence: "Apache-2.0",
    source: "https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/tree/3885219b6810b007914f3a7950a8d1b469d598a5",
    files: [{ path: "model.gguf", sha256: "03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8", size: 5_680_522_464, hf: { repo: "unsloth/Qwen3.5-9B-GGUF", revision: "3885219b6810b007914f3a7950a8d1b469d598a5", file: "Qwen3.5-9B-Q4_K_M.gguf" } }],
    minTier: "24gb",
    defaultFor: [],
    params: 9,
    activeParams: 9,
    memory: 7168 * MB,
  },
  {
    name: "qwen3.6-35b-a3b",
    label: "Qwen3.6 35B-A3B",
    purpose: "The hardest AI features on Macs with 32 GB or more: a mixture of experts, 3B active, so it answers quickly.",
    kind: "llm",
    licence: "Apache-2.0",
    source: "https://huggingface.co/ggml-org/Qwen3.6-35B-A3B-GGUF/tree/52f9f9b8052fb9c8b69bba4a95eda0f319ac3d2a",
    files: [{ path: "model.gguf", sha256: "f4ffe03c9139e6a905a5d346f77d9fabdd179367c3280dfd005d1e75ca5ed8c8", size: 20_542_732_576, hf: { repo: "ggml-org/Qwen3.6-35B-A3B-GGUF", revision: "52f9f9b8052fb9c8b69bba4a95eda0f319ac3d2a", file: "Qwen3.6-35B-A3B-Q4_K_M.gguf" } }],
    minTier: "32gb",
    defaultFor: [],
    params: 35,
    activeParams: 3,
    memory: 22_528 * MB,
  },
  {
    name: "parakeet-tdt-v3",
    label: "Parakeet TDT 0.6B v3 (speech)",
    purpose: "Voice input for the assistant: speech to text on this Mac, in 25 European languages. Your voice never leaves the Mac.",
    kind: "speech",
    licence: "CC-BY-4.0",
    source: "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/tree/8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce",
    files: [
      { path: "preprocessor.onnx", sha256: "a9fde1486ebfcc08f328d75ad4610c67835fea58c73ba57e3209a6f6cf019e9f", size: 139_764, hf: { repo: "istupakov/parakeet-tdt-0.6b-v3-onnx", revision: "8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce", file: "nemo128.onnx" } },
      { path: "encoder.onnx", sha256: "6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09", size: 652_183_999, hf: { repo: "istupakov/parakeet-tdt-0.6b-v3-onnx", revision: "8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce", file: "encoder-model.int8.onnx" } },
      { path: "decoder.onnx", sha256: "eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70", size: 18_202_004, hf: { repo: "istupakov/parakeet-tdt-0.6b-v3-onnx", revision: "8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce", file: "decoder_joint-model.int8.onnx" } },
      { path: "vocab.txt", sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d", size: 93_939, hf: { repo: "istupakov/parakeet-tdt-0.6b-v3-onnx", revision: "8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce", file: "vocab.txt" } },
    ],
    minTier: "8gb",
    // Not a tier's: it downloads when someone first uses voice input.
    defaultFor: [],
    params: 0.6,
    activeParams: 0.6,
    memory: 1280 * MB,
  },
];

/** The speech model the assistant's voice input uses. */
export const SPEECH_MODEL = "parakeet-tdt-v3";

const TIER_ORDER: Record<ModelTier, number> = { "8gb": 0, "16gb": 1, "24gb": 2, "32gb": 3 };

/** The models a tier downloads for enrichment: embeddings and GLiNER everywhere, one Qwen by tier (stage 2b). */
export function modelsForTier(tier: ModelTier): ModelEntry[] {
  return MODELS.filter((m) => m.defaultFor.includes(tier));
}

/** Every language model this tier may load (the ceiling), smallest first: the AI features choose among these. */
export function llmsWithin(tier: ModelTier): ModelEntry[] {
  const t = TIER_ORDER[tier];
  return MODELS.filter((m) => m.kind === "llm" && TIER_ORDER[m.minTier] <= t).sort((a, b) => modelBytes(a) - modelBytes(b));
}

export function modelByName(name: string): ModelEntry | null {
  return MODELS.find((m) => m.name === name) ?? null;
}

export const modelBytes = (m: ModelEntry) => m.files.reduce((n, f) => n + f.size, 0);

/**
 * Where a file is downloaded from. From Hugging Face (MODELS_BASE_URL): `<base>/<repo>/resolve/<revision>/<file>`,
 * pinned to a commit. From a mirror (CLIMBOS_MODELS_URL): `<base>/<name>/<sha256>/<file>`. Either way the download is
 * checked against the file's size and SHA-256 before it is used.
 */
export function modelFileUrl(base: string, model: ModelEntry, file: ModelFile): string {
  const b = base.replace(/\/+$/, "");
  if (b === MODELS_BASE_URL) return `${b}/${file.hf.repo}/resolve/${file.hf.revision}/${file.hf.file}`;
  return `${b}/${model.name}/${file.sha256}/${file.path}`;
}

/** Where a file is kept, relative to the data folder: models/<name>/<sha256>/<file>. */
export function modelFilePath(model: ModelEntry, file: ModelFile): string {
  return `models/${model.name}/${file.sha256}/${file.path}`;
}
