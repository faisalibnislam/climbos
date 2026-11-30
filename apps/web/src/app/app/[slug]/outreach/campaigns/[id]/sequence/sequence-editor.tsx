"use client";

import { useMemo, useRef, useState } from "react";
import { MAX_STEPS, OUTREACH_VARIABLES, stepsProblem, waitLabel, type OutreachFooter, type OutreachVars, type PersonalMessage } from "@climbos/leads/outreach";
import { preSendChecks, renderEmail, spintaxProblem, variantsOf, VARIANT_KEYS, type CampaignStep, type Variant, type VariantKey } from "@climbos/outreach";
import { saveSteps } from "@/app/outreach-campaign-actions";
import { Button, Card, DropdownMenu, MenuItem, NumberInput, Pill, Select, Switch, inputClass, segmentItemClass, segmentListClass, segmentActiveClass, textareaClass } from "@/components/ui";
import { SaveStatus, useAutosave } from "@/components/autosave";

export type PreviewPerson = { id: string; label: string; vars: OutreachVars; message: PersonalMessage | null };
export type VariantResults = Record<number, { key: string; sent: number; replies: number; positive: number }[]>;

const VARIABLE_LABEL: Record<string, string> = {
  first_name: "First name",
  last_name: "Last name",
  full_name: "Full name",
  company: "Company",
  title: "Job title",
  website: "Website",
  city: "City",
  first_line: "Personal first line (AI)",
};
const FALLBACK: Record<string, string> = { first_name: "there", company: "your team", full_name: "there", city: "your area" };

const STARTER: CampaignStep[] = [{ subject: "Quick question for {{company|your team}}", body: "Hi {{first_name|there}},\n\n" }];

type Field = { step: number; variant: VariantKey; part: "subject" | "body" };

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
  const [steps, setSteps] = useState<CampaignStep[]>(initial.length ? initial : STARTER);
  const [active, setActive] = useState<Record<number, VariantKey>>({});
  const [personId, setPersonId] = useState(people[0]?.id ?? "");
  const focused = useRef<{ field: Field; el: HTMLInputElement | HTMLTextAreaElement } | null>(null);
  const auto = useAutosave<CampaignStep[]>({
    initial: initial.length ? initial : STARTER,
    delay: 1200,
    validate: (v) => stepsProblem(v) ?? v.flatMap((s) => [s.subject ?? "", s.body, ...(s.variants ?? []).flatMap((x) => [x.subject ?? "", x.body])]).map(spintaxProblem).find(Boolean) ?? null,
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

  const insert = (tag: string) => {
    const f = focused.current;
    if (!f || readOnly) return;
    const { el, field } = f;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    const value = `${el.value.slice(0, start)}${tag}${el.value.slice(end)}`;
    setText(field, value);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + tag.length, start + tag.length);
    });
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

  const person = people.find((p) => p.id === personId) ?? null;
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
          <p className="text-[13px] text-fg-2">
            {readOnly ? "The approved emails." : "Your changes save as you type."} Write {"{a|b}"} to vary words between people.
          </p>
          {!readOnly ? <SaveStatus state={auto.state} onRetry={() => void auto.retry()} /> : null}
        </div>
        {auto.state.status === "invalid" ? (
          <p role="alert" className="mb-3 rounded-control bg-red-soft px-3 py-2 text-[13px] text-red">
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
          return (
            <div key={n} className="flex flex-col">
              {n > 0 ? (
                <div className="flex items-center gap-3 py-2 pl-6">
                  <span aria-hidden className="h-8 w-px bg-line-3" />
                  <div className="flex flex-wrap items-center gap-2 text-[13px] text-fg-2">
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
              ) : null}
              <Card className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[14px] font-semibold">
                    Step {n + 1}: Email{n === 0 ? ", day 0" : ""}
                  </h3>
                  <div className="flex items-center gap-2">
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
                          <MenuItem key={v} onClick={() => insert(FALLBACK[v] ? `{{${v}|${FALLBACK[v]}}}` : `{{${v}}}`)}>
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

                <label className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-medium">Subject{n > 0 ? " (optional)" : ""}</span>
                  <input
                    value={textOf(n, k, "subject")}
                    disabled={readOnly}
                    maxLength={200}
                    placeholder={n > 0 ? "Leave empty to reply in the same thread" : k === "A" ? "Quick question for {{company|your team}}" : "Same as version A"}
                    onFocus={(e) => (focused.current = { field: { step: n, variant: k, part: "subject" }, el: e.currentTarget })}
                    onChange={(e) => setText({ step: n, variant: k, part: "subject" }, e.target.value.replace(/[\r\n]+/g, " "))}
                    onBlur={() => void auto.flush()}
                    className={inputClass}
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-medium">Message</span>
                  <textarea
                    value={textOf(n, k, "body")}
                    disabled={readOnly}
                    maxLength={5000}
                    rows={8}
                    onFocus={(e) => (focused.current = { field: { step: n, variant: k, part: "body" }, el: e.currentTarget })}
                    onChange={(e) => setText({ step: n, variant: k, part: "body" }, e.target.value)}
                    onBlur={() => void auto.flush()}
                    className={`${textareaClass} resize-none`}
                  />
                  <span className="text-xs text-fg-2">Your signature, postal address and a one-click unsubscribe line are added to every email.</span>
                </label>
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
            <Button type="button" variant="secondary" onClick={() => update([...steps, { body: "Hi {{first_name|there}}, just checking this reached you.", delay_days: 3 }])}>
              Add a follow-up
            </Button>
          </div>
        ) : null}
      </div>

      <aside className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-4 lg:self-start">
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-col gap-1.5">
            <h3 className="text-[14px] font-semibold">Preview</h3>
            {people.length ? (
              <Select aria-label="Preview as" value={personId} onValueChange={setPersonId} options={people.map((p) => ({ value: p.id, label: `Preview as: ${p.label}`, textValue: p.label }))} />
            ) : (
              <p className="text-xs text-fg-2">Add people to see their own emails. This shows the fallbacks for now.</p>
            )}
          </div>
          {rendered.map((r, n) => (
            <div key={n} className="flex flex-col gap-1 border-t border-line pt-3">
              <p className="text-xs text-fg-2">
                Step {n + 1}
                {n > 0 ? `, ${waitLabel(steps[n] ?? {})} later` : ""}
                {variantsOf(steps[n]!).length > 1 ? `, version ${variantOf(n)}` : ""}
              </p>
              {"missing" in r ? (
                <p className="text-xs text-red">
                  {person ? `${person.label} has no ${r.missing.map((m) => VARIABLE_LABEL[m]?.toLowerCase() ?? m).join(", ")}.` : `Missing ${r.missing.join(", ")}.`} Add a fallback, like {"{{first_name|there}}"}.
                </p>
              ) : (
                <div className="rounded-chip bg-surface-2 p-3">
                  <p className="text-[13px] font-medium">{r.subject}</p>
                  <p className="mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap text-[13px] text-fg">{r.body}</p>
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
