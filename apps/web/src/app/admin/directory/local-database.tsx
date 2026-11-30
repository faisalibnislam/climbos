"use client";

import { useEffect, useState } from "react";
import { Button, ErrorText, Field, Select, inputClass, textareaClass } from "@/components/ui";
import { PendingProgress } from "@/components/progress";
import { localRpc, type LocalPreview } from "./local-file";

// The Mac app only (NEXT_PUBLIC_CLIMBOS_LOCAL): import from a live Postgres or
// MySQL/MariaDB database, read only. The engine connects (the password goes
// to the Mac's Keychain, never to the database or a file), lists the tables
// with their row counts, and previews a table or a SELECT query
// (apps/mac/src/engine/directory/databases.ts).

type Saved = { id: string; engine: "postgres" | "mysql"; host: string; port: number; database: string; user: string; ssl: Ssl; label: string };
type Ssl = "off" | "require" | "verify";

const NEW = "new";
const QUERY = "__query__";

const ENGINES = [
  { value: "postgres", label: "Postgres" },
  { value: "mysql", label: "MySQL or MariaDB" },
];
const SSL = [
  { value: "verify", label: "Encrypted, check the certificate" },
  { value: "require", label: "Encrypted, don't check the certificate" },
  { value: "off", label: "Not encrypted (this computer or network only)" },
];

export function LocalDatabasePicker({ disabled, picked, onPicked }: { disabled: boolean; picked: LocalPreview | null; onPicked: (p: LocalPreview | null) => void }) {
  const [saved, setSaved] = useState<Saved[]>([]);
  const [choice, setChoice] = useState<string>(NEW);
  const [engine, setEngine] = useState<"postgres" | "mysql">("postgres");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [database, setDatabase] = useState("");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [ssl, setSsl] = useState<Ssl>("verify");
  const [connection, setConnection] = useState<string | null>(null);
  const [tables, setTables] = useState<{ name: string; rows: number | null }[]>([]);
  const [table, setTable] = useState<string>("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<"connect" | "preview" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    localRpc<Saved[]>("climbos_directory_db_connections")
      .then(setSaved)
      .catch(() => {});
  }, []);

  const useSaved = (id: string) => {
    setChoice(id);
    setConnection(null);
    setTables([]);
    onPicked(null);
    const s = saved.find((x) => x.id === id);
    if (!s) return;
    setEngine(s.engine);
    setHost(s.host);
    setPort(String(s.port));
    setDatabase(s.database);
    setUser(s.user);
    setSsl(s.ssl);
    setPassword("");
  };

  const preview = async (conn: string, t: string, q?: string) => {
    setError(null);
    setBusy("preview");
    try {
      onPicked(await localRpc<LocalPreview>("climbos_directory_preview", t === QUERY ? { connection_id: conn, query: q ?? query } : { connection_id: conn, table: t }));
    } catch (e) {
      onPicked(null);
      setError(e instanceof Error ? e.message : "That table can't be read.");
    } finally {
      setBusy(null);
    }
  };

  const connect = async () => {
    setError(null);
    setBusy("connect");
    onPicked(null);
    try {
      const r = await localRpc<{ connection: Saved; tables: { name: string; rows: number | null }[] }>("climbos_directory_db_connect", {
        id: choice === NEW ? null : choice,
        engine,
        host,
        port: port || null,
        database,
        user,
        password,
        ssl,
      });
      setPassword("");
      setConnection(r.connection.id);
      setChoice(r.connection.id);
      setSaved((all) => [r.connection, ...all.filter((x) => x.id !== r.connection.id)]);
      setTables(r.tables);
      const first = r.tables[0]?.name ?? QUERY;
      setTable(first);
      setBusy(null);
      if (first !== QUERY) await preview(r.connection.id, first);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect.");
      setBusy(null);
    }
  };

  const off = disabled || busy !== null;
  const tableOptions = [
    ...tables.map((t) => ({ value: t.name, label: `${t.name}${t.rows !== null ? ` (about ${t.rows.toLocaleString("en-GB")} rows)` : ""}` })),
    { value: QUERY, label: "Custom SELECT query…" },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-3 sm:col-span-2">
      {saved.length ? (
        <Field label="Connection">
          <Select
            value={choice}
            onValueChange={useSaved}
            options={[...saved.map((s) => ({ value: s.id, label: s.label })), { value: NEW, label: "New connection" }]}
            aria-label="Saved connection"
            disabled={off}
          />
        </Field>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Database type">
          <Select value={engine} onValueChange={(v) => setEngine(v as "postgres" | "mysql")} options={ENGINES} aria-label="Database type" disabled={off} />
        </Field>
        <Field label="Host">
          <input value={host} onChange={(e) => setHost(e.target.value)} className={inputClass} placeholder="db.example.com" autoComplete="off" disabled={off} />
        </Field>
        <Field label="Port">
          <input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))} inputMode="numeric" className={inputClass} placeholder={engine === "postgres" ? "5432" : "3306"} disabled={off} />
        </Field>
        <Field label="Database">
          <input value={database} onChange={(e) => setDatabase(e.target.value)} className={inputClass} autoComplete="off" disabled={off} />
        </Field>
        <Field label="User" hint="A user that can only read is safest.">
          <input value={user} onChange={(e) => setUser(e.target.value)} className={inputClass} autoComplete="off" disabled={off} />
        </Field>
        <Field label="Password" hint={choice !== NEW ? "Saved in the Keychain. Type it only to change it." : "Kept in this Mac's Keychain."}>
          <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" className={inputClass} autoComplete="new-password" disabled={off} />
        </Field>
        <Field label="Security" className="sm:col-span-2">
          <Select value={ssl} onValueChange={(v) => setSsl(v as Ssl)} options={SSL} aria-label="Connection security" disabled={off} />
        </Field>
        <div className="flex items-end">
          <Button type="button" variant="secondary" onClick={() => void connect()} disabled={off || !host.trim() || !database.trim() || !user.trim() || (choice === NEW && !password)}>
            {connection ? "Connect again" : "Connect"}
          </Button>
        </div>
      </div>
      <PendingProgress pending={busy === "connect"} stages={["Connecting", "Opening a read-only session", "Listing tables and row counts"]} expectedMs={2500} />
      {connection ? (
        <div className="flex flex-col gap-2">
          <Select
            value={table}
            onValueChange={(t) => {
              setTable(t);
              onPicked(null);
              if (t !== QUERY) void preview(connection, t);
            }}
            options={tableOptions}
            aria-label="Table to import"
            disabled={off}
            className="min-w-56"
          />
          {table === QUERY ? (
            <div className="flex flex-col gap-2">
              <textarea
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className={`${textareaClass} font-mono`}
                placeholder="select email, first_name, last_name, company from customers where country = 'US'"
                aria-label="SELECT query"
                disabled={off}
              />
              <div>
                <Button type="button" variant="secondary" onClick={() => void preview(connection, QUERY)} disabled={off || !query.trim()}>
                  Preview query
                </Button>
              </div>
              <p className="text-meta text-fg-2">One SELECT that only reads. It runs in a read-only transaction.</p>
            </div>
          ) : null}
        </div>
      ) : null}
      <PendingProgress pending={busy === "preview"} stages={["Reading the columns", "Reading sample rows"]} expectedMs={1500} />
      <ErrorText>{error}</ErrorText>
      {picked && connection ? <p className="text-meta text-fg-2">{picked.filename}{picked.query ? " · custom query" : picked.table ? ` · ${picked.table}` : ""}</p> : null}
    </div>
  );
}
