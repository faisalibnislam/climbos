-- ⌘K finds campaigns, reply threads and mailboxes too (docs/audit-basics-2026-12.md item 11). search_workspace
-- replaces 20261217100000_smart_search.sql's with three more kinds: 'campaign' (by name; archived ones say so),
-- 'thread' (a Unibox conversation by the sender's name or address, or its subject) and 'mailbox' (by address or
-- sender name). Nothing on the Mac reimplements search_workspace: the palette calls it through the gateway.

create or replace function public.search_workspace(ws uuid, q text, per_kind integer default 5)
returns table (kind text, id uuid, title text, subtitle text, parent_id uuid, rank integer)
language plpgsql stable security definer set search_path = ''
as $$
declare
  term text := btrim(coalesce(q, ''));
  pat text;
  pre text;
  n integer := least(greatest(coalesce(per_kind, 5), 1), 20);
begin
  if not public.is_workspace_member(ws) then
    return;
  end if;
  if char_length(term) < 1 or char_length(term) > 100 then
    return;
  end if;
  -- Treat %, _ and \ in what was typed as plain characters.
  term := replace(replace(replace(term, '\', '\\'), '%', '\%'), '_', '\_');
  pat := '%' || term || '%';
  pre := term || '%';

  return query
  (select 'company'::text, c.id, c.name, coalesce(c.domain, c.city, c.category), null::uuid,
          case when c.name ilike pre then 0 else 1 end
     from public.companies c
    where c.workspace_id = ws and (c.name ilike pat or c.domain ilike pat or c.email ilike pat)
    order by 6, c.updated_at desc limit n)
  union all
  (select 'contact', p.id, coalesce(nullif(p.full_name, ''), p.email, 'Unnamed contact'), coalesce(p.email, p.role), p.company_id,
          case when p.full_name ilike pre or p.email ilike pre then 0 else 1 end
     from public.contacts p
    where p.workspace_id = ws and (p.full_name ilike pat or p.email ilike pat or p.role ilike pat)
    order by 6, p.updated_at desc limit n)
  union all
  (select 'signal', s.id, s.title, c.name, s.company_id,
          case when s.title ilike pre or c.name ilike pre then 0 else 1 end
     from public.company_signals s
     left join public.companies c on c.id = s.company_id
    where s.workspace_id = ws and (s.title ilike pat or c.name ilike pat)
    order by 6, s.detected_at desc limit n)
  union all
  (select 'opportunity', o.id, o.problem, c.name, o.company_id,
          case when o.problem ilike pre or c.name ilike pre then 0 else 1 end
     from public.opportunities o
     join public.companies c on c.id = o.company_id
    where o.workspace_id = ws and o.status in ('new', 'saved', 'reviewed') and (o.problem ilike pat or c.name ilike pat)
    order by 6, o.last_updated_at desc limit n)
  union all
  (select 'tender', t.id, t.title, t.buyer, x.company_id,
          case when t.title ilike pre or t.buyer ilike pre then 0 else 1 end
     from public.tender_matches x
     join public.tenders t on t.id = x.tender_id
    where x.workspace_id = ws and (t.title ilike pat or t.buyer ilike pat)
    order by 6, x.matched_at desc limit n)
  union all
  (select 'list', l.id, l.name, l.kind, null::uuid,
          case when l.name ilike pre then 0 else 1 end
     from public.lead_lists l
    where l.workspace_id = ws and l.name ilike pat
    order by 6, l.updated_at desc limit n)
  union all
  (select 'topic', t.id, t.name, t.kind, t.parent_id,
          case when t.name ilike pre then 0 else 1 end
     from public.intent_topics t
    where (t.workspace_id = ws or t.workspace_id is null) and t.archived_at is null and t.name ilike pat
    order by 6, t.name limit n)
  union all
  (select 'deal', d.id, d.title, d.stage::text, d.company_id,
          case when d.title ilike pre then 0 else 1 end
     from public.deals d
    where d.workspace_id = ws and d.title ilike pat
    order by 6, d.updated_at desc limit n)
  union all
  (select 'partner', r.id, r.name, coalesce(r.niche, r.email, r.kind::text), null::uuid,
          case when r.name ilike pre then 0 else 1 end
     from public.partners r
    where r.workspace_id = ws and (r.name ilike pat or r.email ilike pat or r.niche ilike pat)
    order by 6, r.updated_at desc limit n)
  union all
  (select 'journey', j.id, j.name, j.status::text, null::uuid,
          case when j.name ilike pre then 0 else 1 end
     from public.journeys j
    where j.workspace_id = ws and j.name ilike pat
    order by 6, j.updated_at desc limit n)
  union all
  (select 'content', i.id, i.title, i.status::text, null::uuid,
          case when i.title ilike pre then 0 else 1 end
     from public.content_items i
    where i.workspace_id = ws and i.title ilike pat
    order by 6, i.updated_at desc limit n)
  union all
  (select 'page', l.id, l.title, '/' || l.slug, null::uuid,
          case when l.title ilike pre or l.slug ilike pre then 0 else 1 end
     from public.landing_pages l
    where l.workspace_id = ws and (l.title ilike pat or l.slug ilike pat)
    order by 6, l.updated_at desc limit n)
  union all
  (select 'experiment', e.id, e.name, e.metric_name, null::uuid,
          case when e.name ilike pre then 0 else 1 end
     from public.experiments e
    where e.workspace_id = ws and (e.name ilike pat or e.hypothesis ilike pat)
    order by 6, e.updated_at desc limit n)
  union all
  (select 'plan_item', t.id, t.title, t.module, null::uuid,
          case when t.title ilike pre then 0 else 1 end
     from public.plan_items t
    where t.workspace_id = ws and t.title ilike pat
    order by 6, t.rank limit n)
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
end;
$$;
revoke all on function public.search_workspace(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.search_workspace(uuid, text, integer) to authenticated, service_role;
