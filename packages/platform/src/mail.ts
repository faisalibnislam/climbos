// Copyright (c) 2026 the climbOS authors. Licensed under AGPL-3.0-or-later.
// Mail in the Mac app's background window, which has no raw TCP: SMTP and IMAP go through the shell's Rust
// (backend.ts mailSmtp/mailImap, apps/mac/src-tauri/src/mail.rs: lettre and async-imap on rustls), messages are read
// with postal-mime (MIT-0, browser-safe, by mailparser's author) and written by composeMail below. Node resolves this
// module to mail.node.ts (nodemailer, ImapFlow, mailparser), and mail.test.ts checks the two agree.

import PostalMime from "postal-mime";
import { netBackend } from "./backend";
import type { ComposeInput, ImapLike, ImapOptions, MailAddress, ParsedMail, SmtpOptions, SmtpTransport } from "./mail-types";

export type { ComposeInput, ImapLike, ImapOptions, MailAddress, ParsedMail, SmtpOptions, SmtpTransport } from "./mail-types";

const enc = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The shell's error (JSON with code, message and nodemailer's fields) as an Error carrying them. */
function mailError(e: unknown): Error {
  const text = e instanceof Error ? e.message : String(e);
  try {
    const o = JSON.parse(text) as { message?: string } & Record<string, unknown>;
    return Object.assign(new Error(o.message ?? text), o);
  } catch {
    return new Error(text);
  }
}

function backend() {
  const b = netBackend();
  if (!b.mailSmtp || !b.mailImap) throw Object.assign(new Error("This host can't reach mail servers."), { code: "ENOTSUP" });
  return { smtp: b.mailSmtp.bind(b), imap: b.mailImap.bind(b) };
}

// ---------------------------------------------------------------- SMTP and IMAP

export function createSmtp(o: SmtpOptions): SmtpTransport {
  const base = { host: o.host, port: o.port, secure: o.secure, requireTls: o.requireTLS, ignoreTls: o.ignoreTLS, user: o.auth.user, pass: o.auth.pass };
  const call = async (req: Record<string, unknown>) => {
    try {
      return await backend().smtp({ ...base, ...req });
    } catch (e) {
      throw mailError(e);
    }
  };
  return {
    sendMail: (m) => call({ op: "send", from: m.envelope.from, to: m.envelope.to, raw: toBase64(m.raw) }),
    verify: () => call({ op: "verify" }),
    close() {},
  };
}

/** An IMAP session in the shell: connect gives its id, the rest act on it; the selected folder is kept here. */
export function createImap(o: ImapOptions): ImapLike {
  let session: number | null = null;
  let box: false | { path: string; uidValidity: number; uidNext: number } = false;
  const call = async <T>(req: Record<string, unknown>): Promise<T> => {
    try {
      return (await backend().imap({ session, ...req })) as T;
    } catch (e) {
      throw mailError(e);
    }
  };
  const live = () => {
    if (session === null) throw new Error("Not connected.");
  };
  return {
    async connect() {
      const r = await call<{ session: number }>({ op: "connect", host: o.host, port: o.port, secure: o.secure, user: o.auth.user, pass: o.auth.pass });
      session = r.session;
    },
    async logout() {
      if (session === null) return;
      await call({ op: "logout" }).finally(() => {
        session = null;
        box = false;
      });
    },
    async getMailboxLock(path) {
      live();
      const r = await call<{ path: string; uidValidity: number | null; uidNext: number | null }>({ op: "select", path });
      box = { path: r.path, uidValidity: r.uidValidity ?? 0, uidNext: r.uidNext ?? 0 };
      return { release() {} };
    },
    get mailbox() {
      return box;
    },
    async list() {
      live();
      const r = await call<{ path: string; specialUse: string | null }[]>({ op: "list" });
      return r.map((b) => ({ path: b.path, ...(b.specialUse ? { specialUse: b.specialUse } : {}) }));
    },
    async search(query) {
      live();
      const header = query.header as Record<string, string> | undefined;
      if (header) {
        const [name, value] = Object.entries(header)[0] ?? [];
        if (!name || typeof value !== "string") throw new Error("Unsupported IMAP search.");
        return call<number[]>({ op: "search", header: [name, value] });
      }
      const m = typeof query.uid === "string" ? /^(\d+):\*$/.exec(query.uid) : null;
      if (m) return call<number[]>({ op: "search", uidFrom: Number(m[1]) });
      throw new Error("Unsupported IMAP search.");
    },
    async fetchOne(seq) {
      live();
      const r = await call<{ source: string | null }>({ op: "fetch", uids: seq });
      return r.source ? { source: fromBase64(r.source) } : false;
    },
    async messageFlagsAdd(range, flags) {
      live();
      return call<boolean>({ op: "flags_add", uids: range, flags });
    },
    async messageMove(range, dest) {
      live();
      return call({ op: "move", uids: range, path: dest });
    },
  };
}

// ---------------------------------------------------------------- reading

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™" };

/** HTML as plain text: line breaks where blocks end, no markup, entities decoded, blank runs collapsed. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|pre|table|ul|ol)\s*>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "* ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const angle = (v: string | undefined | null) => {
  const m = v ? /<[^>]+>/.exec(v) : null;
  return m ? m[0] : v?.trim() || null;
};

/**
 * postal-mime, shaped as mail.node.ts shapes mailparser: headers as they arrived, and a delivery report's
 * message/delivery-status part read as text after the message's own (mailparser treats it as text, not an attachment).
 */
export async function parseMail(raw: Uint8Array, opts: { htmlToText?: boolean } = {}): Promise<ParsedMail> {
  const p = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const headers: Record<string, string> = {};
  for (const h of p.headers ?? []) {
    const key = h.key.toLowerCase();
    const value = h.value.replace(/\r?\n[ \t]+/g, " ").trim();
    headers[key] = key in headers ? `${headers[key]}, ${value}` : value;
  }
  const refs = (p.references ?? "").match(/<[^>]+>/g) ?? [];
  const addr = (a: { address?: string; name?: string } | undefined): MailAddress | null => (a && a.address !== undefined ? { address: a.address ?? "", name: a.name ?? "" } : null);
  const people = (list: { address?: string; name?: string; group?: { address?: string; name?: string }[] }[] | undefined): MailAddress[] =>
    (list ?? []).flatMap((a) => (a.group ? a.group : [a])).map((a) => ({ address: a.address ?? "", name: a.name ?? "" }));
  const date = p.date ? new Date(p.date) : null;
  const isStatus = (t: string | undefined) => /^message\/(global-)?delivery-status$/i.test(t ?? "");
  let text = p.text ?? "";
  if (!text && opts.htmlToText && p.html) text = htmlToText(p.html);
  for (const a of p.attachments ?? []) {
    if (!isStatus(a.mimeType)) continue;
    const status = typeof a.content === "string" ? a.content : new TextDecoder().decode(a.content as ArrayBuffer);
    text = text ? `${text}\n${status}` : status;
  }
  return {
    messageId: angle(p.messageId),
    inReplyTo: angle(p.inReplyTo),
    references: refs,
    from: addr(p.from),
    to: people(p.to as never),
    subject: p.subject ?? "",
    text,
    date: date && !Number.isNaN(date.getTime()) ? date : null,
    headers,
    attachments: (p.attachments ?? []).filter((a) => !isStatus(a.mimeType)).map((a) => ({
      contentType: (a.mimeType ?? "application/octet-stream").toLowerCase(),
      filename: a.filename ?? null,
      content: a.content instanceof ArrayBuffer ? new Uint8Array(a.content) : typeof a.content === "string" ? enc.encode(a.content) : new Uint8Array(a.content as unknown as ArrayBuffer),
    })),
  };
}

// ---------------------------------------------------------------- writing

const ASCII = /^[\x20-\x7e]*$/;

/** An RFC 2047 encoded word list (UTF-8, base64), split on character boundaries so each word stays under 75 chars. */
function encodedWords(s: string): string {
  const words: string[] = [];
  let chunk = "";
  for (const ch of s) {
    if (enc.encode(chunk + ch).length > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${toBase64(enc.encode(w))}?=`).join("\r\n ");
}

/** An unstructured header value: as it is when plain ASCII, else encoded words. Line breaks never survive. */
function headerText(s: string): string {
  const one = s.replace(/[\r\n]+/g, " ");
  return ASCII.test(one) ? one : encodedWords(one);
}

function mailbox(a: MailAddress): string {
  const name = a.name.replace(/[\r\n]+/g, " ").trim();
  if (!name) return a.address;
  if (!ASCII.test(name)) return `${encodedWords(name)} <${a.address}>`;
  return /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~ ]*$/.test(name) ? `${name} <${a.address}>` : `"${name.replace(/(["\\])/g, "\\$1")}" <${a.address}>`;
}

/** Quoted-printable (RFC 2045) with CRLF line ends and soft breaks at 76 characters. */
export function quotedPrintable(text: string): string {
  const lines = text.replace(/\r\n|\r|\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const bytes = enc.encode(line);
    let cur = "";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      const last = i === bytes.length - 1;
      const safe = (b >= 33 && b <= 126 && b !== 61) || ((b === 32 || b === 9) && !last);
      const piece = safe ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, "0")}`;
      if (cur.length + piece.length > 75) {
        out.push(`${cur}=`);
        cur = "";
      }
      cur += piece;
    }
    out.push(cur);
  }
  return out.join("\r\n");
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");
/** An RFC 5322 date in UTC ("Tue, 01 Dec 2026 18:29:55 +0000"). */
export function rfcDate(d: Date): string {
  return `${DAYS[d.getUTCDay()]}, ${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000`;
}

function boundary(): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return `----climbos-${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

/** A plain-text email, or text and HTML as multipart/alternative, in UTF-8 quoted-printable. */
export async function composeMail(m: ComposeInput): Promise<Uint8Array> {
  const head: string[] = [
    `From: ${mailbox(m.from)}`,
    `To: ${m.to}`,
    `Subject: ${headerText(m.subject)}`,
    `Message-ID: ${m.messageId}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`] : []),
    ...(m.references?.length ? [`References: ${m.references.join(" ")}`] : []),
    `Date: ${rfcDate(m.date)}`,
    ...Object.entries(m.headers).map(([k, v]) => `${k.replace(/[^A-Za-z0-9-]/g, "")}: ${headerText(v)}`),
    "MIME-Version: 1.0",
  ];
  const textPart = ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable", "", quotedPrintable(m.text)];
  let body: string[];
  if (m.html) {
    const b = boundary();
    head.push(`Content-Type: multipart/alternative; boundary="${b}"`);
    body = ["", `--${b}`, ...textPart, `--${b}`, "Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: quoted-printable", "", quotedPrintable(m.html), `--${b}--`, ""];
  } else {
    head.push(textPart[0]!, textPart[1]!);
    body = ["", textPart[3]!];
  }
  return enc.encode([...head, ...body].join("\r\n"));
}
