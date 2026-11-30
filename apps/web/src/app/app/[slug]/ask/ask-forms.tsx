"use client";

import { useState } from "react";
import { askAction, refineAction } from "@/app/advisor-actions";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { ErrorText, buttonClass, textareaClass, inputClass } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import { PendingProgress } from "@/components/progress";

const ASK_STAGES = ["Reading your numbers and website audit", "Matching proven playbooks", "Writing recommendations", "Checking every recommendation against your data"];

const EXAMPLES = [
  "Bookings are down this month",
  "We get visitors but few enquiries",
  "Customers don't come back after the first order",
  "Our ads cost too much for what they bring in",
  "We need more leads for the sales team",
  "We keep getting bad reviews",
];

export function AskForm({ slug, cost, disabled }: { slug: string; cost: string; disabled?: string | null }) {
  const { state, pending, form } = useActionForm<FormState>(askAction);
  const [question, setQuestion] = useState("");
  return (
    <form {...form} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <label htmlFor="ask-question" className="text-ui font-medium">
        What&apos;s holding your business back?
      </label>
      <textarea
        id="ask-question"
        name="question"
        required
        minLength={10}
        maxLength={1000}
        rows={3}
        value={question}
        onChange={(e) => setQuestion(e.currentTarget.value)}
        placeholder="For example: we're a dental clinic and new-patient bookings are down this month."
        className={textareaClass}
      />
      {/* Suggestion chips: small secondary buttons, not pills. */}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Examples">
        {EXAMPLES.map((e) => (
          <button
            key={e}
            type="button"
            onClick={() => setQuestion(e)}
            className={buttonClass("secondary", "sm", "rounded-chip font-normal text-fg-2 hover:text-fg")}
          >
            {e}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {/* Unavailable: a quiet secondary button, never a pale lime one that looks clickable. */}
        <SubmitButton disabled={Boolean(disabled)} variant={disabled ? "secondary" : "primary"} icon={<IconSpark />}>
          Get recommendations
        </SubmitButton>
        {disabled || cost ? <span className="text-meta text-fg-2">{disabled ?? cost}</span> : null}
      </div>
      {pending ? <PendingProgress pending stages={ASK_STAGES} expectedMs={25_000} title="Working on your answer" /> : null}
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}

export function RefineForm({ slug, parent, questions, cost, disabled }: { slug: string; parent: string; questions: string[]; cost: string; disabled?: string | null }) {
  const { state, pending, form } = useActionForm<FormState>(refineAction);
  return (
    <form {...form} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="parent" value={parent} />
      {questions.map((q, i) => (
        <label key={q} className="flex flex-col gap-1.5">
          <span className="text-ui font-medium">{q}</span>
          <input name={`answer_${i}`} maxLength={500} className={inputClass} />
        </label>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant="secondary" size="sm" disabled={Boolean(disabled)}>
          Refine the answer
        </SubmitButton>
        {disabled || cost ? <span className="text-meta text-fg-2">{disabled ?? cost}</span> : null}
      </div>
      {pending ? <PendingProgress pending stages={ASK_STAGES} expectedMs={20_000} title="Refining your answer" /> : null}
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}
