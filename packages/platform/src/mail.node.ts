// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
// Mail where Node runs: nodemailer's SMTPConnection (one message per connection), ImapFlow, mailparser (MIT) and
// nodemailer's MailComposer (MIT-0), as the outreach engine always used them. The background window gets mail.ts.

import { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer/index";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import type { ComposeInput, ImapLike, ImapOptions, MailAddress, ParsedMail, SmtpOptions, SmtpTransport } from "./mail-types";

export type { ComposeInput, ImapLike, ImapOptions, MailAddress, ParsedMail, SmtpOptions, SmtpTransport } from "./mail-types";

type SmtpError = Error & { code?: string; command?: string; responseCode?: number; beforeSend?: boolean };

/** nodemailer's SMTPConnection, one message per connection, marking errors from before the send began. */
export function createSmtp(o: SmtpOptions): SmtpTransport {
  const open = async () => {
    const c = new SMTPConnection({ host: o.host, port: o.port, secure: o.secure, requireTLS: o.requireTLS, ignoreTLS: o.ignoreTLS, connectionTimeout: 30_000, greetingTimeout: 30_000, socketTimeout: 60_000 });
    let fail: ((e: Error) => void) | null = null;
    c.on("error", (e: Error) => fail?.(e));
    const step = <T,>(fn: (done: (err: Error | null | undefined, v?: T) => void) => void) =>
      new Promise<T>((resolve, reject) => {
        fail = reject;
        fn((err, v) => (err ? reject(err) : resolve(v as T)));
      });
    try {
      await step<void>((done) => c.connect((err) => done(err ?? null)));
      await step<boolean>((done) => c.login({ credentials: { user: o.auth.user, pass: o.auth.pass } }, (err, ok) => done(err, ok)));
    } catch (e) {
      c.close();
      throw Object.assign(e as SmtpError, { beforeSend: true });
    }
    return { c, step };
  };
  return {
    async sendMail(m) {
      const { c, step } = await open();
      try {
        await step((done) => c.send(m.envelope, Buffer.from(m.raw), (err, info) => done(err, info)));
      } finally {
        c.quit();
      }
    },
    async verify() {
      const { c } = await open();
      c.quit();
    },
    close() {},
  };
}

export function createImap(o: ImapOptions): ImapLike {
  return new ImapFlow({ ...o, logger: false }) as unknown as ImapLike;
}

const firstOf = (a: AddressObject | AddressObject[] | undefined): MailAddress | null => {
  const v = (Array.isArray(a) ? a[0] : a)?.value?.[0];
  return v ? { address: v.address ?? "", name: v.name ?? "" } : null;
};
const allOf = (a: AddressObject | AddressObject[] | undefined): MailAddress[] => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value.map((v) => ({ address: v.address ?? "", name: v.name ?? "" })));

/**
 * mailparser, with each header as the text it arrived with (unfolded; repeats joined with ", "). mailparser's own
 * header map turns some into objects (List-* into one "list" entry, Content-Type without its parameters), which hid
 * List-Unsubscribe from the auto-reply check and the report type from the bounce check; the raw lines don't.
 */
export async function parseMail(raw: Uint8Array, opts: { htmlToText?: boolean } = {}): Promise<ParsedMail> {
  const p = await simpleParser(Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength), { skipHtmlToText: !opts.htmlToText, skipTextToHtml: true, skipImageLinks: true, maxHtmlLengthToParse: 2_000_000 });
  const headers: Record<string, string> = {};
  for (const h of p.headerLines ?? []) {
    const key = h.key.toLowerCase();
    const value = h.line.slice(h.line.indexOf(":") + 1).replace(/\r?\n[ \t]+/g, " ").trim();
    headers[key] = key in headers ? `${headers[key]}, ${value}` : value;
  }
  const refs = Array.isArray(p.references) ? p.references : p.references ? [p.references] : [];
  return {
    messageId: p.messageId ?? null,
    inReplyTo: p.inReplyTo ?? null,
    references: refs,
    from: firstOf(p.from),
    to: allOf(p.to),
    subject: p.subject ?? "",
    text: p.text ?? "",
    date: p.date ?? null,
    headers,
    attachments: (p.attachments ?? []).map((a) => ({ contentType: a.contentType, filename: a.filename ?? null, content: a.content })),
  };
}

/** nodemailer's MailComposer, with no X-Mailer: the email looks like it came from the person's own mailbox. */
export async function composeMail(m: ComposeInput): Promise<Uint8Array> {
  const composer = new MailComposer({
    from: m.from,
    to: m.to,
    subject: m.subject,
    text: m.text,
    ...(m.html ? { html: m.html } : {}),
    messageId: m.messageId,
    ...(m.inReplyTo ? { inReplyTo: m.inReplyTo } : {}),
    ...(m.references?.length ? { references: m.references } : {}),
    date: m.date,
    headers: m.headers,
    xMailer: false,
  });
  return composer.compile().build();
}
