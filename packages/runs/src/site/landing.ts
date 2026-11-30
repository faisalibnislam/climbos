// Links inside a climbOS landing page (the Puck document): every block prop
// whose name ends in "Href" or "Url" (button links, image and privacy links),
// and replacing them without touching anything else.

const LINK_PROP = /(href|url)$/i;

export type PageLinkRef = { prop: string; value: string };

/** Every http(s) link in the document (anchors like "#contact" are skipped). */
export function landingLinks(data: unknown): PageLinkRef[] {
  const out: PageLinkRef[] = [];
  const seen = new Set<unknown>();
  const visit = (node: unknown, depth: number) => {
    if (depth > 12 || !node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const n of node) visit(n, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (typeof v === "string" && LINK_PROP.test(k) && /^https?:\/\//i.test(v.trim())) out.push({ prop: k, value: v.trim() });
      else if (v && typeof v === "object") visit(v, depth + 1);
    }
  };
  visit(data, 0);
  return out;
}

/** A copy of the document with each link in `swap` replaced (exact match). Returns the copy (same shape, only link strings differ) and how many props changed. */
export function replaceLinks<T>(data: T, swap: ReadonlyMap<string, string>): { data: T; changed: number } {
  let changed = 0;
  const walk = (node: unknown, depth: number): unknown => {
    if (depth > 12 || !node || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((n) => walk(n, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (typeof v === "string" && LINK_PROP.test(k) && swap.has(v.trim())) {
        out[k] = swap.get(v.trim());
        changed += 1;
      } else out[k] = walk(v, depth + 1);
    }
    return out;
  };
  return { data: walk(data, 0) as T, changed };
}
