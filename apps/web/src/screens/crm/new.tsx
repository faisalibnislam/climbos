"use client";
// Adding a person, a company or a deal.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { Money, Ref, Values } from "@climbos/crm";
import { call, useAct } from "@/lib/call";
import { Button, Field, Notice, Select, Sheet } from "@/ui/kit";
import { DateField } from "@/ui/date";
import { RecordPick } from "@/ui/lookup";
import { toast } from "@/ui/toast";
import { EditValue } from "@/ui/value";
import { useApp } from "../app";
import { crmChanged, THINGS, useStages } from "./data";

type Can = "person" | "company" | "deal";
export type NewStart = { name?: string; company?: Ref | null; person?: Ref | null; stage?: string };
const Label = ({ text, children }: { text: string; children: React.ReactNode }) => <label className="flex flex-col gap-1"><span className="font-medium">{text}</span>{children}</label>;
export function NewRecord({ kind, start, onClose, onMade }: { /** null: closed */ kind: Can | null; start?: NewStart; onClose: () => void; onMade?: (id: string) => void }) {
  return kind && <Inside key={kind} kind={kind} start={start} onClose={onClose} onMade={onMade} />;
}
function Inside({ kind, start, onClose, onMade }: { kind: Can; start?: NewStart; onClose: () => void; onMade?: (id: string) => void }) {
  const { team } = useApp(), router = useRouter(), { busy, error, act } = useAct(), [id] = useState(() => crypto.randomUUID()), [f, setF] = useState({ first: "", last: "", name: start?.name ?? "", email: "", phone: "", website: "" }), [company, setCompany] = useState<Ref | null>(start?.company ?? null), [person, setPerson] = useState<Ref | null>(start?.person ?? null), [amount, setAmount] = useState<Money | null>(null), [money, setMoney] = useState(false), [close, setClose] = useState<string | null>(null), stages = useStages(team), [stage, setStage] = useState(start?.stage ?? ""), [known, setKnown] = useState<{ id: string; title: string } | null>(null);
  const put = (k: keyof typeof f) => (v: string) => setF((o) => ({ ...o, [k]: v })), look = kind === "person" ? f.email.trim().toLowerCase() : kind === "company" ? f.website.trim().replace(/^https?:\/\/(www\.)?/i, "").replace(/\/.*$/, "").toLowerCase() : "";
  // The same address or website twice is almost always the same person or company.
  useEffect(() => {
    setKnown(null); if (kind === "deal" || look.length < 5 || !look.includes(".")) return; let off = false;
    const t = setTimeout(() => void call("crm.list", { team, kind, query: { search: look, limit: 10 } }).then((p) => { if (off) return; const hit = p.items.find((i) => kind === "person" ? ((i.values.emails as string[]) ?? []).includes(look) : String(i.values.website ?? "").toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, "") === look); setKnown(hit ? { id: hit.id, title: hit.title } : null); }).catch(() => undefined), 400);
    return () => { off = true; clearTimeout(t); };
  }, [look, kind, team]);
  const full = kind === "person" ? Boolean(f.first.trim() || f.last.trim() || f.email.trim()) : Boolean(f.name.trim());
  const save = () => act(async () => {
    const values: Values = kind === "person" ? { firstName: f.first.trim(), lastName: f.last.trim(), ...(f.email.trim() ? { emails: [f.email.trim()] } : {}), ...(f.phone.trim() ? { phones: [f.phone.trim()] } : {}), ...(company ? { company: company.id } : {}) }
      : kind === "company" ? { name: f.name.trim(), ...(f.website.trim() ? { website: f.website.trim() } : {}) }
        : { name: f.name.trim(), ...(company ? { company: company.id } : {}), ...(person ? { person: person.id } : {}), ...(amount ? { amount } : {}), ...(close ? { closeDate: close } : {}), ...(stage ? { stage } : {}) };
    const [made] = await call("crm.create", { team, kind, list: [{ id, values }] }); crmChanged(); onClose(); onMade?.(made!.id);
    toast({ text: `Added ${made!.title}.`, action: { title: "Open", onClick: () => router.push(`${THINGS[kind].path}/${made!.id}`) } });
  });
  return (
    <Sheet open title={`New ${THINGS[kind].one}`} onClose={() => { if (!busy) onClose(); }} onSubmit={save} footer={<><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !full || Boolean(known)}>{busy ? "Adding…" : `Add ${THINGS[kind].one}`}</Button></>}>
      <div className="flex flex-col gap-3">
        {error && <Notice text={error} />}
        {kind === "person" && <><div className="grid grid-cols-2 gap-3"><Label text="First name"><Field focus label="First name" value={f.first} onChange={put("first")} maxLength={100} /></Label><Label text="Last name"><Field label="Last name" value={f.last} onChange={put("last")} maxLength={100} /></Label></div><Label text="Email"><Field label="Email" type="email" inputMode="email" autoComplete="off" value={f.email} onChange={put("email")} maxLength={254} /></Label></>}
        {kind !== "person" && <Label text="Name"><Field focus label="Name" value={f.name} onChange={put("name")} maxLength={200} placeholder={kind === "deal" ? "Website care" : undefined} /></Label>}
        {kind === "company" && <Label text="Website"><Field label="Website" inputMode="url" value={f.website} onChange={put("website")} placeholder="acme.com" maxLength={300} /></Label>}
        {known && <p role="status" className="text-amber">{kind === "person" ? `${known.title} already has this address.` : `${known.title} already uses ${look}.`} <button type="button" onClick={() => { onClose(); router.push(`${THINGS[kind].path}/${known.id}`); }} className="rounded-tiny font-medium underline underline-offset-2">Open {known.title}</button></p>}
        {kind !== "company" && <Label text="Company"><RecordPick label="Company" kind="company" value={company} onChange={setCompany} className="w-full" /></Label>}
        {kind === "person" && <Label text="Phone"><Field label="Phone" type="tel" value={f.phone} onChange={put("phone")} maxLength={40} /></Label>}
        {kind === "deal" && <>
          <Label text="Person"><RecordPick label="Person" kind="person" value={person} onChange={setPerson} className="w-full" /></Label>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1"><span className="font-medium">Amount</span>{money ? <EditValue field={{ label: "Amount", type: "money" }} value={amount} onSave={(v) => { setAmount(v as Money | null); setMoney(false); }} onCancel={() => setMoney(false)} /> : <Button className="justify-start" onClick={() => setMoney(true)}>{amount ? new Intl.NumberFormat(undefined, { style: "currency", currency: amount.currency }).format(amount.amount) : "Add an amount"}</Button>}</div>
            <div className="flex flex-col gap-1"><span className="font-medium">Close date</span><DateField label="Close date" value={close} onChange={setClose} quick="future" /></div>
          </div>
          {/* Always there, so the buttons don’t move under the pointer when the stages arrive. */}<div className="flex flex-col gap-1"><span className="font-medium">Stage</span><Select label="Stage" disabled={!stages.length} value={stage || (stages[0]?.value ?? "")} options={stages.map((s) => s.value)} title={(v) => stages.find((s) => s.value === v)?.label ?? v} onChange={setStage} /></div>
        </>}
      </div>
    </Sheet>
  );
}
