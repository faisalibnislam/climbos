"use client";
// Invoices made from won work and sent through Involets.
import { useRouter, useSearchParams } from "next/navigation";
import type { Ref } from "@climbos/crm";
import { useEffect, useMemo, useRef, useState } from "react";
import { call, refresh, useAct, useData, type Answer } from "@/lib/call";
import { day, when } from "@/lib/format";
import { digits, parsed, written } from "@/lib/currency";
import { ApprovalSheet } from "@/ui/approval";
import { Stat } from "@/ui/chart";
import { DateField } from "@/ui/date";
import { Button, ButtonLink, Copy, Empty, Field, IconButton, Notice, PageHeader, Select, Sheet, Tabs, Tag, TextArea, Waiting } from "@/ui/kit";
import { RecordPick } from "@/ui/lookup";
import { Peek } from "@/ui/peek";
import { Failed } from "@/ui/states";
import { toast } from "@/ui/toast";
import { useApp } from "../app";
import { ConnectionButton, NeedsPartner, partnerUrl, usePartner } from "./connect";

export type Invoice = Answer<"invoices.list">["items"][number];
export function InvoiceState({ i }: { i: Invoice }) { return i.state === "paid" ? <Tag tone="green" text="Paid" /> : i.state === "void" ? <Tag text="Cancelled" /> : i.state === "draft" ? <Tag text="Draft" /> : i.overdue ? <Tag tone="amber" icon="triangle-exclamation" text="Overdue" /> : <Tag tone="blue" text="Sent" />; }
export function InvoicesPage() {
  const params = useSearchParams(), router = useRouter(), raw = params.get("tab"), tab = raw === "unpaid" || raw === "paid" ? raw : "all", from = params.get("new"), { partner } = usePartner("involets"), [makes, setMakes] = useState(false), open = makes || from !== null;
  return (
    <><PageHeader title="Invoices" subtitle="Bills sent through Involets" tabs={<Tabs value={tab} tabs={[{ id: "all", title: "All", href: "/app/invoices" }, { id: "unpaid", title: "Unpaid", href: "/app/invoices?tab=unpaid" }, { id: "paid", title: "Paid", href: "/app/invoices?tab=paid" }]} />}><ConnectionButton product="involets" />{partner?.link && <Button kind="primary" icon="plus" onClick={() => setMakes(true)}>New invoice</Button>}</PageHeader>
      <NeedsPartner product="involets"><List key={tab} tab={tab} onNew={() => setMakes(true)} />{open && <InvoiceSheet deal={from || undefined} onClose={() => { setMakes(false); if (from !== null) router.replace("/app/invoices"); }} />}</NeedsPartner></>
  );
}
function List({ tab, onNew }: { tab: "all" | "unpaid" | "paid"; onNew: () => void }) {
  const { team } = useApp(), state = tab === "unpaid" ? "sent" : tab === "paid" ? "paid" : undefined, { data, error } = useData("invoices.list", { team, state, most: 100 }, 60_000), [rest, setRest] = useState<Invoice[]>([]), [next, setNext] = useState<number | null | undefined>(undefined), [open, setOpen] = useState<string | null>(null), { busy, error: failed, act } = useAct();
  if (error) return <div className="p-gutter"><Failed text={error.message} onAgain={() => refresh("invoices.list")} /></div>; if (!data) return <Waiting text="Loading invoices" />;
  const items = [...data.items, ...rest.filter((r) => !data.items.some((d) => d.id === r.id))], more = next === undefined ? data.next : next, at = items.findIndex((i) => i.id === open);
  if (!items.length) return tab === "all" ? <Empty icon="file-invoice" title="No invoices yet" text="Make one from a won deal, and see here when it is paid."><Button kind="primary" onClick={onNew}>New invoice</Button></Empty> : <p className="py-12 text-center text-fg-2">{tab === "unpaid" ? "Nothing is waiting to be paid." : "Nothing has been paid yet."}</p>;
  const sums = (pick: (i: Invoice) => boolean) => { const m = new Map<string, number>(); for (const i of items) if (pick(i)) m.set(i.currency, (m.get(i.currency) ?? 0) + i.total); return [...m].map(([c, n]) => written(n, c, true)).join(" + ") || "0"; }, month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
  return (
    <div className="flex min-h-0 flex-1"><div className="min-h-0 min-w-0 flex-1 overflow-y-auto">{failed && <div className="p-4"><Notice text={failed} /></div>}
      {tab === "all" && <div className="grid gap-3 px-gutter pt-4 sm:grid-cols-3"><Stat label="Unpaid" value={sums((i) => i.state === "sent")} /><Stat label="Overdue" value={sums((i) => i.overdue)} /><Stat label="Paid this month" value={sums((i) => i.state === "paid" && (i.paidAt ?? 0) >= month.getTime())} note={more !== null ? "Of the invoices shown" : undefined} /></div>}
      <div className="overflow-x-auto pt-3"><table className="w-full max-sm:hidden"><thead className="text-left text-meta text-fg-2"><tr className="border-b border-line-2"><th className="py-2 pl-gutter font-medium">Number</th><th className="font-medium">Customer</th><th className="text-right font-medium">Amount</th><th className="w-32 pl-6 font-medium">State</th><th className="w-32 font-medium">Sent</th><th className="w-32 font-medium">Due</th></tr></thead><tbody>{items.map((i) => <tr key={i.id} onClick={() => setOpen(i.id)} className="h-10 cursor-pointer border-b border-line hover:bg-hover"><td className="pl-gutter"><button type="button" className="font-medium hover:underline">{i.number || "Draft"}</button></td><td>{i.customer}</td><td className="text-right tabular-nums">{written(i.total, i.currency)}</td><td className="pl-6"><InvoiceState i={i} /></td><td className="text-fg-2">{i.sentAt ? day(i.sentAt) : ""}</td><td className="text-fg-2">{i.due ? day(`${i.due}T12:00`) : ""}</td></tr>)}</tbody></table>
        <ul className="sm:hidden">{items.map((i) => <li key={i.id}><button type="button" onClick={() => setOpen(i.id)} className="flex w-full items-center justify-between gap-3 border-b border-line px-4 py-3 text-left"><span className="min-w-0"><span className="block truncate font-medium">{i.number || "Draft"} · {i.customer}</span><span className="tabular-nums text-fg-2">{written(i.total, i.currency)}</span></span><InvoiceState i={i} /></button></li>)}</ul></div>
      {more !== null && <div className="flex justify-center p-4"><Button disabled={busy} onClick={() => void act(async () => { const p = await call("invoices.list", { team, state, before: more, most: 100 }); setRest((r) => [...r, ...p.items]); setNext(p.next); })}>{busy ? "Loading…" : "Show more"}</Button></div>}</div>
      <Peek open={at >= 0} title={items[at] ? `Invoice ${items[at]!.number || "draft"}` : "Invoice"} onClose={() => setOpen(null)} onPrev={at > 0 ? () => setOpen(items[at - 1]!.id) : undefined} onNext={at >= 0 && at < items.length - 1 ? () => setOpen(items[at + 1]!.id) : undefined}>{items[at] && <One key={items[at]!.id} i={items[at]!} />}</Peek></div>
  );
}
function One({ i }: { i: Invoice }) {
  const { partner } = usePartner("involets"), { role } = useApp(), [sends, setSends] = useState(false), url = partnerUrl(partner);
  return (
    <div className="flex flex-col gap-4 p-4"><div className="flex items-center gap-3"><span className="text-figure tabular-nums">{written(i.total, i.currency)}</span><InvoiceState i={i} /></div>
      <dl className="flex flex-col gap-3">{([["For", i.customer], ["Sent to", i.email || "No email address"], ["Before tax", written(i.subtotal, i.currency)], ["Tax", written(i.tax, i.currency)], ["Due", i.due ? day(`${i.due}T12:00`) : "No date"]] as const).map(([t, v]) => <div key={t}><dt className="text-meta text-fg-2">{t}</dt><dd className="break-words">{v}</dd></div>)}</dl>
      <ul className="flex flex-col gap-1 text-fg-2"><li>Made {when(i.at)}</li>{i.sentAt && <li>Sent {when(i.sentAt)}</li>}{i.paidAt && <li>Paid {when(i.paidAt)}</li>}</ul>
      <div className="flex flex-wrap gap-2">{i.state === "draft" && role !== "member" && <Button kind="primary" onClick={() => setSends(true)}>Review and send…</Button>}{i.link && <Copy text={i.link} label="Copy its link" />}{url && <ButtonLink href={url} target="_blank" rel="noreferrer" icon="arrow-up-right-from-square">Open Involets</ButtonLink>}{i.deal && <ButtonLink href={`/app/deals/${i.deal}`}>Open the deal</ButtonLink>}</div>
      {i.state === "draft" && role === "member" && <p className="text-fg-2">An admin sends invoices.</p>}<p className="text-meta text-fg-2">Reminders, marking as paid and cancelling happen in Involets, and show here.</p>
      <Send i={i} open={sends} onClose={() => setSends(false)} /></div>
  );
}
function Send({ i, open, onClose }: { i: Invoice; open: boolean; onClose: () => void }) {
  const { team } = useApp(), amount = written(i.total, i.currency);
  return <ApprovalSheet open={open} onClose={onClose} title={`Send invoice ${i.number || ""}`.trim()} what={`Invoice for ${i.customer}, ${amount}${i.due ? `, due ${day(`${i.due}T12:00`)}` : ""}. It goes to ${i.email || "nobody yet"}.`} cost={{ amount: null }} checks={i.email ? [] : [{ state: "stop", text: `${i.customer} has no email address in Involets.` }]} act={{ title: `Send invoice for ${amount}`, doing: "Sending", run: async () => { const s = await call("invoices.send", { team, id: i.id, total: i.total, currency: i.currency }); refresh("invoices.list", "invoices.get", "invoices.totals", "happenings.list"); toast({ text: `Invoice ${s.number} sent to ${s.email}.` }); } }} />;
}

type Line = { key: number; text: string; quantity: string; price: string };
const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "SGD", "AED", "INR", "BDT", "JPY"] as const, plain = (n: number, c: string) => (n / 10 ** digits(c)).toFixed(digits(c));
/** Makes an invoice, from a deal or from nothing. */
export function InvoiceSheet({ deal: first, onClose }: { deal?: string; onClose: () => void }) {
  const { team, role } = useApp(), [deal, setDeal] = useState<Ref | null>(first ? { id: first, kind: "deal", title: "" } : null), [company, setCompany] = useState<Ref | null>(null), [person, setPerson] = useState<Ref | null>(null), [currency, setCurrency] = useState("USD"), [lines, setLines] = useState<Line[]>([{ key: 0, text: "", quantity: "1", price: "" }]), [due, setDue] = useState<string | null>(null), [note, setNote] = useState(""), [email, setEmail] = useState(""), [made, setMade] = useState<Invoice | null>(null), { busy, error, act } = useAct(), key = useRef(crypto.randomUUID()), next = useRef(1), [loading, setLoading] = useState(Boolean(first));
  const dealId = deal?.id;
  useEffect(() => {
    if (!dealId) return; let off = false; setLoading(true);
    void act(async () => { const { item: d } = await call("crm.get", { team, kind: "deal", id: dealId }); if (off) return; setDeal({ id: d.id, kind: "deal", title: d.title }); const of = (k: string) => { const v = d.values[k]; return v && typeof v === "object" && "title" in v && "id" in v ? { id: String(v.id), kind: v.kind, title: String(v.title) } as Ref : null; }; setCompany(of("company")); setPerson(of("person"));
      const p = await call("invoices.preview", { team, deal: dealId }); if (off) return; setCurrency(p.currency); setEmail(p.email); setDue(p.due); setLines(p.lines.map((l) => ({ key: next.current++, text: l.text, quantity: String(l.quantity), price: plain(l.price, p.currency) }))); }).finally(() => { if (!off) setLoading(false); });
    return () => { off = true; };
  }, [dealId, team, act]);
  const exact = useMemo(() => lines.map((l) => ({ text: l.text.trim(), quantity: Number(l.quantity), price: parsed(l.price, currency) })), [lines, currency]), good = exact.every((l) => l.text && l.quantity > 0 && l.price !== null), total = good ? exact.reduce((n, l) => n + Math.round(l.quantity * l.price!), 0) : null, put = (k: number, v: Partial<Line>) => setLines((x) => x.map((l) => (l.key === k ? { ...l, ...v } : l)));
  const make = (send: boolean) => void act(async () => {
    const i = await call("invoices.make", { team, key: key.current, deal: deal?.id, company: company?.id, person: person?.id, currency, due: due ?? undefined, note: note.trim() || undefined, lines: exact.map((l) => ({ ...l, price: l.price! })) });
    refresh("invoices.list", "invoices.totals", "happenings.list"); if (send) setMade(i); else { toast({ text: `Invoice ${i.number} is saved as a draft.` }); onClose(); }
  });
  if (made) return <Send i={made} open onClose={onClose} />;
  return (
    <Sheet open title="New invoice" width="max-w-[560px]" onClose={onClose} onSubmit={() => make(role !== "member")} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy || loading || !total || total <= 0 || !(company || person)} onClick={() => make(false)}>Save as draft</Button>{role !== "member" && <Button type="submit" kind="primary" disabled={busy || loading || !total || total <= 0 || !(company || person)}>{busy && !loading ? "Making it…" : "Review and send…"}</Button>}</>}>
      <div className="flex flex-col gap-4">{error && <Notice text={error} />}{loading && <Waiting text="Reading the deal" />}
        <div className="grid gap-3 sm:grid-cols-2"><label className="flex flex-col gap-1.5"><span className="font-medium">Deal</span><RecordPick kind="deal" label="Deal" value={deal} placeholder="None" create={false} onChange={setDeal} className="w-full" /></label><label className="flex flex-col gap-1.5"><span className="font-medium">Company</span><RecordPick kind="company" label="Company" value={company} placeholder="Choose a company" onChange={setCompany} className="w-full" /></label><label className="flex flex-col gap-1.5"><span className="font-medium">Send to</span><RecordPick kind="person" label="Send to" value={person} placeholder="Choose a person" onChange={(p) => { setPerson(p); setEmail(""); }} className="w-full" />{email && <span className="break-all text-meta text-fg-2">{email}</span>}</label><label className="flex flex-col gap-1.5"><span className="font-medium">Currency</span><Select label="Currency" value={currency} options={(CURRENCIES as readonly string[]).includes(currency) ? CURRENCIES : [currency, ...CURRENCIES]} title={String} onChange={setCurrency} className="w-full" /></label></div>
        <fieldset className="flex flex-col gap-2"><legend className="mb-1.5 font-medium">Lines</legend>{lines.map((l) => <div key={l.key} className="flex flex-wrap items-start gap-2"><div className="min-w-0 flex-1 basis-48"><Field label="What it’s for" placeholder="What it’s for" value={l.text} onChange={(text) => put(l.key, { text })} /></div><div className="w-16"><Field label="How many" inputMode="decimal" value={l.quantity} onChange={(quantity) => put(l.key, { quantity })} /></div><div className="w-28"><Field label="Price each" placeholder="0.00" inputMode="decimal" value={l.price} error={l.price && parsed(l.price, currency) === null ? "Not an amount" : undefined} onChange={(price) => put(l.key, { price })} /></div><IconButton name="xmark" kind="ghost" title="Remove this line" disabled={lines.length === 1} onClick={() => setLines((x) => x.filter((y) => y.key !== l.key))} /></div>)}<Button size="small" icon="plus" className="self-start" onClick={() => setLines((x) => [...x, { key: next.current++, text: "", quantity: "1", price: "" }])}>Add a line</Button></fieldset>
        <div className="flex items-baseline justify-between border-t border-line-2 pt-3"><span className="text-fg-2">Total before tax</span><span className="text-figure tabular-nums">{total === null ? "–" : written(total, currency)}</span></div>
        <label className="flex flex-col gap-1.5"><span className="font-medium">Due</span><DateField label="Due" value={due} onChange={setDue} quick="future" min={new Date().toISOString().slice(0, 10)} />{!due && <span className="text-meta text-fg-2">In 14 days when left empty</span>}</label><label className="flex flex-col gap-1.5"><span className="font-medium">Note on the invoice</span><TextArea label="Note on the invoice" value={note} onChange={setNote} rows={2} /></label></div>
    </Sheet>
  );
}
