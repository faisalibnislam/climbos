import { joinedText, pageText } from "../models/text";

// The words a company's own website uses about it, kept on the company after
// enrichment (companies.enrichment.site_text) so topic groups and look-alikes
// can be worked out later without reading the site again: the home page's
// title and description, then the start of the about page (or the home page).

/** Stored text is capped: enough for e5's 256 tokens, small enough for every company. */
export const SITE_TEXT_MAX = 700;

const ABOUT = /about|company|who-?we-?are|ueber|uber|qui-sommes|chi-siamo|quienes|sobre|over-ons|om-oss|om-os|unternehmen/i;

export function siteTopicText(facts: { title?: string | null; description?: string | null; pages?: readonly { url: string; html: string }[] | null }): string | null {
  const pages = facts.pages ?? [];
  const about = pages.find((p) => {
    try {
      return ABOUT.test(new URL(p.url).pathname);
    } catch {
      return false;
    }
  }) ?? pages[0];
  let body = "";
  if (about?.html) {
    try {
      body = joinedText(pageText(about.html), SITE_TEXT_MAX * 2)
        .split("\n")
        // Menus and buttons that survive as lines: keep sentences and longer headings. Inline scripts' text
        // (JSON-LD, config) also comes through models/text.ts's pageText: drop lines that read like code.
        .filter((l) => l.split(/\s+/).length >= 4 && !/^[[{(<]|["']\s*:\s*["'{[]|https?:\/\/\S+\s*[",]|[{};]\s*$|function\s*\(|=>/.test(l))
        .join(" ");
    } catch {
      body = "";
    }
  }
  const text = [facts.title, facts.description, body]
    .map((s) => (s ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(". ")
    .slice(0, SITE_TEXT_MAX)
    .trim();
  return text.length >= 20 ? text : null;
}
