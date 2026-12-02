//! What the local PostgREST needs to know about the database (schema.ts): columns and their types (to cast filter
//! values), primary keys (for upserts), foreign keys (to embed related tables) and database functions (for RPC).
//! Every name the gateway puts in SQL is checked against this cache first.

use std::collections::HashMap;

use tokio_postgres::Client;

#[derive(Debug, Clone)]
pub struct Column {
    pub name: String,
    pub ty: String,
}

#[derive(Debug, Clone)]
pub struct ForeignKey {
    pub name: String,
    pub table: String,
    pub columns: Vec<String>,
    pub ref_table: String,
    pub ref_columns: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Arg {
    pub name: String,
    pub ty: String,
    pub has_default: bool,
}

#[derive(Debug, Clone)]
pub struct Function {
    pub name: String,
    pub args: Vec<Arg>,
    pub return_type: String,
    pub returns_set: bool,
    /// The return type is a row type (a table, a composite, or RETURNS TABLE).
    pub returns_row: bool,
    pub returns_void: bool,
}

#[derive(Debug, Clone, Default)]
pub struct SchemaCache {
    pub columns: HashMap<String, Vec<Column>>,
    pub primary_keys: HashMap<String, Vec<String>>,
    pub foreign_keys: Vec<ForeignKey>,
    pub functions: HashMap<String, Vec<Function>>,
}

impl SchemaCache {
    pub fn col_type(&self, table: &str, col: &str) -> Option<&str> {
        self.columns.get(table)?.iter().find(|c| c.name == col).map(|c| c.ty.as_str())
    }
}

const COLUMNS: &str = "select c.relname::text as table_name, a.attname::text as column_name, format_type(a.atttypid, a.atttypmod) as type
   from pg_attribute a
   join pg_class c on c.oid = a.attrelid
   join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = $1 and c.relkind in ('r', 'v', 'm', 'p', 'f') and a.attnum > 0 and not a.attisdropped
  order by c.relname, a.attnum";

const CONSTRAINTS: &str = "select con.conname::text as name, c.relname::text as table, con.contype::text as type,
        array(select a.attname::text from unnest(con.conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n order by k.i) as columns,
        rc.relname::text as ref_table,
        case when con.contype = 'f' then array(select a.attname::text from unnest(con.confkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n order by k.i) end as ref_columns
   from pg_constraint con
   join pg_class c on c.oid = con.conrelid
   join pg_namespace n on n.oid = c.relnamespace
   left join pg_class rc on rc.oid = con.confrelid
   left join pg_namespace rn on rn.oid = rc.relnamespace
  where n.nspname = $1 and con.contype in ('p', 'f') and (con.contype = 'p' or rn.nspname = $1)";

const FUNCTIONS: &str = "select p.proname::text as name, p.proargnames::text[] as arg_names,
        array(select format_type(t, null) from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) t) as arg_types,
        p.proargmodes::text[] as arg_modes, p.pronargdefaults::int as n_defaults,
        format_type(p.prorettype, null) as return_type, p.proretset as returns_set,
        (t.typtype = 'c' or t.typrelid <> 0 or coalesce(p.proargmodes::text[] && array['t', 'o'], false)) as returns_row
   from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace
   join pg_type t on t.oid = p.prorettype
  where n.nspname = $1 and p.prokind = 'f'";

pub async fn load(client: &Client, schema: &str) -> Result<SchemaCache, tokio_postgres::Error> {
    let mut out = SchemaCache::default();
    for r in client.query(COLUMNS, &[&schema]).await? {
        out.columns.entry(r.get(0)).or_default().push(Column { name: r.get(1), ty: r.get(2) });
    }
    for r in client.query(CONSTRAINTS, &[&schema]).await? {
        let ty: String = r.get(2);
        let table: String = r.get(1);
        let columns: Vec<String> = r.get(3);
        if ty == "p" {
            out.primary_keys.insert(table, columns);
        } else {
            out.foreign_keys.push(ForeignKey { name: r.get(0), table, columns, ref_table: r.get(4), ref_columns: r.get::<_, Option<Vec<String>>>(5).unwrap_or_default() });
        }
    }
    for r in client.query(FUNCTIONS, &[&schema]).await? {
        let names: Vec<Option<String>> = r.get::<_, Option<Vec<Option<String>>>>(1).unwrap_or_default();
        let types: Vec<String> = r.get(2);
        let modes: Option<Vec<String>> = r.get(3);
        let n_defaults: i32 = r.get(4);
        let return_type: String = r.get(5);
        let mut inputs = Vec::new();
        for (i, ty) in types.iter().enumerate() {
            let mode = modes.as_ref().and_then(|m| m.get(i)).map(String::as_str).unwrap_or("i");
            if matches!(mode, "i" | "b" | "v") {
                inputs.push((names.get(i).cloned().flatten().unwrap_or_default(), ty.clone()));
            }
        }
        let first_default = inputs.len() as i64 - n_defaults as i64;
        let f = Function {
            name: r.get(0),
            args: inputs.into_iter().enumerate().map(|(i, (name, ty))| Arg { name, ty, has_default: i as i64 >= first_default }).collect(),
            returns_set: r.get(6),
            returns_row: r.get::<_, bool>(7) || return_type == "record",
            returns_void: return_type == "void",
            return_type,
        };
        out.functions.entry(f.name.clone()).or_default().push(f);
    }
    Ok(out)
}
