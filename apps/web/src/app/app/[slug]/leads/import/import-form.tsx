"use client";

import { useState } from "react";
import { COMPANY_FIELDS, PEOPLE_FIELDS, guessMapping, parseCsv, type ColumnMapping, type ImportKind } from "@climbos/leads/csv";
import { importCsv, type ImportState } from "@/app/leads-enrich-actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Checkbox, Disclosure, FileDrop, Radio, RadioGroup, Segmented, Select } from "@/components/ui";
import { IMPORT_ATTESTATION } from "@/lib/lead-import";
import type { Member } from "@/lib/lead-marks";
import { ImportJob } from "./import-job";

/** The website's server takes files under 900 KB; the Mac app has no cap (gap G15: big files import in parts). */
const MAX_CHARS = process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1" ? Number.POSITIVE_INFINITY : 950_000;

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

/** Owner choices: "No owner" (the default), me, then each teammate. */
export function ownerOptions(me: string | null, members: Member[]): { value: string; label: string }[] {
  const mine = members.find((m) => m.id === me);
  return [
    { value: "", label: "No owner" },
    ...(mine ? [{ value: mine.id, label: `Me (${mine.name})` }] : []),
    ...members.filter((m) => m.id !== me).map((m) => ({ value: m.id, label: m.name })),
  ];
}

export function ImportForm({ slug, me = null, members = [] }: { slug: string; me?: string | null; members?: Member[] }) {
  const { state, form } = useActionForm<ImportState>(importCsv);
  const [kind, setKind] = useState<ImportKind>("companies");
  const [file, setFile] = useState<{ name: string; text: string; rows: string[][] } | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [error, setError] = useState<string | null>(null);
  const [contactKind, setContactKind] = useState<"business" | "consumer">("business");
  const [attested, setAttested] = useState(false);
  const [owner, setOwner] = useState("");
  // Bumped to remount the file drop, so it forgets the file once it's imported.
  const [dropKey, setDropKey] = useState(0);
  // After a successful import, clear the file and its column table so they can't be imported twice by accident.
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state && !("error" in state && state.error)) {
      setFile(null);
      setMapping({});
      setAttested(false);
      setDropKey((n) => n + 1);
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
    <form {...form} className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="csv" value={file?.text ?? ""} />
      <input type="hidden" name="filename" value={file?.name ?? ""} />
      <input type="hidden" name="mapping" value={JSON.stringify(mapping)} />

      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          aria-label="What the file holds"
          value={kind}
          onValueChange={(v) => {
            const k = v as ImportKind;
            setKind(k);
            if (file) setMapping(guessMapping(file.rows[0]!, k));
          }}
          options={[
            { value: "companies", label: "Companies" },
            { value: "people", label: "People" },
          ]}
        />
        <FileDrop
          key={dropKey}
          compact
          accept=".csv,text/csv"
          typeHint="CSV"
          buttonLabel="Choose CSV file"
          onFiles={(files) => choose(files[0])}
          className="min-w-64 flex-1"
        />
      </div>
      {error ? <p className="text-meta text-red">{error}</p> : null}

      {file ? (
        <div className="flex flex-col gap-3">
          <p className="text-meta text-fg-2">Match each column to a field. Columns left on &quot;Skip&quot; aren&apos;t imported.</p>
          <div className="overflow-x-auto rounded-card border border-line">
            <table className="w-full min-w-[560px] text-ui">
              <thead>
                <tr className="border-b border-line text-left text-meta text-fg-2">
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
                      <Select
                        aria-label={`Field for ${h || `column ${i + 1}`}`}
                        value={mapping[i] ?? ""}
                        onValueChange={(v) => {
                          setMapping((m) => {
                            const next: ColumnMapping = {};
                            for (const [k, f] of Object.entries(m)) if (Number(k) !== i && f !== v) next[Number(k)] = f;
                            if (v) next[i] = v;
                            return next;
                          });
                        }}
                        options={[{ value: "", label: "Skip" }, ...fields.map((f) => ({ value: f, label: FIELD_LABEL[f] ?? f }))]}
                      />
                    </td>
                    <td className="max-w-64 truncate px-3 py-2 text-meta text-fg-2">{file.rows.slice(1, 4).map((r) => r[i]).filter(Boolean).join(" · ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {kind === "people" ? (
            <>
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-1 text-meta font-medium text-fg-2">Who are these people?</legend>
                <RadioGroup
                  name="contact_kind"
                  value={contactKind}
                  onValueChange={(v) => setContactKind(v as "business" | "consumer")}
                  className="gap-1.5"
                >
                  {([
                    ["business", "People at businesses", "You'll contact them about their work."],
                    ["consumer", "Consumers", "Members of the public, such as your customers or newsletter subscribers."],
                  ] as const).map(([value, label, hint]) => (
                    <Radio key={value} value={value} label={label} description={hint} />
                  ))}
                </RadioGroup>
                <p className="text-meta text-fg-2">Anyone with a personal email address (like Gmail or Outlook) is saved as a consumer.</p>
              </fieldset>
              <p className={`rounded-chip px-3 py-2 text-meta ${consentMapped ? "bg-hover text-fg-2" : "bg-amber-soft text-amber"}`}>
                {consentMapped
                  ? "Consent is taken from your Consent column only where it clearly says opted in, legitimate interest or customer, and only if you tick the box below. Anything else is recorded as no consent."
                  : "No consent column: everyone imported is recorded with no consent. They can't join email journeys until they opt in."}
              </p>
              {askAttestation ? (
                <label className="flex items-start gap-2 rounded-chip border border-line p-3 text-ui">
                  <Checkbox name="attested" checked={attested} onCheckedChange={setAttested} className="mt-0.5" />
                  <span>
                    {IMPORT_ATTESTATION}
                    <span className="block text-meta text-fg-2">
                      {contactKind === "consumer"
                        ? "Needed to import consumers. We keep a record of this with the import."
                        : "If you don't tick this, people are imported with no consent and can't get marketing emails until they opt in. We keep a record of this with the import."}
                    </span>
                  </span>
                </label>
              ) : null}
            </>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="import-owner" className="text-meta font-medium text-fg-2">
              Owner
            </label>
            <Select id="import-owner" name="owner" value={owner} onValueChange={setOwner} options={ownerOptions(me, members)} className="max-w-72" />
            <p className="text-meta text-fg-2">{kind === "people" ? "Set on the people and companies this adds." : "Set on the companies this adds."} Ones already in your leads keep theirs.</p>
          </div>
          <div className="flex items-center gap-3">
            <SubmitButton pendingLabel="Importing…">{`Import ${kind}`}</SubmitButton>
            <span className="text-meta text-fg-2">{file.name}</span>
          </div>
        </div>
      ) : null}

      <FormMessage state={{ error: state?.error }} />
      {state?.ok ? (
        <div className="flex flex-col gap-1 rounded-card border border-line p-3 text-ui">
          <p className="text-sage">{state.ok}{kind === "people" && state.withConsent !== undefined ? ` ${state.withConsent} with consent stated in the file; the rest have none.` : ""}</p>
          {state.consentDropped ? (
            <p className="text-meta text-amber">
              {plural(state.consentDropped, "person was", "people were")} imported without consent, because the box confirming you have permission to contact them wasn&apos;t ticked.
            </p>
          ) : null}
          {state.freeMailConsumers ? (
            <p className="text-meta text-fg-2">{plural(state.freeMailConsumers, "person has", "people have")} a personal email address, so they were saved as consumers.</p>
          ) : null}
          {state.requestId ? <ImportJob key={state.requestId} requestId={state.requestId} /> : null}
          {state.skipped?.length ? (
            <Disclosure summary={`${state.skipped.length} ${state.skipped.length === 1 ? "row" : "rows"} skipped`} summaryClassName="text-meta text-fg-2">
              <ul className="mt-1 flex flex-col gap-0.5 text-meta text-fg-2">
                {state.skipped.map((s, i) => (
                  <li key={i}>{s.line ? `Line ${s.line}: ` : ""}{s.reason}</li>
                ))}
              </ul>
            </Disclosure>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
