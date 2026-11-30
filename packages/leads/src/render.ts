// Pages that build themselves in the browser (React, Vue, Angular, Svelte
// apps served as an empty <div id="root"> and a script bundle) show almost
// nothing to a plain HTTP read. looksClientRendered() spots them; the caller
// then asks a PageRenderer (a headless browser on the Mac, see
// apps/worker/src/browser-render.ts) for the page as a browser shows it, and
// reads that instead. Where no renderer is set up the plain page is used.

/** Renders one page in a browser and returns its HTML after scripts ran; null when it couldn't. */
export type PageRenderer = (url: string) => Promise<{ html: string; url: string } | null>;

export type RenderVerdict = { clientRendered: boolean; textChars: number; reasons: string[] };

const SKIP_BLOCKS = /<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1>/gi;
/** An app's mount point left empty for scripts to fill. */
const EMPTY_ROOT = /<(div|main|section)\b[^>]*\bid\s*=\s*["']?(root|app|__next|___gatsby|__nuxt|q-app|svelte|application|main-app|react-root|ember-app)["']?[^>]*>\s*(<!--[\s\S]*?-->\s*)?<\/\1>/i;
const MARKERS: [RegExp, string][] = [
  [/<app-root\b[^>]*>\s*<\/app-root>/i, "Angular app root"],
  [/\bng-version\s*=/i, "Angular"],
  [/\bdata-reactroot\b/i, "React"],
  [/window\.__NUXT__|\bid=["']__nuxt["']/i, "Nuxt"],
  [/\bid=["']___gatsby["']/i, "Gatsby"],
  [/\bdata-server-rendered\b/i, "Vue"],
  [/<noscript>[^<]{0,200}\b(enable|turn on|requires?)\s+javascript/i, "asks for JavaScript"],
  [/\bsrc=["'][^"']*\/(main|app|bundle|index|vendor|runtime|chunk-vendors)[.-][a-z0-9]{6,}\.js/i, "bundled app script"],
  [/\btype=["']module["'][^>]*\bsrc=["'][^"']*\/assets\/index-[A-Za-z0-9_-]{6,}\.js/i, "Vite bundle"],
];

/** The visible text a plain read gets from a page (rough, for the heuristic). */
export function visibleTextLength(html: string): number {
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  return body
    .replace(SKIP_BLOCKS, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim().length;
}

/**
 * Whether a page was most likely built in the browser: very little visible
 * text, plus an empty app root or a framework's marks. A page with real text
 * (server-rendered, even by the same frameworks) is left alone.
 */
export function looksClientRendered(html: string): RenderVerdict {
  const textChars = visibleTextLength(html);
  const reasons: string[] = [];
  if (EMPTY_ROOT.test(html)) reasons.push("empty app root");
  for (const [re, why] of MARKERS) if (re.test(html)) reasons.push(why);
  const scripts = (html.match(/<script\b[^>]*\bsrc\s*=/gi) ?? []).length;
  if (scripts >= 3) reasons.push(`${scripts} scripts`);
  // Under 200 characters of text with any app sign, or under 600 with an empty root (only a header or a cookie line).
  const clientRendered = (textChars < 200 && reasons.length > 0) || (textChars < 600 && EMPTY_ROOT.test(html));
  return { clientRendered, textChars, reasons };
}
