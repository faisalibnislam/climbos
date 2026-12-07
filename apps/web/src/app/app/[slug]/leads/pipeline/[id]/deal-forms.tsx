"use client";

import { startTransition, useMemo, useOptimistic, useState } from "react";
import { deleteDeal, moveDealStage, setDealProbability, updateDeal } from "@/app/crm-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Combobox, DatePicker, ErrorText, Field, NumberInput, buttonClass, inputClass } from "@/components/ui";
import { DEFAULT_STAGES, type PipelineStage } from "../stages";
import { LostReasonDialog, type LostAnswer } from "../lost-reason";

export type DealValues = {
  id: string;
  title: string;
  value: string;
  company_id: string | null;
  contact_id: string | null;
  expected_close_on: string | null;
  next_step: string | null;
  /** False until the close-date columns are on this database. */
  hasPlanFields: boolean;
};

type Option = { id: string; name: string };
type Person = Option & { company_id: string | null };

export function EditDealForm({ slug, d, companies, people, symbol }: { slug: string; d: DealValues; companies: Option[]; people: Person[]; symbol: string }) {
  const { state, form } = useActionForm<FormState>(updateDeal);
  const [companyId, setCompanyId] = useState(d.company_id ?? "");
  // People at the chosen company first; everyone when no company is picked.
  const choices = useMemo(() => (companyId ? people.filter((p) => p.company_id === companyId || p.id === d.contact_id) : people), [companyId, people, d.contact_id]);
  const [contactId, setContactId] = useState(d.contact_id ?? "");
  // Like a native select, a person who drops out of the list (another company picked) is cleared.
  const contactShown = choices.some((p) => p.id === contactId) ? contactId : "";
  return (
    <form {...form} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={d.id} />
      <Field label="Deal name">
        <input name="title" required maxLength={200} defaultValue={d.title} className={inputClass} />
      </Field>
      <Field label={`Value (${symbol})`}>
        <input name="value" inputMode="decimal" defaultValue={d.value} placeholder="0" className={inputClass} />
      </Field>
      <Field label="Company">
        <Combobox
          name="company_id"
          value={companyId}
          onValueChange={setCompanyId}
          placeholder="No company"
          clearable
          options={companies.map((c) => ({ value: c.id, label: c.name }))}
        />
      </Field>
      <Field label="Person">
        <Combobox
          name="contact_id"
          value={contactShown}
          onValueChange={setContactId}
          placeholder="No one yet"
          clearable
          options={choices.map((p) => ({ value: p.id, label: p.name }))}
        />
      </Field>
      {d.hasPlanFields ? (
        <>
          <Field label="Expected close date">
            <DatePicker name="expected_close_on" defaultValue={d.expected_close_on ?? ""} clearable />
          </Field>
          <Field label="Next step" hint="What happens next, for example: send the quote on Friday.">
            <input name="next_step" maxLength={300} defaultValue={d.next_step ?? ""} className={inputClass} />
          </Field>
        </>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton>Save deal</SubmitButton>
        {state?.error ? <ErrorText>{state.error}</ErrorText> : state?.ok ? <span role="status" className="text-meta text-sage">{state.ok}</span> : null}
      </div>
    </form>
  );
}

/** "Delete deal" in the deal's header: asks first, then deletes it and goes back to the board. */
export function DeleteDealButton({ slug, id, title }: { slug: string; id: string; title: string }) {
  const confirm = useMemo(
    () => ({
      title: `Delete the deal "${title}"?`,
      body: "It goes to the Trash for 30 days with its notes. The company and people stay.",
      confirmLabel: "Delete deal",
      destructive: true,
    }),
    [title],
  );
  const { state, form } = useActionForm<FormState>(deleteDeal, { confirm });
  return (
    <form {...form} className="flex items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      {state?.error ? <ErrorText>{state.error}</ErrorText> : null}
      <SubmitButton variant="danger">Delete deal</SubmitButton>
    </form>
  );
}

/**
 * The deal's stage as a row of choices. A pick shows at once (optimistic) and
 * saves behind it; if saving fails, the old stage comes back with the reason.
 */
export function StagePicker({ slug, id, stage, title = "this deal", stages = DEFAULT_STAGES }: { slug: string; id: string; stage: string; title?: string; stages?: PipelineStage[] }) {
  const [shown, setShown] = useOptimistic(stage);
  const [error, setError] = useState<string | null>(null);
  // Moving to Lost asks why first (G13).
  const [losing, setLosing] = useState(false);
  const save = (next: string, lost?: LostAnswer) =>
    startTransition(async () => {
      setShown(next);
      const r = await moveDealStage(slug, id, next, lost);
      setError(r.error ?? null);
    });
  const pick = (next: string) => {
    if (next === shown) return;
    if (next === "lost") return setLosing(true);
    save(next);
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div role="radiogroup" aria-label="Deal stage" className="flex flex-wrap gap-1.5">
        {stages.map((s) => {
          const on = s.key === shown;
          return (
            <button
              key={s.key}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => pick(s.key)}
              className={on ? buttonClass("ghost", "md", "border border-leaf bg-lime-soft text-fg hover:bg-lime-soft") : buttonClass("secondary")}
            >
              {s.name}
            </button>
          );
        })}
      </div>
      {error ? <ErrorText>{error}</ErrorText> : null}
      <LostReasonDialog
        open={losing}
        title={title}
        onCancel={() => setLosing(false)}
        onAnswer={(a) => {
          setLosing(false);
          save("lost", a);
        }}
      />
    </div>
  );
}

/**
 * The deal's own chance of winning (deals.probability, G32), saved as you type. Blank uses its stage's chance; the
 * weighted forecast in Pipeline › Reports, Money and Forecast reads this first.
 */
export function DealProbability({ slug, id, probability, stageName, stageProbability }: { slug: string; id: string; probability: number | null; stageName: string; stageProbability: number }) {
  const [value, setValue] = useState<number | null>(probability);
  const saver = useAutosave<number | null>({
    initial: probability,
    validate: (v) => (v !== null && (v < 0 || v > 100) ? "Enter a chance from 0 to 100%." : null),
    save: async (v) => {
      const r = await setDealProbability(slug, id, v);
      return r.error ? { error: r.error } : { ok: true };
    },
    onExternalChange: setValue,
  });
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={`p-${id}`} className="text-ui font-medium">Chance of winning</label>
        <SaveStatus state={saver.state} onRetry={() => void saver.retry()} />
      </div>
      <div className="flex items-center gap-2">
        <NumberInput
          id={`p-${id}`}
          value={value}
          min={0}
          max={100}
          placeholder={String(stageProbability)}
          className="w-24"
          inputClassName="tnum"
          onValueChange={(v) => {
            setValue(v);
            saver.change(v);
          }}
        />
        <span className="text-ui text-fg-2">%</span>
      </div>
      <p className="text-meta text-fg-2">{value === null ? `Blank uses ${stageName}'s ${stageProbability}%.` : `Overrides ${stageName}'s ${stageProbability}%. Clear it to use the stage's.`}</p>
    </div>
  );
}
