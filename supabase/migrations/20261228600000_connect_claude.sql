-- Connect Claude: climbOS's local MCP server (docs/gaps-2026-12.md G37; owner, 2026-12-07: a local MCP server only,
-- no REST API, nothing on the internet).
--
-- 1. mcp_settings: an Owner or Admin turns Claude on for the workspace (team-wide, so it syncs). Each person's
--    connection token lives on their own Mac only (climbos_local.mcp_tokens, made by the app: apps/mac/src-tauri/src/mcp).
-- 2. Two approvals Claude can ask for but never carry out itself, run by the approver's click like every other
--    approval: sending one Unibox reply (outreach.reply) and paid lookups (leads.paid_lookup, G1: paid finders only
--    on demand, inside the team's monthly cap, which the worker enforces as for a click).

create table if not exists public.mcp_settings (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  enabled boolean not null default false,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.mcp_settings enable row level security;

drop policy if exists mcp_settings_select on public.mcp_settings;
create policy mcp_settings_select on public.mcp_settings for select to authenticated
  using (public.is_workspace_member(workspace_id));

grant select on public.mcp_settings to authenticated;
grant select, insert, update, delete on public.mcp_settings to service_role;

-- Owner and Admins only; audited.
create or replace function public.set_mcp_enabled(ws uuid, on_in boolean)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if ws is null or not public.is_workspace_member(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if not (public.can_edit_workspace(ws) and public.is_team_admin()) then
    raise exception 'Only an Owner or Admin can turn Claude on or off.' using errcode = '42501';
  end if;
  insert into public.mcp_settings (workspace_id, enabled, updated_by, updated_at)
  values (ws, coalesce(on_in, false), (select auth.uid()), now())
  on conflict (workspace_id) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now();
  perform public.write_audit(ws, case when coalesce(on_in, false) then 'mcp.enabled' else 'mcp.disabled' end, 'workspace', ws::text, '{}'::jsonb);
  return coalesce(on_in, false);
end;
$$;

revoke all on function public.set_mcp_enabled(uuid, boolean) from public, anon;
grant execute on function public.set_mcp_enabled(uuid, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------- send one reply

-- Saves the reply as the thread's draft and asks an Owner or Admin to send it. Anyone who may write replies can ask.
create or replace function public.request_reply_approval(thread uuid, body_in text, via text default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  t public.outreach_threads;
  b text := btrim(replace(coalesce(body_in, ''), E'\r\n', E'\n'));
  k uuid := gen_random_uuid();
  appr uuid;
  who text := nullif(left(btrim(coalesce(via, '')), 40), '');
begin
  select * into t from public.outreach_threads where id = thread;
  if t.id is null or not public.is_workspace_member(t.workspace_id) then
    raise exception 'Conversation not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(t.workspace_id) then
    raise exception 'Only people on the team can write replies.' using errcode = '42501';
  end if;
  if char_length(b) not between 1 and 10000 then
    raise exception 'Write the reply (under 10,000 characters).' using errcode = '22023';
  end if;
  if t.counterpart is null then
    raise exception 'This conversation has no one to reply to.' using errcode = 'P0001';
  end if;
  if public.address_suppressed(t.workspace_id, t.counterpart) or public.outreach_platform_suppressed(t.counterpart) then
    raise exception 'This person asked not to be emailed.' using errcode = 'P0001';
  end if;
  perform public.save_outreach_draft(thread, b);
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (t.workspace_id, 'outreach.reply',
    'Reply to ' || coalesce(nullif(t.counterpart_name, ''), t.counterpart),
    case when who is not null then 'Written with ' || who || '. ' else '' end
      || 'Sends this reply from the conversation''s mailbox once approved: "' || left(b, 280) || case when char_length(b) > 280 then '…' else '' end || '"',
    jsonb_build_object('thread_id', t.id, 'body', b, 'request_key', k, 'to', t.counterpart, 'subject', t.subject, 'via', who),
    md5('outreach.reply' || t.id::text || b), (select auth.uid()))
  returning id into appr;
  perform public.write_audit(t.workspace_id, 'outreach.reply_requested', 'outreach_thread', t.id::text,
    jsonb_build_object('approval_id', appr, 'via', who));
  return appr;
end;
$$;

revoke all on function public.request_reply_approval(uuid, text, text) from public, anon;
grant execute on function public.request_reply_approval(uuid, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------- paid lookups

create or replace function public.request_paid_lookup_approval(ws uuid, kind text, payload jsonb, via text default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  p jsonb := coalesce(payload, '{}');
  n integer;
  appr uuid;
  who text := nullif(left(btrim(coalesce(via, '')), 40), '');
  what text;
begin
  if ws is null or not public.can_edit_workspace(ws) then
    raise exception 'Workspace not found.' using errcode = 'P0002';
  end if;
  if kind is null or kind not in ('enrich_now', 'intent_check_now') then
    raise exception 'Unknown kind of run.' using errcode = '22023';
  end if;
  if jsonb_typeof(p) <> 'object' then
    raise exception 'The run details are not valid.' using errcode = '22023';
  end if;
  -- Only plain id lists: the approver sees exactly who the paid lookups are for.
  p := jsonb_strip_nulls(jsonb_build_object(
    'company_ids', case when jsonb_typeof(p -> 'company_ids') = 'array' then p -> 'company_ids' end,
    'contact_ids', case when jsonb_typeof(p -> 'contact_ids') = 'array' then p -> 'contact_ids' end));
  n := coalesce(jsonb_array_length(p -> 'company_ids'), 0) + coalesce(jsonb_array_length(p -> 'contact_ids'), 0);
  if n = 0 then
    raise exception 'Pick at least one company or person.' using errcode = '22023';
  end if;
  if n > 150 then
    raise exception 'Pick at most 150 at a time.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements_text(coalesce(p -> 'company_ids', '[]')) x(id)
             where not exists (select 1 from public.companies c where c.workspace_id = ws and c.id::text = x.id))
     or exists (select 1 from jsonb_array_elements_text(coalesce(p -> 'contact_ids', '[]')) x(id)
             where not exists (select 1 from public.contacts c where c.workspace_id = ws and c.id::text = x.id)) then
    raise exception 'Some of those companies or people aren''t in this workspace.' using errcode = 'P0002';
  end if;
  p := p || jsonb_build_object('include_paid', true, 'force', false, 'dry_run', false);
  what := case when kind = 'enrich_now' then 'Enrich' else 'Check buying intent for' end;
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (ws, 'leads.paid_lookup',
    what || ' ' || n || case when n = 1 then ' record' else ' records' end || ' with paid lookups',
    case when who is not null then 'Asked with ' || who || '. ' else '' end
      || 'Paid finders run once approved, inside the team''s monthly cap. Free sources need no approval.',
    jsonb_build_object('run_kind', kind, 'run_payload', p, 'count', n, 'via', who),
    md5('leads.paid_lookup' || kind || p::text), (select auth.uid()))
  returning id into appr;
  perform public.write_audit(ws, 'leads.paid_lookup_requested', 'approval', appr::text, jsonb_build_object('count', n, 'via', who));
  return appr;
end;
$$;

revoke all on function public.request_paid_lookup_approval(uuid, text, jsonb, text) from public, anon;
grant execute on function public.request_paid_lookup_approval(uuid, text, jsonb, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------- on approval

-- Runs as the approver (decide_approval only lets an Owner or Admin approve), through the same functions their own
-- click would use, so every check those make still applies. A failure undoes the approval and says why.
create or replace function public.apply_claude_approval()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status <> 'approved' or old.status <> 'pending' then
    return new;
  end if;
  if new.kind = 'outreach.reply' then
    perform public.send_outreach_reply((new.payload ->> 'thread_id')::uuid, new.payload ->> 'body', (new.payload ->> 'request_key')::uuid);
  elsif new.kind = 'leads.paid_lookup' then
    perform public.start_manual_run(new.workspace_id, new.payload ->> 'run_kind', new.payload -> 'run_payload');
  end if;
  return new;
end;
$$;

drop trigger if exists approvals_claude_apply on public.approvals;
create trigger approvals_claude_apply after update of status on public.approvals
  for each row when (new.kind in ('outreach.reply', 'leads.paid_lookup'))
  execute function public.apply_claude_approval();
