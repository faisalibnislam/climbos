// The search over the types of test on New test: by a type's name, by what people call the thing they have in hand, and by what the test is for. Everything is looked up here, so it answers at once.
import type { SubjectType } from "@climbos/engine";
import { TYPES } from "./test-types";

/** Other names for each type, and words for what it is for. The most common names first. */
export const CALLED: Partial<Record<SubjectType, string[]>> = {
  website: ["site", "web page", "homepage", "home page", "landing page", "online shop", "web shop", "store", "checkout", "url", "link", "compare with a competitor", "two versions"],
  page: ["text", "pdf", "picture", "letter", "flyer", "leaflet", "brochure", "menu", "copy", "document"],
  prototype: ["figma", "wireframe", "mockup", "design", "screens", "sketch", "app design", "ui"],
  appListing: ["app store", "play store", "google play", "ios app", "android app", "store listing", "app screenshots", "app icon"],
  newsletter: ["email", "mailing", "promotion", "sale email", "product update", "marketing email"],
  coldEmail: ["outreach", "sales email", "pitch email", "prospecting", "b2b email"],
  sequence: ["follow-ups", "drip", "onboarding emails", "welcome series", "nurture", "email series"],
  productEmail: ["welcome email", "receipt", "order confirmation", "trial ending", "transactional email", "password email", "reminder"],
  searchAd: ["google ad", "google ads", "search engine ad", "ppc", "adwords", "sponsored result", "headlines"],
  socialAd: ["facebook ad", "instagram ad", "meta ad", "tiktok ad", "linkedin ad", "paid social", "ad creative", "reel ad"],
  banner: ["display ad", "banner ad", "ad picture"],
  socialPost: ["post", "reel", "tweet", "caption", "carousel", "instagram post", "linkedin post", "tiktok", "thread"],
  profile: ["bio", "instagram page", "linkedin profile", "account", "followers", "follow"],
  youtube: ["thumbnail", "youtube title", "video title", "clicks on a video"],
  deck: ["slides", "presentation", "powerpoint", "keynote", "pitch deck", "sales deck", "investors"],
  proposal: ["quote", "offer", "bid", "tender", "estimate"],
  onePager: ["case study", "lead magnet", "white paper", "whitepaper", "fact sheet", "one pager"],
  pressRelease: ["press", "news", "announcement", "journalists", "media release", "pr"],
  jobPost: ["job ad", "vacancy", "hiring", "recruiting", "applicants", "role", "career page"],
  story: ["novel", "manuscript", "book", "short story", "children’s book", "chapter", "fiction"],
  script: ["screenplay", "film script", "movie script", "tv script", "pilot", "stage play", "theater", "scenes"],
  videoScript: ["youtube script", "podcast script", "ad script", "video hook", "narration"],
  article: ["blog", "blog post", "essay", "column", "op-ed", "headline"],
  video: ["reel", "trailer", "short", "shorts", "film", "clip", "commercial", "teaser", "vlog", "youtube video"],
  song: ["beat", "music", "track", "lyrics", "instrumental", "single", "demo"],
  spoken: ["podcast", "audiobook", "episode", "interview", "radio show"],
  audioAd: ["jingle", "radio ad", "voice-over", "voiceover", "radio spot"],
  look: ["logo", "tagline", "slogan", "brand name", "name", "poster", "book cover", "cover", "first screen", "icon"],
  idea: ["concept", "price list", "pricing", "prices", "plans", "business idea", "startup", "new feature", "what would they pay"],
  shelf: ["packaging", "package", "label", "amazon listing", "product listing", "etsy", "local business", "google maps", "supermarket", "rivals"],
  brandVoice: ["tone of voice", "tone", "style guide", "brand book", "wording"],
  support: ["customer service", "help desk", "ticket", "chat reply", "complaint", "refund"],
  application: ["cover letter", "job letter", "motivation letter", "applying", "application email"],
  cv: ["resume", "résumé", "curriculum vitae", "work history"],
  portfolio: ["behance", "dribbble", "personal website", "my work", "showreel"],
  message: ["text message", "breakup text", "hard message", "whatsapp", "sms", "apology", "difficult news", "message to my team"],
  speech: ["wedding toast", "toast", "eulogy", "talk", "keynote speech", "best man", "maid of honor", "farewell"],
  fundraiser: ["gofundme", "crowdfunding", "donation page", "charity", "appeal", "kickstarter", "donations"],
  invitation: ["save the date", "invite", "wedding invitation", "party", "birthday", "rsvp", "event"],
  aiAnswer: ["chatgpt", "claude", "gemini", "ai assistant", "ai search", "geo", "aeo"],
};
/** What stands beside the types: a battle against competitors, and a whole campaign. */
const BATTLE = ["competitor battle", "competitors", "rivals", "versus", "vs", "compare", "alternatives", "who they choose"], CAMPAIGN = ["whole campaign", "ad campaign", "funnel", "ad to page"];

/** Without case, accents and marks, and “logos” as “logo”. */
const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean).map((w) => (w.length > 3 ? w.replace(/(?<!s)s$/, "") : w));
/** Whether every word looked for begins a word of these. */
const fits = (q: string[], said: string) => { const all = words(said); return q.every((w) => all.some((x) => x.startsWith(w))); };
const NOTHING = 9;
/** How well a type fits, from 0: its whole name, the start of it, exactly what people call it, a word of its name, a word of what they call it, then its line about what it is for. */
function rank(q: string[], title: string, called: string[], notes: string): number {
  const asked = q.join(" "), name = words(title).join(" ");
  if (name === asked) return 0;
  if (name.startsWith(asked)) return 1;
  const same = called.findIndex((c) => words(c).join(" ") === asked);
  if (same >= 0) return 2 + same / 100;
  if (fits(q, title)) return 3;
  const at = called.findIndex((c) => fits(q, c));
  return at >= 0 ? 4 + at / 100 : fits(q, `${title} ${called.join(" ")} ${notes}`) ? 5 : NOTHING;
}
/** The types that fit what was typed, the best first, and whether a battle or a whole campaign does. What can't be started yet is never among them. */
export function searchTypes(typed: string): { types: SubjectType[]; battle: boolean; campaign: boolean } {
  const q = words(typed);
  if (!q.length) return { types: [], battle: false, campaign: false };
  const found = TYPES.map((t) => ({ id: t.id, at: rank(q, t.title, CALLED[t.id] ?? [], `${t.short ?? ""} ${t.note}`) })).filter((x) => x.at < NOTHING).sort((a, b) => a.at - b.at);
  return { types: found.map((x) => x.id), battle: BATTLE.some((b) => fits(q, b)), campaign: CAMPAIGN.some((c) => fits(q, c)) };
}
