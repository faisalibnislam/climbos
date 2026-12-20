"use client";
// The dates a report is about. They live in the address, so a link shows the same thing to everyone.
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { DateRange, preset, PRESETS, type Range } from "@/ui/date";

const DAY = /^\d{4}-\d\d-\d\d$/;
export function useDates() {
  const q = useSearchParams(), path = usePathname(), router = useRouter(), key = q.toString();
  return useMemo(() => {
    const p = new URLSearchParams(key), name = PRESETS.find((x) => x === p.get("dates")), from = p.get("from") ?? "", to = p.get("to") ?? "";
    const range: Range = !name && DAY.test(from) && DAY.test(to) && from <= to ? { from, to } : preset(name ?? "Last 30 days"), compare = p.get("compare") !== "no";
    const address = (change: Record<string, string | null>) => { const n = new URLSearchParams(key); for (const [k, v] of Object.entries(change)) if (v === null) n.delete(k); else n.set(k, v); const s = n.toString(); return `${path}${s ? `?${s}` : ""}`; };
    const set = (change: Record<string, string | null>) => router.replace(address(change), { scroll: false });
    return { range, compare, param: (k: string) => p.get(k), address, set, pick: (r: Range) => set(r.preset ? { dates: r.preset === "Last 30 days" ? null : r.preset, from: null, to: null } : { dates: null, from: r.from, to: r.to }) };
  }, [key, path, router]);
}
export type Dates = ReturnType<typeof useDates>;
export const DatesButton = ({ d }: { d: Dates }) => <DateRange label="Dates" value={d.range} onChange={d.pick} compare={d.compare} onCompare={(on) => d.set({ compare: on ? null : "no" })} />;

const short = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }), month = new Intl.DateTimeFormat(undefined, { month: "short", year: "2-digit" });
export const dayName = (d: string) => short.format(new Date(`${d}T12:00`)), monthName = (m: string) => month.format(new Date(`${m.slice(0, 7)}-15T12:00`));
export const count = (n: number) => n.toLocaleString();
export function save(name: string, text: string) { const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" })), a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000); }
/** Dates of a day, all day, in this team's counting zone. */
export const Few = ({ text = "Fewer than 30, so this can change a lot." }: { text?: string }) => <p className="text-meta text-fg-2">{text}</p>;
