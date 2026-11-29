// Reads past the API's row cap (PostgREST returns at most 1,000 rows per
// request, silently). The first page is read alone; if it is full, the rest
// follow a few pages at a time. The query must have a stable order (end it
// with a unique column such as id) so pages don't overlap.

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

export const PAGE_SIZE = 1000;
const IN_FLIGHT = 4;

export async function selectAll<T>(page: (from: number, to: number) => Page<T>, opts: { max?: number; pageSize?: number } = {}): Promise<T[]> {
  const size = opts.pageSize ?? PAGE_SIZE;
  const max = opts.max ?? 50_000;
  const first = await page(0, Math.min(size, max) - 1);
  if (first.error) throw new Error(first.error.message);
  const out = [...(first.data ?? [])];
  if (out.length < size || out.length >= max) return out.slice(0, max);
  for (let at = size; at < max; at += size * IN_FLIGHT) {
    const starts = Array.from({ length: IN_FLIGHT }, (_, i) => at + i * size).filter((from) => from < max);
    const pages = await Promise.all(starts.map((from) => page(from, Math.min(from + size, max) - 1)));
    for (const p of pages) {
      if (p.error) throw new Error(p.error.message);
      out.push(...(p.data ?? []));
    }
    if (pages.some((p) => (p.data?.length ?? 0) < size)) break;
  }
  return out.slice(0, max);
}
