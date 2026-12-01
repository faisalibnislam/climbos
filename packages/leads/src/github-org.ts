// A tech company's public GitHub (plan stage 2c, item 9), through GitHub's
// REST API without a key (https://docs.github.com/en/rest): its public
// repositories, their top languages, recent activity and contributor counts.
// New public repositories and a jump in activity become signals; the
// languages join the company's tech with the source "github".
//
// The account is never guessed: it must be linked from the company's own site
// (a github.com/acme profile or a github.com/acme/repo link), and the account
// must say it's theirs (its website is the company's domain) or carry the
// company's name. Repository links alone (a library they use) don't count.
//
// Unauthenticated requests are limited to 60 an hour per address, so this is
// frugal: at most 2 account lookups, 1 repository list and 3 contributor
// counts per company, all cached (accounts a week, repositories 3 days,
// contributor counts a week). When GitHub says the hour's limit is reached,
// that is remembered until it resets and every lookup stops at once.

import { safeFetch, type FetchLike } from "./http";
import type { SignalDraft } from "./hiring";
import { bareDomain, cachedLookup, DAY_MS, HOUR_MS, type SourceCache } from "./source-cache";
import type { Tech } from "./types";
import { govNameKeys } from "./gov-awards";

export const GITHUB_API = "https://api.github.com";
export const GITHUB_GAP_MS = 1_000;
/** Contributor counts are read for this many repositories (the most starred). */
export const GITHUB_CONTRIBUTOR_REPOS = 3;
/** A repository created this recently is new on the first look. */
export const GITHUB_FIRST_DAYS = 30;
/** A repository not seen before and created this recently is news. */
export const GITHUB_NEW_DAYS = 60;
/** Repository names kept between looks. */
export const GITHUB_KEEP = 200;

export class GitHubLimitError extends Error {
  override name = "GitHubLimitError";
}

/** Paths on github.com that aren't accounts. */
const RESERVED = new Set([
  "about", "apps", "blog", "collections", "contact", "customer-stories", "enterprise", "events", "explore", "features", "github", "issues", "join", "login",
  "marketplace", "new", "notifications", "orgs", "pricing", "pulls", "readme", "resources", "search", "security", "settings", "site", "solutions", "sponsors",
  "team", "topics", "trending", "users", "mobile", "codespaces", "copilot", "premium-support", "signup", "logout", "home", "dashboard", "advisories", "gist",
]);

export type GitHubCandidate = { login: string; profile: boolean };

/**
 * GitHub accounts a site links: github.com/acme (a profile) or
 * github.com/acme/repo (a repository), profiles first, most-linked first.
 */
export function githubCandidates(links: readonly string[]): GitHubCandidate[] {
  const seen = new Map<string, { profile: boolean; count: number }>();
  for (const raw of links) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (!/^(www\.)?github\.com$/i.test(u.hostname)) continue;
    const parts = u.pathname.split("/").filter(Boolean);
    let login = parts[0] ?? "";
    let profile = parts.length === 1;
    if (login.toLowerCase() === "orgs" && parts[1]) {
      login = parts[1];
      profile = parts.length === 2 || parts[2] === "repositories" || parts[2] === "people";
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{0,38})$/i.test(login) || RESERVED.has(login.toLowerCase())) continue;
    const key = login.toLowerCase();
    const prev = seen.get(key) ?? { profile: false, count: 0 };
    seen.set(key, { profile: prev.profile || profile, count: prev.count + 1 });
  }
  return [...seen]
    .sort((a, b) => Number(b[1].profile) - Number(a[1].profile) || b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([login, v]) => ({ login, profile: v.profile }));
}

export type GitHubAccount = { login: string; type: string; name: string | null; blog: string | null; publicRepos: number; url: string };

export type GitHubRepo = { name: string; fullName: string; fork: boolean; archived: boolean; language: string | null; size: number; stars: number; pushedAt: string | null; createdAt: string | null; url: string };

export type GitHubDeps = {
  fetch?: FetchLike;
  cache?: SourceCache | null;
  pace?: () => Promise<void>;
  timeoutMs?: number;
  now?: () => number;
};

const LIMIT_KEY = "github:limited:v1";

type ApiAnswer = { status: number; body: unknown; link: string | null };

async function githubGet(path: string, deps: GitHubDeps): Promise<ApiAnswer> {
  if (deps.cache) {
    const until = await deps.cache.get<number>(LIMIT_KEY).catch(() => null);
    if (until && until > (deps.now?.() ?? Date.now())) throw new GitHubLimitError(`GitHub's hourly limit reached; tried again after ${new Date(until).toISOString().slice(11, 16)} UTC.`);
  }
  await deps.pace?.();
  const res = await safeFetch(`${GITHUB_API}${path}`, { fetch: deps.fetch, timeoutMs: deps.timeoutMs ?? 15_000, maxBytes: 3_000_000, accept: "application/vnd.github+json", trustedEndpoint: !deps.fetch });
  const remaining = Number(res.headers["x-ratelimit-remaining"]);
  const reset = Number(res.headers["x-ratelimit-reset"]) * 1000;
  const now = deps.now?.() ?? Date.now();
  const limited = (res.status === 403 || res.status === 429) && (remaining === 0 || /rate limit/i.test(res.body));
  if (limited || (Number.isFinite(remaining) && remaining === 0)) {
    const until = Number.isFinite(reset) && reset > now ? reset : now + HOUR_MS;
    await deps.cache?.set(LIMIT_KEY, until, until - now).catch(() => undefined);
    if (limited) throw new GitHubLimitError(`GitHub's hourly limit reached; tried again after ${new Date(until).toISOString().slice(11, 16)} UTC.`);
  }
  if (res.status >= 500) throw new GitHubLimitError(`GitHub is having trouble (${res.status}).`);
  let body: unknown = null;
  try {
    body = res.body.trim() ? JSON.parse(res.body) : null;
  } catch {
    body = null;
  }
  return { status: res.status, body, link: res.headers.link ?? null };
}

export function parseAccount(body: unknown): GitHubAccount | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b.login !== "string") return null;
  return {
    login: b.login,
    type: typeof b.type === "string" ? b.type : "User",
    name: typeof b.name === "string" && b.name.trim() ? b.name.trim() : null,
    blog: typeof b.blog === "string" && b.blog.trim() ? b.blog.trim() : null,
    publicRepos: typeof b.public_repos === "number" ? b.public_repos : 0,
    url: typeof b.html_url === "string" ? b.html_url : `https://github.com/${b.login}`,
  };
}

export function parseRepos(body: unknown): GitHubRepo[] {
  if (!Array.isArray(body)) return [];
  return (body as Record<string, unknown>[])
    .filter((r) => typeof r.name === "string" && typeof r.full_name === "string")
    .map((r) => ({
      name: r.name as string,
      fullName: r.full_name as string,
      fork: r.fork === true,
      archived: r.archived === true,
      language: typeof r.language === "string" ? r.language : null,
      size: typeof r.size === "number" ? r.size : 0,
      stars: typeof r.stargazers_count === "number" ? r.stargazers_count : 0,
      pushedAt: typeof r.pushed_at === "string" ? r.pushed_at : null,
      createdAt: typeof r.created_at === "string" ? r.created_at : null,
      url: typeof r.html_url === "string" ? r.html_url : `https://github.com/${r.full_name as string}`,
    }));
}

/** Contributors from a per_page=1 answer: the last page number in its Link header, else how many came back. */
export function contributorCount(a: ApiAnswer): number | null {
  if (a.status === 204) return 0;
  if (a.status >= 400) return null; // GitHub won't count a very large history
  const last = a.link ? /[?&]page=(\d+)>;\s*rel="last"/.exec(a.link) : null;
  if (last) return Number(last[1]);
  return Array.isArray(a.body) ? a.body.length : null;
}

/**
 * Whether an account is the company's: its website is the company's domain,
 * or (for a profile link on their site) its name or login is the company's name.
 */
export function accountIsCompany(account: GitHubAccount, candidate: GitHubCandidate, company: { domain: string; name?: string | null }): boolean {
  const blog = account.blog ? bareDomain(account.blog) : null;
  if (blog && (blog === company.domain || blog.endsWith(`.${company.domain}`) || company.domain.endsWith(`.${blog}`))) return true;
  if (!company.name) return false;
  const want = govNameKeys(company.name).base.replace(/ /g, "");
  if (want.length < 3) return false;
  const names = [account.login, account.name ?? ""].map((n) => govNameKeys(n.replace(/-/g, " ")).base.replace(/ /g, ""));
  // A repository link with only a matching name could be anyone's: it needs the profile link too.
  return candidate.profile && names.includes(want);
}

export type GitHubLanguage = { name: string; share: number };

export type GitHubReading = {
  account: GitHubAccount;
  repos: number;
  languages: GitHubLanguage[];
  /** Own repositories pushed in the last 30 days. */
  active30: number;
  lastPush: string | null;
  /** Contributors across the most starred repositories (null when GitHub wouldn't count). */
  contributors: number | null;
  top: { name: string; stars: number; contributors: number | null; url: string }[];
  /** Own repositories, newest first, for new-repository signals. */
  recent: { name: string; fullName: string; createdAt: string; url: string }[];
  names: string[];
};

/** Languages by the size of the own, live repositories written in them (at most 5, each at least 5%). */
export function topLanguages(repos: readonly GitHubRepo[]): GitHubLanguage[] {
  const by = new Map<string, number>();
  for (const r of repos) if (!r.fork && !r.archived && r.language) by.set(r.language, (by.get(r.language) ?? 0) + Math.max(1, r.size));
  const total = [...by.values()].reduce((s, n) => s + n, 0);
  if (!total) return [];
  return [...by]
    .map(([name, n]) => ({ name, share: Math.round((n / total) * 100) / 100 }))
    .filter((l) => l.share >= 0.05)
    .sort((a, b) => b.share - a.share || a.name.localeCompare(b.name))
    .slice(0, 5);
}

/** Summarises an account's repositories (contributor counts filled in by the caller). */
export function summariseRepos(account: GitHubAccount, repos: readonly GitHubRepo[], now: number): Omit<GitHubReading, "contributors" | "top"> & { topRepos: GitHubRepo[] } {
  const own = repos.filter((r) => !r.fork);
  const pushed = own.map((r) => r.pushedAt).filter((x): x is string => !!x).sort();
  return {
    account,
    repos: own.length,
    languages: topLanguages(repos),
    active30: own.filter((r) => r.pushedAt && now - Date.parse(r.pushedAt) <= 30 * DAY_MS).length,
    lastPush: pushed[pushed.length - 1] ?? null,
    recent: own
      .filter((r) => r.createdAt)
      .sort((a, b) => b.createdAt!.localeCompare(a.createdAt!))
      .slice(0, 10)
      .map((r) => ({ name: r.name, fullName: r.fullName, createdAt: r.createdAt!, url: r.url })),
    names: own.map((r) => r.fullName.toLowerCase()),
    topRepos: own.filter((r) => !r.archived).sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name)).slice(0, GITHUB_CONTRIBUTOR_REPOS),
  };
}

/**
 * The company's GitHub, from the links on its site: null when it links none
 * that is clearly theirs. Throws GitHubLimitError when the hour's limit is reached.
 */
export async function readGitHub(links: readonly string[], company: { domain: string; name?: string | null }, deps: GitHubDeps = {}): Promise<GitHubReading | null> {
  const now = deps.now?.() ?? Date.now();
  let account: GitHubAccount | null = null;
  for (const c of githubCandidates(links).slice(0, 2)) {
    const { value } = await cachedLookup(deps.cache, `github:user:v1:${c.login}`, 7 * DAY_MS, async () => {
      const a = await githubGet(`/users/${encodeURIComponent(c.login)}`, deps);
      return { account: a.status === 200 ? parseAccount(a.body) : null };
    });
    if (value.account && accountIsCompany(value.account, c, company)) {
      account = value.account;
      break;
    }
  }
  if (!account) return null;
  const login = account.login;
  const { value: repos } = await cachedLookup(deps.cache, `github:repos:v1:${login.toLowerCase()}`, 3 * DAY_MS, async () => {
    const a = await githubGet(`/users/${encodeURIComponent(login)}/repos?type=owner&sort=pushed&per_page=100`, deps);
    return a.status === 200 ? parseRepos(a.body) : [];
  });
  const s = summariseRepos(account, repos, now);
  const top: GitHubReading["top"] = [];
  for (const r of s.topRepos) {
    const { value } = await cachedLookup(deps.cache, `github:contributors:v1:${r.fullName.toLowerCase()}`, 7 * DAY_MS, async () => ({
      n: contributorCount(await githubGet(`/repos/${r.fullName.split("/").map(encodeURIComponent).join("/")}/contributors?per_page=1&anon=1`, deps)),
    }));
    top.push({ name: r.fullName, stars: r.stars, contributors: value.n, url: r.url });
  }
  const counted = top.filter((t) => t.contributors !== null);
  const { topRepos: _, ...rest } = s;
  return { ...rest, top, contributors: counted.length ? counted.reduce((n, t) => n + t.contributors!, 0) : null };
}

export type GitHubState = { login: string; repos: string[]; active_30d: number; contributors: number | null; languages: string[]; at: string } | { login: null; at: string };

/**
 * Signals: repositories not seen before and created recently (on the first
 * look, in the last GITHUB_FIRST_DAYS days), at most 2; activity jumping
 * (twice as many repositories pushed in 30 days, at least 3 more); and more
 * contributors (a fifth more, at least 5 more) on the top repositories.
 */
export function githubSignals(r: GitHubReading, prev: GitHubState | null, opts: { now?: number } = {}): SignalDraft[] {
  const now = opts.now ?? Date.now();
  const out: SignalDraft[] = [];
  const before = prev && prev.login && prev.login.toLowerCase() === r.account.login.toLowerCase() ? prev : null;
  const known = new Set(before?.repos ?? []);
  const day = new Date(now).toISOString().slice(0, 10);
  for (const repo of r.recent) {
    if (known.has(repo.fullName.toLowerCase())) continue;
    const age = now - Date.parse(repo.createdAt);
    if (age > (before ? GITHUB_NEW_DAYS : GITHUB_FIRST_DAYS) * DAY_MS) continue;
    out.push({
      kind: "launch",
      title: `New public GitHub repository ${repo.fullName} (created ${repo.createdAt.slice(0, 10)})`,
      reason: `New public repository: ${repo.name}`,
      detail: { repository: repo.fullName, created: repo.createdAt, account: r.account.login },
      strength: 0.45,
      eventAt: repo.createdAt,
      source: "github",
      sourceUrl: repo.url,
      dedupeKey: `github:repo:${repo.fullName.toLowerCase()}`,
    });
    if (out.length >= 2) break;
  }
  if (before && r.active30 >= Math.max(before.active_30d * 2, before.active_30d + 3)) {
    out.push({
      kind: "expansion",
      title: `GitHub activity jumped: ${r.active30} repositories updated in the last 30 days, up from ${before.active_30d}`,
      reason: `GitHub activity up: ${r.active30} active repositories, from ${before.active_30d}`,
      detail: { account: r.account.login, before: before.active_30d, after: r.active30, since: before.at },
      strength: 0.5,
      eventAt: new Date(now).toISOString(),
      source: "github",
      sourceUrl: r.account.url,
      dedupeKey: `github:activity:${r.account.login.toLowerCase()}:${before.active_30d}-${r.active30}:${day}`,
    });
  }
  if (before && before.contributors !== null && r.contributors !== null && r.contributors >= before.contributors + 5 && r.contributors >= before.contributors * 1.2) {
    out.push({
      kind: "expansion",
      title: `More people contributing on GitHub: ${r.contributors} contributors on their top repositories, up from ${before.contributors}`,
      reason: `GitHub contributors up: ${r.contributors}, from ${before.contributors}`,
      detail: { account: r.account.login, before: before.contributors, after: r.contributors, repositories: r.top.map((t) => t.name), since: before.at },
      strength: 0.5,
      eventAt: new Date(now).toISOString(),
      source: "github",
      sourceUrl: r.account.url,
      dedupeKey: `github:contributors:${r.account.login.toLowerCase()}:${before.contributors}-${r.contributors}`,
    });
  }
  return out;
}

export function githubState(r: GitHubReading | null, prev: GitHubState | null, at: string): GitHubState {
  if (!r) return { login: null, at };
  const same = prev && prev.login && prev.login.toLowerCase() === r.account.login.toLowerCase() ? prev.repos : [];
  let repos = [...new Set([...same, ...r.names])].slice(-GITHUB_KEEP);
  while (repos.length && JSON.stringify(repos).length > 9_000) repos = repos.slice(Math.ceil(repos.length / 10));
  return { login: r.account.login, repos, active_30d: r.active30, contributors: r.contributors, languages: r.languages.map((l) => l.name), at };
}

/** The languages as tech entries (source "github"). */
export function githubTech(r: GitHubReading): Tech[] {
  return r.languages.map((l) => ({ name: l.name, category: "Programming language", source: "github" as const }));
}

/** companies.tech with the GitHub languages in place of the last ones (a name already there from elsewhere stays). */
export function mergeGithubTech(tech: readonly Tech[], github: readonly Tech[]): Tech[] {
  const kept = tech.filter((t) => t.source !== "github");
  const names = new Set(kept.map((t) => t.name.toLowerCase()));
  return [...kept, ...github.filter((g) => !names.has(g.name.toLowerCase()))];
}

export function describeGitHub(r: GitHubReading | null, linked: boolean): string {
  if (!r) return linked ? "Their site links GitHub, but no account there is clearly theirs." : "No GitHub account linked from their site.";
  const langs = r.languages.map((l) => `${l.name} ${Math.round(l.share * 100)}%`).join(", ");
  return `GitHub ${r.account.login}: ${r.repos} public repositor${r.repos === 1 ? "y" : "ies"}${langs ? ` (${langs})` : ""}, ${r.active30} updated in the last 30 days${r.contributors !== null ? `, ${r.contributors} contributors on the top ${r.top.length}` : ""}.`;
}
