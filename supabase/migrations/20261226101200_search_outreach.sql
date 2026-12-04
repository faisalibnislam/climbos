-- ⌘K finds campaigns, reply threads and mailboxes too (docs/audit-basics-2026-12.md item 11). search_workspace
-- gains three more kinds, patched into the function as it stands (20261226100000_company_remove.sql already patched it): 'campaign' (by name; archived ones say so),
-- 'thread' (a Unibox conversation by the sender's name or address, or its subject) and 'mailbox' (by address or
-- sender name). Nothing on the Mac reimplements search_workspace: the palette calls it through the gateway.

do $$
declare
  def text;
  anchor constant text := E'    order by 6, t.rank limit n);\nend;';
  arms constant text := $arms$    order by 6, t.rank limit n)
  union all
  (select 'campaign', b.id, b.name, case when b.archived_at is not null then 'Archived' when b.paused_at is not null and b.status::text in ('approved', 'sending') then 'Paused' else case b.status::text when 'pending' then 'Waiting for approval' when 'approved' then 'Approved' when 'sending' then 'Sending' when 'done' then 'Done' when 'cancelled' then 'Cancelled' else 'Draft' end end, null::uuid,
          case when b.name ilike pre then 0 else 1 end
     from public.outreach_batches b
    where b.workspace_id = ws and b.name ilike pat
    order by 6, (b.archived_at is not null), b.created_at desc limit n)
  union all
  (select 'thread', t.id, coalesce(nullif(t.counterpart_name, ''), t.counterpart, 'Unknown sender'), coalesce(nullif(t.subject, ''), t.counterpart), t.contact_id,
          case when t.counterpart_name ilike pre or t.counterpart ilike pre or t.subject ilike pre then 0 else 1 end
     from public.outreach_threads t
    where t.workspace_id = ws and (t.last_inbound_at is not null or t.started_here)
      and (t.counterpart_name ilike pat or t.counterpart ilike pat or t.subject ilike pat)
    order by 6, coalesce(t.last_inbound_at, t.last_message_at, t.created_at) desc limit n)
  union all
  (select 'mailbox', m.id, m.address, coalesce(m.sender_name, m.provider), null::uuid,
          case when m.address ilike pre or m.sender_name ilike pre then 0 else 1 end
     from public.outreach_mailboxes m
    where m.workspace_id = ws and (m.address ilike pat or m.sender_name ilike pat)
    order by 6, m.address limit n);
end;$arms$;
begin
  def := pg_catalog.pg_get_functiondef('public.search_workspace(uuid, text, integer)'::regprocedure);
  if position('''campaign''' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 then
    raise exception 'search_workspace() no longer reads as expected; update this migration.';
  end if;
  execute replace(def, anchor, arms);
end;
$$;
