// Involets' API. It doesn't exist yet: this follows docs/INVOLETS-API.md, which says what Involets needs to build. Until then the check fails and nobody can connect.
import { ask, list, obj, PartnerError, str, web, when, type Door, type Json } from "./http";

/** Money is always a whole number of the currency's smallest unit, such as cents. */
export type Line = { text: string; /** Thousandths, so 1.5 hours is 1500. */ quantity: number; price: number };
export type Invoice = { id: string; number: string; state: "draft" | "sent" | "paid" | "void"; currency: string; subtotal: number; tax: number; total: number; issued: string; due: string; customer: string; email: string; /** Ours, such as "company:<id>". */ reference: string; link?: string; sentAt: number | null; paidAt: number | null };
export type Draft = { customer: string; currency: string; due: string; note: string; lines: Line[] };

const go = async (d: Door, path: string, o?: Parameters<typeof ask>[3]) => await ask("involets", d, `/api/v1${path}`, o);
export async function check(d: Door) {
  const me = await go(d, "/me").catch((e) => { throw e instanceof PartnerError && e.code === "missing" ? new PartnerError("missing", "Involets can’t be connected yet: it has no API. docs/INVOLETS-API.md says what it needs.") : e; }), name = str(obj(me.data).name, 100);
  if (!name) throw new PartnerError("missing", "That address doesn’t answer like Involets. Check it.");
  return { name };
}
/** Finds the customer by our reference, or makes one. */
export const customer = async (d: Door, c: { reference: string; name: string; email: string }) => str(obj((await go(d, "/customers", { method: "POST", body: c })).data).id, 64);
/** The same key gives the same invoice, so a repeated request makes one. */
export const draft = async (d: Door, i: Draft, key: string) => invoice(obj((await go(d, "/invoices", { method: "POST", headers: { "idempotency-key": key }, body: { customer: i.customer, currency: i.currency, due: i.due, note: i.note, lines: i.lines.map((l) => ({ text: l.text, quantity: thousandths(l.quantity), unit_price: l.price })) } })).data));
/** Emails it to the customer. Sending one that was sent already changes nothing. */
export const send = async (d: Door, id: string, total: number) => invoice(obj((await go(d, `/invoices/${encodeURIComponent(id)}/send`, { method: "POST", body: { expected_total: total } })).data));
export const one = async (d: Door, id: string) => invoice(obj((await go(d, `/invoices/${encodeURIComponent(id)}`)).data));
export async function invoices(d: Door, o: { since: number; cursor?: string }) {
  const r = await go(d, `/invoices?${new URLSearchParams({ updated_since: new Date(o.since).toISOString(), limit: "100", ...(o.cursor ? { cursor: o.cursor } : {}) })}`);
  return { items: list(r.data).map(invoice), next: str(r.next_cursor, 5000) || null };
}
export async function listen(d: Door, url: string) {
  const r = obj((await go(d, "/webhooks", { method: "POST", body: { url, events: ["invoice.sent", "invoice.paid", "invoice.updated"] } })).data);
  if (!str(r.id) || !str(r.secret)) throw new PartnerError("server", "Involets didn’t say how it signs its messages.");
  return { hook: str(r.id, 64), secret: str(r.secret, 200) };
}
export async function hush(d: Door, hook: string) { await go(d, `/webhooks/${encodeURIComponent(hook)}`, { method: "DELETE" }).catch((e) => { if (!(e instanceof PartnerError) || e.code !== "missing") throw e; }); }
/** The invoice in a webhook. Null for the test message and anything unknown. */
export const heard = (body: Json): Invoice | null => (/^invoice\.(sent|paid|updated)$/.test(str(body.type)) ? invoice(obj(obj(body.data).invoice)) : null);

const thousandths = (n: number) => `${Math.floor(n / 1000)}${n % 1000 ? `.${String(n % 1000).padStart(3, "0").replace(/0+$/, "")}` : ""}`;
/** Refuses amounts that aren't whole, rather than rounding them. */
const money = (v: unknown) => { if (!Number.isSafeInteger(v)) throw new PartnerError("server", "Involets sent an amount that isn’t a whole number of the smallest unit."); return v as number; };
function invoice(i: Json): Invoice {
  const state = str(i.status), c = obj(i.customer);
  if (!str(i.id) || !["draft", "sent", "paid", "void"].includes(state) || !/^[A-Z]{3}$/.test(str(i.currency))) throw new PartnerError("server", "Involets sent an invoice climbOS can’t read.");
  return {
    id: str(i.id, 64), number: str(i.number, 60), state: state as Invoice["state"], currency: str(i.currency), subtotal: money(i.subtotal), tax: money(i.tax), total: money(i.total), issued: str(i.issued, 10), due: str(i.due, 10),
    customer: str(c.name, 200), email: str(c.email, 254), reference: str(c.reference, 100), link: web(i.url), sentAt: when(i.sent_at), paidAt: when(i.paid_at),
  };
}
