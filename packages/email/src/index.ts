// The rules of email verification, from the owner's Mac app MailSure: what an address must look like, what a result means, and lists as CSV.
// Pure functions. The runner asks the mail servers.
import { common, disposable, endings, free, hiding, roles } from "./lists";

export const VERDICTS = ["deliverable", "risky", "undeliverable", "unknown"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const verdictTitle: Record<Verdict, string> = { deliverable: "Deliverable", risky: "Risky", undeliverable: "Undeliverable", unknown: "Unknown" };

/** Why a result is what it is. These words are stored and are part of the API: never rename one. */
export const REASONS = [
  "mailbox_exists", "invalid_syntax", "no_mail_server", "refuses_mail", "mailbox_not_found", "mailbox_disabled", "mailbox_full", "accepts_everything", "disposable", "role_account", "hidden_by_provider", "unreachable", "unclear",
] as const;
export type Reason = (typeof REASONS)[number];

/** One line, then what it means and what to do. `d` is the address's domain. */
const said: Record<Reason, (d: string) => [line: string, meaning: string, advice: string]> = {
  mailbox_exists: (d) => ["The mail server confirmed this mailbox exists.", `${d}’s mail server was asked about this address and said the mailbox exists.`, "Safe to send. A mailbox can still be closed later, so check old lists again before a big send."],
  invalid_syntax: () => ["This isn’t a valid email address.", "The address breaks the rules for how email addresses are written, so no mail server could accept it.", "Look for a typo, a missing @ or a space."],
  no_mail_server: (d) => ["The domain has no mail server.", `${d} doesn’t exist or lists no mail server, so mail to it bounces.`, "Check the spelling of the domain. Don’t send to this address."],
  refuses_mail: (d) => ["The domain says it never accepts email.", `${d} publishes a record that says it never takes email.`, "Don’t send to this address."],
  mailbox_not_found: (d) => ["The mail server says this mailbox doesn’t exist.", `${d}’s mail server answered and said it has no mailbox by this name. Mail sent here would bounce.`, "Remove it from your list, or ask the person for a current address."],
  mailbox_disabled: () => ["The mailbox has been turned off.", "The mailbox exists, but the provider has turned it off, often because the account was closed or suspended.", "Remove it from your list."],
  mailbox_full: () => ["The mailbox is full, so new mail may bounce.", "The mailbox exists but has run out of space, so the server is turning new mail away for now.", "Try again in a few days. If it stays full, the mailbox is probably abandoned."],
  accepts_everything: (d) => ["The domain accepts every address, so this one can’t be confirmed.", `${d}’s mail server says yes to every address, even made-up ones. Its yes to this address doesn’t prove the mailbox exists.`, "Fine for a single email. For a bulk send, keep these addresses in a separate batch and watch for bounces."],
  disposable: (d) => ["This is a throwaway address.", `${d} is a throwaway email service. Addresses like this often stop working within hours or days.`, "Don’t rely on it for receipts, account recovery or anything else that matters."],
  role_account: () => ["This is a shared address, not a person.", "Addresses such as info@, sales@ or support@ go to a team or a shared inbox. They get less attention and more spam complaints.", "Fine for business contact. For newsletters or personal messages, look for a named person’s address."],
  hidden_by_provider: (d) => ["This provider says yes to every address and only bounces mail later.", `${d} answers yes to every address during a check, so nobody can confirm it this way.`, "Treat it as unknown. Send a normal email and watch for a bounce."],
  unreachable: (d) => ["The domain’s mail server couldn’t be reached.", `${d}’s mail server didn’t answer. It may be down, or it may turn away servers it doesn’t know.`, "Check again later. If it stays unreachable, treat the address as unknown."],
  unclear: (d) => ["The mail server didn’t give a clear answer.", `${d}’s mail server answered, but not with a clear yes or no. Some servers do this to slow down checks.`, "Check again later. If it stays unclear, treat the address as unknown."],
};
export const explain = (r: Reason, domain: string) => { const [line, meaning, advice] = said[r](domain || "This domain"); return { line, meaning, advice }; };

// Addresses

const label = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
/** The parts of an address, with the domain in lowercase, or null when no mail server would take it. */
export function parse(raw: string): { email: string; name: string; domain: string } | null {
  let s = raw.trim().replace(/^mailto:/i, "");
  if (s.startsWith("<") && s.endsWith(">")) s = s.slice(1, -1).replace(/^mailto:/i, "");
  s = s.split("?")[0]!.trim();
  const at = s.lastIndexOf("@");
  if (at < 1 || s.length > 254) return null;
  const name = s.slice(0, at), domain = s.slice(at + 1).toLowerCase().replace(/\.$/, ""), labels = domain.split("."), last = labels.at(-1)!;
  if (name.length > 64 || name.startsWith(".") || name.endsWith(".") || name.includes("..") || !/^[\w!#$%&'*+\-/=?^`{|}~.]+$/.test(name)) return null;
  if (labels.length < 2 || domain.length > 253 || !labels.every((l) => label.test(l)) || last.length < 2 || /^\d+$/.test(last)) return null;
  return { email: `${name}@${domain}`, name, domain };
}
/** Two spellings of one address have the same key. */
export const keyOf = (email: string) => email.trim().toLowerCase();

function unique(found: string[]): string[] {
  const seen = new Set<string>();
  return found.filter((a) => { const k = keyOf(parse(a)?.email ?? a); return !seen.has(k) && Boolean(seen.add(k)); });
}
/** Every address in pasted text, once each. Broken ones stay, so the person sees them. */
export const extract = (text: string) => unique(text.split(/[,;\s]+/).map((t) => t.replace(/^["'<>()[\]]+|["'<>()[\]]+$/g, "").replace(/^mailto:/i, "")).filter((t) => t.includes("@")));

const under = (domain: string, set: Set<string>) => { const l = domain.split("."); return l.some((_, i) => l.length - i >= 2 && set.has(l.slice(i).join("."))); };
export const isDisposable = (domain: string) => under(domain, disposable);
export const isFree = (domain: string) => free.has(domain);
export const isRole = (name: string) => roles.has(name.toLowerCase().split("+")[0]!);
export const hidesMailboxes = (domain: string, mx: string[]) => hiding.has(domain) || mx.some((h) => /(^|\.)(yahoodns\.net|aol\.com)$/.test(h.toLowerCase().replace(/\.$/, "")));

/** Edits between two words, where swapping two neighbours counts once. */
export function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
  }
  return d[a.length]![b.length]!;
}
/** gmial.com is probably gmail.com, and example.con is probably example.com. */
export function likelyDomain(domain: string): string | null {
  if (common.has(domain) || free.has(domain)) return null;
  let best: string | null = null, least = 3;
  for (const c of common) { const n = Math.abs(c.length - domain.length) > 2 ? 9 : distance(domain, c); if (n <= (c.length >= 9 ? 2 : 1) && n < least) { best = c; least = n; } }
  if (best) return best;
  const l = domain.split("."), fixed = endings[l.at(-1)!];
  return fixed ? [...l.slice(0, -1), fixed].join(".") : null;
}
export function suggestion(a: { name: string; domain: string }): string | null { const d = likelyDomain(a.domain); return d && `${a.name}@${d}`; }

// CSV

/** Rows of fields. Takes commas, semicolons or tabs, and quotes as spreadsheets write them. */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, ""), first = /^[^\r\n]*/.exec(s)![0], by = [",", ";", "\t"].find((c) => first.includes(c)) ?? ",", rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  const end = () => { row.push(field); field = ""; if (row.length > 1 || row[0]) rows.push(row); row = []; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) { if (c !== '"') field += c; else if (s[i + 1] === '"') { field += c; i++; } else quoted = false; }
    else if (c === '"' && !field) quoted = true;
    else if (c === by) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; end(); }
    else field += c;
  }
  if (field || row.length) end();
  return rows;
}
/** The addresses in a CSV file: the column called email, or else the one with the most @ signs. */
export function fromCsv(text: string): string[] {
  const rows = parseCsv(text), head = rows[0] ?? [];
  let column = head.findIndex((h) => /^e-?mail([ _-]?address)?$|^mail$/i.test(h.trim())), from = 1;
  if (column < 0) {
    const counts: number[] = [];
    for (const r of rows) r.forEach((f, i) => { if (f.includes("@")) counts[i] = (counts[i] ?? 0) + 1; });
    const most = Math.max(0, ...counts.filter(Boolean));
    if (!most) return [];
    column = counts.indexOf(most); from = head[column]?.includes("@") ? 0 : 1;
  }
  return unique(rows.slice(from).map((r) => (r[column] ?? "").trim()).filter((v) => v.includes("@")));
}
/** A spreadsheet runs a cell that starts with = + - or @, so those get a quote mark in front. */
export function csvField(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export type Checked = {
  email: string; verdict: Verdict | null; reasons: Reason[]; suggestion: string | null; at: number | null;
  disposable: boolean; role: boolean; free: boolean; /** Null when the check never got that far. */ acceptsAll: boolean | null; mx: string[];
};
export const csvHeader = "email,result,reason,suggestion,disposable,shared,free_provider,accepts_everything,mail_server,checked_at\r\n";
const yes = (v: boolean | null) => (v === null ? "" : v ? "yes" : "no");
export const csvRow = (r: Checked) => [
  r.email, r.verdict ?? "not checked", r.reasons[0] ? explain(r.reasons[0], r.email.split("@").at(-1)!).line : "", r.suggestion ?? "", yes(r.disposable), yes(r.role), yes(r.free), yes(r.acceptsAll), r.mx[0] ?? "", r.at ? new Date(r.at).toISOString() : "",
].map(csvField).join(",") + "\r\n";

// Verdicts

/** What a check found out, before the words for people. */
export type Found = { verdict: Verdict; reasons: Reason[]; acceptsAll: boolean | null; mx: string[]; disposable?: boolean };
/** Adds what the address itself gives away. A throwaway address is risky even when nobody could confirm it. */
export function judge(a: { name: string; domain: string }, f: Found): Found & { disposable: boolean; role: boolean; free: boolean; suggestion: string | null } {
  const gone = f.disposable || isDisposable(a.domain), role = isRole(a.name), drops = gone && f.verdict !== "undeliverable";
  // A throwaway address may work today and be gone tomorrow, so it is risky whatever its server says, and that is the first reason.
  const reasons: Reason[] = f.reasons.filter((r) => r !== "disposable" && r !== "role_account" && !(drops && r === "unclear"));
  if (gone) reasons[drops ? "unshift" : "push"]("disposable");
  if (role) reasons.push("role_account");
  return { ...f, verdict: drops ? "risky" : f.verdict, reasons: reasons.length ? reasons : ["unclear"], disposable: gone, role, free: isFree(a.domain), suggestion: suggestion(a) };
}
/** The result for text that isn't an address. Nobody has to be asked. */
export const notAnAddress: Found = { verdict: "undeliverable", reasons: ["invalid_syntax"], acceptsAll: null, mx: [] };

/** Checks that cost nothing: the ones without an answer, and text that isn't an address. */
export const isFreeOfCharge = (r: { verdict: Verdict; reasons: Reason[] }) => r.verdict === "unknown" || r.reasons[0] === "invalid_syntax";
/** The most addresses in one list, and how long lists are kept. */
export const MOST = 10_000, KEPT_DAYS = 90;
