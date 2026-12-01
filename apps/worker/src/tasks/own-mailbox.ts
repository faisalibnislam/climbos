// Sending outreach from a workspace's own mailbox: Gmail (Gmail API) or
// Outlook / Microsoft 365 (Microsoft Graph), connected with one click in the
// app (OAuth; the refresh token is sealed in connections, providers 'gmail'
// and 'outlook'). The worker sends each approved email itself, in the same
// thread as the earlier ones, and reads only message headers to see replies
// and bounces.
//
// Provider docs this follows (checked 2026-11-29):
// - Gmail users.messages.send: POST https://gmail.googleapis.com/gmail/v1/users/me/messages/send
//   with {raw: base64url RFC 2822, threadId?}; replies thread when the Subject
//   matches and In-Reply-To/References name the earlier Message-IDs.
//   https://developers.google.com/workspace/gmail/api/guides/sending
//   https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send
// - Gmail users.threads.get with format=metadata and metadataHeaders (the
//   gmail.metadata scope can't use format=full or the q search parameter).
//   https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/get
//   https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list
// - Gmail scopes: gmail.send is "sensitive"; gmail.metadata and gmail.readonly
//   are "restricted" (Google verification plus a yearly security assessment).
//   https://developers.google.com/workspace/gmail/api/auth/scopes
// - Graph user: sendMail: POST https://graph.microsoft.com/v1.0/me/sendMail,
//   Content-Type text/plain with base64 MIME, 202 Accepted with no body,
//   delegated Mail.Send. https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0
// - Graph delegated Mail.ReadBasic reads mail "except body, previewBody,
//   attachments and any extended properties", no admin consent.
//   https://learn.microsoft.com/en-us/graph/permissions-reference
// - Microsoft identity platform refresh: POST
//   https://login.microsoftonline.com/common/oauth2/v2.0/token, grant_type
//   refresh_token; a new refresh_token may come back and replaces the old one.
//   https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow

import { randomUUID } from "@climbos/platform/crypto";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type OutgoingMail = {
  fromName: string;
  fromAddress: string;
  to: string;
  subject: string;
  /** Plain text, already rendered, footer included. */
  body: string;
  messageId: string;
  /** Message-IDs of the earlier emails in this thread, oldest first. */
  references: string[];
  /** https link for List-Unsubscribe (RFC 8058 one-click). */
  unsubscribeUrl?: string;
  date?: Date;
};

export type SentMail = { messageId: string; threadRef: string | null };

/** One message in the thread, from its headers only. */
export type ThreadMessage = { from: string; date: string | null; subject?: string; autoSubmitted?: string; contentType?: string };

export interface MailProvider {
  readonly provider: "gmail" | "outlook";
  readonly address: string;
  send(mail: OutgoingMail, threadRef: string | null): Promise<SentMail>;
  /** Every message in the thread (headers only), or null when the thread can't be found yet. */
  thread(threadRef: string | null, messageIds: string[]): Promise<{ threadRef: string | null; messages: ThreadMessage[] } | null>;
}

/** The provider refused the token: the owner has to connect the mailbox again. */
export class ReconnectError extends Error {
  override name = "ReconnectError";
}

/** The provider refused this one message (bad recipient, rejected content): skip the person, keep going. */
export class RejectedError extends Error {
  override name = "RejectedError";
}

/** Anything else (rate limits, outages): stop this run and try again next time. */
export class ProviderError extends Error {
  override name = "ProviderError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// MIME
// ---------------------------------------------------------------------------

/** A Message-ID on the sender's own domain. */
export function mintMessageId(fromAddress: string): string {
  const domain = fromAddress.split("@")[1]?.replace(/[^A-Za-z0-9.-]/g, "") || "climbos.app";
  return `<${randomUUID()}@${domain}>`;
}

/**
 * The Message-ID for one outreach step to one person, on the sender's own
 * domain. Always the same for that item and step, so if the email ever goes
 * out twice, mail clients see one message.
 */
export function stableMessageId(fromAddress: string, itemId: string, step: number): string {
  const domain = fromAddress.split("@")[1]?.replace(/[^A-Za-z0-9.-]/g, "") || "climbos.app";
  const id = itemId.replace(/[^A-Za-z0-9-]/g, "").slice(0, 64) || "item";
  return `<climbos.${id}.${Math.max(0, Math.trunc(step))}@${domain}>`;
}

const ascii = (s: string) => /^[\x20-\x7e]*$/.test(s);

/** RFC 2047 encoded-word for a header value that isn't plain ASCII. */
function encodeWord(s: string): string {
  return ascii(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
}

function oneLine(s: string): string {
  return s.replace(/[\r\n\x00]+/g, " ").trim();
}

function displayName(name: string): string {
  const clean = oneLine(name).slice(0, 160);
  if (!clean) return "";
  if (!ascii(clean)) return encodeWord(clean);
  return /[()<>@,;:\\".[\]]/.test(clean) ? `"${clean.replace(/(["\\])/g, "\\$1")}"` : clean;
}

const ADDRESS = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;

/**
 * The email as RFC 5322 text: plain text in UTF-8, base64 body, threading
 * headers, and a one-click List-Unsubscribe when there is an https link.
 */
export function buildMime(mail: OutgoingMail): string {
  if (!ADDRESS.test(mail.to) || !ADDRESS.test(mail.fromAddress)) throw new RejectedError("Not an email address.");
  const name = displayName(mail.fromName);
  const headers = [
    `From: ${name ? `${name} <${mail.fromAddress}>` : mail.fromAddress}`,
    `To: ${mail.to}`,
    `Subject: ${encodeWord(oneLine(mail.subject))}`,
    `Date: ${(mail.date ?? new Date()).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${oneLine(mail.messageId)}`,
  ];
  if (mail.references.length) {
    headers.push(`In-Reply-To: ${oneLine(mail.references[mail.references.length - 1]!)}`);
    headers.push(`References: ${mail.references.map(oneLine).join(" ")}`);
  }
  if (mail.unsubscribeUrl && /^https:\/\//i.test(mail.unsubscribeUrl)) {
    headers.push(`List-Unsubscribe: <${oneLine(mail.unsubscribeUrl)}>`);
    headers.push("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  }
  headers.push("MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64");
  const body = Buffer.from(mail.body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");
  return `${headers.join("\r\n")}\r\n\r\n${body}`;
}

// ---------------------------------------------------------------------------
// What the thread says
// ---------------------------------------------------------------------------

const BOUNCE_FROM = /(mailer-daemon|postmaster|mail delivery (subsystem|system)|microsoftexchange)/i;
const BOUNCE_SUBJECT = /^(undeliverable|undelivered|delivery status notification|mail delivery failed|returned mail|failure notice)\b/i;
const AUTO_SUBJECT = /^(automatic reply|auto(-|\s)?reply|out of (the )?office)\b/i;

export type ThreadVerdict = { kind: "none" } | { kind: "replied"; at: string | null } | { kind: "bounced"; at: string | null };

/**
 * Reads the thread's headers: a delivery failure is a bounce; any other
 * message not from us is a reply, except automatic replies (out of office),
 * which don't stop the follow-ups. Bodies are never read, so a worded "stop"
 * counts as a reply (which stops everything anyway) and the one-click
 * unsubscribe link handles opt-outs.
 */
export function classifyThread(messages: ThreadMessage[], ourAddress: string): ThreadVerdict {
  const us = ourAddress.toLowerCase();
  let replied: ThreadVerdict | null = null;
  for (const m of messages) {
    const from = (m.from ?? "").toLowerCase();
    const subject = m.subject ?? "";
    if (BOUNCE_FROM.test(from) || BOUNCE_SUBJECT.test(subject) || /multipart\/report/i.test(m.contentType ?? "")) {
      return { kind: "bounced", at: m.date };
    }
    if (from.includes(us)) continue;
    if (/auto-(replied|generated)/i.test(m.autoSubmitted ?? "") || AUTO_SUBJECT.test(subject)) continue;
    replied ??= { kind: "replied", at: m.date };
  }
  return replied ?? { kind: "none" };
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

export type OAuthClient = { clientId: string; clientSecret: string };

async function tokenCall(fetchImpl: FetchLike, url: string, body: Record<string, string>): Promise<{ access_token: string; refresh_token?: string }> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new ProviderError(`Couldn't reach the sign-in service (${e instanceof Error ? e.name : "network error"}).`, 0);
  }
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; error?: string };
  if (!res.ok || !json.access_token) {
    if (json.error === "invalid_grant" || json.error === "interaction_required" || res.status === 401) {
      throw new ReconnectError("The mailbox's sign-in expired or was revoked.");
    }
    throw new ProviderError(`The sign-in service answered ${res.status}${json.error ? ` (${json.error})` : ""}.`, res.status);
  }
  return { access_token: json.access_token, refresh_token: json.refresh_token };
}

/** A fresh access token. Google keeps the same refresh token; Microsoft may hand back a new one, which must replace the old. */
export async function refreshAccessToken(
  provider: "gmail" | "outlook",
  refreshToken: string,
  client: OAuthClient,
  fetchImpl: FetchLike,
  /** Microsoft: the scopes the connection was granted (connections.scopes); the old fixed set otherwise. */
  grantedScopes?: readonly string[],
): Promise<{ accessToken: string; refreshToken?: string }> {
  if (provider === "gmail") {
    const t = await tokenCall(fetchImpl, "https://oauth2.googleapis.com/token", {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    });
    return { accessToken: t.access_token };
  }
  const t = await tokenCall(fetchImpl, "https://login.microsoftonline.com/common/oauth2/v2.0/token", {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: client.clientId,
    client_secret: client.clientSecret,
    scope: (grantedScopes?.some((x) => /graph\.microsoft\.com\//i.test(x)) ? grantedScopes : OUTLOOK_SCOPES).join(" "),
  });
  return { accessToken: t.access_token, refreshToken: t.refresh_token && t.refresh_token !== refreshToken ? t.refresh_token : undefined };
}

/** Must match apps/web/src/lib/outreach-mailbox.ts. */
export const OUTLOOK_SCOPES = ["openid", "email", "offline_access", "https://graph.microsoft.com/Mail.Send", "https://graph.microsoft.com/Mail.ReadBasic"];

// ---------------------------------------------------------------------------
// Provider clients
// ---------------------------------------------------------------------------

async function call(fetchImpl: FetchLike, token: string, url: string, init: RequestInit & { okEmpty?: boolean } = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      ...init,
      headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new ProviderError(`Couldn't reach the mailbox (${e instanceof Error ? e.name : "network error"}).`, 0);
  }
  if (res.status === 401) throw new ReconnectError("The mailbox refused the sign-in.");
  if (res.status === 403) {
    const text = await res.text().catch(() => "");
    // Missing scope, or the account isn't allowed to use the API: reconnecting with the right permission fixes it.
    if (/insufficient|scope|permission|access ?denied/i.test(text)) throw new ReconnectError("The mailbox didn't give climbOS permission to send.");
    throw new ProviderError("The mailbox refused the request (403).", 403);
  }
  if (res.status === 404) return null;
  if (res.status === 400) throw new RejectedError("The mailbox refused this message.");
  if (!res.ok) throw new ProviderError(`The mailbox answered ${res.status}.`, res.status);
  if (res.status === 202 || res.status === 204 || init.okEmpty) return {};
  return res.json().catch(() => ({}));
}

type GmailHeader = { name?: string; value?: string };
type GmailMessage = { id?: string; threadId?: string; internalDate?: string; payload?: { headers?: GmailHeader[] } };

function header(headers: GmailHeader[] | undefined, name: string): string | undefined {
  return headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value;
}

/** Gmail API with the gmail.send and gmail.metadata scopes. */
export function gmailProvider(accessToken: string, address: string, fetchImpl: FetchLike): MailProvider {
  const base = "https://gmail.googleapis.com/gmail/v1/users/me";
  return {
    provider: "gmail",
    address,
    async send(mail, threadRef) {
      const raw = Buffer.from(buildMime(mail), "utf8").toString("base64url");
      const sent = (await call(fetchImpl, accessToken, `${base}/messages/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(threadRef ? { raw, threadId: threadRef } : { raw }),
      })) as GmailMessage | null;
      if (!sent?.id) throw new ProviderError("Gmail didn't confirm the message.", 0);
      // Read back the Message-ID Gmail actually sent, for the next step's In-Reply-To.
      let messageId = mail.messageId;
      try {
        const meta = (await call(fetchImpl, accessToken, `${base}/messages/${encodeURIComponent(sent.id)}?format=metadata&metadataHeaders=Message-ID`)) as GmailMessage | null;
        messageId = header(meta?.payload?.headers, "Message-ID") ?? messageId;
      } catch {
        /* keep the one we minted */
      }
      return { messageId, threadRef: sent.threadId ?? threadRef };
    },
    async thread(threadRef) {
      if (!threadRef) return null;
      const headers = ["From", "Date", "Subject", "Auto-Submitted", "Content-Type"].map((h) => `metadataHeaders=${h}`).join("&");
      const t = (await call(fetchImpl, accessToken, `${base}/threads/${encodeURIComponent(threadRef)}?format=metadata&${headers}`)) as { messages?: GmailMessage[] } | null;
      if (!t) return null;
      return {
        threadRef,
        messages: (t.messages ?? []).map((m) => ({
          from: header(m.payload?.headers, "From") ?? "",
          date: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : null,
          subject: header(m.payload?.headers, "Subject"),
          autoSubmitted: header(m.payload?.headers, "Auto-Submitted"),
          contentType: header(m.payload?.headers, "Content-Type"),
        })),
      };
    },
  };
}

type GraphMessage = { id?: string; conversationId?: string; receivedDateTime?: string; subject?: string; from?: { emailAddress?: { address?: string; name?: string } } };

const odataString = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Microsoft Graph with the Mail.Send and Mail.ReadBasic permissions. */
export function outlookProvider(accessToken: string, address: string, fetchImpl: FetchLike): MailProvider {
  const base = "https://graph.microsoft.com/v1.0/me";
  async function conversationOf(messageId: string): Promise<string | null> {
    // verify: Graph keeps the Message-ID from MIME sends and indexes Sent Items for $filter on internetMessageId.
    const q = `$filter=${encodeURIComponent(`internetMessageId eq ${odataString(messageId)}`)}&$select=id,conversationId&$top=1`;
    const r = (await call(fetchImpl, accessToken, `${base}/mailFolders/sentitems/messages?${q}`)) as { value?: GraphMessage[] } | null;
    return r?.value?.[0]?.conversationId ?? null;
  }
  return {
    provider: "outlook",
    address,
    async send(mail, threadRef) {
      await call(fetchImpl, accessToken, `${base}/sendMail`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: Buffer.from(buildMime(mail), "utf8").toString("base64"),
        okEmpty: true,
      });
      // sendMail answers 202 with no body; the conversation id is looked up now or on the next check.
      let ref = threadRef;
      if (!ref) {
        try {
          ref = await conversationOf(mail.messageId);
        } catch {
          ref = null;
        }
      }
      return { messageId: mail.messageId, threadRef: ref };
    },
    async thread(threadRef, messageIds) {
      const ref = threadRef ?? (messageIds[0] ? await conversationOf(messageIds[0]) : null);
      if (!ref) return null;
      const q = `$filter=${encodeURIComponent(`conversationId eq ${odataString(ref)}`)}&$select=from,receivedDateTime,subject&$top=50`;
      const r = (await call(fetchImpl, accessToken, `${base}/messages?${q}`)) as { value?: GraphMessage[] } | null;
      return {
        threadRef: ref,
        messages: (r?.value ?? []).map((m) => ({
          from: `${m.from?.emailAddress?.name ?? ""} <${m.from?.emailAddress?.address ?? ""}>`,
          date: m.receivedDateTime ?? null,
          subject: m.subject,
        })),
      };
    },
  };
}
