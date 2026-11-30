"use client";

import { useActionState, useState } from "react";
import { deletePage, requestPublish, savePageSettings, unpublishPage } from "@/app/page-actions";
import type { FormState } from "@/app/actions";
import { Button, ColorPicker, Field, inputClass, textareaClass, useConfirmSubmit, type ConfirmOptions } from "@/components/ui";
import { IconCheck } from "@/components/icons";

function Status({ state }: { state: FormState }) {
  if (state?.error) return <span role="alert" className="text-xs text-red">{state.error}</span>;
  if (state?.ok) return <span role="status" className="text-xs text-sage">{state.ok}</span>;
  return null;
}

export type SettingsValues = { title: string; slug: string; seo_title: string | null; seo_description: string | null; theme_color: string };

export function SettingsForm({ slug, id, values, readOnly }: { slug: string; id: string; values: SettingsValues; readOnly: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(savePageSettings, undefined);
  const [color, setColor] = useState(values.theme_color);
  const [seoTitle, setSeoTitle] = useState(values.seo_title ?? "");
  const [seoDescription, setSeoDescription] = useState(values.seo_description ?? "");
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <fieldset disabled={readOnly} className="contents">
        <Field label="Page name">
          <input name="title" defaultValue={values.title} required maxLength={120} className={inputClass} />
        </Field>
        <Field label="Address" hint={`climbos.app/p/${slug}/…`}>
          <input name="page_slug" defaultValue={values.slug} required maxLength={60} pattern="[a-z0-9][a-z0-9\-]*" data-pattern-message="Use lowercase letters, numbers and dashes, starting with a letter or number." className={inputClass} />
        </Field>
        <Field label="Search title" hint={`${seoTitle.length}/70. Shown in Google and the browser tab.`}>
          <input name="seo_title" value={seoTitle} onChange={(e) => setSeoTitle(e.target.value)} maxLength={70} className={inputClass} />
        </Field>
        <Field label="Theme colour" hint="Buttons, highlights and accent sections.">
          <span className="flex gap-2">
            <ColorPicker value={/^#[0-9a-fA-F]{6}$/.test(color) ? color : "#000000"} onValueChange={setColor} aria-label="Pick theme colour" />
            <input name="theme_color" value={color} onChange={(e) => setColor(e.target.value)} pattern="#[0-9a-fA-F]{6}" data-pattern-message="Use a hex colour like #2f3c29." aria-label="Theme colour hex" className={`${inputClass} font-mono`} />
          </span>
        </Field>
        <div className="sm:col-span-2">
          <Field label="Search description" hint={`${seoDescription.length}/200. The snippet under the title in search results.`}>
            <textarea name="seo_description" value={seoDescription} onChange={(e) => setSeoDescription(e.target.value)} maxLength={200} rows={2} className={textareaClass} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <Button type="submit" variant="secondary" disabled={pending}>
            <IconCheck /> {pending ? "Saving…" : "Save settings"}
          </Button>
          <Status state={state} />
        </div>
      </fieldset>
    </form>
  );
}

export function PublishForm({ slug, id, label }: { slug: string; id: string; label: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(requestPublish, undefined);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <Button type="submit" disabled={pending}>{pending ? "Sending…" : label}</Button>
      <Status state={state} />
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
  body: "This can't be undone.",
  confirmLabel: "Delete page",
  destructive: true,
};

export function UnpublishForm({ slug, id }: { slug: string; id: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(unpublishPage, undefined);
  const onSubmit = useConfirmSubmit(TAKE_OFFLINE);
  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="danger" size="sm" disabled={pending}>Take offline</Button>
      <Status state={state} />
    </form>
  );
}

export function DeleteForm({ slug, id }: { slug: string; id: string }) {
  const onSubmit = useConfirmSubmit(DELETE_PAGE);
  return (
    <form action={deletePage} onSubmit={onSubmit}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="danger" size="sm">Delete</Button>
    </form>
  );
}
