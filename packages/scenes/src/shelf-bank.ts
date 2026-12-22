// The other apps and videos on a shelf. None until Task 4.
import type { OtherItem } from "@climbos/engine";

export const fitShelf: (raw: unknown, look: "apps" | "videos", own: { title: string; by: string }) => OtherItem[] | null = () => null;
export const bankShelf: (look: "apps" | "videos", term: string, seed: string, n?: number) => OtherItem[] = () => [];
