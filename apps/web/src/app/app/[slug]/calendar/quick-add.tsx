"use client";

import { Popover } from "@base-ui/react/popover";
import { createContext, use, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { createContent } from "@/app/content-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm, type FormAction } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { buttonClass, DatePicker, Field, inputClass, Select, TimePicker, toast } from "@/components/ui";
import { layerClass, popupClass } from "@/components/ui/styles";
import { IconPlus } from "@/components/icons";
import { CHANNELS, instantIn, KINDS } from "@/lib/content";
import { friendlyDay } from "@/lib/format";

/*
  Adding to the calendar: one "What's it about?" field with "Add", which opens
  a small composer (type, channels as toggle tags, day and time) anchored to
  the button. The "+" on a day opens the same composer with that day set,
  anchored to the day. Dates are in the viewer's own time zone, the same one
  the server used to lay out the grid.
*/

type Composer = { openAt: (anchor: HTMLElement, day: string) => void; title: string; setTitle: (t: string) => void };
const ComposerContext = createContext<Composer | null>(null);

export function ComposerProvider({ slug, timeZone, children }: { slug: string; timeZone: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [day, setDay] = useState("");
  const [title, setTitle] = useState("");
  // Bumped each time it opens, so the fields start from the chosen day.
  const [session, setSession] = useState(0);
  const openAt = useCallback((el: HTMLElement, d: string) => {
    setAnchor(el);
    setDay(d);
    setSession((n) => n + 1);
    setOpen(true);
  }, []);
  const ctx = useMemo(() => ({ openAt, title, setTitle }), [openAt, title]);
  return (
    <ComposerContext value={ctx}>
      {children}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Portal>
          <Popover.Positioner anchor={anchor} className={layerClass} sideOffset={6} align="start" collisionPadding={12}>
            <Popover.Popup className={`${popupClass} w-[min(360px,calc(100vw-24px))] p-4`} aria-label="Add to the calendar">
              <ComposerForm
                key={session}
                slug={slug}
                timeZone={timeZone}
                day={day}
                title={title}
                onTitle={setTitle}
                onDone={() => {
                  setOpen(false);
                  setTitle("");
                }}
              />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </ComposerContext>
  );
}

/** The bar above the calendar: "What's it about?" and Add. */
export function QuickAddBar() {
  const composer = use(ComposerContext);
  const add = useRef<HTMLButtonElement>(null);
  const openNow = () => {
    if (add.current) composer?.openAt(add.current, "");
  };
  return (
    <div className="flex min-w-0 items-center gap-2">
      <input
        value={composer?.title ?? ""}
        onChange={(e) => composer?.setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            openNow();
          }
        }}
        maxLength={200}
        placeholder="What's it about?"
        aria-label="What's it about?"
        className={`${inputClass} w-52 min-w-0 sm:w-72`}
      />
      <button ref={add} type="button" onClick={openNow} className={buttonClass("secondary", "md")}>
        <IconPlus /> Add
      </button>
    </div>
  );
}

/** The "+" on a day: opens the composer with that day, anchored to the day. */
export function AddOnDay({ day, className = "", children }: { day: string; className?: string; children: ReactNode }) {
  const composer = use(ComposerContext);
  return (
    <button type="button" onClick={(e) => composer?.openAt(e.currentTarget, day)} aria-label={`Add something on ${friendlyDay(day)}`} className={className}>
      {children}
    </button>
  );
}

const tagClass = (on: boolean) =>
  `inline-flex h-7 items-center rounded-chip border px-2 text-meta font-medium ${on ? "border-leaf bg-lime-soft text-sage" : "border-line-2 bg-surface text-fg-2 hover:border-line-3 hover:text-fg"}`;

function ComposerForm({ slug, timeZone, day, title, onTitle, onDone }: { slug: string; timeZone: string; day: string; title: string; onTitle: (t: string) => void; onDone: () => void }) {
  const [kind, setKind] = useState("social");
  const [channels, setChannels] = useState<string[]>([]);
  const [when, setWhen] = useState(day);
  // The typed day and time are in the viewer's time zone; the server stores the instant.
  const create = useMemo<FormAction<FormState>>(
    () => (prev, fd) => {
      const d = String(fd.get("day") ?? "");
      fd.set("scheduled_at", d ? instantIn(d, String(fd.get("time") ?? ""), timeZone) : "");
      return createContent(prev, fd);
    },
    [timeZone],
  );
  const { state, form } = useActionForm<FormState>(create, {
    resetOnSuccess: false,
    onResult: (s) => {
      if (s?.error) return;
      toast(s?.ok ?? "Added.", { tone: "success" });
      onDone();
    },
  });
  const toggle = (c: string) => setChannels((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c]));

  return (
    <form {...form} className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      {kind === "social" ? channels.map((c) => <input key={c} type="hidden" name="channels" value={c} />) : null}
      <Field label="What's it about?">
        <input name="title" value={title} onChange={(e) => onTitle(e.target.value)} required maxLength={200} autoFocus className={inputClass} />
      </Field>
      <Field label="Type">
        <Select name="kind" value={kind} onValueChange={setKind} aria-label="Type" options={KINDS.map((k) => ({ value: k.value, label: k.label }))} />
      </Field>
      {kind === "social" ? (
        <div className="flex flex-col gap-1.5" role="group" aria-labelledby="composer-channels">
          <span id="composer-channels" className="text-ui font-medium text-fg">
            Channels
          </span>
          <div className="flex flex-wrap gap-1.5">
            {CHANNELS.map((c) => (
              <button key={c.value} type="button" aria-pressed={channels.includes(c.value)} onClick={() => toggle(c.value)} className={tagClass(channels.includes(c.value))}>
                {c.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)_112px] gap-2">
        <Field label="Day (optional)">
          <DatePicker name="day" value={when} onValueChange={setWhen} clearable timeZone={timeZone} aria-label="Day" />
        </Field>
        <Field label="Time">
          <TimePicker name="time" defaultValue="09:00" aria-label="Time" disabled={!when} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FormMessage state={state} idle={when ? undefined : "No day saves it as an idea."} />
        <SubmitButton className="ml-auto" icon={<IconPlus />}>
          {when ? "Add to calendar" : "Save idea"}
        </SubmitButton>
      </div>
    </form>
  );
}
