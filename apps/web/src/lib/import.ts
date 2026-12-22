// What an import from a connected account puts into New test. It fills what a person could have typed or uploaded. Nothing typed is lost to an empty answer, and nothing of an earlier import is left behind.
import { cut } from "@climbos/cloud/cut";
import { hostOf, KINDS, SERIES, webAddress } from "@climbos/engine";
import type { Draft, DraftFile, DraftSubject } from "@/screens/app";
import { SOURCES, type Origin, type Taken } from "./connect";

type Type = DraftSubject["type"];
/** An email as the picker listed it. */
export type Mail = { id: string; subject: string; from: string; at: number };
/** A file or picture the team already holds. */
type Stored = { id: string; name: string; mime: string; size: number };

/** The fields an account may fill. Whatever else an answer holds is left out. */
const KNOWN: Partial<Record<Type, string[]>> = {
  searchAd: ["headlines", "descriptions", "finalUrl", "path1", "path2", "business", "sitelinks"],
  socialAd: ["headline", "button", "finalUrl", "name", "handle"], socialPost: ["name", "handle"],
};
/** What the list says when an email has no subject line. */
const NO_SUBJECT = "No subject";
/** Marks a file that came from an account, so the next import can take its place. */
const FROM_ACCOUNT = "account-";
const imported = (f: DraftFile) => f.key.startsWith(FROM_ACCOUNT);
const fileOf = (f: Stored): DraftFile => ({ key: `${FROM_ACCOUNT}${f.id}`, id: f.id, name: f.name, mime: f.mime, size: f.size, progress: 1 });

/** Subdomains that only send mail, such as mail.shop.com: the website is the domain under them. */
const SENDING = /^(?:mail|email|e|em|news|newsletters?|mailer|mg|send|marketing)\./;
/** The website an address sends from, such as https://shop.com for news@mail.shop.com, or "" when it has no domain. */
export function senderSite(from: string): string {
  const t = from.trim().toLowerCase(), domain = t.slice(t.lastIndexOf("@") + 1);
  if (!t.includes("@") || !domain.includes(".")) return "";
  const under = domain.replace(SENDING, "");
  return webAddress(under.includes(".") ? under : domain) ?? "";
}
/** Mail services anyone can have an address at. Theirs isn't the brand's website, and many connected mailboxes are there. */
const PUBLIC_MAIL = /@(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|icloud|me|aol|proton|protonmail|gmx)\.[a-z.]+$/i;

/** The name and address in a From line such as "Mia Lark" <mia@shop.com>. */
export function senderOf(from: string): { fromName?: string; fromAddress?: string } {
  const at = /^(.*)<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from.trim()), address = at ? at[2]! : from.trim(), name = at?.[1]!.trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1").trim();
  return /^[^\s@]+@[^\s@]+$/.test(address) ? { ...(name && name !== address ? { fromName: cut(name, 200) } : {}), fromAddress: address } : {};
}

/** The draft's own part for a type, wherever it is: the one shown, or put aside as a campaign's emails are. */
export const heldOf = (d: Draft, type: Type): DraftSubject => (d.subject?.type === type ? d.subject : d.others?.[type]) ?? { type, title: "", text: "", files: [] };
/** How many of these emails a sequence has no room for. */
export const leftOver = (d: Draft, type: Type, adding: number) => (type === "sequence" ? Math.max(0, heldOf(d, type).files.length + adding - SERIES.most) : 0);

/**
 * The change an import makes to the draft. `mails` are the emails as listed, in the order of `t.files`: an .eml's subject line and sender are read from there.
 * What the last import filled goes first, wherever it is still exactly that, so two ads never mix. What the person typed or changed stays, unless this import has a value for it.
 */
export function intoDraft(d: Draft, type: Type, t: Taken, pictures: Stored[], mails: Mail[] = []): Partial<Draft> {
  const s = heldOf(d, type), series = type === "sequence", inbox = Boolean(KINDS[type]?.inbox) && !series, senders = mails.map((m) => senderOf(m.from));
  // A sequence only gets more emails, so nothing of the earlier ones goes.
  const old = (series ? undefined : s.filled) ?? {}, left = (now: string, was: string | undefined) => (now === was ? "" : now);
  const fields = Object.fromEntries(Object.entries(s.fields ?? {}).filter(([k, v]) => old.fields?.[k] !== v)), put: Record<string, string> = {};
  if (inbox) for (const [k, v] of Object.entries(senders[0] ?? {})) if (!fields[k]?.trim()) put[k] = v;
  for (const k of KNOWN[type] ?? []) if (t.fields[k]?.trim()) put[k] = t.fields[k];
  Object.assign(fields, put);
  const title = left(s.title, old.title), named = title.trim() ? "" : cut(t.title ?? (inbox && mails[0] && mails[0].subject !== NO_SUBJECT ? mails[0].subject : ""), 200), text = t.text?.trim() ? t.text : "";

  const added = [...t.files, ...pictures].map(fileOf);
  const files = series ? [...s.files, ...added.map((f, n) => ({ ...f, ...(mails[n] && mails[n].subject !== NO_SUBJECT ? { subject: mails[n].subject } : {}), ...(senders[n]?.fromAddress ? { from: senders[n].fromAddress } : {}) }))].slice(0, SERIES.most)
    : inbox ? added : [...s.files.filter((f) => !imported(f)), ...added];

  // The website is the whole draft's. In a campaign it is the page the ad opens, so its emails leave it alone.
  const mayClear = !(series && d.campaign), address = mayClear ? left(d.address, d.filledAddress) : d.address, opens = webAddress(fields.finalUrl ?? ""), sender = senders[0]?.fromAddress ?? "";
  const site = address.trim() ? "" : opens ? `https://${hostOf(opens)}` : sender && !PUBLIC_MAIL.test(sender) ? senderSite(sender) : "";
  const { filled: _, fields: __, ...rest } = s;
  return {
    subject: { ...rest, title: named || title, text: text || left(s.text, old.text), files, ...(Object.keys(fields).length ? { fields } : {}), origin: t.origin,
      ...(series ? {} : { filled: { ...(named ? { title: named } : {}), ...(text ? { text } : {}), ...(Object.keys(put).length ? { fields: put } : {}) } }) },
    ...((site || address) !== d.address ? { address: site || address } : {}),
    ...(mayClear || site ? { filledAddress: site || undefined } : {}),
  };
}

/** Where a test's subject came from, while that still holds: the account is the kind this type is filled from, and an imported email is still there. */
export function importedOf(s: DraftSubject | undefined): Origin | undefined {
  const o = s?.origin;
  return o && SOURCES[s.type] === o.provider && (o.provider !== "gmail" || s.files.some(imported)) ? o : undefined;
}
/** The tests a start made that show what was imported: the first of a comparison, or every group's. A schedule has none yet. */
export const originsToKeep = (run: { uuid: string } | { runs: string[] } | null): string[] => (!run ? [] : "runs" in run ? run.runs : [run.uuid]);
