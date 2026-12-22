/** A steady number for a text (FNV-1a), so the same person or test always gets the same choice. */
export function fnv1a(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
