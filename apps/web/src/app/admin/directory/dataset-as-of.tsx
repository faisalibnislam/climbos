"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { DatePicker } from "@/components/ui/date-picker";
import { localRpc } from "./local-file";

/**
 * A dataset's "Data as of" date: when its data was collected (an Apollo 2018 file imported today isn't fresh). Find's
 * person sheet shows it as "Data from Mar 2018", and the "Data newer than" filter reads it; without one the dataset
 * counts as of its import day. Its trust halves every 3 years of this date's age (Settings › Which source wins); without
 * one its trust doesn't age. It saves itself when a day is picked or cleared.
 */
export function DatasetAsOf({ id, value: saved0, editable }: { id: string; value: string | null | undefined; editable: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState(saved0 ?? "");
  const today = new Date().toISOString().slice(0, 10);
  const auto = useAutosave<string>({
    initial: saved0 ?? "",
    delay: 0,
    onExternalChange: setValue,
    save: async (v) => {
      try {
        await localRpc("climbos_directory_dataset_as_of", { dataset_id: id, as_of: v || null });
        router.refresh();
        return { ok: true };
      } catch (e) {
        return { error: e instanceof Error ? e.message : "Couldn't save" };
      }
    },
  });
  if (!editable) return <span>{saved0 ? asOfLabel(saved0) : "Not set (date unknown: Find uses its import day, trust doesn't age)"}</span>;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <DatePicker
        aria-label="Data as of"
        size="sm"
        className="w-44"
        value={value}
        max={today}
        min="1970-01-01"
        placeholder="Not set"
        onValueChange={(v) => {
          setValue(v);
          auto.change(v);
        }}
      />
      {auto.state.status !== "idle" ? <SaveStatus state={auto.state} onRetry={() => void auto.retry()} /> : <span className="text-fg-2">{value ? null : "Date unknown: trust doesn't age"}</span>}
    </span>
  );
}

/** "Mar 2018" for a stored day. */
export function asOfLabel(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
}
