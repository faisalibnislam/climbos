// Parses are cached: the same words on the same page (and the same workspace
// vocabulary) read the same way, so typing back and forth costs nothing and
// the model is never asked twice. A small LRU; Map keeps insertion order.

import { norm } from "./lexicon";
import type { PageId } from "./types";

export const cacheKey = (page: PageId, text: string, vocabVersion = "") => `${page}\u0000${vocabVersion}\u0000${norm(text)}\u0000${text.trim()}`;

export class ParseCache<T> {
  private map = new Map<string, T>();
  constructor(private max = 500) {}
  get(k: string): T | undefined {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: T): void {
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
  get size() {
    return this.map.size;
  }
}
