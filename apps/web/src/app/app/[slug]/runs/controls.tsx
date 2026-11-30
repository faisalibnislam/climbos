"use client";

// The run screen's input controls, built on the shared climbOS controls
// (components/ui) so no native browser UI shows. Values post under the names
// packages/runs/src/inputs.ts reads. Playbook branches add input kinds here:
// keep these component names and props stable.
//
// The controls themselves live in controls-impl.tsx and load as their own
// chunk: they render on the server as usual, and the date, number, choice
// and file pieces (about 50 KB gzip) stay out of the run screen's first load.

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";
import type * as Impl from "./controls-impl";

/** A choice-chip look, kept for playbook screens that show static chips. */
export const chipBase = "inline-flex min-h-7 items-center gap-1.5 rounded-control border px-2.5 py-1 text-ui text-left";

const load = () => import("./controls-impl");
const Placeholder = () => <span aria-hidden="true" className="skeleton motion-loop block h-8 w-full max-w-60 rounded-control" />;

export const ChoiceGroup = dynamic<ComponentProps<typeof Impl.ChoiceGroup>>(() => load().then((m) => m.ChoiceGroup), { loading: Placeholder });
export const Segmented = dynamic<ComponentProps<typeof Impl.Segmented>>(() => load().then((m) => m.Segmented), { loading: Placeholder });
export const MultiChips = dynamic<ComponentProps<typeof Impl.MultiChips>>(() => load().then((m) => m.MultiChips), { loading: Placeholder });
export const NumberField = dynamic<ComponentProps<typeof Impl.NumberField>>(() => load().then((m) => m.NumberField), { loading: Placeholder });
export const BudgetField = dynamic<ComponentProps<typeof Impl.BudgetField>>(() => load().then((m) => m.BudgetField), { loading: Placeholder });
export const DateField = dynamic<ComponentProps<typeof Impl.DateField>>(() => load().then((m) => m.DateField), { loading: Placeholder });
export const Tick = dynamic<ComponentProps<typeof Impl.Tick>>(() => load().then((m) => m.Tick), { loading: Placeholder });
export const CsvPicker = dynamic<ComponentProps<typeof Impl.CsvPicker>>(() => load().then((m) => m.CsvPicker), { loading: Placeholder });
export const ConfirmButton = dynamic<ComponentProps<typeof Impl.ConfirmButton>>(() => load().then((m) => m.ConfirmButton), { loading: Placeholder });
