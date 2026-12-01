// Reads Hugging Face's public model API for the update check: a repository's
// newest commit and licence, the files at a commit with their size and
// SHA-256 (the LFS record), and searches by author. Reads only; no token, no
// account. The fetch is passed in, so tests answer with fixtures.

export type HfFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type HfModelInfo = { repo: string; sha: string; licence: string | null; siblings: string[]; lastModified: string | null; gated: boolean };
export type HfFile = { path: string; size: number; sha256: string | null };
export type HfSearchHit = { repo: string; createdAt: string | null; lastModified: string | null };

const REPO = /^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/;
const REV = /^[0-9a-f]{40}$/;

export class HfError extends Error {
  override name = "HfError";
}

export class HfClient {
  constructor(
    private fetch: HfFetch,
    private base = "https://huggingface.co",
    private timeoutMs = 20_000,
  ) {}

  private async get(path: string): Promise<unknown> {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const r = await this.fetch(`${this.base}${path}`, { headers: { accept: "application/json" }, signal: ac.signal });
      if (r.status === 429) throw new HfError("Hugging Face asked climbOS to slow down; it checks again later.");
      if (!r.ok) throw new HfError(`Hugging Face answered HTTP ${r.status} for ${path.split("?")[0]}.`);
      return await r.json();
    } catch (e) {
      if (e instanceof HfError) throw e;
      throw new HfError(`Couldn't reach Hugging Face: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      clearTimeout(t);
    }
  }

  async model(repo: string): Promise<HfModelInfo> {
    if (!REPO.test(repo)) throw new HfError(`Not a model repository: ${repo}`);
    const v = (await this.get(`/api/models/${repo}`)) as { sha?: unknown; tags?: unknown; cardData?: { license?: unknown }; siblings?: { rfilename?: unknown }[]; lastModified?: unknown; gated?: unknown };
    const sha = typeof v.sha === "string" && REV.test(v.sha) ? v.sha : null;
    if (!sha) throw new HfError(`${repo} has no commit on Hugging Face.`);
    const tag = Array.isArray(v.tags) ? (v.tags.find((t) => typeof t === "string" && t.startsWith("license:")) as string | undefined) : undefined;
    const licence = (typeof v.cardData?.license === "string" ? v.cardData.license : tag?.slice(8)) ?? null;
    return {
      repo,
      sha,
      licence: licence ? licence.toLowerCase() : null,
      siblings: (v.siblings ?? []).map((s) => s.rfilename).filter((s): s is string => typeof s === "string"),
      lastModified: typeof v.lastModified === "string" ? v.lastModified : null,
      gated: Boolean(v.gated),
    };
  }

  /** The files in one folder of a commit, with their LFS SHA-256 (null for a file kept in git, not LFS). */
  async tree(repo: string, revision: string, dir = ""): Promise<HfFile[]> {
    if (!REPO.test(repo) || !REV.test(revision)) throw new HfError("Not a repository commit.");
    const clean = dir.replace(/^\/+|\/+$/g, "");
    if (clean && !/^[\w.\-/]{1,200}$/.test(clean)) throw new HfError("Not a folder.");
    const v = await this.get(`/api/models/${repo}/tree/${revision}${clean ? `/${clean}` : ""}`);
    if (!Array.isArray(v)) throw new HfError(`Hugging Face listed no files for ${repo}.`);
    return v
      .filter((x): x is { type: string; path: string; size?: number; lfs?: { oid?: string; size?: number } } => !!x && typeof x === "object" && (x as { type?: unknown }).type === "file")
      .map((x) => ({
        path: x.path,
        size: Number(x.lfs?.size ?? x.size ?? 0),
        sha256: typeof x.lfs?.oid === "string" && /^[0-9a-f]{64}$/.test(x.lfs.oid) ? x.lfs.oid : null,
      }));
  }

  /** Several files of a commit (each folder listed once). */
  async files(repo: string, revision: string, paths: readonly string[]): Promise<Map<string, HfFile>> {
    const dirs = [...new Set(paths.map((p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "")))];
    const out = new Map<string, HfFile>();
    for (const d of dirs) for (const f of await this.tree(repo, revision, d)) if (paths.includes(f.path)) out.set(f.path, f);
    return out;
  }

  async search(author: string, search: string, limit = 30): Promise<HfSearchHit[]> {
    const q = new URLSearchParams({ author, search, sort: "createdAt", direction: "-1", limit: String(limit) });
    const v = await this.get(`/api/models?${q}`);
    if (!Array.isArray(v)) return [];
    return v
      .map((x: { id?: unknown; createdAt?: unknown; lastModified?: unknown }) => ({
        repo: typeof x.id === "string" ? x.id : "",
        createdAt: typeof x.createdAt === "string" ? x.createdAt : null,
        lastModified: typeof x.lastModified === "string" ? x.lastModified : null,
      }))
      .filter((x) => REPO.test(x.repo));
  }
}
