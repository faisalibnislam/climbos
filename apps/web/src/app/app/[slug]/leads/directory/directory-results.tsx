"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { addFromDirectory } from "@/app/directory-actions";
import { Button, Checkbox, ContextOnlyMenu, MenuItem, MenuLink, Pill } from "@/components/ui";

export type ResultPerson = {
  person_id: number;
  full_name: string | null;
  job_title: string | null;
  company_name: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  email_masked: string | null;
  has_phone: boolean;
  has_linkedin: boolean;
  email_status: string;
  contact_id?: string | null;
};

const MAX = 100;

/** Directory people with checkboxes and "Add to my leads" (one, or up to 100 at once). */
export function DirectoryResults({ slug, people, canAdd, showCompany = true }: { slug: string; people: ResultPerson[]; canAdd: boolean; showCompany?: boolean }) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [added, setAdded] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok?: string; error?: string } | null>(null);
  const [pending, start] = useTransition();

  const contactOf = (p: ResultPerson) => added[String(p.person_id)] ?? p.contact_id ?? null;
  const open = people.filter((p) => !contactOf(p));
  const allOn = open.length > 0 && open.every((p) => selected.has(p.person_id));

  const add = (ids: number[]) =>
    start(async () => {
      setMsg(null);
      const r = await addFromDirectory(slug, ids.slice(0, MAX));
      setMsg(r);
      if (r.contacts) setAdded((a) => ({ ...a, ...r.contacts }));
      setSelected(new Set());
    });

  const toggle = (id: number) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else if (next.size < MAX) next.add(id);
      return next;
    });

  return (
    <div className="flex flex-col">
      {canAdd && open.length ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2">
          <label className="flex items-center gap-2 text-meta text-fg-2">
            <Checkbox
              checked={allOn}
              onCheckedChange={() => setSelected(allOn ? new Set() : new Set(open.slice(0, MAX).map((p) => p.person_id)))}
              aria-label="Select everyone on this page"
            />
            Select all
          </label>
          <Button type="button" size="sm" disabled={!selected.size || pending} onClick={() => add([...selected])}>
            {pending ? "Adding…" : selected.size ? `Add ${selected.size} to my leads` : "Add to my leads"}
          </Button>
        </div>
      ) : null}
      {msg?.error ? <p role="alert" className="border-b border-line bg-red-soft px-4 py-2 text-meta text-red">{msg.error}</p> : null}
      {msg?.ok ? <p role="status" className="border-b border-line bg-sage-soft px-4 py-2 text-meta text-sage">{msg.ok}</p> : null}
      {/* The Mac app's right-click on a row inside a multi-row selection: the same Add and Clear. */}
      {canAdd && selected.size ? (
        <ContextOnlyMenu kind="bulk" label="Actions for the selected people">
          <MenuItem disabled={pending} onClick={() => add([...selected])}>
            Add {selected.size} to my leads
          </MenuItem>
          <MenuItem onClick={() => setSelected(new Set())}>Clear selection</MenuItem>
        </ContextOnlyMenu>
      ) : null}
      <ul>
        {people.map((p) => {
          const contact = contactOf(p);
          const place = [p.city, p.state, p.country].filter(Boolean).join(", ");
          return (
            <li key={p.person_id} data-context-row="" className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0 hover:bg-hover">
              {/* The Mac app's right-click on the row: the row's own Add, or Open once they're in your leads. */}
              {contact || canAdd ? (
                <ContextOnlyMenu kind="row" label={`Actions for ${p.full_name ?? "this person"}`}>
                  {contact ? (
                    <MenuLink href={`/app/${slug}/leads/contacts/${contact}`}>Open in your leads</MenuLink>
                  ) : (
                    <MenuItem disabled={pending} onClick={() => add([p.person_id])}>
                      Add to my leads
                    </MenuItem>
                  )}
                </ContextOnlyMenu>
              ) : null}
              {canAdd ? (
                <Checkbox
                  checked={selected.has(p.person_id)}
                  disabled={!!contact || pending}
                  onCheckedChange={() => toggle(p.person_id)}
                  aria-label={`Select ${p.full_name ?? "this person"}`}
                />
              ) : null}
              <div className="min-w-0 flex-1 basis-56">
                <p className="truncate text-ui font-medium">{p.full_name ?? "Name unknown"}</p>
                <p className="truncate text-meta text-fg-2">
                  {[p.job_title, showCompany ? p.company_name : null].filter(Boolean).join(" at ") || "Role unknown"}
                  {place ? `, ${place}` : ""}
                </p>
              </div>
              <div className="flex flex-col items-end gap-0.5">
                <span className="text-ui">{p.email_masked ?? "No email"}</span>
                <span className="flex gap-1">
                  {p.email_status === "valid" ? <Pill tone="good">Email checked</Pill> : p.email_status === "risky" ? <Pill tone="warn">Email risky</Pill> : p.email_status === "catch_all" ? <Pill tone="warn">Email catch-all</Pill> : null}
                  {p.has_phone ? <Pill>Phone available</Pill> : null}
                  {p.has_linkedin ? <Pill tone="info">LinkedIn</Pill> : null}
                </span>
              </div>
              <div className="w-28 shrink-0 text-right">
                {contact ? (
                  <Link href={`/app/${slug}/leads/contacts/${contact}`} className="text-meta font-medium text-sage hover:underline">
                    In your leads
                  </Link>
                ) : canAdd ? (
                  <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => add([p.person_id])}>
                    Add
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
