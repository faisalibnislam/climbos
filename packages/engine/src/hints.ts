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
  pictures: { fix: "Upload the picture again or correct its address." },
  sharp: { fix: "Use a file at least as wide as the picture is shown, and twice as wide for sharp phone screens." },
  stretched: { fix: "Let the picture keep its own shape and crop what doesn’t fit.", code: "img { height: auto; }\n.photo { object-fit: cover; }" },
  overlap: { fix: "Give both texts their own room, so neither moves over the other when the screen or the text size changes." },
  cutText: { fix: "Let the box grow with its text, or let the text wrap.", code: ".box { height: auto; overflow-wrap: anywhere; }" },
  sizes: { fix: "Let the part that sticks out wrap or shrink at tablet widths too.", code: "@media (max-width: 1024px) {\n  .row { flex-wrap: wrap; }\n}" },
  covers: { fix: "Make bars that stay in place smaller, and wait with boxes until someone has read something." },
  icon: { fix: "Add an icon for the browser tab.", code: `<link rel="icon" href="/icon.png">` },
  leftovers: { fix: "Fill in the text, and give each blank a word to show when there is nothing to fill in." },
  letters: { fix: "Save and send the page as UTF-8.", code: `<meta charset="utf-8">` },
  slips: { fix: "Correct the words listed, and run a spelling check over the rest." },
  year: { fix: "Update the year, or let the page fill it in by itself." },
  comfort: { fix: "Keep lines to about 75 letters, with half a line of space between them, and use capitals only for short labels.", code: "p { max-width: 65ch; line-height: 1.5; }" },
  onPicture: { fix: "Put a darker or lighter layer between the picture and the text.", code: ".banner { background: linear-gradient(rgb(0 0 0 / 55%), rgb(0 0 0 / 55%)), url(photo.jpg); }" },
  dark: { fix: "Set the text colours for dark mode too, or keep the light look for everyone.", code: "@media (prefers-color-scheme: dark) {\n  body { color: #e6e6e6; background: #121212; }\n}" },
  altWords: { fix: "Say what the picture shows instead of its file name. A picture that is only decoration gets an empty alt." },
  linkWords: { fix: "Put the goal in the link itself: “Read about delivery” instead of “Read more”." },
  langRight: { fix: "Name the language the page is written in.", code: `<html lang="en">` },
  sound: { fix: "Start without sound and let people turn it on.", code: "<video autoplay muted playsinline controls></video>" },
  captions: { fix: "Add a caption file to the video.", code: `<track kind="captions" src="captions.vtt" srclang="en" label="English">` },
  motion: { fix: "Stop moving parts for people who asked for less motion.", code: "@media (prefers-reduced-motion: reduce) {\n  * { animation: none !important; }\n}" },
  deadControls: { fix: "Give each link the address it should open, or take it away." },
  anchors: { fix: "Give the part of the page the name the link uses.", code: `<section id="reviews">` },
  emptyLinks: { fix: "Give each link the address it should open, or take it away." },
  testLinks: { fix: "Point the link at the live site." },
  contacts: { fix: "Put the full email address or phone number in the link.", code: `<a href="mailto:hello@example.com">Write to us</a>\n<a href="tel:+15551234567">Call us</a>` },
  social: { fix: "Link to your own page on the network, or take the sign away." },
  files: { fix: "Upload the missing files again, or take out the lines that ask for them. A missing script can stop buttons from working." },
  notFound: { fix: "Answer wrong addresses with status 404, and show a page with a link home and a search." },
  phoneZoom: { fix: "Set text in fields to at least 16 pixels on phones.", code: "input, select, textarea { font-size: 16px; }" },
  required: { fix: "Mark needed fields with a word or a star, and say what the star means." },
  paste: { fix: "Allow pasting. People paste long passwords and addresses to avoid mistakes." },
  privacyPage: { fix: "Add a privacy page that says what you keep and why, and link to it in the footer and beside forms." },
  sendSafe: { fix: "Send forms with POST to an https address.", code: `<form method="post" action="https://…">` },
  certificate: { fix: "Renew the certificate, and let your host do it by itself from then on." },
  sameTitles: { fix: "Give every page a title and description about that page alone." },
  titleLength: { fix: "Aim for 30 to 60 letters, with the most important words first." },
  canonical: { fix: "Name each page’s own address.", code: `<link rel="canonical" href="https://your-site.com/this-page">` },
  shareImage: { fix: "Name a picture of 1200 by 630 pixels for shared links.", code: `<meta property="og:image" content="https://your-site.com/share.png">` },
  dataErrors: { fix: "Correct the JSON. A missing comma or quotation mark is enough to break it." },
  oneAddress: { fix: "Send every other way to type the address on to the main one with a permanent redirect (301)." },
  heavyPictures: { fix: "Save pictures at the size they are shown, as WebP or AVIF." },
  lazy: { fix: "Let pictures further down wait until someone gets near them.", code: `<img loading="lazy" …>` },
  compressed: { fix: "Turn on Brotli or gzip on the server for HTML, CSS and JavaScript." },
  kept: { fix: "Let browsers keep files whose name changes with each version.", code: "Cache-Control: public, max-age=31536000, immutable" },
  blocking: { fix: "Load scripts with defer, and join or drop styles the first view doesn’t need.", code: `<script src="app.js" defer></script>` },
  others: { fix: "Go through the services listed and take out those nobody uses any more." },
  fonts: { fix: "Keep to two or three weights, as WOFF2, with only the letters you need." },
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
