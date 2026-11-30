// Gmail API and Microsoft Graph clients for the outreach engine: send raw
// MIME, read new mail incrementally, fetch one message, find a message by its
// Message-ID (warm-up and placement tests) and change its state (read,
// important, out of spam). Plain fetch: two small REST surfaces don't need the
// Google or Microsoft SDKs.
//
// Provider docs this follows (checked 2026-11-30):
// - Gmail users.messages.send (raw base64url, threadId), users.history.list
//   (startHistoryId, historyTypes=messageAdded; 404 when the id is too old),
//   users.getProfile (historyId), users.messages.get format=raw / metadata,
//   users.messages.list q=rfc822msgid: with includeSpamTrash, users.messages.modify.
//   https://developers.google.com/workspace/gmail/api/guides/sync
//   https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list
// - Graph user: sendMail with a base64 MIME body (text/plain), message delta
//   on a folder ($filter on receivedDateTime, @odata.deltaLink), GET
//   /messages/{id}/$value for MIME, PATCH isRead / flag, POST /move.
//   https://learn.microsoft.com/en-us/graph/api/message-delta
//   https://learn.microsoft.com/en-us/graph/outlook-get-mime-message
//   https://learn.microsoft.com/en-us/graph/api/user-sendmail

import { ProviderError, ReconnectError, RejectedError, type FetchLike } from "../tasks/own-mailbox";

export type Folder = "inbox" | "spam" | "promotions" | "other";
export type SentRef = { providerMessageId: string | null; providerThreadId: string | null; rfcMessageId: string };
export type MessageRef = { providerMessageId: string; providerThreadId: string | null; folder: Folder };

export interface MailClient {
  readonly provider: "gmail" | "outlook" | "yahoo";
  readonly address: string;
  /** Sends one RFC 5322 message. threadId keeps a Gmail reply in its thread. */
  send(raw: Buffer, opts: { threadId?: string | null; rfcMessageId: string }): Promise<SentRef>;
  /** New messages since the cursor (null: start from now). reset: the cursor was too old and was replaced. */
  changes(cursor: string | null, since: Date): Promise<{ refs: MessageRef[]; cursor: string; reset?: boolean }>;
  /** The message's full MIME, or null when it's gone. */
  fetchRaw(providerMessageId: string): Promise<Buffer | null>;
  /** Where a message we know by Message-ID landed, or null when it hasn't arrived. */
  findByRfcId(rfcMessageId: string): Promise<MessageRef | null>;
  modify(providerMessageId: string, change: { read?: boolean; important?: boolean; toInbox?: boolean }): Promise<void>;
}

async function api(fetchImpl: FetchLike, token: string, url: string, init: RequestInit = {}): Promise<{ status: number; json: unknown; buffer?: Buffer }> {
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new ProviderError(`Couldn't reach the mailbox (${e instanceof Error ? e.name : "network error"}).`, 0);
  }
  if (res.status === 401) throw new ReconnectError("The mailbox refused the sign-in.");
  if (res.status === 403) {
    const text = await res.text().catch(() => "");
    if (/insufficient|scope|permission|access ?denied|ErrorAccessDenied/i.test(text)) throw new ReconnectError("The mailbox didn't give climbOS permission for this.");
    throw new ProviderError("The mailbox refused the request (403).", 403);
  }
  if (res.status === 429) throw new ProviderError("The mailbox asked climbOS to slow down.", 429);
  if (res.status === 404) return { status: 404, json: null };
  if (res.status === 400) throw new RejectedError("The mailbox refused this request.");
  if (!res.ok) throw new ProviderError(`The mailbox answered ${res.status}.`, res.status);
  if (res.status === 202 || res.status === 204) return { status: res.status, json: {} };
  const type = res.headers.get("content-type") ?? "";
  if (/json/i.test(type)) return { status: res.status, json: await res.json().catch(() => ({})) };
  return { status: res.status, json: null, buffer: Buffer.from(await res.arrayBuffer()) };
}

type GmailMessage = { id?: string; threadId?: string; labelIds?: string[]; raw?: string; payload?: { headers?: { name?: string; value?: string }[] } };

const gmailFolder = (labels: string[] = []): Folder =>
  labels.includes("SPAM") ? "spam" : labels.includes("CATEGORY_PROMOTIONS") ? "promotions" : labels.includes("INBOX") ? "inbox" : "other";

/** Gmail with the gmail.modify scope. */
export function gmailClient(token: string, address: string, fetchImpl: FetchLike): MailClient {
  const base = "https://gmail.googleapis.com/gmail/v1/users/me";
  return {
    provider: "gmail",
    address,
    async send(raw, opts) {
      const body = JSON.stringify(opts.threadId ? { raw: raw.toString("base64url"), threadId: opts.threadId } : { raw: raw.toString("base64url") });
      const r = (await api(fetchImpl, token, `${base}/messages/send`, { method: "POST", headers: { "content-type": "application/json" }, body })).json as GmailMessage | null;
      if (!r?.id) throw new ProviderError("Gmail didn't confirm the message.", 0);
      let rfc = opts.rfcMessageId;
      try {
        const meta = (await api(fetchImpl, token, `${base}/messages/${encodeURIComponent(r.id)}?format=metadata&metadataHeaders=Message-ID`)).json as GmailMessage | null;
        rfc = meta?.payload?.headers?.find((h) => h.name?.toLowerCase() === "message-id")?.value ?? rfc;
      } catch {
        /* keep ours */
      }
      return { providerMessageId: r.id, providerThreadId: r.threadId ?? opts.threadId ?? null, rfcMessageId: rfc };
    },
    async changes(cursor) {
      const fresh = async () => {
        const p = (await api(fetchImpl, token, `${base}/profile`)).json as { historyId?: string } | null;
        if (!p?.historyId) throw new ProviderError("Gmail didn't say where its history starts.", 0);
        return p.historyId;
      };
      if (!cursor) return { refs: [], cursor: await fresh() };
      const refs: MessageRef[] = [];
      let page: string | undefined;
      let latest = cursor;
      for (let i = 0; i < 10; i++) {
        const url = `${base}/history?startHistoryId=${encodeURIComponent(cursor)}&historyTypes=messageAdded&maxResults=500${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`;
        const r = await api(fetchImpl, token, url);
        if (r.status === 404) return { refs: [], cursor: await fresh(), reset: true };
        const j = r.json as { history?: { messagesAdded?: { message?: GmailMessage }[] }[]; historyId?: string; nextPageToken?: string };
        for (const h of j.history ?? [])
          for (const a of h.messagesAdded ?? []) {
            const m = a.message;
            if (m?.id && !(m.labelIds ?? []).includes("SENT") && !(m.labelIds ?? []).includes("DRAFT")) refs.push({ providerMessageId: m.id, providerThreadId: m.threadId ?? null, folder: gmailFolder(m.labelIds) });
          }
        if (j.historyId) latest = j.historyId;
        if (!j.nextPageToken) break;
        page = j.nextPageToken;
      }
      return { refs, cursor: latest };
    },
    async fetchRaw(id) {
      const r = (await api(fetchImpl, token, `${base}/messages/${encodeURIComponent(id)}?format=raw`)).json as GmailMessage | null;
      return r?.raw ? Buffer.from(r.raw, "base64url") : null;
    },
    async findByRfcId(rfc) {
      const q = encodeURIComponent(`rfc822msgid:${rfc.replace(/^<|>$/g, "")}`);
      const list = (await api(fetchImpl, token, `${base}/messages?q=${q}&includeSpamTrash=true&maxResults=1`)).json as { messages?: GmailMessage[] } | null;
      const id = list?.messages?.[0]?.id;
      if (!id) return null;
      const m = (await api(fetchImpl, token, `${base}/messages/${encodeURIComponent(id)}?format=minimal`)).json as GmailMessage | null;
      return { providerMessageId: id, providerThreadId: m?.threadId ?? null, folder: gmailFolder(m?.labelIds) };
    },
    async modify(id, c) {
      const add: string[] = [];
      const remove: string[] = [];
      if (c.read) remove.push("UNREAD");
      if (c.important) add.push("IMPORTANT");
      if (c.toInbox) {
        add.push("INBOX");
        remove.push("SPAM");
      }
      if (!add.length && !remove.length) return;
      await api(fetchImpl, token, `${base}/messages/${encodeURIComponent(id)}/modify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ addLabelIds: add, removeLabelIds: remove }) });
    },
  };
}

type GraphMessage = { id?: string; conversationId?: string; parentFolderId?: string; "@removed"?: unknown };
const odata = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Microsoft Graph with Mail.ReadWrite and Mail.Send. The cursor is JSON: { inbox, junk } delta links. */
export function graphClient(token: string, address: string, fetchImpl: FetchLike): MailClient {
  const base = "https://graph.microsoft.com/v1.0/me";
  let folders: { inbox: string; junk: string } | null = null;
  const folderIds = async () => {
    if (folders) return folders;
    const inbox = (await api(fetchImpl, token, `${base}/mailFolders/inbox?$select=id`)).json as { id?: string } | null;
    const junk = (await api(fetchImpl, token, `${base}/mailFolders/junkemail?$select=id`)).json as { id?: string } | null;
    folders = { inbox: inbox?.id ?? "", junk: junk?.id ?? "" };
    return folders;
  };
  const folderOf = async (parent?: string): Promise<Folder> => {
    const f = await folderIds();
    return parent && parent === f.junk ? "spam" : parent && parent === f.inbox ? "inbox" : "other";
  };
  const byRfc = async (rfc: string, folder?: string) => {
    const q = `$filter=${encodeURIComponent(`internetMessageId eq ${odata(rfc)}`)}&$select=id,conversationId,parentFolderId&$top=1`;
    const r = (await api(fetchImpl, token, `${base}${folder ? `/mailFolders/${folder}` : ""}/messages?${q}`)).json as { value?: GraphMessage[] } | null;
    return r?.value?.[0] ?? null;
  };
  return {
    provider: "outlook",
    address,
    async send(raw, opts) {
      await api(fetchImpl, token, `${base}/sendMail`, { method: "POST", headers: { "content-type": "text/plain" }, body: raw.toString("base64") });
      // sendMail answers 202 with no body; the copy in Sent Items carries the ids (it may take a moment to appear).
      let found: GraphMessage | null = null;
      try {
        found = await byRfc(opts.rfcMessageId, "sentitems");
      } catch {
        found = null;
      }
      return { providerMessageId: found?.id ?? null, providerThreadId: found?.conversationId ?? opts.threadId ?? null, rfcMessageId: opts.rfcMessageId };
    },
    async changes(cursor, since) {
      let links: { inbox?: string; junk?: string } = {};
      try {
        links = cursor ? (JSON.parse(cursor) as typeof links) : {};
      } catch {
        links = {};
      }
      const refs: MessageRef[] = [];
      const next: { inbox?: string; junk?: string } = {};
      for (const [key, well] of [["inbox", "inbox"], ["junk", "junkemail"]] as const) {
        // verify: Graph message delta accepts $filter=receivedDateTime ge ... on the first call (documented for messages delta).
        let url: string | undefined =
          links[key] ?? `${base}/mailFolders/${well}/messages/delta?$select=id,conversationId,parentFolderId&$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}`;
        for (let i = 0; i < 20 && url; i++) {
          const r = await api(fetchImpl, token, url, { headers: { prefer: "odata.maxpagesize=100" } });
          if (r.status === 404) {
            url = undefined;
            break;
          }
          const j = r.json as { value?: GraphMessage[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string };
          for (const m of j.value ?? []) if (m.id && !m["@removed"]) refs.push({ providerMessageId: m.id, providerThreadId: m.conversationId ?? null, folder: key === "junk" ? "spam" : "inbox" });
          if (j["@odata.deltaLink"]) {
            next[key] = j["@odata.deltaLink"];
            url = undefined;
          } else url = j["@odata.nextLink"];
        }
        next[key] ??= links[key];
      }
      return { refs, cursor: JSON.stringify(next) };
    },
    async fetchRaw(id) {
      const r = await api(fetchImpl, token, `${base}/messages/${encodeURIComponent(id)}/$value`, { headers: { accept: "message/rfc822, text/plain, */*" } });
      return r.buffer ?? null;
    },
    async findByRfcId(rfc) {
      const m = await byRfc(rfc);
      if (!m?.id) return null;
      return { providerMessageId: m.id, providerThreadId: m.conversationId ?? null, folder: await folderOf(m.parentFolderId) };
    },
    async modify(id, c) {
      const patch: Record<string, unknown> = {};
      if (c.read) patch.isRead = true;
      if (c.important) patch.flag = { flagStatus: "flagged" };
      if (Object.keys(patch).length) await api(fetchImpl, token, `${base}/messages/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
      if (c.toInbox) await api(fetchImpl, token, `${base}/messages/${encodeURIComponent(id)}/move`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ destinationId: "inbox" }) });
    },
  };
}
