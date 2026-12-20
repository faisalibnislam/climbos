// The one contract between climbOS and its CRM. Screens, campaigns and automations use these words and never call Twenty themselves, so what is behind it can change.
import { twenty } from "./twenty";

export const KINDS = ["person", "company", "deal", "task", "note"] as const;
export type Kind = (typeof KINDS)[number];

export const FIELD_TYPES = ["text", "long", "number", "money", "date", "time", "yes", "choice", "choices", "emails", "phones", "link", "place", "rating", "record", "member"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export type Choice = { value: string; label: string; color: string };
export type Field = {
  /** What filters, columns and values call it. */ key: string; label: string; type: FieldType;
  choices?: Choice[]; /** For a record: what it points at. */ to?: Kind;
  /** A team made it. */ custom: boolean; /** climbOS or the CRM fills it in. */ fixed?: boolean;
  /** Twenty's id, for changing the field itself. */ id: string;
};
export type Money = { amount: number; currency: string };
export type Place = { street: string; city: string; state: string; postcode: string; country: string };
export type Ref = { kind: Kind; id: string; title: string };
/** emails, phones and choices are lists with the main one first. date is 2026-12-20, time is an ISO moment, record is a Ref when read and an id when written. */
export type Value = string | number | boolean | null | string[] | Money | Place | Ref;
export type Values = Record<string, Value>;
export type Item = { id: string; kind: Kind; title: string; /** Tasks and notes: the records they are about. */ about: Ref[]; values: Values; createdAt: number; updatedAt: number; deletedAt: number | null };

export const OPS = {
  text: ["has", "hasnt", "is", "isnt", "starts", "empty", "filled"], long: ["has", "hasnt", "empty", "filled"], number: ["is", "isnt", "more", "less", "empty", "filled"], money: ["more", "less", "empty", "filled"], rating: ["is", "more", "less", "empty", "filled"],
  date: ["before", "after", "past", "next", "empty", "filled"], time: ["before", "after", "past", "next", "empty", "filled"], yes: ["is"], choice: ["any", "none", "empty", "filled"], choices: ["any", "none", "empty", "filled"],
  emails: ["has", "hasnt", "is", "empty", "filled"], phones: ["has", "hasnt", "empty", "filled"], link: ["has", "hasnt", "empty", "filled"], place: ["has", "hasnt", "empty", "filled"], record: ["any", "none", "empty", "filled"], member: ["any", "none", "empty", "filled"],
} as const satisfies Record<FieldType, readonly string[]>;
export type Op = (typeof OPS)[FieldType][number];
/** has/hasnt: contains. past/next: within that many days. any/none: one of a list. */
export const OP_WORDS: Record<Op, string> = {
  has: "contains", hasnt: "doesn’t contain", is: "is", isnt: "isn’t", starts: "starts with", empty: "is empty", filled: "is filled in", more: "is more than", less: "is less than", before: "is before", after: "is after",
  past: "was in the last", next: "is in the next", any: "is any of", none: "is none of",
};
export type Rule = { field: string; op: Op; value?: string | number | boolean | string[] };
export type Filter = { match: "all" | "any"; rules: (Rule | Filter)[] };
export const NONE: Filter = { match: "all", rules: [] };
export type Sort = { field: string; down: boolean };
export type Query = { filter?: Filter; sort?: Sort; search?: string; cursor?: string; /** At most 200. */ limit?: number; /** Tasks and notes about this record. */ about?: string; /** Only what is in the bin. */ deleted?: boolean };
export type Page = { items: Item[]; next: string | null; total: number };
export type Change = { id: string; values: Values; about?: { kind: Kind; id: string }[] };
export type New = { values: Values; about?: { kind: Kind; id: string }[]; /** To keep the id from an earlier system or make a retry safe. A UUID. */ id?: string };

export class CrmError extends Error {
  constructor(public code: "offline" | "refused" | "invalid" | "not_found" | "duplicate" | "server", message: string) { super(message); this.name = "CrmError"; }
}

export interface Crm {
  /** Every field of a kind, in a sensible order. */
  fields(kind: Kind): Promise<Field[]>;
  list(kind: Kind, q?: Query): Promise<Page>;
  /** In the order asked. Missing ones are left out. */
  get(kind: Kind, ids: string[]): Promise<Item[]>;
  /** People by any of their addresses, companies by their website's domain. */
  find(kind: "person" | "company", by: string[]): Promise<Item[]>;
  create(kind: Kind, list: New[]): Promise<Item[]>;
  change(kind: Kind, list: Change[]): Promise<Item[]>;
  /** To the bin. `restore` brings them back. */
  remove(kind: Kind, ids: string[]): Promise<void>;
  restore(kind: Kind, ids: string[]): Promise<void>;
  /** For good. */
  erase(kind: Kind, ids: string[]): Promise<void>;
  merge(kind: "person" | "company", keep: string, others: string[]): Promise<Item>;
  /** How many, and the sum of a money or number field, for each choice. */
  totals(kind: Kind, by: string, sum?: string, filter?: Filter): Promise<{ value: string | null; count: number; sum: number }[]>;
  addField(kind: Kind, f: { label: string; type: FieldType; choices?: Choice[] }): Promise<Field>;
  changeField(kind: Kind, key: string, f: { label?: string; choices?: Choice[] }): Promise<Field>;
  removeField(kind: Kind, key: string): Promise<void>;
  /** Makes the few fields climbOS needs, such as the owner. Safe to call again. */
  prepare(): Promise<void>;
  /** Asks to be told about every change, signed with the secret. Answers the hook's id. */
  listen(url: string, secret: string): Promise<string>;
  hush(hook: string): Promise<void>;
  check(): Promise<{ id: string; name: string }>;
}

const DAY = 86_400_000, words = (v: Value | undefined): string[] => v === null || v === undefined || v === "" ? [] : Array.isArray(v) ? v : typeof v === "object" ? ("amount" in v ? [String(v.amount)] : "title" in v ? [v.id, v.title] : Object.values(v).filter(Boolean)) : [String(v)];
const num = (v: Value | undefined) => v && typeof v === "object" && !Array.isArray(v) && "amount" in v ? v.amount : typeof v === "number" ? v : Number.NaN;

/** Whether values match a filter. Says the same as the CRM would, for checks that must not wait for it. */
export function matches(filter: Filter, values: Values, now = Date.now()): boolean {
  const one = (r: Rule | Filter): boolean => {
    if ("rules" in r) return matches(r, values, now);
    const v = values[r.field], all = words(v).map((x) => x.toLowerCase()), want = String(r.value ?? "").toLowerCase(), wants = (Array.isArray(r.value) ? r.value : [String(r.value ?? "")]).map((x) => x.toLowerCase());
    const when = typeof v === "string" ? Date.parse(v) : Number.NaN;
    switch (r.op) {
      case "empty": return !all.length; case "filled": return all.length > 0;
      case "has": return all.some((x) => x.includes(want)); case "hasnt": return !all.some((x) => x.includes(want));
      case "is": return typeof r.value === "boolean" ? Boolean(v) === r.value : typeof r.value === "number" ? num(v) === r.value : all.includes(want);
      case "isnt": return typeof r.value === "number" ? num(v) !== r.value : !all.includes(want);
      case "starts": return all.some((x) => x.startsWith(want));
      case "more": return num(v) > Number(r.value); case "less": return num(v) < Number(r.value);
      case "before": return when < Date.parse(String(r.value)); case "after": return when > Date.parse(String(r.value));
      case "past": return when <= now && when >= now - Number(r.value) * DAY; case "next": return when >= now && when <= now + Number(r.value) * DAY;
      case "any": return all.some((x) => wants.includes(x)); case "none": return !all.some((x) => wants.includes(x));
    }
  };
  return !filter.rules.length || (filter.match === "all" ? filter.rules.every(one) : filter.rules.some(one));
}

/** The title of a record from its values, before the CRM has answered. */
export const titleOf = (kind: Kind, v: Values): string =>
  kind === "person" ? [v.firstName, v.lastName].filter(Boolean).join(" ") || words(v.emails)[0] || "No name" : String((kind === "task" || kind === "note" ? v.title : v.name) ?? "") || { company: "No name", deal: "Untitled deal", task: "Untitled task", note: "Untitled note" }[kind];
export const domainOf = (link: string): string => { try { return new URL(/^https?:/i.test(link) ? link : `https://${link}`).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };

/** The id of a record in a value, whether it was read or is about to be written. */
export const idIn = (v: Value | undefined): string | null => v && typeof v === "object" && !Array.isArray(v) && "id" in v ? v.id : typeof v === "string" && v ? v : null;

// Tests put a stand-in here under its address. Empty in production.
export const standins = new Map<string, Crm>();
export const connect = (url: string, key: string): Crm => standins.get(url) ?? twenty(url, key);
export { heard, twenty } from "./twenty";
export { memory } from "./memory";
