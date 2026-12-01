// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
// What the outreach engine needs from mail libraries (apps/worker/src/outreach): one SMTP send per connection, the
// part of an IMAP client it uses, reading a message and writing one. mail.node.ts is nodemailer, ImapFlow and
// mailparser (Node); mail.ts is the shell's Rust for SMTP and IMAP and postal-mime plus a small writer (the Mac app's
// background window).

export type SmtpOptions = { host: string; port: number; secure: boolean; requireTLS: boolean; ignoreTLS: boolean; auth: { user: string; pass: string } };
export type ImapOptions = { host: string; port: number; secure: boolean; auth: { user: string; pass: string } };

/** One message per connection. Errors carry nodemailer's `code`, `command`, `responseCode` and `beforeSend`. */
export type SmtpTransport = { sendMail(m: { envelope: { from: string; to: string[] }; raw: Uint8Array }): Promise<unknown>; verify(): Promise<unknown>; close(): void };

/** The part of ImapFlow the outreach engine uses, so tests and the window can stand in for it. */
export interface ImapLike {
  connect(): Promise<void>;
  logout(): Promise<void>;
  getMailboxLock(path: string): Promise<{ release(): void }>;
  readonly mailbox: false | { path: string; uidValidity: bigint | number; uidNext: number };
  list(): Promise<{ path: string; specialUse?: string }[]>;
  search(query: Record<string, unknown>, opts: { uid: true }): Promise<number[] | false>;
  fetchOne(seq: string, query: { source: true }, opts: { uid: true }): Promise<{ source?: Uint8Array } | false>;
  messageFlagsAdd(range: string, flags: string[], opts: { uid: true }): Promise<boolean>;
  messageMove(range: string, dest: string, opts: { uid: true }): Promise<unknown>;
}

export type MailAddress = { address: string; name: string };

/** A message as the engine reads it: headers flattened to text (lowercase names), attachments with their bytes. */
export type ParsedMail = {
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  from: MailAddress | null;
  to: MailAddress[];
  subject: string;
  /** The text part, or the HTML part turned into text when asked and there is no text part. */
  text: string;
  date: Date | null;
  headers: Record<string, string>;
  attachments: { contentType: string; filename: string | null; content: Uint8Array }[];
};

export type ComposeInput = {
  from: MailAddress;
  to: string;
  subject: string;
  text: string;
  html?: string | null;
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
  date: Date;
  headers: Record<string, string>;
};
