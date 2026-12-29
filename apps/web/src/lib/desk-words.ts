// What the pages, the switcher and Admin say about each desk tool. Whether a tool is there at all stands in the engine's desk-parts.ts.
import type { WorkTool } from "@climbos/engine/desk-parts";
import type { IconName } from "@/ui/kit";

export type DeskWords = { icon: IconName; /** What it does, in a line. */ note: string; /** Its main button. */ start: string; /** Before the first one. */ empty: string; /** Below a list. */ caution?: string };
export const DESK_WORDS: Record<WorkTool, DeskWords> = {
  voice: { icon: "quote-left", note: "Learn from what customers wrote", start: "New reading", empty: "Paste reviews, survey answers, support messages or call notes. You get what people love, struggle with and doubt, in their own words.", caution: "A result shows what the people in your material said. It can’t show how common that is among all your customers." },
  copy: { icon: "pen", note: "Better words for a text you have", start: "New text", empty: "Paste an email, an ad, a post or a page. You get changes to take or leave, each with its reason.", caution: "These are suggestions, and they can’t tell how many people will answer or buy. Check that every change is true before you use it." },
  search: { icon: "magnifying-glass", note: "What search engines and assistants can read", start: "New check", empty: "Type a web address. You get what keeps search engines and AI assistants out, and which questions the page leaves open." },
};
