"use client";

// A list's name on the Lists page: a link to the list. Rename (the row's ⋯ or right-click menu) turns it into a
// field that saves itself as it is typed; Enter, Escape or leaving the field ends renaming, and the save's
// status stays beside the name until it has saved.

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { renameList } from "@/app/list-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { inputClass } from "@/components/ui";

/** The ⋯ menu's Rename asks the row's name to switch to its field. */
export const RENAME_LIST_EVENT = "climbos:rename-list";

export function ListName({ slug, id, name, href, canEdit }: { slug: string; id: string; name: string; href: string; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const field = useRef<HTMLInputElement>(null);
  // The menu that asked for Rename hands focus back to its button as it closes: don't take that as leaving.
  const openedAt = useRef(0);
  const auto = useAutosave<string>({
    initial: name,
    delay: 600,
    onExternalChange: setValue,
    validate: (v) => (!v.trim() ? "Give the list a name." : v.trim().length > 80 ? "Keep the name under 80 characters." : null),
    save: async (v) => {
      const r = await renameList(slug, id, v);
      return "error" in r ? { error: r.error } : { ok: true };
    },
  });
  useEffect(() => {
    const open = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== id) return;
      openedAt.current = Date.now();
      setEditing(true);
    };
    window.addEventListener(RENAME_LIST_EVENT, open);
    return () => window.removeEventListener(RENAME_LIST_EVENT, open);
  }, [id]);
  useEffect(() => {
    if (editing) field.current?.select();
  }, [editing]);
  const done = () => {
    void auto.flush();
    setEditing(false);
  };
  if (editing && canEdit) {
    return (
      <span className="flex min-w-0 flex-col gap-1">
        <input
          ref={field}
          value={value}
          maxLength={80}
          aria-label="List name"
          aria-invalid={auto.state.status === "invalid" || undefined}
          className={`${inputClass} h-8 max-w-sm`}
          onChange={(e) => {
            setValue(e.target.value);
            auto.change(e.target.value);
          }}
          onBlur={() => {
            if (Date.now() - openedAt.current < 500) setTimeout(() => field.current?.focus(), 0);
            else done();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "Escape") {
              e.preventDefault();
              done();
            }
          }}
        />
        <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Link href={href} className="truncate font-medium hover:underline">
        {value.trim() || name}
      </Link>
      {auto.state.status !== "idle" ? <SaveStatus state={auto.state} onRetry={() => void auto.retry()} /> : null}
    </span>
  );
}
