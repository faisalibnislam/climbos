"use client";

// A published landing page as static files (docs/gaps-2026-12.md G34), built in the Mac app's window from the approved
// version with the same renderer as the editor's preview (Puck's <Render> with pageConfig). Forms render as plain HTML
// forms (StaticLeadForm) that the relay's page script posts. The CSS is the app's own stylesheet cut down to the rules
// the page uses; the page's fonts go with it as files, named by their content's hash, or are left to the system's.
import { renderToStaticMarkup } from "react-dom/server";
import { Render } from "@puckeditor/core";
import { pageConfig } from "./puck-config";
import { PageFooter } from "./blocks";
import { familyNames, formsManifest, pageDocument, pickCss, type FontFace } from "@/lib/landing-static";
import type { PageData } from "@/lib/landing";

export type StaticAsset = { name: string; data: string };
export type StaticPage = { html: string; assets: StaticAsset[]; forms: ReturnType<typeof formsManifest>; bytes: number };

export type StaticInput = {
  data: PageData;
  seo: { title?: string | null; seo_title?: string | null; seo_description?: string | null; theme_color?: string | null } | null;
  workspaceName: string;
  senderName?: string | null;
  postalAddress?: string | null;
  ws: string;
  page: string;
};

/** Fonts above this together are left out (the page then uses the system's fonts). */
const FONT_BUDGET = 1_500_000;

function base64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function hashName(bytes: Uint8Array, ext: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return `${[...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24)}.${ext}`;
}

/** The page's markup, as visitors get it: the blocks, then the footer with the sender and postal address. */
export function renderPageBody(input: StaticInput): string {
  const business = input.senderName || input.workspaceName;
  return renderToStaticMarkup(
    <div className="flex min-h-dvh flex-col bg-white">
      <main className="flex-1">
        <Render
          config={pageConfig}
          data={input.data}
          metadata={{ theme: input.seo?.theme_color ?? undefined, business, address: input.postalAddress ?? undefined, ws: input.ws, page: input.page, publish: true }}
        />
      </main>
      <PageFooter business={input.workspaceName} senderName={input.senderName} postalAddress={input.postalAddress} />
    </div>,
  );
}

/** The app's stylesheets, cut down to what `body` uses; the fonts it names are fetched and added as files. */
async function pageStyles(body: string, assets: StaticAsset[]): Promise<string> {
  const doc = new DOMParser().parseFromString(`<!doctype html><html><body>${body}</body></html>`, "text/html");
  const matches = (sel: string) => doc.querySelector(sel) !== null;
  const fonts: (FontFace & { base: string })[] = [];
  const parts: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // another origin's sheet
    }
    const found: FontFace[] = [];
    parts.push(pickCss(rules as unknown as ArrayLike<{ cssText: string }>, matches, found));
    // A font's url() is relative to its stylesheet.
    fonts.push(...found.map((f) => ({ ...f, base: sheet.href ?? location.href })));
  }
  // The font variables the page's font-family reads (next/font sets them on <html>, which the page doesn't have).
  const root = getComputedStyle(document.documentElement);
  const vars = ["--font-inter", "--font-sans"].map((v) => [v, root.getPropertyValue(v).trim()] as const).filter(([, v]) => v);
  const wanted = new Set(vars.flatMap(([, v]) => familyNames(v)).map((f) => f.toLowerCase()));
  let budget = FONT_BUDGET;
  const faces: string[] = [];
  for (const f of fonts.filter((x) => wanted.has(x.family.toLowerCase()))) {
    let text = f.cssText;
    let ok = true;
    for (const url of f.urls) {
      if (url.startsWith("data:")) continue;
      try {
        const res = await fetch(new URL(url, f.base), { cache: "force-cache" });
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!res.ok || bytes.byteLength > budget) throw new Error("font");
        budget -= bytes.byteLength;
        const ext = /\.(woff2|woff|ttf)(\?|#|$)/.exec(url)?.[1] ?? "woff2";
        const name = await hashName(bytes, ext);
        if (!assets.some((a) => a.name === name)) assets.push({ name, data: base64(bytes) });
        // Fonts are referenced from the stylesheet, which sits beside them in _a/.
        text = text.split(url).join(name);
      } catch {
        ok = false;
        break;
      }
    }
    if (ok) faces.push(text);
  }
  const rootVars = vars.length ? `:root { ${vars.map(([k, v]) => `${k}: ${v};`).join(" ")} }` : "";
  return [...faces, rootVars, ...parts].filter(Boolean).join("\n");
}

/** Builds the approved version's files: the HTML, its stylesheet and fonts, and the forms' settings for the relay. */
export async function buildStaticPage(input: StaticInput): Promise<StaticPage> {
  const body = renderPageBody(input);
  const assets: StaticAsset[] = [];
  const css = await pageStyles(body, assets);
  const cssBytes = new TextEncoder().encode(css);
  const cssName = css ? await hashName(cssBytes, "css") : null;
  if (cssName) assets.push({ name: cssName, data: base64(cssBytes) });
  const html = pageDocument({
    title: input.seo?.seo_title || input.seo?.title || input.workspaceName,
    description: input.seo?.seo_description,
    siteName: input.workspaceName,
    themeColor: input.seo?.theme_color,
    body,
    css: cssName ? `_a/${cssName}` : null,
  });
  const bytes = new TextEncoder().encode(html).byteLength + assets.reduce((n, a) => n + Math.floor((a.data.length * 3) / 4), 0);
  return { html, assets, forms: formsManifest(input.data), bytes };
}
