// ⌘K: one box over everything (docs/intelligence-reference.md "Search"):
// companies, people (workspace leads and the Directory by name), signals,
// opportunities, tenders, lists, deals, campaigns, conversations, mailboxes and
// the rest, pages and settings.
// Keyword hits arrive first; meaning hits join a few hundred milliseconds
// later. Ranked together by reciprocal rank fusion with a boost for names
// that start with what was typed, then grouped, groups ordered by their best.

export type PaletteSource = "keyword" | "meaning" | "static";
export type PaletteItem = {
  /** "company", "contact", "directory", "signal", "opportunity", "tender", "list", "deal", "campaign", "thread", "mailbox", …, "page", "setting", "action", "workspace". */
  kind: string;
  id: string;
  title: string;
  subtitle?: string | null;
  /** Keyword source rank (0 best) and meaning score, when known. */
  rank?: number;
  score?: number;
  source: PaletteSource;
  /** Extra words that match (pages and settings). */
  keywords?: string;
};

export const GROUP_OF: Record<string, string> = {
  action: "Actions",
  company: "Companies",
  contact: "People",
  directory: "Directory",
  signal: "Signals",
  opportunity: "Opportunities",
  tender: "Tenders",
  list: "Lists",
  topic: "Topics",
  deal: "Deals",
  campaign: "Campaigns",
  thread: "Conversations",
  mailbox: "Mailboxes",
  partner: "Partners",
  journey: "Journeys",
  content: "Content",
  page: "Landing pages",
  nav: "Go to",
  experiment: "Experiments",
  plan_item: "Plan",
  setting: "Settings",
  workspace: "Workspaces",
};

const K = 20;

/** Every word typed appears somewhere in the title or keywords (prefix of a word for the last one). */
export function keywordMatch(item: Pick<PaletteItem, "title" | "keywords" | "subtitle">, q: string): number {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const title = item.title.toLowerCase();
  const hay = `${title} ${item.keywords ?? ""} ${item.subtitle ?? ""}`.toLowerCase();
  if (!words.every((w) => hay.includes(w))) return 0;
  const joined = words.join(" ");
  if (title === joined) return 3;
  if (title.startsWith(joined)) return 2.5;
  if (title.split(/[\s/›,-]+/).some((t) => t.startsWith(words[0]!))) return 2;
  return 1;
}

export type PaletteGroup = { label: string; items: (PaletteItem & { fused: number })[] };

/**
 * One ranked list from the keyword hits (in their own order), the meaning
 * hits (by score) and the static entries (pages, settings, actions; matched
 * here by words and, from the engine, by meaning), grouped.
 */
export function rankPalette(q: string, input: { keyword: PaletteItem[]; meaning: PaletteItem[]; local: PaletteItem[] }, opts: { perGroup?: number; meaningWeight?: number } = {}): PaletteGroup[] {
  const perGroup = opts.perGroup ?? 6;
  const mw = opts.meaningWeight ?? 0.8;
  const byKey = new Map<string, PaletteItem & { fused: number }>();
  const put = (it: PaletteItem, add: number) => {
    const key = `${it.kind}:${it.id}`;
    const was = byKey.get(key);
    if (was) {
      was.fused += add;
      was.subtitle ??= it.subtitle;
      if (it.source === "keyword") was.source = "keyword";
    } else byKey.set(key, { ...it, fused: add });
  };
  const term = q.trim();
  // Keyword hits: their order within a kind, plus how well the name matches.
  const perKind = new Map<string, number>();
  for (const it of input.keyword) {
    const r = perKind.get(it.kind) ?? 0;
    perKind.set(it.kind, r + 1);
    put(it, 1 / (K + (it.rank ?? r)) + 0.02 * keywordMatch(it, term));
  }
  // Static entries matched by their words.
  for (const it of input.local) {
    const m = keywordMatch(it, term);
    if (m > 0) put(it, 1 / (K + 3 - m) + (it.kind === "action" ? 0.001 : 0));
  }
  // Meaning hits by score; only those that clear the floor reach here.
  const sorted = [...input.meaning].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  sorted.forEach((it, i) => put(it, (mw / (K + i)) * (it.score ?? 0.8)));
  const groups = new Map<string, PaletteGroup>();
  for (const it of byKey.values()) {
    const label = GROUP_OF[it.kind] ?? "Records";
    const g = groups.get(label) ?? { label, items: [] };
    g.items.push(it);
    groups.set(label, g);
  }
  const out = [...groups.values()].map((g) => ({ ...g, items: g.items.sort((a, b) => b.fused - a.fused).slice(0, perGroup) }));
  // Actions first when there's nothing typed; otherwise the group with the best item first.
  return out.sort((a, b) => (!term ? (a.label === "Actions" ? -1 : b.label === "Actions" ? 1 : 0) : b.items[0]!.fused - a.items[0]!.fused));
}

/** True when a ⌘K query reads like a search for leads ("VPs of sales in Germany") rather than a name. */
export function looksLikeLeadSearch(q: string, chips: number): boolean {
  return chips > 0 && q.trim().split(/\s+/).length >= 2;
}
