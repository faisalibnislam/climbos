"use client";
// What the segment and campaign screens share: words for states, the questions a segment can ask, and saving files.
import { useEffect, useMemo, useState } from "react";
import type { Field, Sort } from "@climbos/crm";
import { PLAIN, render, type Around, type EmailDoc, type Look } from "@climbos/cloud/letter";
import { useData, type Answer } from "@/lib/call";
import { zoneName } from "@/lib/dates";
import type { AnyFilter, AnyRule, Doing } from "@/ui/filters";
import { isGroup } from "@/ui/filters";
import type { Option } from "@/ui/combobox";
import type { TableView } from "@/ui/table";
import { useApp, type TeamId } from "../app";
import { useFields } from "../crm/data";

export type Campaign = Answer<"campaigns.get">;
export type State = Campaign["state"];
export const STATE: Record<State, { text: string; tone: "gray" | "amber" | "blue" | "green" }> = {
  draft: { text: "Draft", tone: "gray" }, asked: { text: "Waiting for approval", tone: "amber" }, scheduled: { text: "Scheduled", tone: "blue" }, sending: { text: "Sending", tone: "blue" }, paused: { text: "Paused", tone: "amber" }, sent: { text: "Sent", tone: "green" }, stopped: { text: "Stopped", tone: "gray" },
};
export const n = (x: number) => x.toLocaleString();
export const people = (x: number) => `${n(x)} ${x === 1 ? "person" : "people"}`;
/** Why someone in a segment doesn't get a campaign. */
export const WHY: Record<string, string> = { none: "No email address", unknown: "Hasn’t agreed to email", stopped: "Unsubscribed", dead: "Bounced or complained before", topic: "Turned this topic off", gone: "Not in your customer list any more" };
/** "Tue 23 Dec at 09:00, Dhaka time" */
export function atWords(at: number, zone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const say = (o: Intl.DateTimeFormatOptions) => { try { return new Intl.DateTimeFormat(undefined, { ...o, timeZone: zone }).format(at); } catch { return new Intl.DateTimeFormat(undefined, o).format(at); } };
  return `${say({ weekday: "short", day: "numeric", month: "short", year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : "numeric" })} at ${say({ timeStyle: "short" })}, ${zoneName(zone)}`;
}
export const share = (part: number, of: number) => (of > 0 ? `${((part / of) * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%` : "");

/** Saves text that comes in pieces as a CSV file on this computer. */
export async function saveCsv(name: string, piece: (cursor: string | undefined) => Promise<{ csv: string; next: string | null }>) {
  let csv = "", cursor: string | undefined;
  do { const p = await piece(cursor); csv += p.csv; cursor = p.next ?? undefined; } while (cursor);
  const a = document.createElement("a"), url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  a.href = url; a.download = `${name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "climbOS"}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** How a small table looks, kept while the page is open. */
export function useTable(columns: string[], sort: Sort | null = null) {
  const [view, setView] = useState<TableView>({ filter: { match: "all", rules: [] }, sort, columns, widths: {} });
  return { view, onView: (part: Partial<TableView>) => setView((v) => ({ ...v, ...part })), onHide: (k: string) => setView((v) => ({ ...v, columns: v.columns.filter((c) => c !== k) })) };
}
export function sorted<R>(rows: R[] | undefined, sort: Sort | null, of: (r: R, key: string) => string | number | null | undefined): R[] | undefined {
  if (!rows || !sort) return rows;
  const by = sort.down ? -1 : 1;
  return [...rows].sort((a, b) => { const x = of(a, sort.field) ?? "", y = of(b, sort.field) ?? ""; return by * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))); });
}

// What a segment can ask

const OWN: Field[] = [
  { key: "consent", id: "consent", label: "Consent", type: "choice", custom: false, choices: [{ value: "agreed", label: "Agreed", color: "green" }, { value: "unknown", label: "Not agreed", color: "gray" }, { value: "stopped", label: "Stopped", color: "red" }] },
  { key: "openDeal", id: "openDeal", label: "Has an open deal", type: "yes", custom: false },
];
/** The fields of a person, of their company, and the two that climbOS knows itself. */
export function useColumns(team: TeamId) {
  const p = useFields(team, "person"), c = useFields(team, "company");
  return { error: p.error, fields: useMemo(() => (p.fields.length ? [...p.fields.slice(0, 2), ...OWN, ...p.fields.slice(2), ...c.fields.filter((f) => f.type !== "record").map((f) => ({ ...f, key: `company.${f.key}`, label: `Company: ${f.label}` }))] : []), [p.fields, c.fields]) };
}
/** Consent is always one of three, so "is empty" means nobody asked yet. */
export const settled = (f: AnyFilter): AnyFilter => ({ ...f, rules: f.rules.map((r): AnyRule => (isGroup(r) ? settled(r) : "field" in r && r.field === "consent" && (r.op === "empty" || r.op === "filled") ? { field: "consent", op: r.op === "empty" ? "any" : "none", value: ["unknown"] } : r)) });
export function useDoings(team: TeamId): Doing[] {
  const { data: forms } = useData("forms.chosen", { team }), { data: campaigns } = useData("campaigns.list", { team }), { data: segments } = useData("segments.list", { team }), { data: traffic } = useData("traffic.sites", { team }), { data: automations } = useData("automations.list", { team });
  return useMemo(() => {
    const some = (l: Option[] | undefined, detailWord: string) => (l?.length ? { details: l, detailWord } : {}), f = some(forms?.map((x) => ({ id: x.id, title: x.title })), "form"), c = some(campaigns?.items.filter((x) => x.startedAt).map((x) => ({ id: x.id, title: x.name })), "campaign"), s = some(segments?.map((x) => ({ id: x.id, title: x.name })), "segment"), w = some(traffic?.sites.map((x) => ({ id: x.host, title: x.host })), "website"), a = some(automations?.map((x) => ({ id: x.id, title: x.name })), "automation");
    return [
      { id: "form.filled", title: "filled in a form", ...f }, { id: "meeting.booked", title: "booked a meeting" }, { id: "meeting.held", title: "had a meeting" }, { id: "meeting.cancelled", title: "cancelled a meeting" }, { id: "meeting.missed", title: "missed a meeting" },
      { id: "email.sent", title: "was sent an email", ...c }, { id: "email.clicked", title: "clicked an email", ...c }, { id: "email.replied", title: "replied to an email" }, { id: "email.bounced", title: "had an email bounce", ...c }, { id: "email.stopped", title: "unsubscribed" },
      { id: "site.visited", title: "visited the website", ...w }, { id: "site.goal", title: "reached a goal on the website", ...w }, { id: "deal.added", title: "got a deal" }, { id: "deal.moved", title: "had a deal move" }, { id: "invoice.sent", title: "was sent an invoice" }, { id: "invoice.paid", title: "paid an invoice" },
      { id: "task.done", title: "had a task done" }, { id: "note.added", title: "had a note added" }, { id: "segment.joined", title: "joined a segment", ...s }, { id: "segment.left", title: "left a segment", ...s }, { id: "automation.started", title: "entered an automation", ...a }, { id: "automation.finished", title: "finished an automation", ...a },
    ];
  }, [forms, campaigns, segments, traffic, automations]);
}

// Drawing an email here with the code that sends it

/** What stands around an email: the team's name, logo and address. The fields are filled in with the reader's own name, as in a test. */
export function useAround(team: TeamId) {
  const { me } = useApp(), { data: t } = useData("teams.get", { team }), { data: c } = useData("consent.settings", { team });
  return useMemo(() => {
    const company = (t?.branding?.on && t.branding.company) || t?.name || "", [firstName = "", ...rest] = me.name.split(" ");
    const around: Omit<Around, "pictures"> = { values: { firstName, lastName: rest.join(" "), emails: me.email, "company.name": company }, logo: t?.branding?.logo ?? null, company, postal: c?.postal || "Your postal address goes here", unsubscribe: "https://climbos.app/u/example", preferences: "https://climbos.app/u/example/preferences" };
    const look: Look = { ...PLAIN.look, ...(t?.branding?.on && /^#[0-9a-f]{6}$/i.test(t.branding.color) ? { button: t.branding.color } : {}) };
    return { around, look, ready: Boolean(t) };
  }, [t, c, me]);
}
export const htmlOf = (doc: EmailDoc, subject: string, preview: string, around: Omit<Around, "pictures">, pictures: Record<string, string>) => render(doc, subject, preview, { ...around, pictures }).html;
/** The time now, every second while `on`. */
export function useNow(on: boolean) { const [now, setNow] = useState(() => Date.now()); useEffect(() => { if (!on) return; setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [on]); return now; }
