"use client";

import { useEffect, useState } from "react";
import { AutoFieldFrame, useAutosave } from "@/components/autosave";
import { Button, DatePicker, Field, NumberInput, PageBody, Pill, Section, Switch, inputClass, textareaClass, toast, useConfirm } from "@/components/ui";
import { PendingProgress } from "@/components/progress";
import { dataRpc, day, Loading, LoadError, num, RunningJobs, useData, useDataJobs, useStart, when } from "../data-ui";

// Admin › Data › Privacy: the suppression list, erasure requests with proof
// across every layer, a licence per source with an end date, retention
// rules, the region-blocking rule and the audit log of data actions.

type Supp = { value: string; reason: string | null; source: string; created_at: string; workspace_name: string | null; created_by_email: string | null };
type Erasure = { id: string; email_masked: string; requested_by: string | null; requested_at: string | null; note: string | null; removed: Record<string, number>; handled_at: string; handled_by_email: string | null };
type Licence = { source: string; licence: string | null; ends_on: string | null; remove_on_expiry: boolean; reminded_at: string | null; expired_at: string | null; datasets: number; dataset_names: string[]; days_left: number | null };
type AuditRow = { id: number; created_at: string; action: string; target_type: string | null; target_id: string | null; details: Record<string, unknown>; actor_email: string | null };

const SOURCE: Record<string, string> = { admin: "Added by staff", opt_out: "Opted out", bounce: "Bounced" };
const LAYERS: [string, string][] = [
  ["directory", "Directory"],
  ["database_copies", "Database copies"],
  ["source_rows", "Source rows"],
  ["trash", "Trash"],
  ["backups", "Backups"],
  ["rejects", "Rejects files"],
  ["exports", "Exports"],
];

const err = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function PrivacyPanel() {
  const { jobs, kick } = useDataJobs();
  return (
    <PageBody width="dashboard">
      <RunningJobs jobs={jobs} kick={kick} filter={(j) => ["data_retention", "data_licence_remove", "directory_delete"].includes(j.kind)} />
      <Suppressions />
      <Erasures />
      <Licences />
      <Retention kick={kick} />
      <Regions />
      <AuditLog />
    </PageBody>
  );
}

function Suppressions() {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const { data, error, reload } = useData<{ total: number; rows: Supp[] }>("climbos_data_suppressions", { q: query || null });
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [list, setList] = useState("");
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ value: string; reason: string } | null>(null);
  const act = async (tag: string, fn: () => Promise<void>) => {
    setBusy(tag);
    try {
      await fn();
      await reload();
    } catch (e) {
      toast("That didn't work", { description: err(e), tone: "error" });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Section title="Suppression list" description="Addresses and domains nobody in climbOS may contact or import. Checked on every search, add and send.">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-2 rounded-card border border-line p-4">
          <p className="text-ui font-medium">Add one</p>
          <input className={inputClass} value={value} onChange={(e) => setValue(e.target.value)} placeholder="name@company.com or company.com" aria-label="Address or domain" />
          <input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" aria-label="Reason" />
          <div>
            <Button
              variant="secondary"
              disabled={!value.trim()}
              pending={busy === "add"}
              onClick={() =>
                act("add", async () => {
                  await dataRpc("climbos_data_suppression_add", { value, reason: reason || null });
                  setValue("");
                  setReason("");
                  toast("Added to the suppression list", { tone: "success" });
                })
              }
            >
              Add to the list
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-2 rounded-card border border-line p-4">
          <p className="text-ui font-medium">Import a list</p>
          <textarea className={textareaClass} rows={3} value={list} onChange={(e) => setList(e.target.value)} placeholder="One address or domain per line, or paste a CSV (first column)" aria-label="Addresses to import" />
          <div className="flex flex-wrap gap-2">
            <input className={`${inputClass} min-w-0 flex-1`} value={path} onChange={(e) => setPath(e.target.value)} placeholder="Or a file on this Mac" aria-label="File path" />
            <Button
              variant="secondary"
              onClick={async () => {
                try {
                  const r = await dataRpc<{ path: string | null }>("climbos_directory_pick_file");
                  if (r.path) setPath(r.path);
                } catch (e) {
                  toast("Type or paste the file's path instead", { description: err(e), tone: "error" });
                }
              }}
            >
              Choose…
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={!list.trim() && !path.trim()}
              pending={busy === "import"}
              onClick={() =>
                act("import", async () => {
                  const r = await dataRpc<{ added: number; already: number; invalid: number }>("climbos_data_suppression_import", path.trim() ? { path } : { text: list });
                  setList("");
                  setPath("");
                  toast(`Added ${num(r.added)}`, { description: `${num(r.already)} were on the list already, ${num(r.invalid)} weren't addresses or domains.`, tone: "success" });
                })
              }
            >
              Import
            </Button>
            <Button
              variant="ghost"
              pending={busy === "export"}
              onClick={() =>
                act("export", async () => {
                  const r = await dataRpc<{ path: string; rows: number }>("climbos_data_suppression_export");
                  toast(`Saved ${num(r.rows)} entries`, { description: r.path, tone: "success" });
                })
              }
            >
              Export to Downloads
            </Button>
          </div>
          {busy === "import" ? <PendingProgress pending stages={["Reading the list", "Adding to the suppression list"]} expectedMs={3000} /> : null}
        </div>
      </div>
      <input className={`${inputClass} max-w-sm`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the list" aria-label="Search the suppression list" />
      {error ? <LoadError message={error} retry={() => void reload()} /> : !data ? <Loading stages={["Reading the suppression list"]} /> : (
        <div className="rounded-card border border-line">
          <p className="border-b border-line bg-surface-2 px-4 py-2 text-meta font-medium text-fg-2">{num(data.total)} on the list{query ? ` · ${num(data.rows.length)} match` : ""}</p>
          {data.rows.length === 0 ? (
            <p className="px-4 py-6 text-center text-ui text-fg-2">{query ? "Nothing on the list matches." : "The list is empty."}</p>
          ) : (
            <ul className="divide-y divide-line">
              {data.rows.map((s) => (
                <li key={s.value} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="truncate text-ui font-medium">{s.value}</p>
                    <p className="truncate text-meta text-fg-2">
                      {SOURCE[s.source] ?? s.source}
                      {s.workspace_name ? ` in ${s.workspace_name}` : ""}
                      {s.created_by_email ? ` by ${s.created_by_email}` : ""} · {day(s.created_at)}
                      {s.reason ? ` · ${s.reason}` : ""}
                    </p>
                  </div>
                  {removing?.value === s.value ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <input className={`${inputClass} w-56`} autoFocus value={removing.reason} onChange={(e) => setRemoving({ value: s.value, reason: e.target.value })} placeholder="Why it comes off the list" aria-label="Reason for removing" />
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={!removing.reason.trim()}
                        pending={busy === `rm:${s.value}`}
                        onClick={() =>
                          act(`rm:${s.value}`, async () => {
                            await dataRpc("climbos_data_suppression_remove", { value: s.value, reason: removing.reason });
                            setRemoving(null);
                          })
                        }
                      >
                        Remove
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setRemoving(null)}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button variant="ghost" size="sm" onClick={() => setRemoving({ value: s.value, reason: "" })}>
                      Remove…
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  );
}

function Erasures() {
  const { data, error, reload } = useData<Erasure[]>("climbos_data_erasures");
  const confirm = useConfirm();
  const [email, setEmail] = useState("");
  const [by, setBy] = useState("");
  const [at, setAt] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const erase = async () => {
    const ok = await confirm({
      title: `Erase ${email.trim()} everywhere?`,
      body: "They're removed from the directory, its database copies, source rows, the trash, backups, rejects files and exports on this Mac, and go on the suppression list. This can't be undone.",
      confirmLabel: "Erase everywhere",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await dataRpc<{ layers: Record<string, number> }>("climbos_data_erase", { email: email.trim(), requested_by: by || null, requested_at: at || null, note: note || null });
      const total = Object.values(r.layers).reduce((s, n) => s + n, 0);
      toast(`Erased ${num(total)} record${total === 1 ? "" : "s"}`, { description: "Logged below with the count from each layer.", tone: "success" });
      setEmail("");
      setBy("");
      setAt("");
      setNote("");
      await reload();
    } catch (e) {
      toast("Couldn't erase", { description: err(e), tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Erasure requests" description="Remove a person from every layer and keep proof of what was removed.">
      <div className="grid gap-3 rounded-card border border-line p-4 md:grid-cols-2">
        <Field label="Their email">
          <input className={inputClass} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" />
        </Field>
        <Field label="Who asked (optional)">
          <input className={inputClass} value={by} onChange={(e) => setBy(e.target.value)} placeholder="The person, by email" />
        </Field>
        <Field label="When they asked (optional)">
          <DatePicker value={at} onValueChange={setAt} clearable aria-label="When they asked" />
        </Field>
        <Field label="Note (optional)">
          <input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ticket or reference" />
        </Field>
        <div className="md:col-span-2">
          <Button variant="danger" disabled={!email.trim()} pending={busy} onClick={() => void erase()}>
            Erase everywhere…
          </Button>
        </div>
        {busy ? (
          <div className="md:col-span-2">
            <PendingProgress pending stages={["Removing from the directory", "Removing from source rows and the trash", "Removing from backups and exports", "Logging the request"]} expectedMs={6000} />
          </div>
        ) : null}
      </div>
      {error ? <LoadError message={error} retry={() => void reload()} /> : !data ? <Loading stages={["Reading the erasure log"]} /> : data.length === 0 ? (
        <p className="text-ui text-fg-2">No erasure requests yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-card border border-line">
          {data.map((e) => (
            <li key={e.id} className="flex flex-col gap-1 px-4 py-3">
              <p className="text-ui font-medium">
                {e.email_masked}
                <span className="font-normal text-fg-2">
                  {" "}
                  · asked {e.requested_by ? `by ${e.requested_by}` : ""}{e.requested_at ? ` on ${day(e.requested_at)}` : ""} · erased {when(e.handled_at)}
                  {e.handled_by_email ? ` by ${e.handled_by_email}` : ""}
                </span>
              </p>
              <p className="tnum text-meta text-fg-2">{LAYERS.map(([k, label]) => `${label} ${num(Number(e.removed[k] ?? 0))}`).join(" · ")}</p>
              {e.note ? <p className="text-meta text-fg-2">{e.note}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function LicenceRow({ l }: { l: Licence }) {
  const [state, setState] = useState({ licence: l.licence ?? "", ends_on: l.ends_on ?? "", remove_on_expiry: l.remove_on_expiry });
  const auto = useAutosave({
    initial: state,
    save: async (v) => {
      try {
        await dataRpc("climbos_data_licence_save", { source: l.source, licence: v.licence || null, ends_on: v.ends_on || null, remove_on_expiry: v.remove_on_expiry });
        return { ok: true };
      } catch (e) {
        return { error: err(e) };
      }
    },
  });
  const set = (patch: Partial<typeof state>, now = false) => {
    const next = { ...state, ...patch };
    setState(next);
    auto.change(next);
    if (now) void auto.flush();
  };
  const tone = l.expired_at ? "bad" : l.days_left !== null && l.days_left <= 14 ? "warn" : "neutral";
  return (
    <li className="flex flex-col gap-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-ui font-medium">{l.source}</p>
        {l.expired_at ? <Pill tone="bad">Ended, data removed</Pill> : l.days_left !== null ? <Pill tone={tone}>{l.days_left < 0 ? "Ended" : `${l.days_left} days left`}</Pill> : <Pill>No end date</Pill>}
        <span className="text-meta text-fg-2">{num(l.datasets)} dataset{l.datasets === 1 ? "" : "s"}</span>
      </div>
      <AutoFieldFrame label="Licence" state={auto.state} onRetry={() => void auto.retry()}>
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_200px]">
          <input className={inputClass} value={state.licence} onChange={(e) => set({ licence: e.target.value })} onBlur={() => void auto.flush()} placeholder="Terms the data is held under" aria-label={`Licence for ${l.source}`} />
          <DatePicker value={state.ends_on} onValueChange={(v) => set({ ends_on: v }, true)} clearable placeholder="Ends on" aria-label={`Licence end date for ${l.source}`} />
        </div>
      </AutoFieldFrame>
      <Switch
        checked={state.remove_on_expiry}
        onCheckedChange={(c) => set({ remove_on_expiry: c }, true)}
        label="Remove this source's data when the licence ends"
        description="Owners and Admins get a reminder 14 days before either way."
      />
    </li>
  );
}

function Licences() {
  const { data, error, reload } = useData<Licence[]>("climbos_data_licences");
  return (
    <Section title="Licences" description="The licence each source's data is held under, and when it ends.">
      {error ? <LoadError message={error} retry={() => void reload()} /> : !data ? <Loading stages={["Reading sources and licences"]} /> : data.length === 0 ? (
        <p className="text-ui text-fg-2">No sources yet. Give a source when importing a dataset.</p>
      ) : (
        <ul className="divide-y divide-line rounded-card border border-line">
          {data.map((l) => (
            <LicenceRow key={l.source} l={l} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function Days({ label, hint, initial, field }: { label: string; hint: string; initial: number; field: "rejects_days" | "job_logs_days" }) {
  const [v, setV] = useState<number | null>(initial);
  const auto = useAutosave<number | null>({
    initial,
    validate: (n) => (n === null || n < 1 || n > 3650 ? "Choose between 1 and 3,650 days." : null),
    save: async (n) => {
      try {
        await dataRpc("climbos_data_retention_save", { [field]: n });
        return { ok: true };
      } catch (e) {
        return { error: err(e) };
      }
    },
  });
  return (
    <AutoFieldFrame label={label} hint={hint} state={auto.state} onRetry={() => void auto.retry()}>
      <NumberInput
        value={v}
        min={1}
        max={3650}
        onValueChange={(n) => {
          setV(n);
          auto.change(n);
        }}
        aria-label={label}
      />
    </AutoFieldFrame>
  );
}

function Retention({ kick }: { kick: () => void }) {
  const { data, error, reload } = useData<{ rejects_days: number; job_logs_days: number; trash_days: number }>("climbos_data_retention");
  const { start, busy } = useStart(kick);
  return (
    <Section
      title="Retention"
      description="How long climbOS keeps working files. Applied every day on the sending Mac."
      actions={
        <Button variant="ghost" size="sm" pending={busy === "climbos_data_retention_run"} onClick={() => void start("climbos_data_retention_run")}>
          Apply now
        </Button>
      }
    >
      {error ? <LoadError message={error} retry={() => void reload()} /> : !data ? <Loading stages={["Reading retention rules"]} /> : (
        <div className="grid gap-4 rounded-card border border-line p-4 md:grid-cols-3">
          <Days label="Rejects files" hint="Days to keep each import's rejected rows." initial={data.rejects_days} field="rejects_days" />
          <Days label="Job logs" hint="Days to keep finished data jobs." initial={data.job_logs_days} field="job_logs_days" />
          <div className="flex flex-col gap-1.5">
            <span className="text-ui font-medium">Trash</span>
            <p className="text-ui">{data.trash_days} days</p>
            <span className="text-meta text-fg-2">Owners can empty it early in Imports.</span>
          </div>
        </div>
      )}
    </Section>
  );
}

function Regions() {
  const { data, error, reload } = useData<{ blocked_countries: string[]; region_blocked_people: number; datasets: { name: string; keep_blocked: boolean; rows_blocked: number }[]; rule: string }>("climbos_data_regions");
  return (
    <Section title="Region blocking" description="UK, EU, EEA and Swiss people stay blocked until the legal review clears them.">
      {error ? <LoadError message={error} retry={() => void reload()} /> : !data ? <Loading stages={["Reading region rules"]} /> : (
        <div className="flex flex-col gap-3 rounded-card border border-line p-4">
          <p className="text-ui">{data.rule}</p>
          <p className="tnum text-meta text-fg-2">
            {num(data.region_blocked_people)} people blocked now · countries: {data.blocked_countries.join(", ")}
          </p>
          {data.datasets.length ? (
            <ul className="divide-y divide-line border-t border-line">
              {data.datasets.map((d) => (
                <li key={d.name} className="flex items-center justify-between gap-3 py-2 text-ui">
                  <span className="truncate">{d.name}</span>
                  <span className="tnum shrink-0 text-meta text-fg-2">
                    {num(d.rows_blocked)} blocked · {d.keep_blocked ? "kept, never shown" : "not stored"}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </Section>
  );
}

function AuditLog() {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [more, setMore] = useState<AuditRow[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setMore([]);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const { data, error, reload } = useData<AuditRow[]>("climbos_data_audit", { q: query || null });
  const all = [...(data ?? []), ...more];
  return (
    <Section title="Audit log" description="Every data action: imports, deletions, restores, exports, erasures and list changes.">
      <input className={`${inputClass} max-w-sm`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by action, person or target" aria-label="Search the audit log" />
      {error ? <LoadError message={error} retry={() => void reload()} /> : !data ? <Loading stages={["Reading the audit log"]} /> : all.length === 0 ? (
        <p className="text-ui text-fg-2">Nothing logged yet.</p>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-card border border-line">
            {all.map((r) => (
              <li key={r.id} className="flex flex-col gap-0.5 px-4 py-2.5">
                <p className="text-ui">
                  <span className="font-medium">{r.action.replace(/^admin\./, "").replace(/_/g, " ")}</span>
                  <span className="text-fg-2"> · {when(r.created_at)} · {r.actor_email ?? "climbOS"}</span>
                </p>
                <p className="truncate text-meta text-fg-2">
                  {r.target_type ? `${r.target_type.replace(/_/g, " ")} ${r.target_id ?? ""}` : ""}
                  {Object.keys(r.details ?? {}).length ? ` · ${Object.entries(r.details).slice(0, 6).map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(", ")}` : ""}
                </p>
              </li>
            ))}
          </ul>
          {all.length % 100 === 0 ? (
            <div>
              <Button
                variant="secondary"
                pending={loadingMore}
                onClick={async () => {
                  setLoadingMore(true);
                  try {
                    const next = await dataRpc<AuditRow[]>("climbos_data_audit", { q: query || null, before: all[all.length - 1]!.id });
                    setMore((m) => [...m, ...next]);
                  } finally {
                    setLoadingMore(false);
                  }
                }}
              >
                Load more
              </Button>
            </div>
          ) : null}
        </>
      )}
    </Section>
  );
}
