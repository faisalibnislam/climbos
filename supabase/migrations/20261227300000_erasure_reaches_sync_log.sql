-- G45: an erasure reaches team sync's change log. erase_contact() marks its transaction (climbos.erasing = on); on
-- the Mac app, sync's capture trigger then queues every record the erasure touched (climbos_sync.scrub), and the next
-- prune drops their old versions from the change log here and on the relay, leaving one fresh version (or the
-- deletion). Elsewhere (no sync schema) the setting is read by nothing.
do $$
declare
  def text;
  anchor constant text := E'  select * into c from public.contacts where id = contact for update;\n';
  clause constant text := E'  perform pg_catalog.set_config(''climbos.erasing'', ''on'', true);\n  select * into c from public.contacts where id = contact for update;\n';
begin
  def := pg_catalog.pg_get_functiondef('public.erase_contact(uuid, boolean)'::regprocedure);
  if position('climbos.erasing' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 then
    raise exception 'erase_contact() no longer reads as expected; update this migration.';
  end if;
  execute overlay(def placing clause from position(anchor in def) for char_length(anchor));
end;
$$;
