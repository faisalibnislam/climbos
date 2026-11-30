"use client";

import { useState } from "react";
import { Button, ErrorText, Segmented, Select, inputClass } from "@/components/ui";
import { PendingProgress } from "@/components/progress";
import { createClient } from "@/lib/supabase/client";
import { LocalDatabasePicker } from "./local-database";

// The Mac app only (NEXT_PUBLIC_CLIMBOS_LOCAL): import a file straight from
// this computer, whatever its size, instead of uploading it, or a live
// database (local-database.tsx). The engine answers these calls itself
// (apps/mac/src/engine/directory/rpc.ts): it opens the system's file chooser,
// reads the file's first rows and its tables or sheets, and later streams the
// whole file through DuckDB.

export type LocalPreview = {
  kind: "csv" | "sql" | "sqlite" | "xlsx" | "json" | "parquet" | "pgdump" | "postgres" | "mysql";
  path: string;
  filename: string;
  bytes: number;
  headers: string[];
  sample: string[][];
  tables?: { name: string; columns: string[]; rows?: number | null }[];
  table?: string | null;
  rows?: number | null;
  connection_id?: string;
  query?: string | null;
};

const KIND: Record<LocalPreview["kind"], string> = {
  csv: "CSV",
  sql: "SQL dump",
  sqlite: "SQLite database",
  xlsx: "Excel workbook",
  json: "JSON",
  parquet: "Parquet",
  pgdump: "pg_dump archive",
  postgres: "Postgres",
  mysql: "MySQL",
};

export const sizeLabel = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(1)} MB`);

export async function localRpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await createClient().rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/** A file on this Mac, or a live database. */
export function LocalSourcePicker({ disabled, picked, onPicked }: { disabled: boolean; picked: LocalPreview | null; onPicked: (p: LocalPreview | null) => void }) {
  const [from, setFrom] = useState<"file" | "database">("file");
  return (
    <div className="flex min-w-0 flex-col gap-3 sm:col-span-2">
      <Segmented
        value={from}
        onValueChange={(v) => {
          setFrom(v as "file" | "database");
          onPicked(null);
        }}
        options={[
          { value: "file", label: "File on this Mac" },
          { value: "database", label: "Database" },
        ]}
        disabled={disabled}
        aria-label="Import from"
      />
      {from === "file" ? <LocalFilePicker disabled={disabled} picked={picked} onPicked={onPicked} /> : <LocalDatabasePicker disabled={disabled} picked={picked} onPicked={onPicked} />}
    </div>
  );
}

export function LocalFilePicker({ disabled, picked, onPicked }: { disabled: boolean; picked: LocalPreview | null; onPicked: (p: LocalPreview | null) => void }) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preview = async (p: string, table?: string | null) => {
    setError(null);
    setBusy(true);
    try {
      onPicked(await localRpc<LocalPreview>("climbos_directory_preview", { path: p, table: table ?? null }));
    } catch (e) {
      onPicked(null);
      setError(e instanceof Error ? e.message : "That file can't be read.");
    } finally {
      setBusy(false);
    }
  };

  const choose = async () => {
    setError(null);
    try {
      const r = await localRpc<{ path: string | null }>("climbos_directory_pick_file");
      if (!r.path) return;
      setPath(r.path);
      await preview(r.path);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The file chooser didn't open. Type or paste the path instead.");
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
      <p className="text-ui font-medium text-fg">File on this Mac</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" onClick={() => void choose()} disabled={disabled || busy}>
          Choose file on this Mac…
        </Button>
        <span className="text-meta text-fg-2">or</span>
        <input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && path.trim()) {
              e.preventDefault();
              void preview(path.trim());
            }
          }}
          className={`${inputClass} min-w-0 flex-1 basis-64`}
          placeholder="/Volumes/Drive/contacts.csv"
          aria-label="Path to the file"
          disabled={disabled || busy}
        />
        <Button type="button" variant="secondary" onClick={() => void preview(path.trim())} disabled={disabled || busy || !path.trim()}>
          Read file
        </Button>
      </div>
      <p className="text-meta text-fg-2">
        CSV or TSV of any size, Excel (.xlsx), JSON or NDJSON, Parquet, a SQL dump (pg_dump in any format, or mysqldump; read but never run) or a SQLite file.
        It&apos;s read where it is, not copied.
      </p>
      <PendingProgress pending={busy} stages={["Opening the file", "Finding its columns and tables", "Reading sample rows"]} expectedMs={2500} />
      <ErrorText>{error}</ErrorText>
      {picked ? (
        <div className="flex flex-wrap items-center gap-3 text-meta text-fg-2">
          <span>
            {picked.filename} · {KIND[picked.kind]}
            {picked.bytes ? ` · ${sizeLabel(picked.bytes)}` : ""}
            {picked.rows && !picked.tables?.length ? ` · about ${picked.rows.toLocaleString("en-GB")} rows` : ""}
          </span>
          {picked.tables?.length ? (
            <Select
              value={picked.table ?? ""}
              onValueChange={(t) => void preview(picked.path, t)}
              options={picked.tables.map((t) => ({ value: t.name, label: `${t.name} (${t.columns.length} columns${t.rows ? `, about ${t.rows.toLocaleString("en-GB")} rows` : ""})` }))}
              aria-label={picked.kind === "xlsx" ? "Sheet to import" : "Table to import"}
              disabled={disabled || busy}
              className="min-w-56"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
