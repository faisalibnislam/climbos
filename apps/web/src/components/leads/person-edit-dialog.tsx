"use client";

// Edit a person (docs/audit-basics-2026-12.md item 1): every field saves itself (autosave, with "Saving… / Saved"
// next to it), and the page behind refreshes, so the change shows everywhere at once. A field changed here is
// marked as a hand edit, which later enrichment and the Directory never overwrite; the line under each field says
// where its value came from.
//
// PersonEditDialog takes the person; PersonEditLoader fetches them first (the People row menu only has part of the
// row) with a progress bar while it waits.

import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useId, useState } from "react";
import { AutoFieldFrame, AutoText, useAutosave } from "@/components/autosave";
import { CopyValue } from "@/components/ui/copy-value";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { buttonClass, inputClass } from "@/components/ui";
import { IconX } from "@/components/icons";
import { PendingProgress } from "@/components/progress";
import { personForEdit, savePersonField } from "@/app/person-actions";
import { fieldSourceLine, personFieldError, type EditablePerson, type FieldSource, type PersonField } from "@/lib/person-fields";
import type { SaveResult } from "@/lib/autosave";
import { CompanyPicker } from "./company-picker";

const popupClass = `${dialogPopupClass.replace("max-w-[440px]", "max-w-[600px]")} max-h-[calc(100dvh-2rem)] overflow-y-auto`;

function saver(slug: string, id: string, field: PersonField) {
  return async (value: unknown): Promise<SaveResult> => {
    const r = await savePersonField(slug, id, field, value).catch(() => ({ error: "Couldn't save" }) as const);
    return "ok" in r && r.ok ? { ok: true } : { error: (r as { error: string }).error };
  };
}

export function PersonEditDialog({ slug, person, open, onOpenChange }: { slug: string; person: EditablePerson; open: boolean; onOpenChange: (open: boolean) => void }) {
  const name = person.full_name || person.email || "this person";
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={popupClass}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Dialog.Title className="text-title">Edit {name}</Dialog.Title>
              <Dialog.Description className="mt-1 text-body text-fg-2">Changes save as you type.</Dialog.Description>
            </div>
            <Dialog.Close aria-label="Close" className={buttonClass("ghost", "md", "w-8 px-0")}>
              <IconX className="size-4" />
            </Dialog.Close>
          </div>
          <div className="mt-4">
            <PersonEditFields slug={slug} person={person} />
          </div>
          <div className="mt-5 flex justify-end">
            <Dialog.Close className={buttonClass("secondary")}>Done</Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Opens the Edit dialog for a person known only by id: loads them, with a progress bar after half a second. */
export function PersonEditLoader({ slug, id, open, onOpenChange }: { slug: string; id: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [person, setPerson] = useState<EditablePerson | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(() => live && setSlow(true), 500);
    personForEdit(slug, id)
      .then((r) => {
        if (!live) return;
        if ("error" in r) setError(r.error);
        else setPerson(r);
      })
      .catch(() => live && setError("Couldn't load the person. Try again."))
      .finally(() => clearTimeout(t));
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, slug, id]);
  if (person) return <PersonEditDialog slug={slug} person={person} open={open} onOpenChange={onOpenChange} />;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={popupClass}>
          <Dialog.Title className="text-title">Edit person</Dialog.Title>
          <div className="mt-4">
            {error ? (
              <p role="alert" className="text-ui text-red">
                {error}
              </p>
            ) : slow ? (
              <PendingProgress pending stages={["Loading their details", "Loading is slow. The database is busy, it'll be a moment."]} expectedMs={3_000} title="Loading their details" />
            ) : null}
          </div>
          <div className="mt-5 flex justify-end">
            <Dialog.Close className={buttonClass("secondary")}>Close</Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The fields themselves, each saving on its own. */
export function PersonEditFields({ slug, person }: { slug: string; person: EditablePerson }) {
  const src = (f: string) => fieldSourceLine(person.enrichment?.[f] as FieldSource | undefined) ?? undefined;
  const text = (field: PersonField, label: string, extra: { placeholder?: string; multiline?: boolean; maxLength?: number; autoComplete?: string } = {}) => (
    <AutoText
      label={label}
      initial={(person[field as keyof EditablePerson] as string | null) ?? ""}
      save={saver(slug, person.id, field)}
      validate={(v) => personFieldError(field, v)}
      hint={src(field)}
      {...extra}
    />
  );
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {text("full_name", "Name", { placeholder: "Ana Lee", maxLength: 200, autoComplete: "off" })}
      {text("role", "Job title", { placeholder: "Practice manager", maxLength: 120 })}
      {text("email", "Email", { placeholder: "ana@company.com", maxLength: 320, autoComplete: "off" })}
      {text("phone", "Phone", { placeholder: "+44 20 7946 0958", maxLength: 40, autoComplete: "off" })}
      <ListField slug={slug} id={person.id} field="other_emails" label="Other emails" initial={person.other_emails} placeholder="ana@gmail.com" />
      <ListField slug={slug} id={person.id} field="other_phones" label="Other phones" initial={person.other_phones} placeholder="+44 7700 900123" />
      {text("linkedin_url", "LinkedIn", { placeholder: "https://www.linkedin.com/in/…", maxLength: 300, autoComplete: "off" })}
      <CompanyField slug={slug} person={person} hint={src("company_id")} />
      {text("location", "Location", { placeholder: "Leeds, UK", maxLength: 200 })}
      <div className="sm:col-span-2">{text("notes", "Notes", { multiline: true, maxLength: 4000, placeholder: "Anything the team should know about them" })}</div>
    </div>
  );
}

function CompanyField({ slug, person, hint }: { slug: string; person: EditablePerson; hint?: string }) {
  const id = useId();
  const [value, setValue] = useState(person.company_id ?? "");
  const [label, setLabel] = useState(person.company_name);
  const auto = useAutosave<string>({ initial: person.company_id ?? "", save: saver(slug, person.id, "company_id"), onExternalChange: setValue });
  return (
    <AutoFieldFrame label="Company" htmlFor={id} hint={hint ?? "Or leave empty: not everyone works at a company you track."} state={auto.state} onRetry={() => void auto.retry()}>
      <CompanyPicker
        id={id}
        slug={slug}
        value={value}
        label={label}
        onChange={(v, name) => {
          setValue(v);
          setLabel(name);
          void auto.commit(v);
        }}
      />
    </AutoFieldFrame>
  );
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Other emails or phones: each with Copy and Remove, and a box to add one. Saves on every add and remove. */
function ListField({ slug, id, field, label, initial, placeholder }: { slug: string; id: string; field: "other_emails" | "other_phones"; label: string; initial: string[]; placeholder: string }) {
  const inputId = useId();
  const [items, setItems] = useState(initial);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const auto = useAutosave<string[]>({ initial, equals: sameList, save: saver(slug, id, field), onExternalChange: setItems });
  const set = (next: string[]) => {
    setItems(next);
    void auto.commit(next);
  };
  const add = () => {
    const v = field === "other_emails" ? draft.trim().toLowerCase() : draft.trim();
    if (!v) return;
    const err = personFieldError(field, [v]);
    if (err) return setProblem(err);
    setProblem(null);
    setDraft("");
    if (!items.includes(v)) set([...items, v]);
  };
  const what = field === "other_emails" ? "email" : "phone";
  return (
    <AutoFieldFrame label={label} htmlFor={inputId} hint={problem ? undefined : `Kept alongside the main ${what}.`} state={auto.state} onRetry={() => void auto.retry()}>
      {items.length ? (
        <ul className="flex flex-col gap-1">
          {items.map((x) => (
            <li key={x} className="flex min-w-0 items-center gap-1 text-ui">
              <CopyValue value={x} label={what} className="min-w-0 flex-1">
                <span className={`min-w-0 [overflow-wrap:anywhere] ${field === "other_phones" ? "tnum" : ""}`}>{x}</span>
              </CopyValue>
              <button type="button" aria-label={`Remove ${x}`} onClick={() => set(items.filter((y) => y !== x))} className={buttonClass("ghost", "sm", "w-7 px-0")}>
                <IconX className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <input
          id={inputId}
          value={draft}
          placeholder={placeholder}
          autoComplete="off"
          onChange={(e) => {
            setDraft(e.target.value);
            if (problem) setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
          aria-invalid={problem ? true : undefined}
          className={`${inputClass} min-w-0 flex-1 ${problem ? "border-red" : ""}`}
        />
        <button type="button" onClick={add} disabled={!draft.trim()} className={buttonClass("secondary")}>
          Add
        </button>
      </div>
      {problem ? (
        <span role="alert" className="text-xs text-red">
          {problem}
        </span>
      ) : null}
    </AutoFieldFrame>
  );
}

/** "Edit" in the person page's header (also pressed by the header's right-click menu). */
export function PersonEditButton({ slug, person }: { slug: string; person: EditablePerson }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-record-action="edit-person" className={buttonClass("secondary")} onClick={() => setOpen(true)}>
        Edit
      </button>
      <PersonEditDialog slug={slug} person={person} open={open} onOpenChange={setOpen} />
    </>
  );
}
