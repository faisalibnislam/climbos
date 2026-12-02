-- The same as apps/mac/src/engine/local-supabase/native-sql.ts APP_ROLE_SQL (native-sql.test.ts compares them).
do $app$ begin
    if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
    if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
    if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
    if not exists (select from pg_roles where rolname = 'climbos_app') then
      create role climbos_app login nosuperuser nocreatedb nocreaterole nobypassrls inherit;
    end if;
  end $app$;
  grant anon, authenticated, service_role to climbos_app with inherit false, set true;
  grant climbos_owner to climbos_app with inherit true, set false;
