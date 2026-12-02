"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { SaveStatus, useAutosave } from "@/components/autosave";
import { inputClass } from "@/components/ui/styles";
import { Tooltip } from "@/components/ui/tooltip";
import { localRpc } from "./local-file";

/**
 * A dataset's name in its row. Click it (or ⋯ › Rename) to edit in place: it saves itself a moment after typing
 * stops, on Enter and when it loses focus (Saving… / Saved / Couldn't save · Retry); Escape puts back the name it
 * had. Empty names and names another dataset has are refused next to the field. The engine renames by id, so the
 * new name shows everywhere the dataset does.
 */
export function DatasetName({
  id,
  name: saved0,
  editable,
  editing,
  onEditingChange,
}: {
  id: string;
  name: string;
  editable: boolean;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
}) {
  const router = useRouter();
  const [saved, setSaved] = useState(saved0);
  const [value, setValue] = useState(saved0);
  const start = useRef(saved0);
  const auto = useAutosave<string>({
    initial: saved0,
    validate: (v) => (v.trim() ? null : "Give the dataset a name."),
    equals: (a, b) => a.trim() === b.trim(),
    save: async (v) => {
      try {
        const r = await localRpc<{ name: string }>("climbos_directory_rename_dataset", { dataset_id: id, name: v });
        setSaved(r.name);
        router.refresh();
        return { ok: true };
      } catch (e) {
        // Refused (a name another dataset has): back to the field, with the reason beside it.
        onEditingChange(true);
        return { error: e instanceof Error ? e.message : "Couldn't save" };
      }
    },
  });
  const invalid = auto.state.status === "invalid" ? auto.state.message : null;
  const failed = auto.state.status === "error";

  const begin = () => {
    start.current = saved;
    setValue(saved);
    onEditingChange(true);
  };
  const finish = () => {
    // An empty name stays open, with the reason beside it.
    if (!value.trim()) return;
    void auto.flush();
    onEditingChange(false);
  };
  const cancel = () => {
    setValue(start.current);
    auto.change(start.current);
    void auto.flush();
    onEditingChange(false);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  };

  if (editing && editable) {
    return (
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-2">
          <input
            autoFocus
            value={value}
            maxLength={120}
            aria-label="Dataset name"
            aria-invalid={invalid || failed ? true : undefined}
            onChange={(e) => {
              setValue(e.target.value);
              auto.change(e.target.value);
            }}
            onBlur={finish}
            onKeyDown={onKey}
            className={`${inputClass} h-7 min-w-0 max-w-sm flex-1 px-2 text-ui font-medium ${invalid || failed ? "border-red" : ""}`}
          />
          {invalid ? null : <SaveStatus state={auto.state} onRetry={() => void auto.retry()} />}
        </span>
        {invalid ? (
          <span role="alert" className="text-xs text-red">
            {invalid}
          </span>
        ) : null}
      </span>
    );
  }
  if (!editable) return <span className="min-w-0 truncate font-medium">{saved}</span>;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Tooltip content="Rename" className="flex min-w-0">
        <button type="button" onClick={begin} className="min-w-0 truncate rounded-tiny text-left font-medium hover:underline hover:decoration-fg-3 hover:underline-offset-4" aria-label={`Rename ${saved}`}>
          {saved}
        </button>
      </Tooltip>
      {auto.state.status !== "idle" && auto.state.status !== "invalid" ? <SaveStatus state={auto.state} onRetry={() => void auto.retry()} /> : null}
    </span>
  );
}

const FILLER = new Set(["csv", "tsv", "txt", "xlsx", "xls", "json", "ndjson", "parquet", "sql", "export", "exported", "download", "data", "dataset", "database", "file", "final", "copy", "lead", "leads", "generation", "platform", "list"]);
const UPPER = new Set(["us", "usa", "uk", "eu", "ca", "au", "nz", "ceo", "cto", "cfo", "vp", "b2b", "b2c", "saas", "smb"]);

/**
 * A tidy name from a file name, for the import dialog to pre-fill: "93M-US-apollo.io-Lead-Generation-Platform-Personal-csv-2018"
 * → "Apollo US personal 2018". A brand written as a domain (apollo.io) leads, counts (93M) and file words go, a year goes last.
 */
export function tidyDatasetName(filename: string): string {
  const stem = filename.replace(/\.(csv|tsv|txt|sql|sqlite|sqlite3|db|xlsx|xlsm|json|ndjson|jsonl|parquet|dump|backup|gz)$/i, "");
  const tokens = stem.split(/[\s_-]+/).filter(Boolean);
  let brand: string | null = null;
  const words: string[] = [];
  let year: string | null = null;
  for (const t of tokens) {
    const domain = t.match(/^([a-z0-9]+)\.(io|com|ai|co|net|org|app)$/i);
    if (domain && !brand) brand = domain[1]![0]!.toUpperCase() + domain[1]!.slice(1).toLowerCase();
    else if (/^(19|20)\d{2}$/.test(t) && !year) year = t;
    else if (/^\d+(\.\d+)?[kmb]?$/i.test(t) || FILLER.has(t.toLowerCase())) continue;
    else words.push(UPPER.has(t.toLowerCase()) ? t.toUpperCase() : t.toLowerCase());
  }
  const parts = [...(brand ? [brand] : []), ...words, ...(year ? [year] : [])];
  if (!parts.length) return stem.slice(0, 120);
  const out = parts.join(" ");
  return (out[0]!.toUpperCase() + out.slice(1)).slice(0, 120);
}
