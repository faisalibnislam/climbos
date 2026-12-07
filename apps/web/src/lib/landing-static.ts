// Published landing pages as static files (docs/gaps-2026-12.md G34): the pure parts. The page's HTML is rendered by
// components/landing/static-page.tsx with the editor's own renderer; this builds the document around it, keeps only
// the CSS the page uses, and lists each form's settings for the relay (apps/relay/src/pages.ts). No browser globals,
// so it is tested on its own.
import { allBlocks, THEME_COLOR, type PageData } from "@/lib/landing";

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export type DocumentParts = {
  title: string;
  description?: string | null;
  siteName: string;
  themeColor?: string | null;
  /** The rendered page (<body> content). */
  body: string;
  /** The page's stylesheet, relative to the page (`_a/<hash>.css`), or null for none. */
  css: string | null;
};

/** The whole HTML document. Every link is relative, so one file works at /p/<ws>/<page>, on the pages address and on an own domain. */
export function pageDocument(d: DocumentParts): string {
  const title = escapeHtml(d.title);
  const desc = d.description?.trim() ? escapeHtml(d.description.trim()) : null;
  const head = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${title}</title>`,
    desc ? `<meta name="description" content="${desc}">` : "",
    `<meta property="og:title" content="${title}">`,
    desc ? `<meta property="og:description" content="${desc}">` : "",
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${escapeHtml(d.siteName)}">`,
    `<meta name="twitter:card" content="summary">`,
    d.themeColor && THEME_COLOR.test(d.themeColor) ? `<meta name="theme-color" content="${d.themeColor}">` : "",
    `<meta name="generator" content="climbOS">`,
    d.css ? `<link rel="stylesheet" href="${escapeHtml(d.css)}">` : "",
    `<script src="_a/climbos-page.js" defer></script>`,
  ].filter(Boolean);
  return `<!doctype html>\n<html lang="en">\n<head>\n${head.join("\n")}\n</head>\n<body>\n${d.body}\n</body>\n</html>\n`;
}

/** Each lead form's settings, as the relay checks posts against them: which fields it shows, marketing or not, its thank-you. */
export function formsManifest(data: PageData): Record<string, { fields: string[]; marketing: boolean; success: string }> {
  const out: Record<string, { fields: string[]; marketing: boolean; success: string }> = {};
  for (const b of allBlocks(data)) {
    if (b.type !== "LeadForm" || typeof b.props.id !== "string") continue;
    const p = b.props;
    const fields = ["email", ...(p.showName ? ["name"] : []), ...(p.showPhone ? ["phone"] : []), ...(p.showMessage ? ["message"] : [])];
    const success = typeof p.successMessage === "string" && p.successMessage.trim() ? p.successMessage.trim().slice(0, 500) : "Thanks, we'll be in touch soon.";
    out[p.id as string] = { fields, marketing: typeof p.marketingText === "string" && p.marketingText.trim() !== "", success };
  }
  return out;
}

// Pseudo-classes and pseudo-elements that depend on state, not on the markup: a rule with them is kept when the rest
// of its selector matches.
const STATEFUL =
  /::?(?:hover|focus-visible|focus-within|focus|active|visited|link|disabled|enabled|checked|indeterminate|placeholder-shown|placeholder|before|after|marker|selection|file-selector-button|backdrop|first-line|first-letter|autofill|-webkit-[a-z-]+|-moz-[a-z-]+|target|default|valid|invalid|required|optional|read-only|read-write|user-invalid|open|popover-open|modal)(?:\([^()]*\))?/g;

/** Whether a rule's selector list matches something on the page (`matches` runs querySelector on the rendered page). */
export function selectorUsed(selectorText: string, matches: (selector: string) => boolean): boolean {
  return splitSelectors(selectorText).some((sel) => {
    const bare = sel.replace(STATEFUL, "").trim();
    if (!bare || bare === "*" || /^(:root|html|body|:host)\b/.test(bare)) return true;
    try {
      return matches(bare);
    } catch {
      // A selector this browser's querySelector can't read: keep it rather than lose styling.
      return true;
    }
  });
}

/** A selector list split on top-level commas (not those inside :is(), :where() or attribute values). */
export function splitSelectors(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** The CSSOM a stylesheet exposes, as much of it as the picker needs. */
export type RuleLike = { cssText: string; selectorText?: string; cssRules?: ArrayLike<RuleLike> };

/** @font-face rules kept for the page's fonts, with their url()s for the caller to upload. */
export type FontFace = { cssText: string; family: string; urls: string[] };

/**
 * The CSS the rendered page uses: style rules whose selectors match it, grouping rules (@media, @supports, @layer,
 * @container) with any kept rule inside, @property, @keyframes and layer order kept as they are, @font-face set
 * aside for the caller (fonts are uploaded with the page or dropped), @import dropped.
 */
export function pickCss(rules: ArrayLike<RuleLike>, matches: (selector: string) => boolean, fonts: FontFace[] = []): string {
  const out: string[] = [];
  for (const rule of Array.from(rules)) {
    const text = rule.cssText;
    if (text.startsWith("@import") || text.startsWith("@charset") || text.startsWith("@namespace")) continue;
    if (text.startsWith("@font-face")) {
      const family = /font-family:\s*(?:"([^"]+)"|'([^']+)'|([^;]+));/.exec(text);
      fonts.push({ cssText: text, family: (family?.[1] ?? family?.[2] ?? family?.[3] ?? "").trim(), urls: [...text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1]!) });
      continue;
    }
    if (typeof rule.selectorText === "string") {
      if (selectorUsed(rule.selectorText, matches)) out.push(text);
      continue;
    }
    if (rule.cssRules && /^@(media|supports|layer|container|scope|starting-style)\b/.test(text)) {
      const inner = pickCss(rule.cssRules, matches, fonts);
      if (inner) out.push(`${text.slice(0, text.indexOf("{")).trim()} {\n${inner}\n}`);
      continue;
    }
    out.push(text);
  }
  return out.join("\n");
}

/** Font families named in a font-family value ("Inter", "Inter Fallback", system-ui → Inter, Inter Fallback, system-ui). */
export function familyNames(value: string): string[] {
  return splitSelectors(value).map((f) => f.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}
