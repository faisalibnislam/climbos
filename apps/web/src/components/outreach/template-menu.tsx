"use client";

// "Templates" for outreach writing (docs/gaps-2026-12.md G25): insert a saved email or snippet, save what's written
// as one, or delete one. Used by the sequence editor and the Unibox reply and New email. The list loads once when
// the writer opens, so the menu opens at once.

import { useEffect, useId, useState, useTransition } from "react";
import { deleteTemplate, listTemplates, saveTemplate, type OutreachTemplate } from "@/app/outreach-template-actions";
import { Button, DropdownMenu, MenuItem, MenuSeparator, Segmented, inputClass, toast } from "@/components/ui";
import { Sheet } from "@/app/app/[slug]/outreach/mailboxes/sheet";

export type { OutreachTemplate };

type Props = {
  slug: string;
  canEdit: boolean;
  /** What's written now, for "Save as template". */
  current: () => { subject: string | null; body: string };
  /** Puts a template in: an email replaces the subject and message, a snippet goes where the person was typing. */
  onInsert: (t: OutreachTemplate) => void;
  /** Whether this writer has a subject line (a reply in a thread doesn't). */
  withSubject?: boolean;
  /** Test seam: templates to start with instead of loading them. */
  initial?: OutreachTemplate[];
};

export function TemplateMenu({ slug, canEdit, current, onInsert, withSubject = true, initial }: Props) {
  const [templates, setTemplates] = useState<OutreachTemplate[] | null>(initial ?? null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (initial) return;
    let live = true;
    void listTemplates(slug).then((r) => {
      if (!live) return;
      if ("error" in r) setError(r.error);
      else setTemplates(r.templates);
    });
    return () => {
      live = false;
    };
  }, [slug, initial]);

  const emails = (templates ?? []).filter((t) => t.kind === "email");
  const snippets = (templates ?? []).filter((t) => t.kind === "snippet");
  return (
    <>
      <DropdownMenu
        align="end"
        trigger={
          <Button type="button" variant="ghost" size="sm">
            Templates
          </Button>
        }
      >
        {templates === null && !error ? <MenuItem disabled>Loading templates…</MenuItem> : null}
        {error ? <MenuItem disabled>{error}</MenuItem> : null}
        {templates && !templates.length ? <MenuItem disabled>No templates yet</MenuItem> : null}
        {emails.map((t) => (
          <MenuItem key={t.id} onClick={() => onInsert(t)}>
            {t.name}
          </MenuItem>
        ))}
        {emails.length && snippets.length ? <MenuSeparator /> : null}
        {snippets.map((t) => (
          <MenuItem key={t.id} onClick={() => onInsert(t)}>
            Snippet: {t.name}
          </MenuItem>
        ))}
        {canEdit ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => setSaving(true)}>Save as template…</MenuItem>
          </>
        ) : null}
      </DropdownMenu>
      {canEdit ? (
        <SaveTemplateSheet
          slug={slug}
          open={saving}
          onOpenChange={setSaving}
          current={current}
          withSubject={withSubject}
          templates={templates ?? []}
          onSaved={(t) => setTemplates((xs) => [...(xs ?? []).filter((x) => x.id !== t.id), t].sort((a, b) => a.name.localeCompare(b.name)))}
          onDeleted={(id) => setTemplates((xs) => (xs ?? []).filter((x) => x.id !== id))}
        />
      ) : null}
    </>
  );
}

function SaveTemplateSheet({
  slug,
  open,
  onOpenChange,
  current,
  withSubject,
  templates,
  onSaved,
  onDeleted,
}: {
  slug: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  current: Props["current"];
  withSubject: boolean;
  templates: OutreachTemplate[];
  onSaved: (t: OutreachTemplate) => void;
  onDeleted: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"email" | "snippet">(withSubject ? "email" : "snippet");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const nameId = useId();
  const save = () =>
    start(async () => {
      setError(null);
      const now = current();
      const r = await saveTemplate(slug, { name, kind, subject: kind === "email" ? now.subject : null, body: now.body });
      if ("error" in r) return setError(r.error);
      onSaved(r.template);
      toast(`Saved the template "${r.template.name}"`, { tone: "success" });
      setName("");
      onOpenChange(false);
    });
  const remove = (t: OutreachTemplate) =>
    start(async () => {
      const r = await deleteTemplate(slug, t.id);
      if ("error" in r) toast(r.error, { tone: "error" });
      else {
        onDeleted(t.id);
        toast(`Deleted the template "${t.name}"`, { tone: "success" });
      }
    });
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Templates" description="Save what you wrote to use again." width="w-[440px]">
      <div className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="text-xs font-medium text-fg-2">
            Name
          </label>
          <input id={nameId} className={inputClass} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Intro for dentists" />
        </div>
        {withSubject ? (
          <Segmented
            aria-label="Template kind"
            value={kind}
            onValueChange={(v) => setKind(v as "email" | "snippet")}
            options={[
              { value: "email", label: "Whole email" },
              { value: "snippet", label: "Snippet" },
            ]}
          />
        ) : null}
        <p className="text-xs text-fg-2">
          {kind === "email" ? "Keeps the subject and the message. Inserting it replaces both." : "Keeps the message only. Inserting it adds it where you were typing."}
        </p>
        {error ? (
          <p role="alert" className="text-xs text-red">
            {error}
          </p>
        ) : null}
        <Button type="button" onClick={save} pending={pending} disabled={pending || !name.trim()}>
          Save template
        </Button>
        {templates.length ? (
          <div className="flex flex-col gap-1 border-t border-line pt-4">
            <h3 className="text-ui font-semibold">Saved templates</h3>
            <ul className="flex flex-col">
              {templates.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-2 py-1 text-ui">
                  <span className="min-w-0 truncate">
                    {t.name}
                    {t.kind === "snippet" ? <span className="text-xs text-fg-2"> (snippet)</span> : null}
                  </span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => remove(t)} disabled={pending}>
                    Delete
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

/**
 * A template's merge fields filled in for a one-off email (a Unibox reply or New email), which isn't personalised
 * when sent: the value when known, else the field's fallback ({{first_name|there}}), else nothing.
 */
export function fillMergeFields(text: string, vars: Record<string, string | null | undefined>): string {
  return text.replace(/\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/gi, (_, key: string, fallback?: string) => vars[key.toLowerCase()]?.trim() || fallback?.trim() || "");
}

/** `text` put into `value` at the textarea's caret (or at the end), on its own lines when it's a block. */
export function insertAtCaret(el: HTMLTextAreaElement | null, value: string, text: string): string {
  if (!value.trim()) return text;
  const at = el && document.activeElement === el ? el.selectionStart : value.length;
  const before = value.slice(0, at);
  const after = value.slice(at);
  const lead = before && !before.endsWith("\n") ? "\n\n" : "";
  return before + lead + text + after;
}
