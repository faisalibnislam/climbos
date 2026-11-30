// A PageSpeed report turned into a fix brief: plain words, the biggest saving
// first, the exact files with their sizes, and code to paste.

import type { FixBrief, SpeedReport } from "../types";
import { escapeHtml, shortUrl } from "./links";

export const bytes = (n: number | null | undefined) => {
  if (!n || n <= 0) return "0 KB";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1000))} KB`;
};

export const seconds = (ms: number | null | undefined) => (ms === null || ms === undefined ? "unknown" : `${(ms / 1000).toFixed(1)} s`);

const fileName = (u: string) => {
  try {
    const p = new URL(u).pathname;
    return p.split("/").filter(Boolean).pop() || u;
  } catch {
    return u;
  }
};

type Item = FixBrief["items"][number];

const list = (r: SpeedReport, items: SpeedReport["findings"][number]["items"], show: (i: (typeof items)[number]) => string) =>
  items.slice(0, 5).map((i) => `${shortUrl(i.url, r.url)} (${show(i)})`).join("; ");

/** One brief item per kind of fix, biggest saving first. */
export function speedItems(r: SpeedReport): Item[] {
  const out: Item[] = [];
  const page = shortUrl(r.url);
  const lcpImage = r.lcpElement ? /<img[^>]*\ssrc="([^"]+)"/i.exec(r.lcpElement)?.[1] ?? null : null;
  for (const f of r.findings) {
    const save = f.savingsMs ? ` Saves about ${seconds(f.savingsMs)} on phones.` : f.savingsBytes ? ` Saves about ${bytes(f.savingsBytes)}.` : "";
    const files = f.items.filter((i) => /^https?:/.test(i.url));
    switch (f.category) {
      case "images": {
        const first = files[0];
        const lazy = files.slice(1, 3);
        out.push({
          what: `Shrink ${files.length === 1 ? "this image" : `these ${files.length} images`} and serve them as WebP or AVIF at the size they're shown`,
          where: `${page}: ${list(r, files, (i) => `${bytes(i.totalBytes)}${i.wastedBytes ? `, could save ${bytes(i.wastedBytes)}` : ""}`)}`,
          why: `Images are the heaviest part of this page, and phones on mobile data wait for them.${save}`,
          language: "html",
          snippet: [
            "<!-- Export each image at the width it's shown (twice that for sharp phone screens), as WebP or AVIF. -->",
            first ? `<img src="${escapeHtml(shortUrl(first.url, r.url).replace(/\.(jpe?g|png|gif)$/i, ".webp"))}" width="1200" height="800" alt="Describe the image"${lcpImage && first.url.endsWith(lcpImage.split("/").pop() ?? "\u0000") ? ' fetchpriority="high"' : ""}>` : "",
            ...lazy.map((i) => `<img src="${escapeHtml(shortUrl(i.url, r.url).replace(/\.(jpe?g|png|gif)$/i, ".webp"))}" loading="lazy" decoding="async" width="600" height="400" alt="Describe the image">`),
            "<!-- Set width and height to the image's real size so the page doesn't jump while it loads. -->",
          ].filter(Boolean).join("\n"),
        });
        break;
      }
      case "render-blocking": {
        const js = files.filter((i) => /\.m?js(\?|$)/i.test(i.url));
        const css = files.filter((i) => /\.css(\?|$)/i.test(i.url));
        out.push({
          what: `Stop ${files.length === 1 ? "this file" : `these ${files.length} files`} from holding up the first paint`,
          where: `The <head> of ${page}: ${list(r, files, (i) => `${bytes(i.totalBytes)}${i.wastedMs ? `, blocks ${seconds(i.wastedMs)}` : ""}`)}`,
          why: `The browser shows nothing until these load.${save}`,
          language: "html",
          snippet: [
            ...js.slice(0, 3).map((i) => `<script src="${escapeHtml(i.url)}" defer></script>`),
            ...css.slice(0, 3).map((i) => `<link rel="stylesheet" href="${escapeHtml(i.url)}" media="print" onload="this.media='all'">\n<noscript><link rel="stylesheet" href="${escapeHtml(i.url)}"></noscript>`),
            css.length ? "<!-- Keep the CSS for the top of the page inline in a <style> tag, so it still looks right before the rest loads. -->" : "",
          ].filter(Boolean).join("\n"),
        });
        break;
      }
      case "fonts": {
        out.push({
          what: "Show text straight away while web fonts load",
          where: `${page}: ${list(r, files.length ? files : f.items, (i) => (i.wastedMs ? `${seconds(i.wastedMs)} of invisible text` : bytes(i.totalBytes)))}`,
          why: `Until the font arrives, text stays invisible.${save}`,
          language: "css",
          snippet: [
            "@font-face {",
            "  /* ...your existing font-family and src lines... */",
            "  font-display: swap;",
            "}",
            ...files.slice(0, 2).map((i) => `/* In the <head>: <link rel="preload" href="${i.url}" as="font" type="font/woff2" crossorigin> */`),
            "/* Google Fonts: add &display=swap to the end of the fonts.googleapis.com link. */",
          ].join("\n"),
        });
        break;
      }
      case "third-party": {
        out.push({
          what: "Load outside widgets and trackers after the page, or remove the ones you don't use",
          where: `${page}: ${f.items.slice(0, 5).map((i) => `${i.url} (${bytes(i.totalBytes)}${i.wastedMs ? `, ${seconds(i.wastedMs)} of work on the phone` : ""})`).join("; ")}`,
          why: `Each one downloads and runs code on the visitor's phone before the page settles.${save}`,
          language: "html",
          snippet: [
            "<!-- Load a chat or review widget a few seconds after the page, instead of in the <head>: -->",
            "<script>",
            '  window.addEventListener("load", function () {',
            "    setTimeout(function () {",
            '      var s = document.createElement("script");',
            '      s.src = "PASTE THE WIDGET\'S SCRIPT ADDRESS HERE";',
            "      s.async = true;",
            "      document.body.appendChild(s);",
            "    }, 3000);",
            "  });",
            "</script>",
          ].join("\n"),
        });
        break;
      }
      case "javascript":
      case "css": {
        const kind = f.category === "javascript" ? "JavaScript" : "CSS";
        out.push({
          what: `Remove ${kind} this page doesn't use`,
          where: `${page}: ${list(r, files, (i) => `${bytes(i.totalBytes)}${i.wastedBytes ? `, ${bytes(i.wastedBytes)} unused` : ""}`)}`,
          why: `Phones download and read all of it, even the parts the page never uses.${save}`,
          ...(f.category === "javascript"
            ? { language: "html", snippet: files.slice(0, 3).map((i) => `<!-- Only on pages that need it, and deferred: -->\n<script src="${escapeHtml(i.url)}" defer></script>`).join("\n") }
            : {}),
        });
        break;
      }
      case "server":
        out.push({
          what: `Make the server answer faster (it takes ${seconds(r.serverMs ?? f.savingsMs)} to start sending the page)`,
          where: `${page} (your hosting or website platform)`,
          why: "Nothing else can start until the first byte arrives. Google's target is under 0.8 s.",
          language: "text",
          snippet: "Turn on page caching in your website platform (for WordPress: a caching plugin), or put the site behind a CDN such as Cloudflare.\nFor pages that rarely change, send this header:\nCache-Control: public, max-age=300, stale-while-revalidate=86400",
        });
        break;
      case "caching":
        out.push({
          what: "Let browsers keep your images, styles and scripts between visits",
          where: `${page}: ${list(r, files, (i) => bytes(i.totalBytes))}`,
          why: `Returning visitors download them again every time.${save}`,
          language: "text",
          snippet: "For files whose name changes when they change (images, .css, .js), send:\nCache-Control: public, max-age=31536000, immutable",
        });
        break;
      case "compression":
        out.push({
          what: "Turn on compression for text files",
          where: `${page}: ${list(r, files, (i) => `${bytes(i.totalBytes)}${i.wastedBytes ? `, ${bytes(i.wastedBytes)} smaller compressed` : ""}`)}`,
          why: `HTML, CSS and JavaScript shrink to about a quarter when compressed.${save}`,
          language: "nginx",
          snippet: "gzip on;\ngzip_types text/css application/javascript application/json image/svg+xml;\n# Or turn on Brotli or gzip in your host's or CDN's settings.",
        });
        break;
      case "layout-shift":
        out.push({
          what: "Stop the page jumping while it loads",
          where: `${page}: ${f.items.slice(0, 3).map((i) => shortUrl(i.url, r.url)).join("; ") || "images and embeds near the top"}`,
          why: "Content that moves makes people tap the wrong thing, and Google counts it against the page.",
          language: "html",
          snippet: '<img src="photo.webp" width="800" height="600" alt="...">\n<!-- Reserve space for banners and embeds: -->\n<div style="min-height: 250px">...</div>',
        });
        break;
    }
  }
  return out.slice(0, 10);
}

export type SpeedComparison = { performance: number | null; lcpMs: number | null } | null;

/** The fix brief for the slowest page, with last week's numbers when there are any. */
export function speedBrief(r: SpeedReport, previous: SpeedComparison = null): FixBrief {
  const page = shortUrl(r.url);
  const then = previous ? ` Last time: ${previous.performance ?? "no"} of 100, ${seconds(previous.lcpMs)}.` : "";
  return {
    title: `Speed up ${page} on phones`,
    summary: `On phones, ${page} scores ${r.performance ?? "no score"} of 100 and its main content appears after ${seconds(r.lcpMs)} (Google's target is 2.5 s).${then} The changes below are in order of how much time they save.`,
    items: speedItems(r),
  };
}
