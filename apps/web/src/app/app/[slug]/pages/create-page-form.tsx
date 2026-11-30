"use client";

import { useState } from "react";
import { createPage } from "@/app/page-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Field, Radio, RadioGroup, inputClass } from "@/components/ui";
import { IconCheck, IconPlus } from "@/components/icons";
import { PAGE_TEMPLATES } from "@/lib/landing-templates";

type TemplateKey = (typeof PAGE_TEMPLATES)[number]["key"];

/** A small wireframe of each template's layout, drawn in the app's own greys (never the template's colours). */
function Thumbnail({ template }: { template: TemplateKey }) {
  const bar = "fill-fg-3/40";
  const block = "fill-hover stroke-line-2";
  return (
    <svg viewBox="0 0 120 72" aria-hidden="true" className="h-16 w-full rounded-chip border border-line bg-surface">
      {template === "blank" ? (
        <rect x="30" y="22" width="60" height="28" rx="4" className="fill-none stroke-line-3" strokeDasharray="4 3" />
      ) : (
        <>
          <rect x="10" y="9" width={template === "saas_waitlist" ? 60 : 50} height="6" rx="2" className={bar} />
          <rect x="10" y="19" width="38" height="3" rx="1.5" className={bar} />
          <rect x="10" y="27" width="22" height="7" rx="2" className="fill-fg-3/60" />
          {template === "local_business" ? <rect x="70" y="8" width="40" height="28" rx="3" className={block} /> : null}
          {template === "ecommerce_offer" ? <rect x="76" y="8" width="34" height="12" rx="3" className={block} /> : null}
          {[0, 1, 2].map((i) => (
            <rect key={i} x={10 + i * 35} y="44" width="30" height="18" rx="3" className={block} />
          ))}
        </>
      )}
    </svg>
  );
}

/** Start a page from a template: choice tiles, then a name and an optional address. */
export function CreatePageForm({ slug, first = false }: { slug: string; first?: boolean }) {
  const { state, form } = useActionForm<FormState>(createPage);
  const [template, setTemplate] = useState<string>(PAGE_TEMPLATES[0].key);
  return (
    <form {...form} className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="template" value={template} />
      <RadioGroup value={template} onValueChange={setTemplate} aria-label="Start from" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {PAGE_TEMPLATES.map((t) => {
          const on = template === t.key;
          return (
            <label
              key={t.key}
              className={`relative flex cursor-pointer flex-col gap-2 rounded-card border p-3 active:scale-[0.97] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-sage ${
                on ? "border-leaf bg-lime-soft" : "border-line bg-surface hover:border-line-3"
              }`}
            >
              <Radio value={t.key} className="sr-only" aria-label={t.label} />
              <Thumbnail template={t.key} />
              <span className="text-ui font-medium text-fg">{t.label}</span>
              <span className="text-meta text-fg-2">{t.hint}</span>
              {on ? (
                <span className="absolute right-2 top-2 grid size-5 place-items-center rounded-full bg-lime text-lime-ink">
                  <IconCheck className="size-3" />
                </span>
              ) : null}
            </label>
          );
        })}
      </RadioGroup>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Page name (optional)">
          <input name="title" placeholder="Spring offer" maxLength={120} className={inputClass} />
        </Field>
        <Field label="Address (optional)" hint={`Lowercase words and dashes, like spring-offer.`}>
          <input name="page_slug" placeholder="spring-offer" maxLength={60} className={inputClass} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant={first ? "primary" : "secondary"} icon={<IconPlus />}>
          Create page
        </SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
