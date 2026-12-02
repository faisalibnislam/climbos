"use client";

// The company profile from its website (feat/ai-profiles), on the Overview
// (compact) and Company data tabs. Every value has its sources one click away:
// "Sources" opens the quoted words and a link to the page they're on. Values a
// model read are labelled AI-inferred; values the page states are labelled
// "From their website". Fields that didn't pass the quality gate aren't shown.

import { useState } from "react";
import { CopyValue } from "@/components/ui/copy-value";
import {
  AUDIENCE_LABEL,
  BUSINESS_MODEL_LABEL,
  CUSTOMER_SIZE_LABEL,
  PROFILE_FIELD_LABEL,
  SERVED_INDUSTRY_LABEL,
  type CompanyProfile,
  type ProfileField,
  type ProfileFieldKey,
} from "@climbos/leads/profile-types";
import { Pill } from "@/components/ui";
import { formatDate } from "@/lib/format";

const FULL: ProfileFieldKey[] = ["summary", "business_model", "sells", "customer_types", "audience", "industries_served", "sizes", "markets", "locations", "certifications", "languages"];
const COMPACT: ProfileFieldKey[] = ["summary", "business_model", "sells", "industries_served"];

const LANGUAGE: Record<string, string> = { en: "English", de: "German", fr: "French", es: "Spanish", it: "Italian", nl: "Dutch", pt: "Portuguese", sv: "Swedish", no: "Norwegian", da: "Danish", fi: "Finnish", pl: "Polish", ja: "Japanese", zh: "Chinese", ko: "Korean", ar: "Arabic", tr: "Turkish", ru: "Russian", cs: "Czech" };

/** A value as people read it: the enums by their labels, languages by name. */
export function valueLabel(key: ProfileFieldKey, v: string): string {
  if (key === "business_model") return BUSINESS_MODEL_LABEL[v as keyof typeof BUSINESS_MODEL_LABEL] ?? v;
  if (key === "industries_served") return SERVED_INDUSTRY_LABEL[v as keyof typeof SERVED_INDUSTRY_LABEL] ?? v;
  if (key === "sizes") return CUSTOMER_SIZE_LABEL[v as keyof typeof CUSTOMER_SIZE_LABEL] ?? v;
  if (key === "audience") return AUDIENCE_LABEL[v] ?? v;
  if (key === "languages") return LANGUAGE[v] ?? v.toUpperCase();
  return v;
}

const host = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
};

function FieldRow({ k, f }: { k: ProfileFieldKey; f: ProfileField }) {
  const [open, setOpen] = useState(false);
  const values = [...new Set(f.items.map((i) => valueLabel(k, i.value)))];
  const shown = k === "summary" ? values[0] : values.join(", ");
  const id = `profile-src-${k}`;
  return (
    <div className="flex flex-col gap-1 border-b border-line py-2.5 last:border-b-0" data-field={k}>
      <div className="flex min-w-0 items-start gap-3">
        <span className="w-[120px] shrink-0 pt-0.5 text-meta text-fg-2">{PROFILE_FIELD_LABEL[k]}</span>
        <span className="min-w-0 flex-1 text-ui text-fg [overflow-wrap:anywhere]">{shown}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-[132px]">
        {f.stated ? <Pill>From their website</Pill> : <Pill tone="info">AI-inferred</Pill>}
        <button
          type="button"
          className="text-meta text-fg-2 underline-offset-2 hover:text-fg hover:underline"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "Hide sources" : `Sources (${f.items.length})`}
        </button>
      </div>
      {open ? (
        <ul id={id} className="ml-[132px] flex flex-col gap-2 rounded-control bg-hover p-2.5">
          {f.items.map((i, n) => (
            <li key={n} className="flex min-w-0 flex-col gap-0.5">
              <q className="text-meta text-fg [overflow-wrap:anywhere]">{i.quote}</q>
              <CopyValue value={i.url} label="source link" open={i.url}>
                <a href={i.url} target="_blank" rel="noopener noreferrer" className="w-fit text-meta text-fg-2 hover:text-fg hover:underline [overflow-wrap:anywhere]">
                  {host(i.url)}
                </a>
              </CopyValue>
              <span className="text-caption text-fg-3">
                {f.method === "rules" ? "Read by climbOS's rules" : `${f.model ?? f.method}, ${Math.round(f.confidence * 100)}% sure`}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function ProfileCard({ profile, compact = false }: { profile: CompanyProfile | null | undefined; compact?: boolean }) {
  if (!profile?.fields) return <p className="text-meta text-fg-2">No profile yet. climbOS reads it from their website after enrichment.</p>;
  const keys = (compact ? COMPACT : FULL).filter((k) => profile.fields[k]?.items.length);
  const held = profile.held ?? [];
  return (
    <div className="flex flex-col">
      {keys.length ? keys.map((k) => <FieldRow key={k} k={k} f={profile.fields[k]!} />) : <p className="text-meta text-fg-2">Their website didn't say enough for a profile.</p>}
      {!compact ? (
        <p className="pt-2 text-meta text-fg-2">
          Read {formatDate(profile.at)} from {profile.pages.length} page{profile.pages.length === 1 ? "" : "s"}
          {held.length ? `. Held back below the quality bar: ${held.map((h) => PROFILE_FIELD_LABEL[h].toLowerCase()).join(", ")}.` : "."}
        </p>
      ) : null}
    </div>
  );
}
