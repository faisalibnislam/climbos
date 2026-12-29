// What a test is called when nobody gave it a name: “your short story” in an email, “Short story” over its report. A title is optional for most types.
// Free of the kinds, whose studies are long, so the backend and the browser can say it too. A test holds every word to the kind's own.

/** By type, for a test that doesn't say its form. Most types have none. */
const PLAIN: Record<string, string> = {
  page: "page", newsletter: "newsletter", coldEmail: "email", searchAd: "search ad", socialAd: "social ad", socialPost: "social post", banner: "banner ad", profile: "profile", prototype: "prototype", deck: "deck", proposal: "proposal", onePager: "one-pager",
  pressRelease: "press release", jobPost: "job post", sequence: "email sequence", productEmail: "product email", appListing: "app listing", youtube: "video", aiAnswer: "AI answer", brandVoice: "brand voice", support: "support reply",
  story: "story", script: "script", videoScript: "script", article: "article", video: "video", song: "song", spoken: "recording", audioAd: "audio ad", look: "quick look", idea: "idea", shelf: "shelf",
  application: "job application", cv: "CV", portfolio: "portfolio", message: "message", speech: "speech", fundraiser: "fundraiser", invitation: "invitation",
};
const FORM: Record<string, Record<string, string>> = {
  story: { novel: "novel", shortStory: "short story", children: "children’s story" }, script: { film: "film script", tv: "TV script", stage: "play" }, videoScript: { video: "video script", podcast: "podcast script", ad: "ad script" }, article: { essay: "essay", post: "post" },
  video: { short: "short video" }, song: { instrumental: "instrumental" }, spoken: { episode: "podcast episode", chapter: "audiobook chapter" }, audioAd: { jingle: "jingle", voiceover: "voice-over" },
  look: { logo: "logo", name: "new name", slogan: "slogan", poster: "poster", screen: "first screen" }, idea: { idea: "business idea", pricing: "price list" }, shelf: { packaging: "package", listing: "listing", local: "business listing" },
};
/** The types that came with the works read part by part, or after them. A report of an older type without a title says “Untitled page”, and stays as it was. */
export const NAMED_BY_WHAT = [...Object.keys(FORM), "application", "cv", "portfolio", "message", "speech", "fundraiser", "invitation"];
export const itself = (type: string, form?: string | null): string => (form && Object.hasOwn(FORM, type) && Object.hasOwn(FORM[type]!, form) ? FORM[type]![form]! : Object.hasOwn(PLAIN, type) ? PLAIN[type]! : "test");
/** The same where a line or a heading starts with it. */
export const Itself = (type: string, form?: string | null): string => { const t = itself(type, form); return t.charAt(0).toUpperCase() + t.slice(1); };
