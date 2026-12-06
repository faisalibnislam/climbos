"use client";

import { useId, useMemo, useRef, useState } from "react";
import { MAX_STEPS, MAX_TASK, OUTREACH_VARIABLES, TASK_STEP_KINDS, TASK_STEP_LABEL, isTaskStep, stepsProblem, waitLabel, type OutreachFooter, type TaskStepKind, type OutreachVars, type PersonalMessage } from "@climbos/leads/outreach";
import { preSendChecks, renderEmail, spintaxProblem, variantsOf, VARIANT_KEYS, type CampaignStep, type Variant, type VariantKey } from "@climbos/outreach";
import { saveSteps } from "@/app/outreach-campaign-actions";
import { Button, Card, DropdownMenu, MenuItem, NumberInput, Pill, Select, Switch, textareaClass, segmentItemClass, segmentListClass, segmentActiveClass } from "@/components/ui";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { VARIABLE_LABEL } from "./merge-tokens";
import { TokenField, type TokenFieldHandle } from "./token-field";
import { TemplateMenu, type OutreachTemplate } from "@/components/outreach/template-menu";

export type PreviewPerson = { id: string; label: string; vars: OutreachVars; message: PersonalMessage | null };
export type VariantResults = Record<number, { key: string; sent: number; replies: number; positive: number }[]>;

const FALLBACK: Record<string, string> = { first_name: "there", company: "your team", full_name: "there", city: "your area" };

/** Who the preview shows before anyone is in the campaign: a sample person, and someone with no details (the fallbacks). */
export const SAMPLE_PEOPLE: PreviewPerson[] = [
  {
    id: "sample",
    label: "Sample: Ada Lovelace",
    vars: { first_name: "Ada", last_name: "Lovelace", full_name: "Ada Lovelace", company: "Analytical Engines", title: "Head of Operations", website: "analyticalengines.example", city: "London" },
    message: null,
  },
  { id: "blank", label: "Someone with no details", vars: {}, message: null },
];

const STARTER: CampaignStep[] = [{ subject: "Quick question for {{company|your team}}", body: "Hi {{first_name|there}},\n\n" }];

type Field = { step: number; variant: VariantKey; part: "subject" | "body" };

/** The syntax Personalise puts in for a field, with its usual fallback. */
export const mergeTagFor = (v: string) => (FALLBACK[v] ? `{{${v}|${FALLBACK[v]}}}` : `{{${v}}}`);

/** The sequence: step cards with waits between them, versions A to E per step, a live preview. */
export function SequenceEditor({
  slug,
  id,
  initial,
  readOnly,
  people,
  footer,
  results,
  winners,
}: {
  slug: string;
  id: string;
  initial: CampaignStep[];
  readOnly: boolean;
  people: PreviewPerson[];
  footer: OutreachFooter;
  results: VariantResults;
  winners: Record<string, string | null>;
}) {
  const sampled = people.length === 0;
  const previewPeople = sampled ? SAMPLE_PEOPLE : people;
  const [steps, setSteps] = useState<CampaignStep[]>(initial.length ? initial : STARTER);
  const [active, setActive] = useState<Record<number, VariantKey>>({});
  const [personId, setPersonId] = useState(previewPeople[0]?.id ?? "");
  // The subject and message fields on screen, by "step-part", and the one last typed in.
  const fields = useRef(new Map<string, TokenFieldHandle>());
  const lastField = useRef<string | null>(null);
  const uid = useId();
  const auto = useAutosave<CampaignStep[]>({
    initial: initial.length ? initial : STARTER,
    delay: 1200,
    validate: (v) => stepsProblem(v) ?? v.filter((s) => !isTaskStep(s)).flatMap((s) => [s.subject ?? "", s.body, ...(s.variants ?? []).flatMap((x) => [x.subject ?? "", x.body])]).map(spintaxProblem).find(Boolean) ?? null,
    save: async (v) => {
      const r = await saveSteps(slug, id, v);
      return r.ok ? { ok: true } : { error: r.error };
    },
  });

  const update = (next: CampaignStep[]) => {
    setSteps(next);
    auto.change(next);
  };
  const variantOf = (n: number): VariantKey => active[n] ?? "A";

  const setText = (f: Field, value: string) => {
    const next = steps.map((s, i) => {
      if (i !== f.step) return s;
      if (f.variant === "A") return { ...s, [f.part]: value };
      return { ...s, variants: (s.variants ?? []).map((v) => (v.key === f.variant ? { ...v, [f.part]: value } : v)) };
    });
    update(next);
  };
  const textOf = (n: number, k: VariantKey, part: "subject" | "body") => {
    const s = steps[n]!;
    if (k === "A") return (part === "subject" ? s.subject : s.body) ?? "";
    const v = (s.variants ?? []).find((x) => x.key === k);
    return (part === "subject" ? v?.subject : v?.body) ?? "";
  };

  // Personalise puts the field where the person was last typing in this step, or at the end of its message.
  const insert = (n: number, tag: string) => {
    if (readOnly) return;
    const key = lastField.current?.startsWith(`${n}-`) ? lastField.current : `${n}-body`;
    fields.current.get(key)?.insert(tag);
  };
  // A template (G25): an email replaces this version's subject (when it has one) and message; a snippet goes where
  // the person was typing.
  const applyTemplate = (n: number, k: VariantKey, t: OutreachTemplate) => {
    if (readOnly) return;
    if (t.kind === "snippet") return insert(n, t.body);
    const subject = t.subject?.trim() ? t.subject : null;
    update(
      steps.map((s, i) => {
        if (i !== n) return s;
        if (k === "A") return { ...s, body: t.body, ...(subject ? { subject } : {}) };
        return { ...s, variants: (s.variants ?? []).map((v) => (v.key === k ? { ...v, body: t.body, ...(subject ? { subject } : {}) } : v)) };
      }),
    );
  };
  const bind = (key: string) => (h: TokenFieldHandle | null) => {
    if (h) fields.current.set(key, h);
    else fields.current.delete(key);
  };

  const addVariant = (n: number) => {
    const s = steps[n]!;
    const used = new Set(["A", ...(s.variants ?? []).map((v) => v.key)]);
    const key = VARIANT_KEYS.find((k) => !used.has(k)) as Variant["key"] | undefined;
    if (!key) return;
    update(steps.map((x, i) => (i === n ? { ...x, variants: [...(x.variants ?? []), { key, subject: null, body: x.body }] } : x)));
    setActive({ ...active, [n]: key });
  };
  const removeVariant = (n: number, key: VariantKey) => {
    update(steps.map((x, i) => (i === n ? { ...x, variants: (x.variants ?? []).filter((v) => v.key !== key) } : x)));
    setActive({ ...active, [n]: "A" });
  };
  const setShare = (n: number, key: VariantKey, weight: number | null) => {
    update(
      steps.map((x, i) => {
        if (i !== n) return x;
        if (key === "A") return { ...x, weight };
        return { ...x, variants: (x.variants ?? []).map((v) => (v.key === key ? { ...v, weight } : v)) };
      }),
    );
  };

  const person = previewPeople.find((p) => p.id === personId) ?? null;
  const unsubscribeUrl = "https://climbos.app/u/preview";
  const previewFooter = { senderName: footer.senderName || "Your name", postalAddress: footer.postalAddress || "Your postal address (add it in Business profile)" };
  const rendered = useMemo(
    () =>
      steps.map((_, n) =>
        renderEmail({ steps, message: person?.message ?? null, step: n, variant: variantOf(n), vars: person?.vars ?? {}, footer: previewFooter, seed: person?.id ?? "preview", unsubscribeUrl }),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [steps, active, person, footer.senderName, footer.postalAddress],
  );

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-ui text-fg-2">
            {readOnly ? "The approved emails." : "Your changes save as you type. Click a blue field to change it."}
          </p>
          {!readOnly ? <SaveStatus state={auto.state} onRetry={() => void auto.retry()} /> : null}
        </div>
        {auto.state.status === "invalid" ? (
          <p role="alert" className="mb-3 rounded-control bg-red-soft px-3 py-2 text-ui text-red">
            {auto.state.message}
          </p>
        ) : null}
        {steps.map((s, n) => {
          const vs = variantsOf(s);
          const k = variantOf(n);
          const r = rendered[n];
          const checks = r && !("missing" in r) ? preSendChecks({ subject: r.subject, body: r.body, first: n === 0, postalAddress: previewFooter.postalAddress, unsubscribeUrl }).filter((c) => c.level === "warn") : [];
          const res = results[n] ?? [];
          const best = res.length > 1 ? res.reduce((x, y) => (y.sent && y.replies / y.sent > (x.sent ? x.replies / x.sent : 0) ? y : x)) : null;
          const wait =
            n > 0 ? (
                <div className="flex items-center gap-3 py-2 pl-6">
                  <span aria-hidden className="h-8 w-px bg-line-3" />
                  <div className="flex flex-wrap items-center gap-2 text-ui text-fg-2">
                    <span>Wait</span>
                    <NumberInput
                      aria-label={`Days to wait before step ${n + 1}`}
                      value={s.delay_days ?? 3}
                      min={1}
                      max={30}
                      size="sm"
                      disabled={readOnly}
                      className="w-20"
                      onValueChange={(v) => update(steps.map((x, i) => (i === n ? { ...x, delay_days: v ?? 3 } : x)))}
                    />
                    <Switch
                      checked={s.business_days !== false}
                      disabled={readOnly}
                      onCheckedChange={(v) => update(steps.map((x, i) => (i === n ? { ...x, business_days: v } : x)))}
                      label="Working days only"
                    />
                    <span className="text-xs">({waitLabel(s)}, if they haven&apos;t replied)</span>
                  </div>
                </div>
            ) : null;
          if (isTaskStep(s))
            return (
              <div key={n} className="flex flex-col">
                {wait}
                <TaskStepCard n={n} step={s} readOnly={readOnly} onChange={(next) => update(steps.map((x, i) => (i === n ? next : x)))} onRemove={() => update(steps.filter((_, i) => i !== n))} onBlur={() => void auto.flush()} />
              </div>
            );
          return (
            <div key={n} className="flex flex-col">
              {wait}
              <Card className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-body font-semibold">
                    Step {n + 1}: Email{n === 0 ? ", day 0" : ""}
                  </h3>
                  <div className="flex items-center gap-2">
                    {!readOnly ? (
                      <TemplateMenu
                        slug={slug}
                        canEdit
                        current={() => ({ subject: textOf(n, k, "subject") || null, body: textOf(n, k, "body") })}
                        onInsert={(t) => applyTemplate(n, k, t)}
                      />
                    ) : null}
                    {!readOnly ? (
                      <DropdownMenu
                        align="end"
                        trigger={
                          <Button type="button" variant="ghost" size="sm">
                            Personalise
                          </Button>
                        }
                      >
                        {OUTREACH_VARIABLES.map((v) => (
                          <MenuItem key={v} onClick={() => insert(n, mergeTagFor(v))}>
                            {VARIABLE_LABEL[v] ?? v}
                          </MenuItem>
                        ))}
                      </DropdownMenu>
                    ) : null}
                    {!readOnly && n > 0 ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => update(steps.filter((_, i) => i !== n))}>
                        Remove step
                      </Button>
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div role="tablist" aria-label={`Versions of step ${n + 1}`} className={segmentListClass}>
                    {vs.map((v) => (
                      <button
                        key={v.key}
                        type="button"
                        role="tab"
                        aria-selected={k === v.key}
                        onClick={() => setActive({ ...active, [n]: v.key })}
                        className={`${segmentItemClass} ${k === v.key ? segmentActiveClass : ""}`}
                      >
                        {v.key}
                      </button>
                    ))}
                    {!readOnly && vs.length < 5 ? (
                      <button type="button" onClick={() => addVariant(n)} className={segmentItemClass}>
                        + Add version
                      </button>
                    ) : null}
                  </div>
                  {winners[String(n)] ? <Pill tone="good">Winner: {winners[String(n)]}</Pill> : best?.replies ? <Pill tone="good">Leading: {best.key}</Pill> : null}
                </div>

                {vs.length > 1 ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex h-2 w-full overflow-hidden rounded-full bg-hover" aria-hidden>
                      {vs.map((v, i) => (
                        <span key={v.key} style={{ width: `${v.weight}%` }} className={["bg-sage", "bg-blue", "bg-amber", "bg-red", "bg-fg-3"][i]} />
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-fg-2">
                      {vs.map((v) => (
                        <label key={v.key} className="flex items-center gap-1.5">
                          <span className="font-medium text-fg">{v.key}</span>
                          <NumberInput
                            aria-label={`Share of people for version ${v.key}`}
                            value={Math.round(v.weight)}
                            min={0}
                            max={100}
                            size="sm"
                            disabled={readOnly}
                            className="w-16"
                            onValueChange={(w) => setShare(n, v.key, w)}
                          />
                          %
                        </label>
                      ))}
                      {!readOnly && k !== "A" ? (
                        <Button type="button" variant="ghost" size="sm" onClick={() => removeVariant(n, k)}>
                          Remove version {k}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {res.length ? (
                  <dl className="tnum flex flex-wrap gap-x-6 gap-y-1 rounded-chip bg-surface-2 px-3 py-2 text-xs">
                    {res.map((x) => (
                      <div key={x.key} className="flex gap-2">
                        <dt className="font-medium">{res.length > 1 ? x.key : "Results"}</dt>
                        <dd className="text-fg-2">
                          {x.sent} sent, {x.replies} replied, {x.positive} interested
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : null}

                <div className="flex flex-col gap-1.5">
                  <span id={`${uid}-${n}-subject`} className="text-ui font-medium">
                    Subject{n > 0 ? " (optional)" : ""}
                  </span>
                  <TokenField
                    ref={bind(`${n}-subject`)}
                    labelledBy={`${uid}-${n}-subject`}
                    value={textOf(n, k, "subject")}
                    disabled={readOnly}
                    maxLength={200}
                    placeholder={n > 0 ? "Leave empty to reply in the same thread" : k === "A" ? "Quick question for your team" : "Same as version A"}
                    onFocus={() => (lastField.current = `${n}-subject`)}
                    onChange={(v) => setText({ step: n, variant: k, part: "subject" }, v)}
                    onBlur={() => void auto.flush()}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <span id={`${uid}-${n}-body`} className="text-ui font-medium">
                    Message
                  </span>
                  <TokenField
                    ref={bind(`${n}-body`)}
                    labelledBy={`${uid}-${n}-body`}
                    describedBy={`${uid}-${n}-body-note`}
                    multiline
                    value={textOf(n, k, "body")}
                    disabled={readOnly}
                    maxLength={5000}
                    onFocus={() => (lastField.current = `${n}-body`)}
                    onChange={(v) => setText({ step: n, variant: k, part: "body" }, v)}
                    onBlur={() => void auto.flush()}
                  />
                  <span id={`${uid}-${n}-body-note`} className="text-xs text-fg-2">
                    Your signature, postal address and a one-click unsubscribe line are added to every email.
                  </span>
                </div>
                {checks.length ? (
                  <ul className="flex flex-col gap-1">
                    {checks.map((c) => (
                      <li key={c.code} className="text-xs text-amber">
                        {c.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </Card>
            </div>
          );
        })}
        {!readOnly && steps.length < MAX_STEPS ? (
          <div className="pl-6 pt-3">
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={() => update([...steps, { body: "Hi {{first_name|there}}, just checking this reached you.", delay_days: 3 }])}>
                Add a follow-up email
              </Button>
              <Button type="button" variant="ghost" onClick={() => update([...steps, { type: "task", task: "linkedin_visit", body: "Look at their profile and connect if it fits.", delay_days: 2 }])}>
                Add a task
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <aside className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-4 lg:self-start">
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-col gap-1.5">
            <h3 className="text-body font-semibold">Preview</h3>
            <Select aria-label="Preview as" value={personId} onValueChange={setPersonId} options={previewPeople.map((p) => ({ value: p.id, label: `Preview as: ${p.label}`, textValue: p.label }))} />
            {sampled ? <p className="text-xs text-fg-2">No one is in this campaign yet, so this uses a sample person.</p> : null}
          </div>
          {rendered.map((r, n) => (
            <div key={n} className="flex flex-col gap-1 border-t border-line pt-3">
              <p className="text-xs text-fg-2">
                Step {n + 1}
                {n > 0 ? `, ${waitLabel(steps[n] ?? {})} later` : ""}
                {variantsOf(steps[n]!).length > 1 ? `, version ${variantOf(n)}` : ""}
              </p>
              {isTaskStep(steps[n]) ? (
                <div className="rounded-chip bg-surface-2 p-3">
                  <p className="text-ui font-medium">Task: {TASK_STEP_LABEL[steps[n]!.task ?? "other"]}</p>
                  <p className="mt-1 whitespace-pre-wrap text-ui text-fg">{steps[n]!.body}</p>
                  <p className="mt-1 text-xs text-fg-2">Shows in My tasks for the person&apos;s owner. The next step waits until it&apos;s done.</p>
                </div>
              ) : "missing" in r ? (
                <p className="text-xs text-red">
                  {person ? `${person.label} has no ${r.missing.map((m) => VARIABLE_LABEL[m]?.toLowerCase() ?? m).join(", ")}.` : `No ${r.missing.map((m) => VARIABLE_LABEL[m]?.toLowerCase() ?? m).join(", ")} to fill in.`} Click that field in the email to add a fallback, like “there”.
                </p>
              ) : (
                <div className="rounded-chip bg-surface-2 p-3">
                  <p className="text-ui font-medium">{r.subject}</p>
                  <p className="mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap text-ui text-fg">{r.body}</p>
                  {n > 0 ? <p className="mt-1 text-xs text-fg-2">{r.threaded ? "Sent in the same thread." : "Starts a new thread."}</p> : null}
                </div>
              )}
            </div>
          ))}
        </Card>
      </aside>
    </div>
  );
}

/**
 * A task step (G24): someone on the team does it by hand, climbOS never does. When it's due, the person's owner gets
 * a task in My tasks; marking it done moves the person on to the next step.
 */
function TaskStepCard({ n, step, readOnly, onChange, onRemove, onBlur }: { n: number; step: CampaignStep; readOnly: boolean; onChange: (s: CampaignStep) => void; onRemove: () => void; onBlur: () => void }) {
  const uid = useId();
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body font-semibold">Step {n + 1}: Task</h3>
        {!readOnly ? (
          <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
            Remove step
          </Button>
        ) : null}
      </div>
      <Select
        aria-label={`What step ${n + 1} is`}
        value={step.task ?? "other"}
        disabled={readOnly}
        onValueChange={(v) => onChange({ ...step, task: v as TaskStepKind })}
        options={TASK_STEP_KINDS.map((k) => ({ value: k, label: TASK_STEP_LABEL[k] }))}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${uid}-what`} className="text-ui font-medium">
          What to do
        </label>
        <textarea
          id={`${uid}-what`}
          className={textareaClass}
          value={step.body}
          disabled={readOnly}
          maxLength={MAX_TASK}
          onChange={(e) => onChange({ ...step, body: e.target.value })}
          onBlur={onBlur}
        />
        <span className="text-xs text-fg-2">A task for the person&apos;s owner when it&apos;s due. climbOS doesn&apos;t visit, message or call anyone itself.</span>
      </div>
    </Card>
  );
}
