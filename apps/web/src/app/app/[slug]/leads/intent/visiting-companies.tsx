"use client";

// Companies visiting your website (visitor reveal, company level only, with consent; docs/site-intent.md
// "Companies visiting your site"): each company with why it's suggested (which pages, how often) and one-click
// "Add company to leads". Never a person: the relay keeps only the company behind a consenting visitor's network.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { PAGE_KIND_LABEL, isPageKind } from "@climbos/leads/site";
import { addSiteCompanyToLeads, dismissSiteCompany } from "@/app/site-actions";
import { WaitBar } from "@/components/leads/wait-bar";
import { Button, ErrorText } from "@/components/ui";
import { formatDate } from "@/lib/format";

export type VisitingCompany = {
  id: string;
  domain: string;
  name: string;
  kind: "business" | "education" | "government" | "banking";
  first_seen_at: string;
  last_seen_at: string;
  views: number;
  seconds: number;
  days: number;
  kinds: string[];
  pages: { path: string; page_kind: string; views: number; days: number }[];
  company_id: string | null;
  company_name: string | null;
};

const KIND_NOTE: Record<VisitingCompany["kind"], string> = { business: "", education: " · school or university", government: " · public body", banking: " · bank" };
const n = (x: number) => x.toLocaleString("en-GB");
const label = (k: string) => (isPageKind(k) ? PAGE_KIND_LABEL[k] : k).toLowerCase();

/** Why it's suggested, in one line: the strongest pages and how often. */
export function whySuggested(c: Pick<VisitingCompany, "views" | "days" | "pages">): string {
  const top = c.pages.slice(0, 2).map((p) => `${p.path} (${label(p.page_kind)}, ${n(p.views)} ${p.views === 1 ? "view" : "views"})`);
  const often = `${n(c.views)} page ${c.views === 1 ? "view" : "views"} on ${n(c.days)} ${c.days === 1 ? "day" : "days"}`;
  return top.length ? `${often}: ${top.join(", ")}` : often;
}

export function VisitingCompaniesList({ slug, companies, canEdit }: { slug: string; companies: VisitingCompany[]; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<{ id: string; what: "add" | "hide" } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const base = `/app/${slug}/leads`;

  const run = (id: string, what: "add" | "hide") => {
    setBusy({ id, what });
    setError(null);
    start(async () => {
      const r = what === "add" ? await addSiteCompanyToLeads(id) : await dismissSiteCompany(id);
      setBusy(null);
      if ("error" in r) return setError(r.error);
      if (what === "add" && "companyId" in r) {
        const companyId = String(r.companyId);
        setAdded((a) => ({ ...a, [id]: companyId }));
      }
      if (what === "hide") setHidden((h) => new Set(h).add(id));
      router.refresh();
    });
  };

  const shown = companies.filter((c) => !hidden.has(c.id));
  const busyName = busy ? companies.find((c) => c.id === busy.id)?.name : null;
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col divide-y divide-line">
        {shown.map((c) => {
          const leadId = added[c.id] ?? c.company_id;
          return (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-ui">
                  <span className="font-medium">{c.name}</span>
                  <span className="text-fg-2">
                    {" "}
                    · {c.domain}
                    {KIND_NOTE[c.kind]}
                  </span>
                </span>
                <span className="truncate text-meta text-fg-2">
                  Why suggested: {whySuggested(c)}. Last {formatDate(c.last_seen_at)}.
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {leadId ? (
                  <Link href={`${base}/companies/${leadId}`} className="text-meta font-medium hover:underline">
                    In your leads
                  </Link>
                ) : canEdit ? (
                  <>
                    <Button size="sm" variant="ghost" disabled={pending} pending={busy?.id === c.id && busy.what === "hide"} onClick={() => run(c.id, "hide")}>
                      Hide
                    </Button>
                    <Button size="sm" variant="secondary" disabled={pending} pending={busy?.id === c.id && busy.what === "add"} onClick={() => run(c.id, "add")}>
                      Add company to leads
                    </Button>
                  </>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      <ErrorText>{error}</ErrorText>
      <WaitBar pending={pending && busy !== null} label={busy?.what === "hide" ? `Hiding ${busyName ?? "the company"}` : `Adding ${busyName ?? "the company"} to your leads`} />
    </div>
  );
}
