"use client";

import { useActionState, useState } from "react";
import { askAction, refineAction } from "@/app/advisor-actions";
import type { FormState } from "@/app/actions";
import { Button, ErrorText, textareaClass, inputClass } from "@/components/ui";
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
  const [state, action, pending] = useActionState<FormState, FormData>(askAction, undefined);
  const [question, setQuestion] = useState("");
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <label htmlFor="ask-question" className="text-[13px] font-medium">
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
      <div className="flex flex-wrap gap-1.5" aria-label="Examples">
        {EXAMPLES.map((e) => (
          <button
            key={e}
            type="button"
            onClick={() => setQuestion(e)}
            className="rounded-full border border-line px-2.5 py-0.5 text-xs text-fg-2 hover:border-line-3 hover:bg-hover hover:text-fg"
          >
            {e}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || Boolean(disabled)}>
          <IconSpark /> {pending ? "Thinking…" : "Get recommendations"}
        </Button>
        <span className="text-xs text-fg-3">{disabled ?? cost}</span>
      </div>
      {pending ? <PendingProgress pending stages={ASK_STAGES} expectedMs={25_000} title="Working on your answer" /> : null}
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}

export function RefineForm({ slug, parent, questions, cost }: { slug: string; parent: string; questions: string[]; cost: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(refineAction, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="parent" value={parent} />
      {questions.map((q, i) => (
        <label key={q} className="flex flex-col gap-1.5">
          <span className="text-[13px]">{q}</span>
          <input name={`answer_${i}`} maxLength={500} className={inputClass} />
        </label>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="secondary" size="sm" disabled={pending}>
          {pending ? "Refining…" : "Refine the answer"}
        </Button>
        <span className="text-xs text-fg-3">{cost}</span>
      </div>
      {pending ? <PendingProgress pending stages={ASK_STAGES} expectedMs={20_000} title="Refining your answer" /> : null}
      <ErrorText>{state?.error}</ErrorText>
    </form>
  );
}
