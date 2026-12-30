"use client";
// A long list to choose one thing from, with a field in it to find it by typing. Looks like the kit's Select, and the keyboard works the same way.
import { Combobox } from "@base-ui/react/combobox";
import type { ReactNode } from "react";
import { cx, Icon } from "./kit";

export function FindSelect<T extends string>({ label, value, options, title, face, find, onChange, placeholder, className, disabled }: { label: string; value: T; options: readonly T[]; title: (v: T) => string; /** How it is drawn, such as a font in itself. */ face?: (v: T) => ReactNode; /** The ones that fit what was typed. */ find: (typed: string) => readonly T[]; onChange: (v: T) => void; /** What stands in the empty field. */ placeholder: string; className?: string; disabled?: boolean }) {
  return (
    <Combobox.Root<T> items={options} value={value} onValueChange={(v) => { if (v !== null) onChange(v); }} itemToStringLabel={title} filter={(o, typed) => !typed.trim() || find(typed).includes(o)} autoHighlight disabled={disabled}>
      <Combobox.Trigger aria-label={label} className={cx("inline-flex h-9 max-w-full select-none items-center justify-between gap-1.5 rounded-control border border-line-2 bg-surface px-3.5 text-ui font-medium text-fg shadow-xs hover:border-line-3 hover:bg-surface-2 disabled:pointer-events-none disabled:opacity-45", className ?? "w-55")}>
        <span className="truncate">{face?.(value) ?? title(value)}</span><Icon name="chevron-down" size={10} className="shrink-0 text-fg-3" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} align="start" className="z-50">
          <Combobox.Popup aria-label={label} className="pop flex max-h-[min(360px,var(--available-height))] w-(--anchor-width) min-w-64 max-w-(--available-width) flex-col rounded-card bg-surface p-1 text-ui text-fg shadow-md outline-none">
            <div className="relative p-1"><Icon name="magnifying-glass" size={13} className="pointer-events-none absolute left-3.5 top-3.5 text-fg-3" />
              <Combobox.Input aria-label={placeholder} placeholder={placeholder} className="h-9 w-full rounded-control border border-line-3 bg-surface pl-8 pr-3 text-ui text-fg outline-none placeholder:text-fg-2 focus:border-sage focus:ring-3 focus:ring-sage/20" /></div>
            <Combobox.Empty className="px-3 text-fg-2 empty:hidden [&:not(:empty)]:py-2">Nothing by that name.</Combobox.Empty>
            <Combobox.List className="min-h-0 flex-1 overflow-y-auto">
              {(o: T) => <Combobox.Item key={o} value={o} className="flex min-h-8 cursor-default select-none items-center gap-2 rounded-chip px-2 py-1 outline-none data-highlighted:bg-hover"><span className="min-w-0 flex-1 truncate">{face?.(o) ?? title(o)}</span><Combobox.ItemIndicator><Icon name="check" size={12} className="text-sage" /></Combobox.ItemIndicator></Combobox.Item>}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
