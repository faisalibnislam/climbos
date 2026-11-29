"use client";

import { useActionState, useState } from "react";
import { COMPANY_FIELDS, PEOPLE_FIELDS, guessMapping, parseCsv, type ColumnMapping, type ImportKind } from "@climbos/leads/csv";
import { importCsv, type ImportState } from "@/app/leads-enrich-actions";
import { Button, inputClass } from "@/components/ui";
import { IMPORT_ATTESTATION } from "@/lib/lead-import";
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
  const [contactKind, setContactKind] = useState<"business" | "consumer">("business");
  const [attested, setAttested] = useState(false);
  // After a successful import, clear the file and its column table so they can't be imported twice by accident.
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state && !("error" in state && state.error)) {
      setFile(null);
      setMapping({});
      setAttested(false);
    }
  }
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
  // The confirmation matters when the file says people agreed, and consumers always need it.
  const askAttestation = kind === "people" && (consentMapped || contactKind === "consumer");
  const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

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
            <>
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1 text-xs font-medium text-fg-2">Who are these people?</legend>
                {([
                  ["business", "People at businesses", "You'll contact them about their work."],
                  ["consumer", "Consumers", "Members of the public, such as your customers or newsletter subscribers."],
                ] as const).map(([value, label, hint]) => (
                  <label key={value} className="flex items-start gap-2 text-[13px]">
                    <input
                      type="radio"
                      name="contact_kind"
                      value={value}
                      checked={contactKind === value}
                      onChange={() => setContactKind(value)}
                      className="mt-0.5"
                    />
                    <span>
                      {label}
                      <span className="block text-xs text-fg-3">{hint}</span>
                    </span>
                  </label>
                ))}
                <p className="text-xs text-fg-3">Anyone with a personal email address (like Gmail or Outlook) is saved as a consumer.</p>
              </fieldset>
              <p className={`rounded-md px-3 py-2 text-xs ${consentMapped ? "bg-blue-soft text-blue" : "bg-amber-soft text-amber"}`}>
                {consentMapped
                  ? "Consent is taken from your Consent column only where it clearly says opted in, legitimate interest or customer, and only if you tick the box below. Anything else is recorded as no consent."
                  : "No consent column: everyone imported is recorded with no consent. They can't join email journeys until they opt in."}
              </p>
              {askAttestation ? (
                <label className="flex items-start gap-2 rounded-md border border-line p-3 text-[13px]">
                  <input type="checkbox" name="attested" checked={attested} onChange={(e) => setAttested(e.currentTarget.checked)} className="mt-0.5" />
                  <span>
                    {IMPORT_ATTESTATION}
                    <span className="block text-xs text-fg-3">
                      {contactKind === "consumer"
                        ? "Needed to import consumers. We keep a record of this with the import."
                        : "If you don't tick this, people are imported with no consent and can't get marketing emails until they opt in. We keep a record of this with the import."}
                    </span>
                  </span>
                </label>
              ) : null}
            </>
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
          {state.consentDropped ? (
            <p className="text-xs text-amber">
              {plural(state.consentDropped, "person was", "people were")} imported without consent, because the box confirming you have permission to contact them wasn&apos;t ticked.
            </p>
          ) : null}
          {state.freeMailConsumers ? (
            <p className="text-xs text-fg-3">{plural(state.freeMailConsumers, "person has", "people have")} a personal email address, so they were saved as consumers.</p>
          ) : null}
          {state.requestId ? <ImportJob key={state.requestId} requestId={state.requestId} /> : null}
          {state.skipped?.length ? (
            <details>
              <summary className="cursor-pointer text-xs text-fg-3">{state.skipped.length} {state.skipped.length === 1 ? "row" : "rows"} skipped</summary>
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
