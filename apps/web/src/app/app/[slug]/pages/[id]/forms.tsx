"use client";

import { useState } from "react";
import { deletePage, requestPublish, savePageSettings, unpublishPage } from "@/app/page-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { ColorPicker, Field, inputClass, textareaClass, useConfirmSubmit, type ConfirmOptions } from "@/components/ui";
import type { SaveResult } from "@/lib/autosave";

export type SettingsValues = { title: string; slug: string; seo_title: string | null; seo_description: string | null; theme_color: string };

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const HEX = /^#[0-9a-fA-F]{6}$/;

function checkSettings(v: SettingsValues): string | null {
  if (!v.title.trim()) return "Give the page a name.";
  if (!SLUG.test(v.slug)) return "Use lowercase letters, numbers and dashes for the address, starting with a letter or number.";
  if (!HEX.test(v.theme_color)) return "Use a hex colour like #2f3c29.";
  return null;
}

/** Page settings save themselves: text after a pause in typing, the address when you leave the field, the colour at once. */
export function SettingsForm({ slug, id, values, readOnly }: { slug: string; id: string; values: SettingsValues; readOnly: boolean }) {
  const [v, setV] = useState<SettingsValues>({ ...values, seo_title: values.seo_title ?? "", seo_description: values.seo_description ?? "" });
  const [address, setAddress] = useState(values.slug);
  const save = async (next: SettingsValues): Promise<SaveResult> => {
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("id", id);
    fd.set("title", next.title);
    fd.set("page_slug", next.slug);
    fd.set("seo_title", next.seo_title ?? "");
    fd.set("seo_description", next.seo_description ?? "");
    fd.set("theme_color", next.theme_color);
    const res = await savePageSettings(undefined, fd);
    return res?.error ? { error: res.error } : { ok: true };
  };
  const auto = useAutosave<SettingsValues>({ initial: v, save, validate: checkSettings });
  const type = (patch: Partial<SettingsValues>) => {
    const next = { ...v, ...patch };
    setV(next);
    auto.change(next);
  };
  const invalid = auto.state.status === "invalid" ? auto.state.message : null;
  const seoTitle = v.seo_title ?? "";
  const seoDescription = v.seo_description ?? "";

  return (
    <fieldset disabled={readOnly} className="grid gap-4 sm:grid-cols-2" onBlur={() => void auto.flush()}>
      <div className="flex items-center justify-between gap-2 sm:col-span-2">
        <p className="text-meta text-fg-2">
          {process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1" ? "Changes save as you go and reach the web when you publish them." : "Changes save as you go and reach the live page with the next approved publish."}
        </p>
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </div>
      <Field label="Page name">
        <input value={v.title} onChange={(e) => type({ title: e.target.value })} required maxLength={120} className={inputClass} />
      </Field>
      <Field label="Address" hint={`${process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1" ? `The page's web address ends in /${address || "…"}` : `climbos.app/p/${slug}/${address || "…"}`}. Saves when you leave the field.`}>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value.toLowerCase())}
          onBlur={() => {
            if (address !== v.slug) {
              const next = { ...v, slug: address };
              setV(next);
              void auto.commit(next);
            }
          }}
          required
          maxLength={60}
          aria-invalid={!SLUG.test(address) || undefined}
          className={inputClass}
        />
      </Field>
      <Field label="Search title (optional)" hint={`${seoTitle.length}/70. Shown in Google and the browser tab.`}>
        <input value={seoTitle} onChange={(e) => type({ seo_title: e.target.value })} maxLength={70} className={inputClass} />
      </Field>
      <Field label="Theme colour" hint="Buttons, highlights and accent sections.">
        <span className="flex gap-2">
          <ColorPicker
            value={HEX.test(v.theme_color) ? v.theme_color : "#000000"}
            onValueChange={(c) => {
              const next = { ...v, theme_color: c };
              setV(next);
              void auto.commit(next);
            }}
            aria-label="Pick theme colour"
          />
          <input value={v.theme_color} onChange={(e) => type({ theme_color: e.target.value })} aria-label="Theme colour hex" className={`${inputClass} font-mono`} />
        </span>
      </Field>
      <div className="sm:col-span-2">
        <Field label="Search description (optional)" hint={`${seoDescription.length}/200. The snippet under the title in search results.`}>
          <textarea value={seoDescription} onChange={(e) => type({ seo_description: e.target.value })} maxLength={200} rows={2} className={textareaClass} />
        </Field>
      </div>
      {invalid ? (
        <p role="alert" className="text-meta text-red sm:col-span-2">
          {invalid}
        </p>
      ) : null}
    </fieldset>
  );
}

export function PublishForm({ slug, id, label }: { slug: string; id: string; label: string }) {
  const { state, form } = useActionForm<FormState>(requestPublish);
  return (
    <form {...form} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <SubmitButton>{label}</SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}

const TAKE_OFFLINE: ConfirmOptions = {
  title: "Take this page offline?",
  body: "Visitors will see a not-found page until it's published again.",
  confirmLabel: "Take offline",
  destructive: true,
};

const DELETE_PAGE: ConfirmOptions = {
  title: "Delete this page and its form responses?",
  body: "The page goes offline now. It stays in the Trash for 30 days, where it can be restored.",
  confirmLabel: "Delete page",
  destructive: true,
};

export function UnpublishForm({ slug, id }: { slug: string; id: string }) {
  const { state, form } = useActionForm<FormState>(unpublishPage, { confirm: TAKE_OFFLINE });
  return (
    <form {...form} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <SubmitButton variant="danger" size="sm">Take offline</SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}

export function DeleteForm({ slug, id }: { slug: string; id: string }) {
  const onSubmit = useConfirmSubmit(DELETE_PAGE);
  return (
    <form action={deletePage} onSubmit={onSubmit}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <SubmitButton variant="danger" size="sm">Delete</SubmitButton>
    </form>
  );
}
