import { escape } from "./html.ts";

// The plain frame every scene sits in: system fonts, neutral colours, no brand, no script.
const CSS = `
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#1a1a1a;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:720px;margin:0 auto;padding:32px 20px}
h1{font-size:28px;line-height:1.25;margin:0 0 20px}
h2,h3,h4{margin:0 0 12px;line-height:1.3;overflow-wrap:anywhere}
h2{font-size:23px}
h3{font-size:20px}
h4{font-size:17px}
p,li{overflow-wrap:anywhere;white-space:pre-line}
p{margin:0 0 16px}
ul{margin:0 0 16px;padding:0 24px}
li{margin:0 0 6px;unicode-bidi:plaintext;text-align:match-parent}
img{display:block;max-width:100%;height:auto;margin:0 0 16px;border:1px solid #e5e5e5}
.note{padding:12px 16px;background:#f5f5f5;border:1px solid #e5e5e5;color:#555;margin:0 0 16px}
`;

export function shell(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}
