"use client";

import { useActionState, useState } from "react";
import { COMPANY_FIELDS, PEOPLE_FIELDS, guessMapping, parseCsv, type ColumnMapping, type ImportKind } from "@climbos/leads/csv";
import { importCsv, type ImportState } from "@/app/leads-enrich-actions";
import { Button, inputClass } from "@/components/ui";
import { ImportJob } from "./import-job";

const MAX_CHARS = 950_000;

const FIELD_LABEL: Record<string, string> = {
  name: "Company name",
  website: "Website",
  domain: "Domain",
  email: "Email",
  phone: "Phone",
  address: "Address",
  city: "City",
  postcode: "Postcode",
  country: "Country",
  category: "Category",
  notes: "Notes",
  full_name: "Full name",
  first_name: "First name",
  last_name: "Last name",
  role: "Job title",
  linkedin: "LinkedIn URL",
  company: "Company name",
  company_website: "Company website",
  consent: "Consent",
  consent_source: "Where they gave consent",
};

export function ImportForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<ImportState, FormData>(importCsv, undefined);
  const [kind, setKind] = useState<ImportKind>("companies");
  const [file, setFile] = useState<{ name: string; text: string; rows: string[][] } | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [error, setError] = useState<string | null>(null);
  const fields: readonly string[] = kind === "companies" ? COMPANY_FIELDS : PEOPLE_FIELDS;

  const choose = async (f: File | undefined, k: ImportKind = kind) => {
    setError(null);
    if (!f) return setFile(null);
    const text = await f.text();
    if (text.length > MAX_CHARS) {
      setFile(null);
      return setError("That file is too big. Split it into files under 900 KB (about 5,000 rows).");
    }
    const rows = parseCsv(text, 6);
    if (rows.length < 2) return setError("The file needs a header row and at least one row.");
    setFile({ name: f.name, text, rows });
    setMapping(guessMapping(rows[0]!, k));
  };
  const headers = file?.rows[0] ?? [];
  const consentMapped = Object.values(mapping).includes("consent");

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="csv" value={file?.text ?? ""} />
      <input type="hidden" name="filename" value={file?.name ?? ""} />
      <input type="hidden" name="mapping" value={JSON.stringify(mapping)} />

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex rounded-md border border-line p-0.5" role="radiogroup" aria-label="What the file holds">
          {(["companies", "people"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => {
                setKind(k);
                if (file) setMapping(guessMapping(file.rows[0]!, k));
              }}
              className={`rounded px-3 py-1 text-[13px] ${kind === k ? "bg-fg text-surface" : "text-fg-2 hover:text-fg"}`}
            >
              {k === "companies" ? "Companies" : "People"}
            </button>
          ))}
        </div>
        <input type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={(e) => choose(e.currentTarget.files?.[0])} className="text-[13px]" />
      </div>
      {error ? <p className="text-xs text-red">{error}</p> : null}

      {file ? (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-fg-3">Match each column to a field. Columns left on &quot;Skip&quot; aren&apos;t imported.</p>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-xs text-fg-3">
                  <th className="px-3 py-2 font-medium">Column</th>
                  <th className="px-3 py-2 font-medium">Field</th>
                  <th className="px-3 py-2 font-medium">First rows</th>
                </tr>
              </thead>
              <tbody>
                {headers.map((h, i) => (
                  <tr key={i} className="border-b border-line last:border-0">
                    <td className="px-3 py-2 font-medium">{h || `Column ${i + 1}`}</td>
                    <td className="px-3 py-2">
                      <select
                        aria-label={`Field for ${h || `column ${i + 1}`}`}
                        value={mapping[i] ?? ""}
                        onChange={(e) => {
                          const v = e.currentTarget.value;
                          setMapping((m) => {
                            const next: ColumnMapping = {};
                            for (const [k, f] of Object.entries(m)) if (Number(k) !== i && f !== v) next[Number(k)] = f;
                            if (v) next[i] = v;
                            return next;
                          });
                        }}
                        className={`${inputClass} h-8`}
                      >
                        <option value="">Skip</option>
                        {fields.map((f) => (
                          <option key={f} value={f}>{FIELD_LABEL[f] ?? f}</option>
                        ))}
                      </select>
                    </td>
                    <td className="max-w-64 truncate px-3 py-2 text-xs text-fg-3">{file.rows.slice(1, 4).map((r) => r[i]).filter(Boolean).join(" · ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {kind === "people" ? (
            <p className={`rounded-md px-3 py-2 text-xs ${consentMapped ? "bg-blue-soft text-blue" : "bg-amber-soft text-amber"}`}>
              {consentMapped
                ? "Consent is taken from your Consent column only where it clearly says opted in, legitimate interest or customer. Anything else is recorded as no consent. Only import consent you can prove."
                : "No consent column: everyone imported is recorded with no consent. They can't join email journeys until they opt in."}
            </p>
          ) : null}
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={pending}>{pending ? "Importing…" : `Import ${kind}`}</Button>
            <span className="text-xs text-fg-3">{file.name}</span>
          </div>
        </div>
      ) : null}

      {state?.error ? <p className="text-xs text-red">{state.error}</p> : null}
      {state?.ok ? (
        <div className="flex flex-col gap-1 rounded-lg border border-line p-3 text-[13px]">
          <p className="text-sage">{state.ok}{kind === "people" && state.withConsent !== undefined ? ` ${state.withConsent} with consent stated in the file; the rest have none.` : ""}</p>
          {state.requestId ? <ImportJob key={state.requestId} requestId={state.requestId} /> : null}
          {state.skipped?.length ? (
            <details>
              <summary className="cursor-pointer text-xs text-fg-3">{state.skipped.length} rows skipped</summary>
              <ul className="mt-1 flex flex-col gap-0.5 text-xs text-fg-3">
                {state.skipped.map((s, i) => (
                  <li key={i}>{s.line ? `Line ${s.line}: ` : ""}{s.reason}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
