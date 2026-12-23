// The blog's posts and the comparison pages, written in apps/web/content and turned into posts.json by content/build.mjs. Kept on the server: it holds every word.
import made from "./posts.json";
import type { Card } from "./topics";

export type Post = Card & { short: string; date: string; next: string[]; body: string };
export const POSTS = made.posts as Post[], COMPARE = made.compare as Post[];
export const post = (slug: string) => POSTS.find((p) => p.slug === slug)!;
export const card = ({ slug, title, description, topic, minutes }: Post): Card => ({ slug, title, description, topic, minutes });
/** The sky behind a post's title, as in its picture. */
export const SKY: Record<string, string> = { websites: "bg-lime text-lime-ink", shops: "bg-[#fde6d3] text-[#2b1c10]", "emails-and-ads": "bg-[#dcecee] text-[#142a2d]", research: "bg-[#f9dfe2] text-[#331a1e]", "simulated-visitors": "theme-dark bg-[#171f13] text-white", compare: "bg-lime text-lime-ink" };
