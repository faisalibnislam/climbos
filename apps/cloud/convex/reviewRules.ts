// Reading the parts of a review, whoever's it is.
import type { Doc } from "./_generated/dataModel";

export type Part = Doc<"reviewParts">;
export const read = <T>(body: string | null | undefined, none: T): T => { try { return body ? (JSON.parse(body) as T) : none; } catch { return none; } };
export const bodyOf = (all: Part[], key: string) => all.find((p) => p.key === key)?.body ?? null;
