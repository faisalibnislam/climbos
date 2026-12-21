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
};

const tag = (sig: string, k: string) => new RegExp(`(?:^|;)\\s*${k}\\s*=\\s*([^;\\s]+)`, "i").exec(sig)?.[1] ?? "";

export async function parseEml(bytes: Uint8Array): Promise<Email> {
  const m = await PostalMime.parse(bytes);
  const header = (k: string) => m.headers.filter((h) => h.key === k).map((h) => h.value);
  const html = m.html ? m.html : null;
  const text = m.text ? m.text : null;
  const dkim = header("dkim-signature").flatMap((s) => {
    const domain = tag(s, "d").toLowerCase();
    return domain ? [{ domain, selector: tag(s, "s") }] : [];
  });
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
    inline: m.attachments.filter((a) => a.contentId).map((a) => ({
      cid: a.contentId!.replace(/^<|>$/g, ""),
      mime: a.mimeType,
      bytes: typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content),
    })),
    size: bytes.length,
  };
}
