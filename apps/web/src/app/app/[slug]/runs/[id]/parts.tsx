"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { InputSpec } from "@climbos/runs";
import { answerRun, repeatWeekly, saveRunInputs, startRun, undoRun, uploadRunFile, type RunFormState } from "@/app/run-actions";
import { IconCheck, IconSpark } from "@/components/icons";
import { JobProgressPanel } from "@/components/progress";
import { inputClass, textareaClass } from "@/components/ui";
import { useJobRequest } from "@/lib/use-job-request";
import { IMPORT_ATTESTATION } from "@/lib/lead-import";
import { BudgetField, ChoiceGroup, ConfirmButton, CsvPicker, DateField, MultiChips, NumberField, Segmented, Tick } from "../controls";

const btn = {
  primary: "inline-flex h-8 items-center justify-center gap-1.5 rounded-[8px] bg-lime px-3 text-[13px] font-medium text-lime-ink shadow-xs hover:bg-lime-hover disabled:opacity-45",
  secondary: "inline-flex h-8 items-center justify-center gap-1.5 rounded-[8px] border border-line-2 bg-surface px-3 text-[13px] font-medium text-fg shadow-xs hover:bg-surface-2 disabled:opacity-45",
};

function Message({ state }: { state: RunFormState }) {
  if (state?.error) return <p role="alert" className="rounded-[8px] bg-red-soft px-3 py-2 text-[13px] text-red">{state.error}</p>;
  if (state?.ok && !state.requestId) return <p className="text-[13px] text-sage">{state.ok}</p>;
  return null;
}

/** Follows the run's job and refreshes the page when it ends (done, paused for input or failed). */
export function LiveProgress({ jobId, stages, title }: { jobId: string | null; stages: string[]; title: string }) {
  const job = useJobRequest(jobId);
  const router = useRouter();
  const ended = job.state === "done" || job.state === "failed";
  useEffect(() => {
    if (ended) router.refresh();
  }, [ended, router]);
  if (!jobId) return null;
  if (job.state === "done") return <p className="text-[13px] text-fg-3">Finishing up…</p>;
  return <JobProgressPanel job={job} title={title} stages={stages} />;
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export type ConnectLink = { label: string; href: string | null };

function Field({ spec, children }: { spec: InputSpec; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-[13px] font-medium">{spec.label}</span>
        {spec.guessed ? <span className="rounded-[6px] bg-amber-soft px-1.5 text-[11px] font-medium text-amber">Our guess: check it</span> : null}
      </div>
      {children}
      {spec.help ? <span className="text-xs text-fg-3">{spec.help}</span> : null}
    </div>
  );
}

function InputControl({ spec, value }: { spec: InputSpec; value: unknown }) {
  const name = `in:${spec.key}`;
  switch (spec.kind) {
    case "choice":
      return <ChoiceGroup name={name} label={spec.label} options={spec.options ?? []} value={typeof value === "string" ? value : (spec.options?.[0]?.value ?? "")} />;
    case "multi":
      return <MultiChips name={name} label={spec.label} options={spec.options ?? []} value={Array.isArray(value) ? value.map(String) : []} allowAdd={spec.allowAdd} max={spec.max} />;
    case "text":
      return <input name={name} defaultValue={typeof value === "string" ? value : ""} aria-label={spec.label} maxLength={300} className={`${inputClass} max-w-md`} />;
    case "longtext":
      return <textarea name={name} defaultValue={typeof value === "string" ? value : ""} aria-label={spec.label} maxLength={300} rows={2} className={`${textareaClass} max-w-xl`} />;
    case "number":
      return <NumberField name={name} label={spec.label} value={typeof value === "number" ? value : (spec.min ?? 0)} min={spec.min} max={spec.max} unit={spec.unit} />;
    case "budget":
      return <BudgetField name={name} label={spec.label} cents={typeof value === "number" ? value : null} currency={spec.currency ?? "USD"} />;
    case "date":
      return <DateField name={name} label={spec.label} value={typeof value === "string" ? value : ""} />;
    case "rows": {
      const v = (value && typeof value === "object" ? value : {}) as Record<string, string>;
      if (!spec.rows?.length) return null;
      return (
        <ul className="flex max-h-[420px] flex-col divide-y divide-line overflow-y-auto rounded-[10px] border border-line">
          {spec.rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2">
              <span className="min-w-0 flex-1 basis-52">
                <span className="block truncate text-[13px]">{r.label}</span>
                {r.detail ? <span className="block truncate text-xs text-fg-3">{r.detail}</span> : null}
              </span>
              {spec.rowKind === "date" ? (
                <DateField name={`row:${spec.key}:${r.id}`} label={`${spec.label}: ${r.label}`} value={v[r.id] ?? ""} />
              ) : (
                <Segmented name={`row:${spec.key}:${r.id}`} label={r.label} options={spec.rowOptions ?? []} value={v[r.id] ?? spec.rowOptions?.[spec.rowOptions.length - 1]?.value ?? ""} />
              )}
            </li>
          ))}
        </ul>
      );
    }
    default:
      return null;
  }
}

/** Runs of two or more number inputs become one group. */
function groupNumbers(specs: InputSpec[]): (InputSpec | InputSpec[])[] {
  const out: (InputSpec | InputSpec[])[] = [];
  for (const s of specs) {
    const last = out[out.length - 1];
    if (s.kind === "number" && Array.isArray(last)) last.push(s);
    else if (s.kind === "number") out.push([s]);
    else out.push(s);
  }
  return out.map((g) => (Array.isArray(g) && g.length === 1 ? g[0]! : g));
}

export function InputsForm({ slug, runId, specs, params }: { slug: string; runId: string; specs: InputSpec[]; params: Record<string, unknown> }) {
  const [state, action, pending] = useActionState<RunFormState, FormData>(saveRunInputs, undefined);
  const editable = specs.filter((s) => s.kind !== "file" && s.kind !== "connection");
  if (!editable.length) return null;
  return (
    <form action={action} noValidate className="flex flex-col gap-5">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="run" value={runId} />
      {groupNumbers(editable).map((g) =>
        Array.isArray(g) ? (
          // Short number fields side by side when there's room, stacked when narrow.
          <div key={g.map((s) => s.key).join("|")} className="grid gap-4 sm:grid-cols-2">
            {g.map((s) => (
              <Field key={s.key} spec={s}>
                <InputControl spec={s} value={params[s.key]} />
              </Field>
            ))}
          </div>
        ) : (
          <Field key={g.key} spec={g}>
            <InputControl spec={g} value={params[g.key]} />
          </Field>
        ),
      )}
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <button type="submit" disabled={pending} className={btn.secondary}>
          {pending ? "Updating…" : "Update the plan"}
        </button>
        <span className="text-xs text-fg-3">The numbers above change to match.</span>
      </div>
      <Message state={state} />
    </form>
  );
}

export function FileInput({ slug, runId, spec, current }: { slug: string; runId: string; spec: InputSpec; current: { filename: string; rows: number } | null }) {
  const [state, action, pending] = useActionState<RunFormState, FormData>(uploadRunFile, undefined);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  return (
    <form action={action} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="run" value={runId} />
      <input type="hidden" name="csv" value={file?.text ?? ""} />
      <input type="hidden" name="filename" value={file?.name ?? ""} />
      <Field spec={spec}>
        {current ? (
          <p className="flex items-center gap-1.5 text-[13px] text-sage">
            <IconCheck /> {current.filename}: {current.rows.toLocaleString("en-US")} {current.rows === 1 ? "person" : "people"} ready
          </p>
        ) : null}
        <CsvPicker onFile={setFile} label={current ? "Use another file" : "Choose your CSV"} />
      </Field>
      {file ? (
        <>
          <Tick name="attested">{IMPORT_ATTESTATION}</Tick>
          <div>
            <button type="submit" disabled={pending} className={btn.secondary}>
              {pending ? "Reading the file…" : "Use this file"}
            </button>
          </div>
        </>
      ) : null}
      <Message state={state} />
    </form>
  );
}

export function ConnectionInput({ spec, connected, links, canConnect }: { spec: InputSpec; connected: boolean; links: ConnectLink[]; canConnect: boolean }) {
  return (
    <Field spec={spec}>
      {connected ? (
        <p className="flex items-center gap-1.5 text-[13px] text-sage">
          <IconCheck /> Connected
        </p>
      ) : canConnect ? (
        <div className="flex flex-wrap gap-2">
          {links.map((l) =>
            l.href ? (
              <a key={l.label} href={l.href} className={btn.secondary}>
                {l.label}
              </a>
            ) : null,
          )}
        </div>
      ) : (
        <p className="text-[13px] text-amber">Ask the workspace owner to connect it. This run waits for it.</p>
      )}
    </Field>
  );
}

// ---------------------------------------------------------------------------
// Start, answer, undo, repeat
// ---------------------------------------------------------------------------

export function StartForm({ slug, runId, disabled, label, stages, title }: { slug: string; runId: string; disabled: boolean; label: string; stages: string[]; title: string }) {
  const [state, action, pending] = useActionState<RunFormState, FormData>(startRun, undefined);
  return (
    <div className="flex flex-col gap-3">
      {!state?.requestId ? (
        <form action={action}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="run" value={runId} />
          <button type="submit" disabled={disabled || pending} className={`${btn.primary} w-full`}>
            <IconSpark /> {pending ? "Starting…" : label}
          </button>
        </form>
      ) : null}
      <Message state={state} />
      <LiveProgress jobId={state?.requestId ?? null} stages={stages} title={title} />
    </div>
  );
}

export function AnswerForm({ slug, runId, spec, stages, title }: { slug: string; runId: string; spec: InputSpec; stages: string[]; title: string }) {
  const [state, action, pending] = useActionState<RunFormState, FormData>(answerRun, undefined);
  if (state?.requestId) return <LiveProgress jobId={state.requestId} stages={stages} title={title} />;
  return (
    <form action={action} noValidate className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="run" value={runId} />
      <Field spec={{ ...spec, guessed: false }}>
        <InputControl spec={spec} value={spec.value} />
      </Field>
      <div>
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Carrying on…" : "Carry on"}
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

export function UndoForm({ slug, runId, reversible, kept }: { slug: string; runId: string; reversible: number; kept: number }) {
  const [state, action, pending] = useActionState<RunFormState, FormData>(undoRun, undefined);
  const ref = useRef<HTMLFormElement>(null);
  return (
    <form ref={ref} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="run" value={runId} />
      <ConfirmButton
        danger
        disabled={pending}
        label={pending ? "Undoing…" : "Undo this run"}
        title="Undo this run?"
        confirm="Undo"
        onConfirm={() => ref.current?.requestSubmit()}
        body={
          <>
            climbOS removes the {reversible} {reversible === 1 ? "thing" : "things"} this run made: lists, companies, pipeline cards, drafts and requests waiting for approval, partners and referral codes. Cards it moved go back.
            {kept ? ` ${kept} ${kept === 1 ? "thing can't" : "things can't"} be undone (already sent or merged) and stay as they are.` : ""}
          </>
        }
      />
      <Message state={state} />
    </form>
  );
}

export function RepeatForm({ slug, runId }: { slug: string; runId: string }) {
  const [state, action, pending] = useActionState<RunFormState, FormData>(repeatWeekly, undefined);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="run" value={runId} />
      <button type="submit" disabled={pending} className={btn.secondary}>
        {pending ? "Setting it up…" : "Do this every week"}
      </button>
      {state?.error ? <p className="text-xs text-red">{state.error}</p> : state?.ok ? <p className="text-xs text-sage">{state.ok}</p> : null}
    </form>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
      className={btn.secondary}
    >
      {done ? "Copied" : label}
    </button>
  );
}
