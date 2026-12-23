"use client";
// The frame of the New test page: a low hill with one terrace per step, one step at a time under it, and a bar that always has the price and Start.
// What each step holds is in new-test.tsx.
import type { ReactNode } from "react";
import { cx, Icon, textLink } from "@/ui/kit";
import { HillScene, HillText, HillTitle, Stand } from "@/ui/hill";

export type Step = 1 | 2 | 3;
export const STEPS: Record<Step, string> = { 1: "What to test", 2: "Who goes", 3: "Check and send" };
const ALL: Step[] = [1, 2, 3], TOPS = [0.9, 0.76, 0.6];
/** The step an address asks for. Anything else is the first. */
export const stepOf = (asked: string | null): Step => (asked === "2" ? 2 : asked === "3" ? 3 : 1);
/** Why Start waits: the words, the step where it is put right (null when it passes by itself or isn't on this page), and the part of that step. */
export type Reason = { text: string; step: Step | null; at?: string };
/** What a step says of itself on the hill. */
export type Told = Record<Step, { answer: string; done: boolean }>;

function Mark({ n, on, done }: { n: Step; on: boolean; done: boolean }) {
  return <span aria-hidden className={cx("grid size-6 shrink-0 place-items-center rounded-full text-meta font-semibold tabular-nums", done ? "bg-[#5c8f2c] text-white" : on ? "bg-[#171f13] text-white" : "bg-[#e6e9e0] text-[#3d4437]")}>{done ? <Icon name="check" size={11} /> : n}</span>;
}
/** The three steps, on their terraces from 768 px and as a row under the title below that. Each shows its answer so far. */
export function StepsHill({ step, told, text, onStep }: { step: Step; told: Told; /** What a test needs, in one line. */ text: string; onStep: (s: Step) => void }) {
  const ring = (on: boolean) => on && "shadow-[0_0_0_2px_#171f13,0_10px_28px_rgb(23_31_19/0.18)]";
  const inside = (n: Step) => <><span className="sr-only">Step {n}: </span><span className="block truncate @max-[768px]/page:whitespace-normal">{STEPS[n]}</span></>;
  return (
    <HillScene low label="The three steps of a new test" tops={TOPS} words={<>
      <HillTitle>Send people up the hill</HillTitle>
      <HillText>{text}</HillText>
      <nav aria-label="Steps" className="mt-4 grid grid-cols-3 gap-2 @min-[768px]/page:hidden">
        {ALL.map((n) => (
          <button key={n} type="button" aria-current={n === step ? "step" : undefined} onClick={() => onStep(n)} className={cx("flex min-h-11 min-w-0 flex-col gap-1 rounded-control bg-white p-2 text-left text-[#171f13]", ring(n === step))}>
            <Mark n={n} on={n === step} done={told[n].done} />
            <span className="w-full min-w-0"><span className="block text-meta font-semibold leading-[17px]">{inside(n)}</span><span className="block truncate text-meta text-[#5a6054]">{told[n].answer}</span></span>
            {told[n].done && <span className="sr-only">, done</span>}
          </button>
        ))}
      </nav>
    </>}>
      <nav aria-label="Steps" className="@max-[768px]/page:hidden">
        {ALL.map((n) => (
          <Stand key={n} tops={TOPS} n={n - 1} wide>
            <button type="button" aria-current={n === step ? "step" : undefined} onClick={() => onStep(n)} className={cx("mx-auto flex w-full max-w-[380px] items-center gap-3 rounded-panel bg-white px-3.5 py-3 text-left text-[#171f13] hover:-translate-y-0.5", ring(n === step) || "shadow-[0_10px_28px_rgb(23_31_19/0.18)]")}>
              <Mark n={n} on={n === step} done={told[n].done} />
              <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold leading-5">{inside(n)}</span><span className="block truncate text-meta text-[#5a6054]">{told[n].answer}</span></span>
              {told[n].done && <span className="sr-only">, done</span>}
            </button>
          </Stand>
        ))}
      </nav>
    </HillScene>
  );
}

/** A step's name, where the keyboard lands when the step opens. */
export function StepHead({ step, text }: { step: Step; text: string }) {
  return <div><p className="text-meta text-fg-2">Step {step} of 3</p><h2 data-head={step} tabIndex={-1} className="text-[22px] font-semibold leading-[30px] tracking-[-0.01em] outline-none">{STEPS[step]}</h2><p className="text-pretty text-fg-2">{text}</p></div>;
}

/** Rarely needed parts, one press away. The note says what is inside, or what was changed there. */
export function Disclosure({ title, note, open, onToggle }: { title: string; note: string; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-3 rounded-card border border-line-2 bg-surface px-4 py-2.5 text-left hover:bg-surface-2">
      <span className="min-w-0 flex-1"><span className="block font-medium">{title}</span><span className="block text-meta text-fg-2">{note}</span></span>
      <Icon name="chevron-right" size={12} className={cx("text-fg-2 transition-transform duration-150", open && "rotate-90")} />
    </button>
  );
}

export type Line = { name: string; value: string; /** Nothing was given yet. */ missing?: boolean; /** Where it is changed. Without one it can't be. */ step?: Step; at?: string };
/** Everything chosen, a line each, with the way back to where it was chosen. */
export function Chosen({ lines, onChange }: { lines: Line[]; onChange: (step: Step, at?: string) => void }) {
  return (
    <dl aria-label="What you chose" className="divide-y divide-line rounded-card border border-line-2 bg-surface">
      {lines.map((l) => (
        <div key={l.name} className="flex min-h-11 items-center gap-3 pl-4 pr-2">
          <dt className="w-[92px] shrink-0 text-fg-2 @min-[640px]/page:w-[120px]">{l.name}</dt>
          <dd className={cx("min-w-0 flex-1 break-words py-2", l.missing && "text-amber")}>{l.value}</dd>
          {l.step && <dd><button type="button" aria-label={`Change ${l.name.toLowerCase()}`} onClick={() => onChange(l.step!, l.at)} className={cx(textLink, "h-11 px-2")}>Change</button></dd>}
        </div>
      ))}
    </dl>
  );
}

const plain = "inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-4 text-ui font-medium active:scale-[0.97]";
/**
 * Always in view: the price, why Start waits, Next and Start. Next submits the form, so Enter in a field does the same and never starts a paid test.
 * On a phone the price and the reason stand under the buttons, beside the assistant's round button.
 */
export function StepBar({ form, next, price, limit, warn, reason, onReason, onBack, start, state }: { form: string; /** Whether a step follows. */ next?: boolean; price: string; limit: string; /** The limit is likely to be reached. */ warn?: boolean; reason: Reason | null; onReason?: () => void; /** Left out on the first step. */ onBack?: () => void; start: ReactNode; /** A start on its way, or why it was refused. */ state?: ReactNode }) {
  return (
    <div role="group" aria-label="Price and start" className="shrink-0 border-t border-line-2 bg-surface px-gutter py-3 @max-[768px]/page:pb-[max(12px,env(safe-area-inset-bottom))] @min-[768px]/page:@max-[1024px]/page:pr-[88px]">
      <div className="mx-auto w-full max-w-[760px]">
        {state}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 @min-[768px]/page:flex-nowrap @min-[768px]/page:gap-x-3">
          {onBack && <button type="button" onClick={onBack} className={cx(plain, "order-2 text-fg-2 hover:bg-hover hover:text-fg @max-[768px]/page:px-3 @min-[768px]/page:order-none @min-[768px]/page:-ml-4")}><Icon name="chevron-left" size={12} />Back</button>}
          <p className={cx("order-5 flex w-full pr-16 @max-[768px]/page:flex-wrap @max-[768px]/page:content-start @max-[768px]/page:items-baseline @max-[768px]/page:gap-x-2 @min-[768px]/page:order-none @min-[768px]/page:min-h-10 @min-[768px]/page:w-auto @min-[768px]/page:shrink-0 @min-[768px]/page:flex-col @min-[768px]/page:justify-center @min-[768px]/page:pr-0", !reason && "@max-[768px]/page:min-h-14 @max-[768px]/page:pt-1.5")}><span className="font-semibold tabular-nums">{price}</span><span className={cx("text-meta tabular-nums", warn ? "text-amber" : "text-fg-2")}>{limit}</span></p>
          <div id={`${form}-why`} className="order-6 min-w-0 @max-[768px]/page:-mt-2 @max-[768px]/page:flex @max-[768px]/page:min-h-11 @max-[768px]/page:items-center @max-[768px]/page:w-full @max-[768px]/page:pr-16 @max-[768px]/page:empty:hidden @min-[768px]/page:order-none @min-[768px]/page:flex-1 @min-[768px]/page:text-right">
            {reason && (reason.step ? <button type="button" onClick={onReason} className="min-h-10 rounded-tiny text-pretty text-left text-meta font-medium text-amber underline decoration-dotted underline-offset-[3px] hover:decoration-solid @max-[768px]/page:min-h-11 @min-[768px]/page:text-right">{reason.text}</button> : <p className="text-meta text-fg-2">{reason.text}</p>)}
          </div>
          {next && <button type="submit" form={form} className={cx(plain, "order-3 border border-line-2 bg-surface shadow-xs hover:border-line-3 hover:bg-surface-2 @min-[768px]/page:order-none")}>Next</button>}
          {start}
        </div>
      </div>
    </div>
  );
}
