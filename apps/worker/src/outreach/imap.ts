// SMTP and IMAP mailboxes: staff seed mailboxes (Yahoo has no mail API for
// third parties) and climbOS's managed sending pool (Google Workspace or
// Microsoft 365 mailboxes with an app password, docs/outreach.md "Managed
// sending"). Customers never see or configure this. imapflow (MIT) reads,
// nodemailer (MIT-0) sends.
//
// Replies, bounces and complaints are read incrementally by UID: the cursor
// keeps each folder's UIDVALIDITY and UIDNEXT, so a sync only fetches what
// arrived since the last one; a changed UIDVALIDITY starts that folder again
// from now. Message ids are "<folder>:<uid>".

import { ImapFlow } from "imapflow";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import { ProviderError, ReconnectError, RejectedError } from "../tasks/own-mailbox";
import type { Folder, MailClient, MessageRef } from "./providers";

export type ImapSecret = { password: string; imap_host?: string; smtp_host?: string; imap_port?: number; smtp_port?: number };

type Hosts = { imap: string; imapPort: number; smtp: string; smtpPort: number };

const DEFAULTS: Record<string, Hosts> = {
  yahoo: { imap: "imap.mail.yahoo.com", imapPort: 993, smtp: "smtp.mail.yahoo.com", smtpPort: 465 },
  gmail: { imap: "imap.gmail.com", imapPort: 993, smtp: "smtp.gmail.com", smtpPort: 465 },
  outlook: { imap: "outlook.office365.com", imapPort: 993, smtp: "smtp.office365.com", smtpPort: 587 },
};

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|::1|\[::1\])$/i;
const SPAM_FOLDERS = ["[Gmail]/Spam", "Junk", "Junk Email", "Junk E-mail", "Bulk", "Bulk Mail", "Spam"];
const MAX_REFS = 500;

/** The part of ImapFlow this file uses, so tests can stand in for a server. */
export interface ImapLike {
  connect(): Promise<void>;
  logout(): Promise<void>;
  getMailboxLock(path: string): Promise<{ release(): void }>;
  readonly mailbox: false | { path: string; uidValidity: bigint | number; uidNext: number };
  list(): Promise<{ path: string; specialUse?: string }[]>;
  search(query: Record<string, unknown>, opts: { uid: true }): Promise<number[] | false>;
  fetchOne(seq: string, query: { source: true }, opts: { uid: true }): Promise<{ source?: Buffer } | false>;
  messageFlagsAdd(range: string, flags: string[], opts: { uid: true }): Promise<boolean>;
  messageMove(range: string, dest: string, opts: { uid: true }): Promise<unknown>;
}

export type SmtpOptions = { host: string; port: number; secure: boolean; requireTLS: boolean; ignoreTLS: boolean; auth: { user: string; pass: string } };
export type ImapOptions = { host: string; port: number; secure: boolean; auth: { user: string; pass: string } };

/** What a connection uses: TLS on 465/993, STARTTLS elsewhere; plain text only to this computer (test fixtures). */
export function connectionOptions(provider: string, address: string, secret: ImapSecret): { smtp: SmtpOptions; imap: ImapOptions } {
  const d = DEFAULTS[provider] ?? { imap: "", imapPort: 993, smtp: "", smtpPort: 465 };
  const smtpHost = secret.smtp_host?.trim() || d.smtp;
  const imapHost = secret.imap_host?.trim() || d.imap;
  const smtpPort = secret.smtp_port ?? (secret.smtp_host?.trim() ? 465 : d.smtpPort);
  const imapPort = secret.imap_port ?? d.imapPort;
  const auth = { user: address, pass: secret.password };
  const localSmtp = LOOPBACK.test(smtpHost);
  return {
    smtp: { host: smtpHost, port: smtpPort, secure: smtpPort === 465, requireTLS: smtpPort !== 465 && !localSmtp, ignoreTLS: smtpPort !== 465 && localSmtp, auth },
    imap: { host: imapHost, port: imapPort, secure: imapPort === 993 || !LOOPBACK.test(imapHost), auth },
  };
}

type Transport = { sendMail(m: { envelope: { from: string; to: string[] }; raw: Buffer }): Promise<unknown>; verify(): Promise<unknown>; close(): void };

export type SmtpImapFactories = {
  /** Replaces nodemailer's transport (tests). */
  smtp?: (o: SmtpOptions) => Transport;
  /** Replaces ImapFlow (tests). */
  imap?: (o: ImapOptions) => ImapLike;
};

type SmtpError = Error & { code?: string; command?: string; responseCode?: number; beforeSend?: boolean };

/**
 * Whether the server refused before the message was handed over, so it
 * certainly didn't leave: connecting and signing in (marked by smtpTransport),
 * or the envelope (MAIL FROM, RCPT TO). A connection lost while sending is
 * never counted here: nodemailer reports it as "CONN" whether it happened
 * before or after DATA, and resending a delivered email is the worse mistake.
 */
function beforeData(e: SmtpError): boolean {
  return e.beforeSend === true || e.code === "EENVELOPE";
}

/** nodemailer's SMTPConnection, one message per connection, marking errors from before the send began. */
function smtpTransport(o: SmtpOptions): Transport {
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
        await step((done) => c.send(m.envelope, m.raw, (err, info) => done(err, info)));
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

/** The first header block's recipients (To and Cc), for the SMTP envelope. */
export function envelopeRecipients(raw: Buffer): string[] {
  const head = raw.toString("utf8", 0, Math.min(raw.length, 64 * 1024)).split(/\r?\n\r?\n/)[0] ?? "";
  const unfolded = head.replace(/\r?\n[ \t]+/g, " ");
  const out: string[] = [];
  for (const line of unfolded.split(/\r?\n/)) {
    const m = /^(to|cc):\s*(.*)$/i.exec(line);
    if (!m) continue;
    for (const a of m[2]!.matchAll(/[^\s<>",;]+@[^\s<>",;]+\.[^\s<>",;]+/g)) out.push(a[0].toLowerCase());
  }
  return [...new Set(out)];
}

export type SmtpImapClient = MailClient & { verify(): Promise<{ smtp: true; imap: true }> };

/** A mailbox over SMTP (sending) and IMAP (replies, bounces, warm-up and placement folders). */
export function imapClient(provider: "yahoo" | "gmail" | "outlook", address: string, secret: ImapSecret, f: SmtpImapFactories = {}): SmtpImapClient {
  const opts = connectionOptions(provider, address, secret);
  const makeImap = (): ImapLike => (f.imap ? f.imap(opts.imap) : (new ImapFlow({ ...opts.imap, logger: false }) as unknown as ImapLike));
  const connect = async () => {
    const c = makeImap();
    try {
      await c.connect();
    } catch (e) {
      const text = String((e as Error)?.message ?? "");
      if (/auth|login|credential|password/i.test(text) || (e as { authenticationFailed?: boolean })?.authenticationFailed) throw new ReconnectError("The mailbox refused its password.");
      throw new ProviderError(`Couldn't reach ${opts.imap.host}.`, 0);
    }
    return c;
  };
  const withClient = async <T,>(fn: (c: ImapLike) => Promise<T>): Promise<T> => {
    const c = await connect();
    try {
      return await fn(c);
    } finally {
      await c.logout().catch(() => undefined);
    }
  };
  const spamFolder = async (c: ImapLike): Promise<string | null> => {
    const all = await c.list().catch(() => []);
    const special = all.find((b) => b.specialUse === "\\Junk");
    if (special) return special.path;
    return SPAM_FOLDERS.find((name) => all.some((b) => b.path.toLowerCase() === name.toLowerCase())) ?? null;
  };
  const locate = async (c: ImapLike, rfc: string): Promise<{ folder: string; uid: number } | null> => {
    const spam = await spamFolder(c);
    for (const folder of ["INBOX", ...(spam ? [spam] : SPAM_FOLDERS)]) {
      try {
        const lock = await c.getMailboxLock(folder);
        try {
          const uids = await c.search({ header: { "message-id": rfc } }, { uid: true });
          if (uids && uids.length) return { folder, uid: uids[0]! };
        } finally {
          lock.release();
        }
      } catch {
        /* the folder doesn't exist here */
      }
    }
    return null;
  };
  const split = (id: string) => {
    const m = /^(.*):(\d+)$/.exec(id);
    return m ? { folder: m[1]!, uid: Number(m[2]) } : null;
  };
  const smtp = (): Transport => (f.smtp ? f.smtp(opts.smtp) : smtpTransport(opts.smtp));

  return {
    provider,
    address,
    async send(raw, o) {
      const to = envelopeRecipients(raw);
      if (!to.length) throw new RejectedError("The email has no recipient.");
      const t = smtp();
      try {
        await t.sendMail({ envelope: { from: address, to }, raw });
      } catch (e) {
        const err = e as SmtpError;
        if (err.code === "EAUTH" || err.responseCode === 535 || err.responseCode === 534) throw new ReconnectError("The mailbox refused its password.");
        if (beforeData(err)) {
          if ((err.responseCode ?? 0) >= 500 && /RCPT/i.test(err.command ?? "")) throw new RejectedError("The mail server refused this address.");
          throw new ProviderError(`The mail server didn't take the email (${err.responseCode ?? err.code ?? "no answer"}).`, err.responseCode === 421 || err.responseCode === 451 ? 429 : 421);
        }
        // Handed over, or the connection broke while handing it over: nobody knows whether it left.
        throw new ProviderError(`The mail server didn't confirm the email (${err.code ?? err.name}).`, 0);
      } finally {
        t.close();
      }
      return { providerMessageId: null, providerThreadId: null, rfcMessageId: o.rfcMessageId };
    },
    async changes(cursor) {
      let prev: Record<string, { v: number; n: number }> = {};
      try {
        prev = cursor && cursor.startsWith("{") ? (JSON.parse(cursor) as typeof prev) : {};
      } catch {
        prev = {};
      }
      return withClient(async (c) => {
        const spam = await spamFolder(c);
        const next: Record<string, { v: number; n: number }> = {};
        const refs: MessageRef[] = [];
        let reset = false;
        const folders: [string, Folder][] = [["INBOX", "inbox"], ...(spam ? [[spam, "spam"] as [string, Folder]] : [])];
        for (const [folder, kind] of folders) {
          const lock = await c.getMailboxLock(folder);
          try {
            const box = c.mailbox;
            if (!box) continue;
            const v = Number(box.uidValidity);
            const n = box.uidNext;
            const was = prev[folder];
            next[folder] = { v, n };
            if (!was || was.v !== v) {
              // First look (or the server renumbered the folder): start from now.
              if (was) reset = true;
              continue;
            }
            if (n <= was.n) continue;
            const uids = (await c.search({ uid: `${was.n}:*` }, { uid: true })) || [];
            for (const uid of uids.filter((u) => u >= was.n).sort((a, b) => a - b)) {
              if (refs.length >= MAX_REFS) {
                // The rest next time.
                next[folder] = { v, n: uid };
                break;
              }
              refs.push({ providerMessageId: `${folder}:${uid}`, providerThreadId: null, folder: kind });
            }
          } finally {
            lock.release();
          }
        }
        return { refs, cursor: JSON.stringify(next), ...(reset ? { reset } : {}) };
      });
    },
    async fetchRaw(id) {
      const at = split(id);
      if (!at) return null;
      return withClient(async (c) => {
        const lock = await c.getMailboxLock(at.folder);
        try {
          const m = await c.fetchOne(String(at.uid), { source: true }, { uid: true });
          return m && m.source ? Buffer.from(m.source) : null;
        } finally {
          lock.release();
        }
      });
    },
    async findByRfcId(rfc): Promise<MessageRef | null> {
      return withClient(async (c) => {
        const at = await locate(c, rfc);
        if (!at) return null;
        const folder: Folder = at.folder === "INBOX" ? "inbox" : "spam";
        return { providerMessageId: `${at.folder}:${at.uid}`, providerThreadId: null, folder };
      });
    },
    async modify(id, change) {
      const at = split(id);
      if (!at) return;
      await withClient(async (c) => {
        const lock = await c.getMailboxLock(at.folder);
        try {
          if (change.read) await c.messageFlagsAdd(String(at.uid), ["\\Seen"], { uid: true });
          if (change.important) await c.messageFlagsAdd(String(at.uid), ["\\Flagged"], { uid: true });
          if (change.toInbox && at.folder !== "INBOX") await c.messageMove(String(at.uid), "INBOX", { uid: true });
        } finally {
          lock.release();
        }
      });
    },
    /** Signs in to SMTP and IMAP without sending anything (Admin › Managed sending's check). */
    async verify() {
      const t = smtp();
      try {
        await t.verify();
      } catch (e) {
        const err = e as SmtpError;
        if (err.code === "EAUTH" || err.responseCode === 535) throw new ReconnectError("The mail server refused the password (SMTP).");
        throw new ProviderError(`Couldn't sign in to ${opts.smtp.host}:${opts.smtp.port} (${err.code ?? err.name}).`, 0);
      } finally {
        t.close();
      }
      await withClient(async () => undefined);
      return { smtp: true, imap: true };
    },
  };
}
