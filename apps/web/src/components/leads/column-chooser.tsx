"use client";

// "Columns" beside the sort on Companies and People: tick the columns to show. Saved for the person straight
// away (user_settings.table_columns, set_my_table_columns), so it follows them to every Mac and workspace.

import { Popover } from "@base-ui/react/popover";
import { useState } from "react";
import { setTableColumns } from "@/app/list-actions";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { Checkbox } from "@/components/ui";
import { buttonClass, layerClass, popupClass, triggerCollision } from "@/components/ui/styles";
import { IconChevronDown } from "@/components/icons";
import { TABLE_COLUMNS, type TableName } from "./table-basics";

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

export function ColumnChooser({ table, hidden }: { table: TableName; hidden: string[] }) {
  const [off, setOff] = useState<string[]>(hidden);
  const auto = useAutosave<string[]>({
    initial: hidden,
    delay: 0,
    equals: sameSet,
    onExternalChange: setOff,
    save: async (v) => {
      const r = await setTableColumns(table, v);
      return "error" in r ? { error: r.error } : { ok: true };
    },
  });
  const cols = TABLE_COLUMNS[table];
  const shown = cols.length - off.length;
  return (
    <Popover.Root>
      <Popover.Trigger className={buttonClass("secondary")} aria-label={`Columns: ${shown} of ${cols.length} shown`}>
        Columns
        <IconChevronDown className="size-4 text-fg-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} side="bottom" align="end" sideOffset={6} collisionPadding={12}>
          <Popover.Popup className={`${popupClass} flex max-h-[var(--available-height)] w-[min(260px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto p-3`}>
            <Popover.Title className="text-section-title">Columns</Popover.Title>
            <div className="flex flex-col gap-2">
              {cols.map((c) => (
                <Checkbox
                  key={c.key}
                  label={c.label}
                  checked={!off.includes(c.key)}
                  onCheckedChange={(on: boolean) => {
                    const next = on ? off.filter((k) => k !== c.key) : [...off, c.key];
                    setOff(next);
                    void auto.commit(next);
                  }}
                />
              ))}
            </div>
            <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
