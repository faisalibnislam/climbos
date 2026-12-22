// A pretend mailbox: owner@example.test's drafts, sent emails, newsletters and letters, and a cold email sent 120 times.
import { b64url, DAY, HOUR } from "../lib";

/** One email as it lies in a mailbox. `ago` is how long before now it came or went, in milliseconds. */
export type Mail = { id: string; thread?: string; labels: string[]; ago: number; headers: [name: string, value: string][]; body?: string; /** What Gmail says its size is. */ size?: number };

const OWN = "Olive Owner <owner@example.test>", ALICE = "Alice Archer <alice@customer.test>", ROUTE: [string, string][] = [["Received", "from mail.customer.test by mx.example.test\r\n for <alice@customer.test>; Tue, 1 Dec 2026 09:00:00 +0000"]];
const plain = (text: string) => `${text}\r\n`;
const html = (words: string) => `--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${words}\r\n--b1\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<h1>${words}</h1><p><a href="https://larkfield.test/news">Read more</a></p>\r\n--b1--\r\n`;
const MULTI: [string, string][] = [["MIME-Version", "1.0"], ["Content-Type", "multipart/alternative; boundary=\"b1\""]];
const TEXT: [string, string][] = [["MIME-Version", "1.0"], ["Content-Type", "text/plain; charset=utf-8"]];
const news = (id: string, ago: number, name: string, subject: string): Mail => ({
  id, labels: ["INBOX", "CATEGORY_PROMOTIONS"], ago, body: html(`${name}: this week’s pick`),
  headers: [["Delivered-To", "owner@example.test"], ...ROUTE, ["Return-Path", `<bounce+owner=example.test@${name.toLowerCase()}.test>`], ["Authentication-Results", `mx.google.com; dkim=pass header.i=@${name.toLowerCase()}.test; spf=pass smtp.mailfrom=bounce+owner=example.test@${name.toLowerCase()}.test`],
    ["DKIM-Signature", `v=1; a=rsa-sha256; d=${name.toLowerCase()}.test; s=k1; h=from:to:subject; b=abc`], ["From", `${name} <news@${name.toLowerCase()}.test>`], ["To", "owner@example.test, alice@customer.test"], ["Subject", subject],
    ["List-Unsubscribe", `<https://${name.toLowerCase()}.test/leave>`], ["List-Unsubscribe-Post", "List-Unsubscribe=One-Click"], ...MULTI],
});
const letter = (id: string, ago: number, subject: string, words: string): Mail => ({
  id, labels: ["INBOX"], ago, body: plain(words), headers: [["Delivered-To", "owner@example.test"], ...ROUTE, ["From", ALICE], ["To", OWN], ["Message-ID", `<${id}@customer.test>`], ["Subject", subject], ...TEXT],
});
const own = (id: string, ago: number, subject: string, words: string, more: Partial<Mail> = {}, headers: [string, string][] = []): Mail => ({
  id, labels: ["SENT"], ago, body: plain(words), ...more, headers: [...ROUTE, ["From", OWN], ["To", ALICE], ["Cc", "Bob <bob@customer.test>, alice@customer.test"], ["Bcc", "alice@customer.test"], ["Message-ID", `<${id}@example.test>`], ["Subject", subject], ...headers, ...TEXT],
});
const answers = (id: string): [string, string][] => [["In-Reply-To", id], ["References", id]];

/** The subject of the pretend cold email: 120 sent, 9 answered by a person, 4 bounced, 6 answered by a machine. */
export const COLD = "Quick question about your kitchen";
const cold = Array.from({ length: 120 }, (_, i): Mail[] => {
  const id = `c0${String(i).padStart(3, "0")}`, ago = 3 * DAY + i * 3 * HOUR, first = own(id, ago, COLD, "Do you still take orders by phone?");
  const back = (from: string, headers: [string, string][] = []): Mail => ({ id: `${id}a`, thread: id, labels: ["INBOX"], ago: ago - HOUR, body: plain("An answer"), headers: [["From", from], ["To", OWN], ["Subject", `Re: ${COLD}`], ...answers(`<${id}@example.test>`), ...headers, ...TEXT] });
  if (i % 13 === 0 && i < 117) return [first, back(ALICE)];
  if (i % 30 === 4) return [first, back("Mail Delivery Subsystem <mailer-daemon@googlemail.com>", [["X-Failed-Recipients", "alice@customer.test"], ["Auto-Submitted", "auto-replied"]])];
  if (i % 20 === 7) return [first, back(ALICE, i % 40 === 7 ? [["Auto-Submitted", "auto-replied"]] : [["X-Autoreply", "yes"]])];
  return [first];
}).flat();

export const MAILBOX: Mail[] = [
  own("d1", HOUR, "Our winter boots are here", "Warm feet, dry socks.", { labels: ["DRAFT"] }),
  own("d2", 2 * HOUR, "", "A draft without a subject yet.", { labels: ["DRAFT"] }),
  own("51", 5 * HOUR, "A better way to order boots", "Hello Alice, may I show you?"),
  own("52", 3 * HOUR, "Re: A better way to order boots", "Just checking you saw this.", { thread: "51" }, answers("<51@example.test>")),
  own("53", 4 * HOUR, "Re: My order never came", "Sorry! It is on its way.\r\n\r\nOn Tuesday alice@customer.test wrote:\r\n> My order never came.", { thread: "71" }, answers("<71@customer.test>")),
  own("54", 6 * HOUR, "The whole catalogue", "All of it, attached.", { size: 26 * 1024 * 1024 }),
  news("61", 7 * HOUR, "Larkfield", "Your weekly boots"),
  news("62", 8 * HOUR, "Harbour", "The weekly loaf"),
  letter("71", 9 * HOUR, "My order never came", "It is a weekly order and my address is 1 Elm Road."),
  letter("72", 10 * HOUR, "Our weekly call", "Shall we move it to Friday?"),
  letter("73", 11 * HOUR, "Private", "Please keep this weekly note to yourself."),
  ...cold,
];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const missing = () => json({ error: { code: 404, status: "NOT_FOUND", message: "Requested entity was not found." } }, 404);
const enc = new TextEncoder();
export const rawOf = (m: Mail) => enc.encode(`${m.headers.map(([k, x]) => `${k}: ${x}\r\n`).join("")}\r\n${m.body ?? ""}`);

function finds(m: Mail, q: string): boolean {
  const box = /^in:(drafts|sent|inbox)\b/.exec(q)?.[1], subject = /subject:"([^"]*)"/.exec(q)?.[1], days = /newer_than:(\d+)d/.exec(q)?.[1];
  if (m.labels.some((l) => l === "TRASH" || l === "SPAM") || (box && !m.labels.includes({ drafts: "DRAFT", sent: "SENT", inbox: "INBOX" }[box]!))) return false;
  const text = [...m.headers.filter(([k]) => /^(subject|from)$/i.test(k)).map(([, x]) => x), m.body].join(" ").toLowerCase(), title = m.headers.find(([k]) => k === "Subject")?.[1].toLowerCase() ?? "";
  if ((subject && !title.includes(subject.toLowerCase())) || (days && m.ago > Number(days) * DAY)) return false;
  return q.replace(/\w+:("[^"]*"|\S+)/g, "").split(/\s+/).filter(Boolean).every((w) => text.includes(w.toLowerCase()));
}

/** Answers as Gmail would for these emails. */
export function serve(mail: Mail[], url: URL, init: RequestInit = {}): Response | null {
  const [, kind, id] = /^\/gmail\/v1\/users\/me\/(\w+)(?:\/([\w-]+))?$/.exec(url.pathname) ?? [], q = url.searchParams;
  if (url.hostname !== "gmail.googleapis.com" || !kind) return null;
  if (!new Headers(init.headers).get("authorization")) return json({ error: { code: 401, status: "UNAUTHENTICATED" } }, 401);
  if (kind === "profile") return json({ emailAddress: "owner@example.test", messagesTotal: mail.length, threadsTotal: 1, historyId: "1" });
  const now = Date.now(), only = q.getAll("metadataHeaders").map((h) => h.toLowerCase()), format = q.get("format") ?? "full", fields = q.get("fields");
  const show = (m: Mail) => ({
    id: m.id, threadId: m.thread ?? m.id, ...(m.labels.length ? { labelIds: m.labels } : {}), internalDate: String(now - m.ago), sizeEstimate: m.size ?? rawOf(m).length, ...(fields ? {} : { snippet: (m.body ?? "").slice(0, 80) }),
    ...(format === "raw" ? { raw: b64url(rawOf(m)) } : { payload: { headers: m.headers.filter(([k]) => format === "full" || !only.length || only.includes(k.toLowerCase())).map(([name, value]) => ({ name, value: value.replace(/\r\n/g, "") })) } }),
  });
  if (kind === "messages" && id) { const m = mail.find((x) => x.id === id); return m ? json(show(m)) : missing(); }
  if (kind === "threads" && id) { const all = mail.filter((m) => (m.thread ?? m.id) === id).sort((a, b) => b.ago - a.ago); return all.length ? json({ id, messages: all.map(show) }) : missing(); }
  if (kind !== "messages" && kind !== "threads") return null;
  const hits = mail.filter((m) => finds(m, q.get("q") ?? "")).sort((a, b) => a.ago - b.ago);
  const rows = kind === "messages" ? hits.map((m) => ({ id: m.id, threadId: m.thread ?? m.id })) : [...new Set(hits.map((m) => m.thread ?? m.id))].map((t) => ({ id: t }));
  const from = Number(q.get("pageToken") ?? 0), to = from + Number(q.get("maxResults") ?? 100), page = rows.slice(from, to);
  // Like Gmail, no list at all when nothing was found.
  return json({ ...(page.length ? { [kind]: page } : {}), ...(to < rows.length ? { nextPageToken: String(to) } : {}), resultSizeEstimate: rows.length });
}

export const answer = (url: URL, init: RequestInit): Response | null => serve(MAILBOX, url, init);
