import type { PGlite } from "@electric-sql/pglite";

// What the local PostgREST needs to know about the database: columns and
// their types (to cast filter values), primary keys (for upserts), foreign
// keys (to embed related tables) and database functions (for RPC).

export type Column = { name: string; type: string };
export type ForeignKey = { name: string; table: string; columns: string[]; refTable: string; refColumns: string[] };
export type Fn = {
  name: string;
  args: { name: string; type: string; hasDefault: boolean }[];
  returnType: string;
  returnsSet: boolean;
  /** The return type is a row type (a table, a composite, or RETURNS TABLE). */
  returnsRow: boolean;
  returnsVoid: boolean;
};

export type SchemaCache = {
  columns: Map<string, Column[]>;
  primaryKeys: Map<string, string[]>;
  foreignKeys: ForeignKey[];
  functions: Map<string, Fn[]>;
};

export async function loadSchema(db: PGlite, schema = "public"): Promise<SchemaCache> {
  const cols = await db.query<{ table_name: string; column_name: string; type: string }>(
    `select c.relname as table_name, a.attname as column_name, format_type(a.atttypid, a.atttypmod) as type
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relkind in ('r', 'v', 'm', 'p', 'f') and a.attnum > 0 and not a.attisdropped
      order by c.relname, a.attnum`,
    [schema],
  );
  const columns = new Map<string, Column[]>();
  for (const r of cols.rows) {
    const list = columns.get(r.table_name) ?? [];
    list.push({ name: r.column_name, type: r.type });
    columns.set(r.table_name, list);
  }

  const cons = await db.query<{ name: string; table: string; type: string; columns: string[]; ref_table: string | null; ref_columns: string[] | null }>(
    `select con.conname as name, c.relname as table, con.contype as type,
            array(select a.attname from unnest(con.conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n order by k.i) as columns,
            rc.relname as ref_table,
            case when con.contype = 'f' then array(select a.attname from unnest(con.confkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n order by k.i) end as ref_columns
       from pg_constraint con
       join pg_class c on c.oid = con.conrelid
       join pg_namespace n on n.oid = c.relnamespace
       left join pg_class rc on rc.oid = con.confrelid
       left join pg_namespace rn on rn.oid = rc.relnamespace
      where n.nspname = $1 and con.contype in ('p', 'f') and (con.contype = 'p' or rn.nspname = $1)`,
    [schema],
  );
  const primaryKeys = new Map<string, string[]>();
  const foreignKeys: ForeignKey[] = [];
  for (const r of cons.rows) {
    if (r.type === "p") primaryKeys.set(r.table, r.columns);
    else foreignKeys.push({ name: r.name, table: r.table, columns: r.columns, refTable: r.ref_table!, refColumns: r.ref_columns! });
  }

  const fns = await db.query<{ name: string; arg_names: string[] | null; arg_types: string[]; arg_modes: string[] | null; n_defaults: number; return_type: string; returns_set: boolean; returns_row: boolean }>(
    `select p.proname as name, p.proargnames as arg_names,
            array(select format_type(t, null) from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) t) as arg_types,
            p.proargmodes::text[] as arg_modes, p.pronargdefaults as n_defaults,
            format_type(p.prorettype, null) as return_type, p.proretset as returns_set,
            (t.typtype = 'c' or t.typrelid <> 0 or p.proargmodes::text[] && array['t', 'o']) as returns_row
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       join pg_type t on t.oid = p.prorettype
      where n.nspname = $1 and p.prokind = 'f'`,
    [schema],
  );
  const functions = new Map<string, Fn[]>();
  for (const r of fns.rows) {
    const names = r.arg_names ?? [];
    const modes = r.arg_modes ?? r.arg_types.map(() => "i");
    const inputs: { name: string; type: string }[] = [];
    r.arg_types.forEach((type, i) => {
      if (modes[i] === "i" || modes[i] === "b" || modes[i] === "v") inputs.push({ name: names[i] ?? "", type });
    });
    const firstDefault = inputs.length - r.n_defaults;
    const fn: Fn = {
      name: r.name,
      args: inputs.map((a, i) => ({ ...a, hasDefault: i >= firstDefault })),
      returnType: r.return_type,
      returnsSet: r.returns_set,
      returnsRow: r.returns_row || r.return_type === "record",
      returnsVoid: r.return_type === "void",
    };
    const list = functions.get(r.name) ?? [];
    list.push(fn);
    functions.set(r.name, list);
  }
  return { columns, primaryKeys, foreignKeys, functions };
}
