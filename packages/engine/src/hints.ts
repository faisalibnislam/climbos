// What to change for each measured check, in plain words with a short piece of code where one helps.
// Worked out when the report is shown, so older reports get the hints too. Nothing here asks Claude.
import type { Check, Place } from "./types.ts";

export type Hint = { fix: string; code?: string };

const HINTS: Record<string, Hint> = {
  fcp: { fix: "Send less before the first paint: inline the critical CSS, defer scripts that aren’t needed at once, and preload the main font.", code: `<script src="/app.js" defer></script>\n<link rel="preload" href="/font.woff2" as="font" type="font/woff2" crossorigin>` },
  load: { fix: "Lazy-load images below the fold, compress large files and drop scripts the page doesn’t use.", code: `<img src="/photo.webp" loading="lazy" width="800" height="600" alt="…">` },
  ttfb: { fix: "Cache pages at the server or a CDN so the first byte doesn’t wait for the database.", code: "Cache-Control: public, s-maxage=300, stale-while-revalidate=600" },
  weight: { fix: "Serve images as WebP or AVIF at the size they’re shown, and split large scripts.", code: `<img srcset="/hero-800.avif 800w, /hero-1600.avif 1600w" sizes="100vw" src="/hero-800.avif" alt="…">` },
  lcp: { fix: "Make the largest image or heading load first: don’t lazy-load it, preload it, and give it a fixed size.", code: `<link rel="preload" as="image" href="/hero.webp" fetchpriority="high">` },
  cls: { fix: "Reserve space for images, ads and banners before they load, so the page doesn’t jump.", code: `<img src="/photo.webp" width="800" height="600" alt="…">\n.banner-slot { min-height: 90px; }` },
  real: { fix: "Real visitors on Chrome find it slow. Start with the largest paint and layout shift fixes above." },
  contrast: { fix: "Darken the text or lighten its background until the contrast is at least 4.5:1 (3:1 for large text)." },
  textSize: { fix: "Set small text to at least 12 pixels, and text people read to 16. Labels in menus and footers count too." },
  alt: { fix: "Describe each meaningful image in an alt attribute. Decorative images get an empty one." },
  names: { fix: "Give icon-only buttons and links a name screen readers can say." },
  labels: { fix: "Tie each field to a visible label, or give it an aria-label." },
  lang: { fix: "Name the page’s language on the html element.", code: `<html lang="en">` },
  order: { fix: "Use headings in order (h1, then h2, then h3) without skipping a level. Style them with CSS instead.", code: "<h1>Pricing</h1>\n<h2>Plans</h2>\n<h3>Monthly</h3>" },
  axe: { fix: "Each rule listed links to the elements that break it. Fix the most serious ones first." },
  keys: { fix: "Every link and button should be reachable with Tab, show where the focus is, and let the focus leave again.", code: ":focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }" },
  zoom: { fix: "Let content wrap at narrow widths instead of fixing widths in pixels.", code: ".content { max-width: 100%; overflow-wrap: anywhere; }" },
  broken: { fix: "Point each broken link at a page that exists, or redirect the old address.", code: "Redirect 301 /old-page /new-page" },
  errors: { fix: "Open the browser console on the page and fix the errors listed; they can stop buttons and forms from working." },
  viewport: { fix: "Add a viewport setting so phones show the page at their own width.", code: `<meta name="viewport" content="width=device-width, initial-scale=1">` },
  overflow: { fix: "Find the element wider than the screen (often a table, image or fixed width) and let it shrink.", code: "img, video, table { max-width: 100%; }\n.wide { overflow-x: auto; }" },
  targets: { fix: "Make buttons and links at least 24 by 24 points, or add space around them." },
  keyboards: { fix: "Use the input type that fits, so phones show the right keyboard.", code: `<input type="email" inputmode="email">\n<input type="tel" inputmode="tel">` },
  autofill: { fix: "Tell the browser what each personal field is, so it can fill it in.", code: `<input name="email" autocomplete="email">\n<input name="tel" autocomplete="tel">` },
  email: { fix: "Check the email address as it’s typed and say what’s wrong next to the field.", code: `<input type="email" required aria-describedby="email-error">` },
  title: { fix: "Give every page its own title.", code: "<title>Pricing · Your company</title>" },
  description: { fix: "Add a one-sentence description for search results.", code: `<meta name="description" content="What this page offers, in one sentence.">` },
  h1: { fix: "Give every page one visible main heading.", code: "<h1>What this page is about</h1>" },
  noindex: { fix: "Remove noindex from pages that should be found in search.", code: `<meta name="robots" content="index, follow">` },
  share: { fix: "Add a sharing title, description and picture.", code: `<meta property="og:title" content="…">\n<meta property="og:description" content="…">\n<meta property="og:image" content="https://…/share.png">` },
  scripts: { fix: "Render the main text on the server, so it’s there before scripts run." },
  robots: { fix: "Let search engines read the pages that should be found.", code: "User-agent: *\nAllow: /" },
  sitemap: { fix: "Publish a sitemap and name it in robots.txt.", code: "Sitemap: https://example.com/sitemap.xml" },
  data: { fix: "Describe the business, products or articles with structured data.", code: `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"…","url":"…"}</script>` },
  https: { fix: "Serve every page over HTTPS and redirect plain HTTP to it.", code: "Strict-Transport-Security: max-age=31536000; includeSubDomains" },
  mixed: { fix: "Load every file over HTTPS, or let the browser upgrade them.", code: "Content-Security-Policy: upgrade-insecure-requests" },
  headers: { fix: "Send the missing security headers from the server.", code: "Strict-Transport-Security: max-age=31536000\nX-Content-Type-Options: nosniff\nReferrer-Policy: strict-origin-when-cross-origin\nContent-Security-Policy: frame-ancestors 'self'" },
  cookies: { fix: "Load advertising and measuring scripts only after someone agrees to them." },
  reject: { fix: "Put a “Reject” button next to “Accept”, just as easy to see." },
  rejected: { fix: "When someone says no, don’t load the scripts that set those cookies." },
};

/** The advice for a check, or null for an id climbOS doesn't know. */
export const hintFor = (check: Pick<Check, "id">): Hint | null => HINTS[check.id] ?? null;

/** The element's own HTML, with the change made, for checks where it can be shown. */
export function placeFix(check: string, place: Place): string | null {
  const s = place.snippet.trim(), open = /^<([a-z][a-z0-9-]*)\b/i.exec(s);
  if (!open) return null;
  const tag = open[0], add = (attr: string) => s.replace(tag, `${tag} ${attr}`);
  if (check === "alt" && /^<img\b/i.test(s)) return add(`alt="Describe the picture"`);
  if (check === "names") return add(`aria-label="What it does"`);
  if (check === "labels") return add(`aria-label="What to type here"`);
  if (check === "contrast") return `${place.selector} {\n  color: #1f2328; /* or a colour with at least 4.5:1 against its background */\n}`;
  if (check === "textSize") return `${place.selector} {\n  font-size: 0.75rem; /* 12 pixels, or more */\n}`;
  if (check === "targets") return `${place.selector} {\n  min-width: 24px;\n  min-height: 24px;\n}`;
  return null;
}
