// The update check (at most daily, plus "Check now"): asks Hugging Face for
// each pinned repository's newest commit and, when a model file changed, makes
// a candidate with the new pin (every file with its size and SHA-256); and
// searches the watched families (families.ts) for models the catalogue doesn't
// have. Candidates are only found here: the manager downloads them to staging,
// checks their checksums and gates them before anything switches (decide.ts).

import { ALLOWED_LICENCES, labelOf, memoryFor, MODEL_FAMILIES, nameOf, paramsOf, tierFor, type ModelFamily } from "./families";
import { HfError, type HfClient } from "./hf";
import { shortVersion, versionKey, type Candidate, type CatalogModel, type ModelRole, type Pin } from "./types";

/** Roles a Mac can check on its own today: the language models, through the AI features' labelled cases. */
export const GATED_ROLES: readonly ModelRole[] = ["llm"];

export type UpdateCheck = {
  candidates: Candidate[];
  /** Pinned models whose newest commit changed no model file. */
  unchanged: string[];
  errors: string[];
  /** Hugging Face requests made (the check stays small: a few dozen a day). */
  requests: number;
};

type Input = {
  hf: HfClient;
  /** Every catalogue model with its active pin. */
  models: readonly (Pick<CatalogModel, "name" | "label" | "kind" | "licence" | "params" | "activeParams" | "minTier"> & { pin: Pin })[];
  /** Candidates already known, by key: not fetched again. */
  known: Readonly<Record<string, Candidate>>;
  families?: readonly ModelFamily[];
  now?: Date;
  /** New repositories looked at per family, newest first. */
  perFamily?: number;
};

const iso = (d: Date) => d.toISOString();

export async function checkForUpdates(input: Input): Promise<UpdateCheck> {
  const { hf } = input;
  const now = iso(input.now ?? new Date());
  const out: UpdateCheck = { candidates: [], unchanged: [], errors: [], requests: 0 };
  const count = <T>(p: Promise<T>) => {
    out.requests++;
    return p;
  };
  const knownRepoShas = new Set(Object.values(input.known).map((c) => `${c.repo}@${c.pin.revision}`));

  // 1. Newer commits of the pinned repositories.
  const byRepo = new Map<string, (typeof input.models)[number][]>();
  for (const m of input.models) {
    const repo = m.pin.files[0]?.hf.repo;
    if (repo) byRepo.set(repo, [...(byRepo.get(repo) ?? []), m]);
  }
  for (const [repo, models] of byRepo) {
    let info;
    try {
      info = await count(hf.model(repo));
    } catch (e) {
      out.errors.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    for (const m of models) {
      if (info.sha === m.pin.revision) continue;
      if (knownRepoShas.has(`${repo}@${info.sha}`)) continue;
      let files;
      try {
        files = await count(hf.files(repo, info.sha, m.pin.files.map((f) => f.hf.file)));
      } catch (e) {
        out.errors.push(e instanceof Error ? e.message : String(e));
        continue;
      }
      const missing = m.pin.files.filter((f) => !files.has(f.hf.file));
      const unsummed = m.pin.files.filter((f) => files.get(f.hf.file) && !files.get(f.hf.file)!.sha256);
      const changed = m.pin.files.some((f) => files.get(f.hf.file)?.sha256 && files.get(f.hf.file)!.sha256 !== f.sha256);
      if (!missing.length && !unsummed.length && !changed) {
        out.unchanged.push(m.name);
        continue;
      }
      const pin: Pin = {
        name: m.name,
        revision: info.sha,
        origin: "update",
        recordedAt: now,
        files: m.pin.files.map((f) => {
          const h = files.get(f.hf.file);
          return { path: f.path, sha256: h?.sha256 ?? "", size: h?.size ?? 0, hf: { repo, revision: info.sha, file: f.hf.file } };
        }),
      };
      const bytes = pin.files.reduce((n, f) => n + f.size, 0);
      const held = missing.length
        ? `The newest commit no longer has ${missing.map((f) => f.hf.file).join(", ")}`
        : unsummed.length
          ? `Hugging Face publishes no SHA-256 for ${unsummed.map((f) => f.hf.file).join(", ")}, so it can't be pinned`
          : !GATED_ROLES.includes(m.kind)
            ? `No quality check runs on a Mac for ${m.kind === "embed" ? "embeddings" : m.kind === "entities" ? "entity models" : "voice"} yet; ${m.label} stays on its pinned version`
            : null;
      out.candidates.push({
        key: versionKey(m.name, info.sha),
        kind: "update",
        name: m.name,
        label: `${m.label} (${shortVersion(repo, info.sha)})`,
        role: m.kind,
        family: m.label.split(" ")[0] ?? m.name,
        repo,
        licence: info.licence ?? m.licence.toLowerCase(),
        pin,
        bytes,
        params: m.params,
        activeParams: m.activeParams,
        minTier: m.minTier,
        status: held ? "held" : "found",
        why: held ?? `A newer commit of ${repo} changes the model file; it downloads to staging and is checked before anything switches`,
        foundAt: now,
        updatedAt: now,
      });
    }
  }

  // 2. New models in the watched families.
  const have = new Set([...input.models.map((m) => m.pin.files[0]?.hf.repo.toLowerCase()), ...Object.values(input.known).map((c) => c.repo.toLowerCase())]);
  const names = new Set(input.models.map((m) => m.name));
  for (const fam of input.families ?? MODEL_FAMILIES) {
    const hits = new Map<string, string>();
    for (const s of fam.searches) {
      try {
        for (const h of await count(hf.search(s.author, s.search))) if (fam.match.test(h.repo) && !fam.exclude?.test(h.repo)) hits.set(h.repo, h.createdAt ?? "");
      } catch (e) {
        out.errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    const fresh = [...hits.entries()]
      .filter(([repo]) => !have.has(repo.toLowerCase()))
      .sort((a, b) => b[1].localeCompare(a[1]))
      .slice(0, input.perFamily ?? 3);
    for (const [repo] of fresh) {
      try {
        const c = await newModel(hf, fam, repo, now, count);
        if (!c || names.has(c.name)) continue;
        // The same model from two publishers (unsloth, ggml-org): the one a Mac can use, then the smaller file.
        const twin = out.candidates.findIndex((x) => x.kind === "new_model" && x.name === c.name);
        if (twin === -1) out.candidates.push(c);
        else if (rank(c) < rank(out.candidates[twin]!)) out.candidates[twin] = c;
      } catch (e) {
        out.errors.push(e instanceof HfError ? e.message : `${repo}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  return out;
}

const rank = (c: Candidate) => (c.status === "found" ? 0 : 1e15) + c.bytes;

async function newModel(hf: HfClient, fam: ModelFamily, repo: string, now: string, count: <T>(p: Promise<T>) => Promise<T>): Promise<Candidate | null> {
  const info = await count(hf.model(repo));
  const name = nameOf(repo);
  const params = paramsOf(repo) ?? { params: 0, activeParams: 0 };
  const base = { key: versionKey(name, info.sha), kind: "new_model" as const, name, label: labelOf(repo), role: fam.role, family: fam.family, repo, licence: info.licence ?? "unknown", ...params, foundAt: now, updatedAt: now };
  const emptyPin: Pin = { name, revision: info.sha, files: [], origin: "new_model", recordedAt: now };
  const hold = (why: string, pin = emptyPin, bytes = 0): Candidate => ({ ...base, pin, bytes, minTier: "32gb", status: "held", why });
  if (info.gated) return hold("Hugging Face asks for an account to download it");
  const wanted = fam.files(info.siblings, repo);
  if (!wanted) return hold(fam.role === "speech" ? "Voice models have no quality check on a Mac, so new ones are listed and held; Parakeet TDT v3 stays as pinned" : "No file climbOS can run (a Q4_K_M GGUF or an int8 ONNX model)");
  const files = await count(hf.files(repo, info.sha, wanted.map(([, p]) => p)));
  const pin: Pin = {
    ...emptyPin,
    files: wanted.map(([path, file]) => {
      const h = files.get(file);
      return { path, sha256: h?.sha256 ?? "", size: h?.size ?? 0, hf: { repo, revision: info.sha, file } };
    }),
  };
  const bytes = pin.files.reduce((n, f) => n + f.size, 0);
  const tier = tierFor(fam.role, bytes);
  if (pin.files.some((f) => !f.sha256 || !f.size)) return hold("Hugging Face publishes no SHA-256 for its files, so it can't be pinned", pin, bytes);
  if (!tier) return hold(`Too big for any Mac tier (${(bytes / 1e9).toFixed(1)} GB)`, pin, bytes);
  const c: Candidate = { ...base, pin, bytes, minTier: tier, status: "found", why: "New in the family; it downloads to staging and is gated on this Mac before it can be used" };
  if (!ALLOWED_LICENCES.includes(c.licence)) return { ...c, status: "held", why: `Licence ${c.licence} isn't on the allowed list (Apache-2.0, MIT); an Owner decides` };
  if (!GATED_ROLES.includes(fam.role)) return { ...c, status: "held", why: `No quality check runs on a Mac for ${fam.role === "embed" ? "embeddings" : "entity models"} yet, so it can't be offered` };
  return c;
}

/** A catalogue entry for a new model that passed and switched in. */
export function catalogEntry(c: Candidate): CatalogModel {
  return {
    name: c.name,
    label: c.label,
    purpose: `New ${c.family} model (${c.repo}), switched in after passing its gate on this Mac.`,
    kind: c.role,
    licence: c.licence === "mit" ? "MIT" : c.licence === "apache-2.0" ? "Apache-2.0" : c.licence,
    source: `https://huggingface.co/${c.repo}/tree/${c.pin.revision}`,
    files: c.pin.files,
    minTier: c.minTier,
    defaultFor: [],
    params: c.params,
    activeParams: c.activeParams,
    memory: memoryFor(c.role, c.bytes),
  };
}
