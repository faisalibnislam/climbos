// The tables and writes the sync compatibility tests use on both sides (rust-compat.test.ts, sync-live.test.ts and
// src-tauri/src/sync/compat.rs, through ts-fixture.json).

/** Tables with every kind of column the app syncs. */
export const DDL = `
  create table public.compat_items (
    id uuid primary key, name text not null, n int, big bigint, price numeric(12, 2), ratio float8, done boolean,
    tags text[], nums int[], meta jsonb, raw json, blob bytea, at timestamptz, day date, local_at timestamp, note text,
    size int generated always as (length(name)) stored
  );
  create table public.compat_links (a int, b text, payload jsonb not null, primary key (a, b));
`;

/** Inserts, updates, a changed primary key and deletes, with awkward values. */
export const WRITES = `
  insert into public.compat_items (id, name, n, big, price, ratio, done, tags, nums, meta, raw, blob, at, day, local_at, note) values
    ('00000000-0000-4000-8000-000000000001', 'Ünïcødé ✓ "quoted" \\ back', 1, 9007199254740991, 1234567890.12, 0.1, true, '{a,"b c",NULL}', '{1,2,3}',
     '{"k": [1, 2.5, null], "s": "x", "deep": {"t": true}}', '{"raw": 1}', '\\x00ff10', '2026-12-03 10:11:12.345+00', '2026-12-03', '2026-12-03 08:00:00', null),
    ('00000000-0000-4000-8000-000000000002', 'second', null, -5, 0, -1e-7, false, '{}', null, '"just a string"', 'null', null, null, null, null, 'n'),
    ('00000000-0000-4000-8000-000000000003', 'to delete', 3, 3, 3, 3, null, null, null, 'null', null, null, null, null, null, null);
  update public.compat_items set name = 'second, edited', meta = '{"edited": true}' where id = '00000000-0000-4000-8000-000000000002';
  update public.compat_items set id = '00000000-0000-4000-8000-000000000004' where id = '00000000-0000-4000-8000-000000000001';
  delete from public.compat_items where id = '00000000-0000-4000-8000-000000000003';
  insert into public.compat_links values (1, 'x', '{"a": 1}'), (1, 'y', '[]'), (2, 'x', 'null');
  delete from public.compat_links where a = 1 and b = 'y';
`;
