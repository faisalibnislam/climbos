-- climbOS 1.1.02: a website's privacy policy link is checked as the relay checks it.
--
-- save_workspace_site() accepted any https:// link without spaces, but the relay
-- (apps/relay/src/site.ts, cleanConfig) keeps a link only when it has no quotes or angle brackets
-- and is at most 490 characters after "https://" (498 in all). A link with one of those saved
-- without an error and the banner then showed no link. The function now refuses it with a message
-- that says why. Patched into the function as it stands (pg_get_functiondef), not rewritten from a copy.

do $$
declare
  def text;
  patched text;
  old_check constant text := $q$btrim(policy_in) !~ '^https://[^\s]+$' or char_length(btrim(policy_in)) > 500$q$;
  new_check constant text := $q$btrim(policy_in) !~ '^https://[^\s"''<>]+$' or char_length(btrim(policy_in)) > 498$q$;
  old_msg constant text := $q$'The privacy policy link must start with https://.'$q$;
  new_msg constant text := $q$'The privacy policy link must start with https:// and can''t contain spaces, quotes or angle brackets.'$q$;
begin
  def := pg_catalog.pg_get_functiondef('public.save_workspace_site(uuid, uuid, text, text[], text, boolean, jsonb, boolean, integer, text, text)'::regprocedure);
  if position(new_check in def) > 0 then
    return;
  end if;
  if position(old_check in def) = 0 or position(old_msg in def) = 0 then
    raise exception 'save_workspace_site() no longer checks the policy link as expected; update this migration.';
  end if;
  patched := replace(replace(def, old_check, new_check), old_msg, new_msg);
  execute patched;
end;
$$;
