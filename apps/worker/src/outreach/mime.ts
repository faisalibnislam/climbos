// Building and reading email through @climbos/platform/mail: nodemailer's MailComposer (MIT-0) and mailparser (MIT)
// in Node; postal-mime and a small writer in the Mac app's background window.

import { randomUUID } from "@climbos/platform/crypto";
import { composeMail, parseMail } from "@climbos/platform/mail";

export type Outgoing = {
  fromName: string;
  fromAddress: string;
  to: string;
  subject: string;
  text: string;
  /** Only when open tracking is on (HTML with a pixel). */
  html?: string | null;
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
  /** RFC 8058 one-click unsubscribe (https). */
  unsubscribeUrl?: string | null;
  /** Extra headers (warm-up and placement tests use none that mark them). */
  headers?: Record<string, string>;
  date?: Date;
};

const ADDRESS = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;

/** A Message-ID on the sender's own domain. */
export function newMessageId(fromAddress: string, stable?: string): string {
  const domain = fromAddress.split("@")[1]?.replace(/[^A-Za-z0-9.-]/g, "") || "climbos.app";
  const local = stable ? stable.replace(/[^A-Za-z0-9.-]/g, "").slice(0, 120) : randomUUID();
  return `<${local}@${domain}>`;
}

export async function buildMime(m: Outgoing): Promise<Buffer> {
  if (!ADDRESS.test(m.to) || !ADDRESS.test(m.fromAddress)) throw new Error("Not an email address.");
  const headers: Record<string, string> = { ...(m.headers ?? {}) };
  if (m.unsubscribeUrl && /^https:\/\//i.test(m.unsubscribeUrl)) {
    headers["List-Unsubscribe"] = `<${m.unsubscribeUrl}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  const raw = await composeMail({
    from: { name: m.fromName.replace(/[\r\n]+/g, " ").slice(0, 160), address: m.fromAddress },
    to: m.to,
    subject: m.subject.replace(/[\r\n]+/g, " "),
    text: m.text,
    ...(m.html ? { html: m.html } : {}),
    messageId: m.messageId,
    ...(m.inReplyTo ? { inReplyTo: m.inReplyTo } : {}),
    ...(m.references?.length ? { references: m.references } : {}),
    date: m.date ?? new Date(),
    headers,
  });
  return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
}

export type Inbound = {
  rfcMessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  from: string;
  fromName: string | null;
  to: string[];
  subject: string;
  text: string;
  date: Date | null;
  headers: Record<string, string>;
  contentType: string;
  /** The delivery-status part of a bounce, and the returned message's headers, when present. */
  deliveryStatus: string | null;
  returnedMessageId: string | null;
  /** A feedback-loop report (RFC 5965, "this is spam") about a message, when this is one. */
  feedback: { type: string; recipient: string | null } | null;
};

/** The fields of a message/feedback-report part. */
export function parseFeedbackReport(text: string): { type: string; recipient: string | null } {
  const field = (name: string) => new RegExp(`^${name}:\\s*(.+)$`, "im").exec(text)?.[1]?.trim() ?? null;
  const rcpt = field("Original-Rcpt-To") ?? field("Removal-Recipient");
  return { type: (field("Feedback-Type") ?? "abuse").toLowerCase().slice(0, 40), recipient: rcpt ? rcpt.replace(/^rfc822;\s*/i, "").replace(/[<>]/g, "").toLowerCase().slice(0, 320) : null };
}

const td = new TextDecoder();

/** Reads one raw message. Attachments are not kept, except a bounce's report part. */
export async function parseMime(raw: Buffer): Promise<Inbound> {
  const p = await parseMail(raw, { htmlToText: true });
  const headers = p.headers;
  const refs = p.references;
  let deliveryStatus: string | null = null;
  let returnedMessageId: string | null = null;
  let feedback: Inbound["feedback"] = null;
  for (const a of p.attachments ?? []) {
    const type = a.contentType.toLowerCase();
    const text = (n: number) => td.decode(a.content.subarray(0, n));
    if (type === "message/feedback-report") feedback = parseFeedbackReport(text(20_000));
    if (type === "message/delivery-status" || type === "message/global-delivery-status") deliveryStatus = text(20_000);
    if (type === "message/rfc822" || type === "text/rfc822-headers" || type === "message/rfc822-headers") {
      const m = /^Message-ID:\s*(<[^>]+>)/im.exec(text(50_000));
      if (m) returnedMessageId = m[1]!;
    }
  }
  const sender = p.from;
  return {
    rfcMessageId: p.messageId ?? null,
    inReplyTo: p.inReplyTo ?? null,
    references: refs,
    from: (sender?.address ?? "").toLowerCase(),
    fromName: sender?.name || null,
    to: p.to.map((a) => a.address.toLowerCase()).filter(Boolean),
    subject: p.subject ?? "",
    text: (p.text ?? "").slice(0, 100_000),
    date: p.date ?? null,
    headers,
    contentType: headers["content-type"] ?? "",
    deliveryStatus,
    returnedMessageId,
    feedback,
  };
}
