// IMAP and SMTP for staff seed mailboxes only (Yahoo has no mail API for
// third parties). Customers never see or configure this: their mailboxes are
// connected with one click (OAuth). imapflow (MIT) reads, nodemailer (MIT-0) sends.

import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { ProviderError, ReconnectError } from "../tasks/own-mailbox";
import type { Folder, MailClient, MessageRef } from "./providers";

export type ImapSecret = { password: string; imap_host?: string; smtp_host?: string };

const DEFAULTS: Record<string, { imap: string; smtp: string }> = {
  yahoo: { imap: "imap.mail.yahoo.com", smtp: "smtp.mail.yahoo.com" },
};

/** A seed mailbox over IMAP (port 993, TLS) and SMTP (465, TLS). Folders: INBOX and Bulk / Junk. */
export function imapClient(provider: "yahoo" | "gmail" | "outlook", address: string, secret: ImapSecret): MailClient {
  const hosts = { imap: secret.imap_host ?? DEFAULTS[provider]?.imap ?? "", smtp: secret.smtp_host ?? DEFAULTS[provider]?.smtp ?? "" };
  const connect = async () => {
    const c = new ImapFlow({ host: hosts.imap, port: 993, secure: true, auth: { user: address, pass: secret.password }, logger: false });
    try {
      await c.connect();
    } catch (e) {
      if (/auth/i.test(String((e as Error).message))) throw new ReconnectError("The seed mailbox refused its password.");
      throw new ProviderError(`Couldn't reach ${hosts.imap}.`, 0);
    }
    return c;
  };
  const spamFolders = ["Bulk", "Bulk Mail", "Junk", "Spam"];
  const withClient = async <T,>(f: (c: ImapFlow) => Promise<T>): Promise<T> => {
    const c = await connect();
    try {
      return await f(c);
    } finally {
      await c.logout().catch(() => undefined);
    }
  };
  const locate = async (c: ImapFlow, rfc: string): Promise<{ folder: string; uid: number } | null> => {
    for (const folder of ["INBOX", ...spamFolders]) {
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
  return {
    provider,
    address,
    async send(raw, opts) {
      const t = nodemailer.createTransport({ host: hosts.smtp, port: 465, secure: true, auth: { user: address, pass: secret.password } });
      try {
        await t.sendMail({ envelope: undefined, raw });
      } catch (e) {
        throw new ProviderError(`The seed mailbox couldn't send (${(e as Error).name}).`, 0);
      }
      return { providerMessageId: null, providerThreadId: null, rfcMessageId: opts.rfcMessageId };
    },
    async changes(cursor) {
      return { refs: [], cursor: cursor ?? "imap" };
    },
    async fetchRaw() {
      return null;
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
      const [folder, uidRaw] = id.split(/:(?=\d+$)/);
      const uid = Number(uidRaw);
      if (!folder || !uid) return;
      await withClient(async (c) => {
        const lock = await c.getMailboxLock(folder);
        try {
          if (change.read) await c.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
          if (change.important) await c.messageFlagsAdd(String(uid), ["\\Flagged"], { uid: true });
          if (change.toInbox && folder !== "INBOX") await c.messageMove(String(uid), "INBOX", { uid: true });
        } finally {
          lock.release();
        }
      });
    },
  };
}
