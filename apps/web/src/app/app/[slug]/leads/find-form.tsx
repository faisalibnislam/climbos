"use client";

import { useActionState, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { addCompanies, searchBusinesses, type FoundState } from "@/app/leads-actions";
import { Button, Card, EmptyState, ErrorText, inputClass } from "@/components/ui";
import { IconCheck, IconGlobe, IconSearch, IconTarget } from "@/components/icons";

export function FindForm(_: { params: Promise<{ slug: string }> }) {
  const { slug } = useParams<{ slug: string }>();
  const [state, action, pending] = useActionState<FoundState, FormData>(searchBusinesses, undefined);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const companies = useMemo(() => state?.companies ?? [], [state]);
  const withSite = companies.filter((c) => c.website).length;

  const toggle = (i: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });

  return (
    <>
      <Card className="p-4">
        <form action={(fd) => { setPicked(new Set()); action(fd); }} className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-48 flex-1 flex-col gap-1.5">
            <span className="text-[13px] font-medium">Kind of business</span>
            <input name="category" required placeholder="dentist, plumber, gym, accountant…" className={inputClass} />
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1.5">
            <span className="text-[13px] font-medium">Where</span>
            <input name="place" required placeholder="Leeds, UK" className={inputClass} />
          </label>
          <Button type="submit" disabled={pending} className="h-9">
            <IconSearch /> {pending ? "Searching…" : "Find businesses"}
          </Button>
        </form>
        <p className="mt-2 text-xs text-fg-3">Free search of public map data. Climbos only collects business details, never personal ones.</p>
      </Card>

      <ErrorText>{state?.error}</ErrorText>

      {companies.length > 0 ? (
        <Card className="overflow-hidden">
          <form action={addCompanies}>
            <input type="hidden" name="slug" value={slug} />
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <p className="text-[13px]">
                <span className="font-medium">{companies.length}</span> in {state?.place}
                <span className="text-fg-3"> · {withSite} with a website</span>
              </p>
              <div className="flex gap-1.5">
                <Button type="button" variant="ghost" size="sm" onClick={() => setPicked(new Set(companies.map((_, i) => i)))}>Select all</Button>
                <Button type="submit" size="sm" disabled={!picked.size}><IconCheck /> Add {picked.size || ""} to leads</Button>
              </div>
            </div>
            <ul className="max-h-[560px] overflow-auto">
              {companies.map((c, i) => (
                <li key={`${c.source.kind}-${i}`}>
                  <label className={`flex cursor-pointer items-center gap-3 border-b border-line px-4 py-2.5 hover:bg-hover ${picked.has(i) ? "bg-lime-soft/60" : ""}`}>
                    <input type="checkbox" name="company" value={JSON.stringify(c)} checked={picked.has(i)} onChange={() => toggle(i)} className="size-4 accent-[var(--leaf)]" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium">{c.name}</p>
                      <p className="truncate text-xs text-fg-3">{[c.category, c.address ?? c.city].filter(Boolean).join(" · ")}</p>
                    </div>
                    {c.website ? (
                      <span className="hidden items-center gap-1 text-xs text-fg-2 sm:flex"><IconGlobe width={12} height={12} /> {c.domain ?? "website"}</span>
                    ) : (
                      <span className="hidden text-xs text-fg-3 sm:inline">No website</span>
                    )}
                  </label>
                </li>
              ))}
            </ul>
          </form>
          {state?.attribution ? <p className="px-4 py-2 text-[11px] text-fg-3">{state.attribution}</p> : null}
        </Card>
      ) : state && !state.error ? (
        <EmptyState icon={<IconTarget />} title="No businesses found" body="Try a broader kind of business or a bigger place." />
      ) : (
        <EmptyState
          icon={<IconTarget />}
          title="Find businesses that fit"
          body="Search by kind of business and place. Add the ones you want, then Climbos reads each website for contact details, the team and the tools they use."
        />
      )}
    </>
  );
}
