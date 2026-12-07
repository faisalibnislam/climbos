"use client";

import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { FormState } from "@/app/actions";
import { eraseDirectoryPerson, saveDirectorySettings } from "@/app/admin-directory-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { PendingProgress } from "@/components/progress";
import { Button, ErrorText, Field, inputClass, NumberInput, Switch, useConfirm } from "@/components/ui";
import type { SaveResult } from "@/lib/autosave";
import { ActionForm } from "../action-form";
import { REBUILD_STAGES } from "./jobs";
import { LiveDirectoryJob } from "./live-job";
import { localRpc } from "./local-file";
import { asOfLabel } from "./dataset-as-of";

/** "7 Dec 2026" for a stored day. */
const dayLabel = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};

// Admin › Directory › Settings: who sees the Directory, which source wins (each number saves itself, like the
// rest of Settings), Rebuild as its own confirmed action with a bar (it's heavy), and Erase a person.

const asResult = (r: FormState): SaveResult => (r?.error ? { error: r.error } : { ok: true });

/** Customers see the Directory tab, and the monthly limit per workspace. Platform owners change them; both save themselves. */
export function DirectoryAccess({ owner, enabled: enabled0, cap: cap0 }: { owner: boolean; enabled: boolean; cap: number | null }) {
  const id = useId();
  const [enabled, setEnabled] = useState(enabled0);
  const [cap, setCap] = useState<number | null>(cap0);
  const save = (v: { enabled: boolean; cap: number | null }) => {
    const fd = new FormData();
    if (v.enabled) fd.set("enabled", "on");
    fd.set("monthly_cap", v.cap === null ? "" : String(v.cap));
    return saveDirectorySettings(undefined, fd).then(asResult);
  };
  const auto = useAutosave({
    initial: { enabled: enabled0, cap: cap0 },
    save,
    equals: (a, b) => a.enabled === b.enabled && a.cap === b.cap,
    validate: (v) => (v.cap !== null && (!Number.isInteger(v.cap) || v.cap < 0) ? "A whole number, or empty for no limit." : null),
  });
  const invalid = auto.state.status === "invalid" ? auto.state.message : null;

  return (
    <section className="flex min-w-0 flex-col rounded-card border border-line bg-surface" aria-labelledby={`${id}-title`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-4 py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={`${id}-title`} className="text-section-title">
            Who sees the Directory
          </h2>
          <p className="truncate text-meta text-fg-2">Nobody in the EU, EEA, UK or Switzerland is ever shown.</p>
        </div>
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </div>
      <div className="grid gap-4 p-4 md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Switch
            checked={enabled}
            disabled={!owner}
            onCheckedChange={(on) => {
              setEnabled(on);
              void auto.commit({ enabled: on, cap });
            }}
            label="Customers see the Directory tab"
            description="Workspaces can search the Directory and add people to their leads."
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={`${id}-cap`} className="text-ui font-medium text-fg">
            People a workspace may add each month
          </label>
          <NumberInput
            id={`${id}-cap`}
            min={0}
            value={cap}
            placeholder="No limit"
            disabled={!owner}
            onValueChange={(v) => {
              setCap(v);
              auto.change({ enabled, cap: v });
            }}
            className="max-w-48"
          />
          {invalid ? (
            <span role="alert" className="text-xs text-red">
              {invalid}
            </span>
          ) : (
            <span className="text-xs text-fg-2">{owner ? "Leave empty for no limit (the default)." : "Only an Owner or Admin can change these."}</span>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * A source's trust. Datasets also carry their age (G19: trust halves every 3 years of the dataset's own "Data as of"
 * date, counted to the day the Directory was last rebuilt): the trust the merge uses, the date, its age in years and
 * the factor. Without a date a dataset keeps its trust.
 */
type TrustSource = {
  source: string;
  label: string;
  trust: number;
  effective?: number;
  date_known?: boolean;
  day?: string | null;
  age_years?: number | null;
  age_factor?: number;
};
type TrustInfo = {
  sources: TrustSource[];
  pending?: { trust_changed: boolean; as_of_changed?: boolean; people_changed: boolean };
  age_day?: string;
  half_life_years?: number;
  rebuild_job?: string | null;
};

/** A dataset's trust after its age, rounded to thousandths as the merge does. */
export const agedTrust = (trust: number, factor: number) => Math.round(trust * factor * 1000) / 1000;

/** "28.3", "50": a trust after age, to one decimal. */
const trustText = (v: number) => (Number.isInteger(v) ? String(v) : v.toLocaleString("en-GB", { maximumFractionDigits: 1 }));

/** "8.5 years", "1 year", "under a month": a dataset's age. */
export function ageText(years: number): string {
  if (years < 0.1) return "Under a month";
  if (years === 1) return "1 year";
  return `${years.toLocaleString("en-GB", { maximumFractionDigits: 1 })} years`;
}

/** The built-in sources: a plain name and one line on what each one is. Datasets get their own rows. */
export const TRUST_SOURCES: Record<string, { label: string; description: string }> = {
  edit: { label: "Team edits", description: "Changes someone on the team made to a record by hand" },
  workspace: { label: "Fixes from workspaces", description: "Corrections made to a contact in a workspace's leads" },
  reacher: { label: "Mailbox checks (Reacher)", description: "An email's status from a live mailbox check" },
  email_check: { label: "Free email checks", description: "An email's status from its format, domain and mail server" },
  directory: { label: "Other records of the same person", description: "Values from another record merged into this one" },
  match: { label: "Automatic matching", description: "Values filled in when records were matched by email or LinkedIn" },
  dataset: { label: "Datasets (default)", description: "Any imported dataset without a number of its own" },
  site: { label: "Company websites", description: "Details read from the company's own website" },
  web_search: { label: "Web search", description: "LinkedIn profiles and details found with a web search" },
  from_email: { label: "Company domain from an email address", description: "The company's domain taken from a work email" },
  domain_guess: { label: "Name guessed from the domain", description: "A company name guessed from its domain when its website names nothing" },
};

const sourceText = (s: TrustSource) =>
  TRUST_SOURCES[s.source] ?? (s.source.startsWith("ds:") ? { label: s.label, description: "Imported dataset" } : { label: s.label, description: "" });

/** "Which source wins" as a table (source, what it is, trust 0–999), then Rebuild. */
export function TrustSettings({ owner }: { owner: boolean }) {
  const [info, setInfo] = useState<TrustInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  // Numbers typed since the ranking loaded, so a dataset's trust after age follows the cell.
  const [typed, setTyped] = useState<Record<string, number>>({});
  const load = useCallback(
    () =>
      localRpc<TrustInfo>("climbos_directory_trust")
        .then((r) => {
          // Sorted once, as loaded: a row doesn't jump while its number is being typed.
          setInfo({ ...r, sources: [...r.sources].sort((x, y) => y.trust - x.trust) });
          setTyped({});
          setError(null);
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "The ranking couldn't be loaded.")),
    [],
  );
  useEffect(() => void load(), [load]);

  return (
    <>
      <section className="flex min-w-0 flex-col rounded-card border border-line bg-surface" aria-labelledby="directory-trust">
        <div className="flex flex-col gap-0.5 border-b border-line px-4 py-3">
          <h2 id="directory-trust" className="text-section-title">
            Which source wins
          </h2>
          <p className="truncate text-meta text-fg-2">When sources disagree: a verified value, then the more trusted source (0–999), then the newer value.</p>
          <p className="truncate text-meta text-fg-2">A dataset's trust halves every {info?.half_life_years ?? 3} years of its data's age, from its "Data as of" date.</p>
        </div>
        <ErrorText>{error}</ErrorText>
        {info === null ? (
          error ? null : (
            <div className="p-4">
              <PendingProgress pending title="Loading the ranking" stages={["Reading each source's trust"]} expectedMs={800} />
            </div>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-ui">
              <thead className="bg-surface-2 text-left text-meta text-fg-2">
                <tr>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Source
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium max-md:hidden">
                    What it is
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium max-lg:hidden">
                    Data age
                  </th>
                  <th scope="col" className="w-44 px-4 py-2 text-right font-medium">
                    Trust
                  </th>
                </tr>
              </thead>
              <tbody>
                {info.sources.map((s) => {
                    const t = sourceText(s);
                    const dataset = s.source.startsWith("ds:") && s.effective !== undefined;
                    const age = dataset ? <DataAge s={s} /> : null;
                    return (
                      <tr key={s.source} className="border-t border-line">
                        <td className="px-4 py-2">
                          <span className="block font-medium">{t.label}</span>
                          {t.description ? <span className="block text-meta text-fg-2 md:hidden">{t.description}</span> : null}
                          {age ? <span className="block text-meta text-fg-2 lg:hidden">{age}</span> : null}
                        </td>
                        <td className="px-4 py-2 text-fg-2 max-md:hidden">{t.description}</td>
                        <td className="px-4 py-2 text-fg-2 max-lg:hidden">{age}</td>
                        <td className="px-4 py-2">
                          {owner ? (
                            <TrustCell
                              source={s.source}
                              label={t.label}
                              initial={s.trust}
                              onSaved={(v) => {
                                setChanged(true);
                                setTyped((m) => ({ ...m, [s.source]: v }));
                              }}
                            />
                          ) : (
                            <span className="block text-right tnum text-fg-2">{s.trust}</span>
                          )}
                          {dataset && s.date_known ? (
                            <span className="mt-0.5 block text-right text-meta tnum text-fg-2" data-testid={`effective-${s.source}`}>
                              Counts as {trustText(typed[s.source] !== undefined ? agedTrust(typed[s.source]!, s.age_factor ?? 1) : s.effective!)}
                            </span>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {info ? (
        <RebuildCard
          key={info.rebuild_job ?? "none"}
          owner={owner}
          due={changed || !!info.pending?.trust_changed}
          datesChanged={!changed && !!info.pending?.as_of_changed}
          ageDay={info.age_day ?? null}
          job={info.rebuild_job ?? null}
          onDone={() => (setChanged(false), void load())}
        />
      ) : null}
    </>
  );
}

/** A dataset's data age: "8.5 years · Jun 2018", or "Date unknown" (its trust doesn't age). */
function DataAge({ s }: { s: TrustSource }) {
  if (!s.date_known || !s.day) return <span title="Set its &quot;Data as of&quot; date in Datasets so its trust ages">Date unknown</span>;
  return (
    <span className="tnum">
      {ageText(s.age_years ?? 0)} · {asOfLabel(s.day)}
    </span>
  );
}

/** One source's trust: saves itself a moment after typing stops, without a rebuild. */
function TrustCell({ source, label, initial, onSaved }: { source: string; label: string; initial: number; onSaved: (v: number) => void }) {
  const [value, setValue] = useState<number | null>(initial);
  const auto = useAutosave<number | null>({
    initial,
    validate: (v) => (v === null || !Number.isInteger(v) || v < 0 || v > 999 ? "0 to 999" : null),
    save: async (v) => {
      await localRpc("climbos_directory_save_trust", { trust: { [source]: v }, rebuild: false });
      onSaved(v!);
      return { ok: true };
    },
  });
  const invalid = auto.state.status === "invalid" ? auto.state.message : null;
  return (
    <div className="flex items-center justify-end gap-2">
      {invalid ? (
        <span role="alert" className="text-xs text-red">
          {invalid}
        </span>
      ) : (
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      )}
      <NumberInput
        size="sm"
        className="w-20 shrink-0"
        min={0}
        max={999}
        value={value}
        onValueChange={(v) => {
          setValue(v);
          auto.change(v);
        }}
        aria-label={`Trust for ${label}`}
      />
    </div>
  );
}

/** Rebuilding every merged record is heavy, so it's its own action: a confirmation, then a job with its bar. */
export function RebuildCard({
  owner,
  due,
  datesChanged = false,
  ageDay = null,
  job: job0,
  onDone,
}: {
  owner: boolean;
  due: boolean;
  /** Of the change, a dataset's "Data as of" date (its trust's age) changed. */
  datesChanged?: boolean;
  /** The day datasets' ages are counted to (the last rebuild). */
  ageDay?: string | null;
  job: string | null;
  onDone: () => void;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [job, setJob] = useState<string | null>(job0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const start = async () => {
    const ok = await confirm({
      title: "Rebuild every merged record?",
      body: "Each person is merged again from their sources with the ranking above. It runs as a job on this Mac and can take several minutes for a large directory.",
      confirmLabel: "Rebuild",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await localRpc<{ job_id: string | null; note?: string }>("climbos_directory_rebuild");
      setJob(r.job_id);
      if (r.note) setNote(r.note);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The rebuild didn't start.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-4" aria-labelledby="directory-rebuild">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
          <h2 id="directory-rebuild" className="text-section-title">
            Rebuild merged records
          </h2>
          <p className="text-meta text-fg-2">
            {job
              ? "Rebuilding now. The Directory keeps working while it runs."
              : due
                ? datesChanged
                  ? "Data ages changed since the records were merged. New imports use them already; rebuild to apply them to everyone."
                  : "The ranking changed since the records were merged. New imports use it already; rebuild to apply it to everyone."
                : ageDay
                  ? `Every record is merged with the current ranking, with data ages counted to ${dayLabel(ageDay)}.`
                  : "Every record is merged with the current ranking."}
          </p>
        </div>
        {owner ? (
          <Button variant={due ? "primary" : "secondary"} pending={busy} disabled={!!job} onClick={() => void start()}>
            Rebuild…
          </Button>
        ) : null}
      </div>
      {job ? (
        <LiveDirectoryJob
          id={job}
          title="Rebuilding merged records"
          initial={{ stage: "Waiting to start" }}
          stages={REBUILD_STAGES}
          onEnd={(row) => {
            setJob(null);
            if (row?.status === "failed") setError(row.error ?? "The rebuild failed.");
            else setNote(typeof row?.progress?.detail === "string" ? row.progress.detail : "Rebuilt.");
            onDone();
          }}
        />
      ) : null}
      <ErrorText>{error}</ErrorText>
      {note ? (
        <p role="status" className="text-meta text-fg-2">
          {note}
        </p>
      ) : null}
    </section>
  );
}

/** Erase a person: a danger-zone card; climbOS's own dialog names the address and says it can't be undone. */
export function EraseCard() {
  const [email, setEmail] = useState("");
  const confirm = useMemo(
    () => ({
      title: email.trim() ? `Erase ${email.trim()}?` : "Erase this person?",
      body: "They're removed from every dataset and kept out of later imports and all climbOS outreach. Their address goes on the platform suppression list. This can't be undone.",
      confirmLabel: "Erase person",
      destructive: true,
    }),
    [email],
  );
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-card border border-red/30 bg-surface p-4" aria-labelledby="directory-erase">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 id="directory-erase" className="text-section-title text-red">
          Danger zone
        </h2>
        <p className="truncate text-meta text-fg-2">For when someone asks to be removed from the Directory.</p>
      </div>
      <ActionForm action={eraseDirectoryPerson} submit="Erase person" pending="Erasing…" variant="danger" confirm={confirm}>
        <Field label="Email of the person to erase">
          <input
            name="email"
            type="email"
            required
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={`${inputClass} max-w-md`}
            placeholder="name@company.com"
          />
        </Field>
      </ActionForm>
    </section>
  );
}
