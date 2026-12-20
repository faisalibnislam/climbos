"use client";
// Finding records and team members from inside the shared parts, which don't know where either comes from.
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import type { Kind, Ref } from "@climbos/crm";
import { Combobox, MultiCombobox, type Option } from "./combobox";

export type Lookup = { /** The team, by the id the owner field keeps. */ members: Option[] | undefined; search: (kind: Kind, text: string) => Promise<Option[]>; create?: (kind: Kind, title: string) => Promise<string>; open: (kind: Kind, id: string) => void };
const Context = createContext<Lookup>({ members: [], search: async () => [], open: () => {} });
export const LookupProvider = ({ value, children }: { value: Lookup; children: ReactNode }) => <Context value={value}>{children}</Context>;
export const useLookup = () => useContext(Context);
export const WORD: Record<Kind, [string, string]> = { person: ["person", "people"], company: ["company", "companies"], deal: ["deal", "deals"], task: ["task", "tasks"], note: ["note", "notes"] };

function useRecords(kind: Kind) {
  const { search } = useLookup(), [options, setOptions] = useState<Option[]>(), last = useRef(0);
  const find = useCallback((text: string) => { const n = ++last.current; void search(kind, text).then((o) => { if (n === last.current) setOptions(o); }, () => { if (n === last.current) setOptions([]); }); }, [search, kind]);
  return { options, find };
}
type Common = { label: string; className?: string; open?: boolean; onClose?: () => void; placeholder?: string; disabled?: boolean };
export function RecordPick({ kind, value, onChange, clearable = true, create = true, ...p }: Common & { kind: Kind; value: Ref | null; onChange: (r: Ref | null) => void; clearable?: boolean; create?: boolean }) {
  const { options, find } = useRecords(kind), l = useLookup(), made = useRef(new Map<string, string>());
  return <Combobox {...p} value={value?.id ?? null} shown={value ? { id: value.id, title: value.title } : undefined} options={options} onSearch={find} clearable={clearable} createWord={WORD[kind][0]} placeholder={p.placeholder ?? `Choose a ${WORD[kind][0]}`}
    onCreate={create && l.create ? async (t) => { const id = await l.create!(kind, t); made.current.set(id, t); return id; } : undefined} onChange={(id) => onChange(id ? { kind, id, title: options?.find((o) => o.id === id)?.title ?? made.current.get(id) ?? "" } : null)} />;
}
export function RecordsPick({ kind, value, onChange, ...p }: Common & { kind: Kind; value: string[]; onChange: (ids: string[]) => void }) {
  const { options, find } = useRecords(kind);
  return <MultiCombobox {...p} value={value} options={options} onSearch={find} onChange={onChange} />;
}
export function MemberPick({ value, onChange, clearable = true, ...p }: Common & { value: string | null; onChange: (id: string | null) => void; clearable?: boolean }) {
  return <Combobox {...p} value={value} options={useLookup().members} onChange={onChange} clearable={clearable} placeholder={p.placeholder ?? "Nobody"} />;
}
