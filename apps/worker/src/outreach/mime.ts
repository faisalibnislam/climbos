// Building and reading email: nodemailer's MailComposer (MIT-0) writes the
// MIME we send, mailparser (MIT) reads what arrives.

import { randomUUID } from "@climbos/platform/crypto";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer/index";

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
  const composer = new MailComposer({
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
    // No X-Mailer: the email looks like it came from the person's own mailbox.
    xMailer: false,
  });
  return composer.compile().build();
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

const first = (a: AddressObject | AddressObject[] | undefined) => (Array.isArray(a) ? a[0] : a)?.value?.[0];
const all = (a: AddressObject | AddressObject[] | undefined) => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value.map((v) => (v.address ?? "").toLowerCase())).filter(Boolean);

/** Reads one raw message. Attachments are not kept, except a bounce's report part. */
export async function parseMime(raw: Buffer): Promise<Inbound> {
  const p: ParsedMail = await simpleParser(raw, { skipHtmlToText: false, skipTextToHtml: true, skipImageLinks: true, maxHtmlLengthToParse: 2_000_000 });
  const headers: Record<string, string> = {};
  for (const [k, v] of p.headers) headers[k] = typeof v === "string" ? v : Array.isArray(v) ? v.join(", ") : typeof v === "object" && v && "value" in (v as object) ? String((v as { value: unknown }).value) : String(v);
  const refs = Array.isArray(p.references) ? p.references : p.references ? [p.references] : [];
  let deliveryStatus: string | null = null;
  let returnedMessageId: string | null = null;
  let feedback: Inbound["feedback"] = null;
  for (const a of p.attachments ?? []) {
    const type = a.contentType.toLowerCase();
    if (type === "message/feedback-report") feedback = parseFeedbackReport(a.content.toString("utf8").slice(0, 20_000));
    if (type === "message/delivery-status" || type === "message/global-delivery-status") deliveryStatus = a.content.toString("utf8").slice(0, 20_000);
    if (type === "message/rfc822" || type === "text/rfc822-headers" || type === "message/rfc822-headers") {
      const m = /^Message-ID:\s*(<[^>]+>)/im.exec(a.content.toString("utf8").slice(0, 50_000));
      if (m) returnedMessageId = m[1]!;
    }
  }
  const sender = first(p.from);
  return {
    rfcMessageId: p.messageId ?? null,
    inReplyTo: p.inReplyTo ?? null,
    references: refs,
    from: (sender?.address ?? "").toLowerCase(),
    fromName: sender?.name || null,
    to: all(p.to),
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
