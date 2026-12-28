// Whether work on a long text is slow because of the work, or only because of the computer. GitHub's machines take up to five times as long as a Mac.

/** The best of four tries, as another program can slow one down. It stops once a try is quick enough, and after two that nothing could save. */
function best(run: () => unknown, enough: number, hopeless: number): number {
  let took = Infinity;
  for (let i = 0; i < 4 && took > enough && (i < 2 || took <= hopeless); i++) { const at = performance.now(); run(); took = Math.min(took, performance.now() - at); }
  return took;
}

/**
 * What is wrong with how long this work takes, or null. Up to `fine` milliseconds is always fine, and over ten times that never is. In between its growth decides:
 * four times the text takes about four times as long, and sixteen times when something goes over all of it again for every word.
 * Memory can make one step look like that. Where a text may have up to `most` letters, a longer one then shows whether it goes on.
 */
export function slow(work: (letters: number) => () => unknown, { letters, fine, most = letters }: { letters: number; fine: number; most?: number }): string | null {
  const ms = (n: number) => `${n.toFixed()} ms`, never = fine * 10, took = best(work(letters), fine, never);
  if (took <= fine) return null;
  if (took > never) return ms(took);
  const base = best(work(letters / 4), 0, never);
  if (took <= base * 10) return null;
  if (letters * 4 <= most) { const next = best(work(letters * 4), took * 10, took * 40); if (next <= took * 10) return null; }
  return `${ms(base)}, then ${ms(took)} for four times the text`;
}
