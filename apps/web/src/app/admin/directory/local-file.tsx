"use client";

import { createClient } from "@/lib/supabase/client";
import type { ImportSpaceCheck } from "./space-check";

// The Mac app only (NEXT_PUBLIC_CLIMBOS_LOCAL): what the engine says about a
// file on this computer or a live database it previews (import-dialog.tsx
// shows it), and the call that reaches the engine's climbos_directory_* RPCs
// (apps/mac/src/engine/directory/rpc.ts). The engine opens the system's file
// chooser, reads the file's first rows and its tables or sheets, and later
// streams the whole file through DuckDB.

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
  /** The engine's up-front space check (shown in the check step). */
  space?: ImportSpaceCheck | null;
};

export const KIND: Record<LocalPreview["kind"], string> = {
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
