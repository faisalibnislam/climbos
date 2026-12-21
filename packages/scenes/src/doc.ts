import { hostOf, webAddress } from "@climbos/engine";
import { escape } from "./html.ts";
import type { SceneFile } from "./index.ts";

/** The scenes' one blue. */
export const BLUE = "#1a5fd0";
const CSS = `*{box-sizing:border-box}
html{color-scheme:light}
body{margin:0;background:#fff;color:#1d1f23;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%;overflow-wrap:anywhere}
a{color:${BLUE}}
img{display:block;max-width:100%;height:auto}
.done{max-width:560px;margin:0 auto;padding:64px 20px;text-align:center}
.done p{margin:0 0 20px;font-size:17px;overflow:hidden}
.btn{display:inline-block;padding:9px 16px;border-radius:8px;background:${BLUE};color:#fff;font-size:15px;font-weight:600;text-decoration:none}
`;

/** A whole page of a scene: no script, system fonts. The body is the scene's own HTML, with every typed word escaped by the caller. */
export const doc = (title: string, css: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><style>${CSS}${css}</style></head><body>${body}</body></html>`;
export const pageFile = (html: string): SceneFile => ({ name: "page.html", mime: "text/html", bytes: new TextEncoder().encode(html) });
/** The host an address opens, or nothing when it isn't an address. */
export const opens = (typed: string) => { const url = webAddress(typed); return url ? hostOf(url) : ""; };
