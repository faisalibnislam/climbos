"use client";

import { useId } from "react";
import { submitLandingForm } from "@/app/page-actions";
import type { FormState } from "@/app/actions";
import { useActionForm } from "@/components/action-form";
import { valueOf } from "@/lib/form-values";
import { Section, type Tone } from "./blocks";

export type LeadFormProps = {
  anchor?: string;
  heading: string;
  intro: string;
  showName: boolean;
  showPhone: boolean;
  showMessage: boolean;
  buttonLabel: string;
  consentText: string;
  /** Optional separate tick box for marketing (news and offers), with the sender and how to unsubscribe. */
  marketingText?: string;
  /** Link to the business's privacy notice (required before the page can go live). */
  privacyUrl?: string;
  successMessage: string;
  tone: Tone;
};

const field =
  "min-h-11 w-full rounded-lg border border-neutral-300 bg-white px-3.5 text-[15px] text-neutral-900 placeholder:text-neutral-400 focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/30";

/**
 * The built-in lead form. On a live page it posts to submitLandingForm, which
 * reads the consent wording from the published page itself (not from the
 * browser). In the editor it is a preview that doesn't submit.
 */
export function LeadForm({
  id,
  ws,
  page,
  consent,
  marketing,
  preview,
  ...p
}: LeadFormProps & { id: string; ws?: string; page?: string; consent: string; marketing?: string; preview: boolean }) {
  // Keeps what was typed when sending fails, also without JavaScript (the action echoes it).
  const { state, pending, values, form } = useActionForm<FormState>(submitLandingForm, {
    onSubmit: preview ? (e) => e.preventDefault() : undefined,
  });
  const echo = (name: string) => valueOf(values, name) ?? "";
  const uid = useId();
  const f = (name: string) => `${uid}-${name}`;

  return (
    <Section tone={p.tone} anchor={p.anchor}>
      <div className="mx-auto flex max-w-xl flex-col gap-6">
        <div className="flex flex-col gap-2">
          {p.heading ? <h2 className="text-3xl font-bold tracking-tight">{p.heading}</h2> : null}
          {p.intro ? <p className="text-lg opacity-80">{p.intro}</p> : null}
        </div>
        {state?.ok ? (
          <p role="status" className={thanksBox}>
            {state.ok}
          </p>
        ) : (
          <form {...form} className={formBox}>
            <input type="hidden" name="ws" value={ws ?? ""} />
            <input type="hidden" name="page" value={page ?? ""} />
            <input type="hidden" name="block" value={id} />
            {/* Honeypot: people never see or fill this; bots often do. */}
            <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
              <label>
                Leave this empty
                <input type="text" name="company_website" tabIndex={-1} autoComplete="off" />
              </label>
            </div>
            <FormFields p={p} f={f} echo={echo} consent={consent} marketing={marketing} preview={preview} />
            {state?.error ? (
              <p role="alert" className={errorBox}>{state.error}</p>
            ) : null}
            <button type="submit" disabled={pending} className={sendButton}>
              {pending ? "Sending…" : p.buttonLabel || "Send"}
            </button>
            {preview ? <p className="text-center text-xs text-neutral-500">Preview: the form sends once the page is live.</p> : null}
          </form>
        )}
      </div>
    </Section>
  );
}

/** The form's fields, consent tick boxes and privacy line: the same markup on a live page, in the editor and in the published HTML. */
function FormFields({ p, f, echo, consent, marketing, preview }: { p: LeadFormProps; f: (name: string) => string; echo: (name: string) => string; consent: string; marketing?: string; preview: boolean }) {
  const privacy = p.privacyUrl && /^https:\/\/[^\s<>"]+$/.test(p.privacyUrl.trim()) ? p.privacyUrl.trim() : null;
  return (
    <>
            {p.showName ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={f("name")} className="text-sm font-medium">Name</label>
          <input id={f("name")} name="name" defaultValue={echo("name")} autoComplete="name" maxLength={200} className={field} />
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={f("email")} className="text-sm font-medium">Email</label>
        <input id={f("email")} name="email" defaultValue={echo("email")} type="email" required autoComplete="email" maxLength={254} className={field} />
      </div>
      {p.showPhone ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={f("phone")} className="text-sm font-medium">
            Phone <span className="font-normal text-neutral-500">(optional)</span>
          </label>
          <input id={f("phone")} name="phone" defaultValue={echo("phone")} type="tel" autoComplete="tel" maxLength={40} className={field} />
        </div>
      ) : null}
      {p.showMessage ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={f("message")} className="text-sm font-medium">Message</label>
          <textarea id={f("message")} name="message" defaultValue={echo("message")} rows={4} maxLength={5000} className={`${field} py-2.5`} />
        </div>
      ) : null}
      <label className="flex items-start gap-3 text-sm leading-snug text-neutral-700">
        <input type="checkbox" name="consent" className="mt-0.5 size-5 shrink-0 accent-[var(--accent)]" />
        <span>{consent}</span>
      </label>
      {marketing ? (
        <label className="flex items-start gap-3 text-sm leading-snug text-neutral-700">
          <input type="checkbox" name="marketing" className="mt-0.5 size-5 shrink-0 accent-[var(--accent)]" />
          <span>{marketing}</span>
        </label>
      ) : null}
      {privacy ? (
        <p className="text-xs text-neutral-500">
          How your details are used:{" "}
          <a href={privacy} target="_blank" rel="noopener noreferrer" className="underline">
            privacy notice
          </a>
          .
        </p>
      ) : preview ? (
        <p className="text-xs text-red-700">Add a link to your privacy notice: the page can&apos;t go live without it.</p>
      ) : null}
    </>
  );
}

const formBox = "relative flex flex-col gap-4 rounded-xl bg-white p-5 text-neutral-900 shadow-sm ring-1 ring-neutral-200 sm:p-6";
const thanksBox = "rounded-xl bg-white p-5 text-[15px] font-medium text-neutral-900 ring-1 ring-neutral-200";
const errorBox = "rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700";
const sendButton =
  "min-h-11 rounded-lg bg-[var(--accent)] px-5 text-[15px] font-semibold text-[var(--accent-ink)] hover:opacity-90 disabled:opacity-60";

/**
 * The lead form in a published page's static HTML (components/landing/static-page.tsx). No React on the page: the
 * relay's page script (apps/relay/src/pages.ts PAGE_SCRIPT) stamps when the page loaded, posts the form to
 * <page address>/form and shows the thank-you or the error in the boxes here. The relay files it for the Mac, which
 * records the consent wording from the approved page (submit_landing_form), as a live form always did.
 */
export function StaticLeadForm({ id, consent, marketing, ...p }: LeadFormProps & { id: string; consent: string; marketing?: string }) {
  const uid = useId();
  const f = (name: string) => `${uid}-${name}`;
  return (
    <Section tone={p.tone} anchor={p.anchor}>
      <div className="mx-auto flex max-w-xl flex-col gap-6">
        <div className="flex flex-col gap-2">
          {p.heading ? <h2 className="text-3xl font-bold tracking-tight">{p.heading}</h2> : null}
          {p.intro ? <p className="text-lg opacity-80">{p.intro}</p> : null}
        </div>
        <p role="status" data-climbos-thanks="" hidden className={thanksBox} />
        <form data-climbos-form="" method="post" className={formBox}>
          <input type="hidden" name="block" value={id} />
          <input type="hidden" name="_t" value="" />
          <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
            <label>
              Leave this empty
              <input type="text" name="company_website" tabIndex={-1} autoComplete="off" />
            </label>
          </div>
          <FormFields p={p} f={f} echo={() => ""} consent={consent} marketing={marketing} preview={false} />
          <p role="alert" data-climbos-error="" hidden className={errorBox} />
          <button type="submit" className={sendButton}>
            {p.buttonLabel || "Send"}
          </button>
          <p data-climbos-noscript="" className="text-center text-xs text-neutral-500">
            Turn on JavaScript in your browser to send this form.
          </p>
        </form>
      </div>
    </Section>
  );
}
