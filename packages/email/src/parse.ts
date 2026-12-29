// Reads a .eml file into the fields the inbox and the checks need.
import PostalMime from "postal-mime";
import { previewFrom } from "./html.ts";

export type Email = {
  subject: string; preview: string; fromName: string; fromAddress: string; replyTo: string | null;
  html: string | null; text: string | null; source: "eml" | "html" | "text";
  parts: { html: boolean; text: boolean };
  dkim: { domain: string; selector: string }[];
  listUnsubscribe: string | null; listUnsubscribePost: string | null; authResults: string[];
  inline: { cid: string; mime: string; bytes: Uint8Array }[];
  size: number;
  // Inline pictures left out (more than 20, or over 2 MB each), and whether the HTML was cut at 2 MB.
  droppedInline: number; htmlCut: boolean;
  /** An .eml that answers another email: it has In-Reply-To or References. Pasted and .html emails have none. */
  isReply?: boolean;
  /** The name of whom an .eml was sent to, and the names of the files that came with it. */
  toName?: string; attachments?: string[];
  /** An .eml that no mail server has handled yet: it has no Received header and no signature. */
  unsent?: boolean;
  /** Where bounces go, from an .eml that arrived. Receivers check SPF there. */
  returnPath?: string;
};

export const MAX_EMAIL = 10 * 1024 * 1024;
export const MAX_HTML = 2 * 1024 * 1024;
export const MAX_INLINE = 20;
export const MAX_INLINE_BYTES = 2 * 1024 * 1024;
export const TOO_BIG = "This email is too big to read (over 10 MB).";
export const TOO_DEEP = "This email has too many parts inside one another to read.";

/** Elements that hold nothing, and those that end by themselves where the next one like them begins. */
const SHALLOW = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr", "p", "li", "dt", "dd", "td", "th", "tr", "option"]);
/** The most elements inside one another. The parser takes four times as long for twice as many, and the 2 MB that are read could hold 400,000. A browser stops at 512. */
const MOST_DEEP = 10_000;
function tooDeep(html: string): boolean {
  let deep = 0;
  for (const m of html.matchAll(/<(\/?)([a-z][a-z\d]*)/gi)) if (!SHALLOW.has(m[2]!.toLowerCase())) { deep = m[1] ? Math.max(0, deep - 1) : deep + 1; if (deep > MOST_DEEP) return true; }
  return false;
}

// Cuts HTML at 2 MB; says whether it did. Everything that parses an email's HTML comes after this.
export function capHtml(html: string | null): { html: string | null; cut: boolean } {
  const cut = html !== null && html.length > MAX_HTML, kept = cut ? html.slice(0, MAX_HTML) : html;
  if (kept && tooDeep(kept)) throw new Error(TOO_DEEP);
  return { html: kept, cut };
}

const tag = (sig: string, k: string) => new RegExp(`(?:^|;)\\s*${k}\\s*=\\s*([^;\\s]+)`, "i").exec(sig)?.[1] ?? "";

export async function parseEml(bytes: Uint8Array): Promise<Email> {
  if (bytes.length > MAX_EMAIL) throw new Error(TOO_BIG);
  const m = await PostalMime.parse(bytes, { maxNestingDepth: 20, maxHeadersSize: 256 * 1024 });
  const header = (k: string) => m.headers.filter((h) => h.key === k).map((h) => h.value);
  const capped = capHtml(m.html ? m.html : null);
  const html = capped.html;
  const text = m.text ? m.text : null;
  const dkim = header("dkim-signature").flatMap((s) => {
    const domain = tag(s, "d").toLowerCase();
    return domain ? [{ domain, selector: tag(s, "s") }] : [];
  });
  // A picture the text shows is part of it. Everything else came along as a file.
  const shown = (a: (typeof m.attachments)[number]) => !!a.contentId && (a.disposition !== "attachment" || (html ?? "").includes(`cid:${a.contentId.replace(/^<|>$/g, "")}`));
  const wanted = m.attachments.filter((a) => a.contentId).map((a) => ({
    cid: a.contentId!.replace(/^<|>$/g, ""),
    mime: a.mimeType,
    bytes: typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content),
  }));
  const kept = wanted.filter((i) => i.bytes.length <= MAX_INLINE_BYTES).slice(0, MAX_INLINE);
  return {
    subject: m.subject ?? "",
    preview: previewFrom(html, text),
    fromName: m.from?.name ?? "",
    fromAddress: m.from?.address ?? "",
    replyTo: m.replyTo?.[0]?.address ?? null,
    html, text, source: "eml",
    parts: { html: html !== null, text: text !== null },
    dkim,
    listUnsubscribe: header("list-unsubscribe")[0] ?? null,
    listUnsubscribePost: header("list-unsubscribe-post")[0] ?? null,
    authResults: header("authentication-results"),
    inline: kept,
    droppedInline: wanted.length - kept.length,
    htmlCut: capped.cut,
    size: bytes.length,
    toName: m.to?.[0]?.name ?? "", attachments: m.attachments.filter((a) => !shown(a)).map((a) => a.filename?.trim() || "Attachment").slice(0, 10),
    unsent: header("received").length === 0 && dkim.length === 0 && header("authentication-results").length === 0, returnPath: /(?<![^<>\s])[^<>\s]+@[^<>\s]+/.exec(header("return-path")[0] ?? "")?.[0] ?? "",
    isReply: header("in-reply-to").length > 0 || header("references").length > 0,
  };
}
