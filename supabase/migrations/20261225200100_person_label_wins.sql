-- A person's label on a reply always beats climbOS's (docs/ux-audit-1.5.md section 4, idea 8).
--
-- apply_outreach_label already kept a person's label from the AI and the rules, with two gaps:
-- 1. A person who cleared a label left the thread with no source, so the next reply's AI label came back. Clearing
--    is a person's decision too: the source stays 'person' (with no label) and climbOS leaves it alone.
-- 2. An opt-out ("please remove me", a legal threat) found by the rules was dropped when a person had labelled the
--    thread, so the address wasn't suppressed. An opt-out is the recipient's request, not a judgement about the
--    reply: the 'unsubscribe' rule always applies (label, suppression, the item opted out). The AI never overrides
--    a person.
-- Everything else is unchanged from 20261130280000_outreach_unibox.sql.

create or replace function public.apply_outreach_label(thread uuid, label_in text, source_in text, actor uuid default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t public.outreach_threads;
  it public.outreach_items;
  ob public.outreach_batches;
  c public.contacts;
  sub jsonb;
  deal uuid;
  want public.deal_stage;
  who text;
begin
  select * into t from public.outreach_threads where id = thread for update;
  if t.id is null then raise exception 'Conversation not found.' using errcode = 'P0002'; end if;
  if label_in is not null and not public.outreach_label_valid(t.workspace_id, label_in) then
    raise exception 'Pick one of the labels.' using errcode = '22023';
  end if;
  if source_in not in ('ai', 'rule', 'person') then raise exception 'Unknown label source.' using errcode = '22023'; end if;
  -- A person's label (or a person clearing it) is never overwritten by climbOS; only an opt-out the rules found is.
  if source_in <> 'person' and t.label_source = 'person' and not (source_in = 'rule' and label_in = 'unsubscribe') then return; end if;
  update public.outreach_threads set label = label_in,
    label_source = case when label_in is not null then source_in when source_in = 'person' then 'person' end,
    label_at = now(), updated_at = now()
  where id = t.id;
  if label_in is null or label_in is not distinct from t.label then return; end if;

  select * into c from public.contacts where id = t.contact_id;
  select * into it from public.outreach_items where id = t.item_id;
  select * into ob from public.outreach_batches where id = coalesce(t.batch_id, it.batch_id);
  who := coalesce(nullif(btrim(c.full_name), ''), t.counterpart_name, t.counterpart, 'Someone');

  if label_in = 'unsubscribe' and t.counterpart is not null then
    insert into public.suppressions (workspace_id, value, reason)
    values (t.workspace_id, lower(t.counterpart), 'asked to stop (outreach reply)')
    on conflict (workspace_id, value) do nothing;
    if c.id is not null then
      update public.contacts set unsubscribed_at = coalesce(unsubscribed_at, now()) where id = c.id;
    end if;
    if it.id is not null then
      update public.outreach_items set status = 'opted_out', outcome = 'asked_to_stop', next_send_at = null, sub_next_at = null,
        finished_at = coalesce(finished_at, now()), updated_at = now()
      where id = it.id and status in ('queued', 'emailed', 'replied');
    end if;
  elsif label_in in ('interested', 'meeting_booked') and c.id is not null then
    want := case when label_in = 'meeting_booked' then 'booked' else 'qualified' end;
    select d.id into deal from public.deals d
    where d.workspace_id = t.workspace_id and d.contact_id = c.id and d.stage not in ('won', 'lost')
    order by d.created_at desc limit 1;
    if deal is null then
      insert into public.deals (workspace_id, title, contact_id, company_id, stage, source, created_by)
      values (t.workspace_id, left(coalesce((select co.name from public.companies co where co.id = c.company_id), who), 200), c.id, c.company_id, want, 'outreach', actor)
      returning id into deal;
    else
      update public.deals set stage = want, updated_at = now()
      where id = deal and (stage = 'lead' or (stage = 'qualified' and want = 'booked'));
    end if;
    insert into public.activities (workspace_id, contact_id, company_id, kind, title, details, actor_id)
    values (t.workspace_id, c.id, c.company_id, 'outreach.' || label_in,
      case when label_in = 'interested' then 'Interested in your outreach' else 'Meeting booked from outreach' end,
      jsonb_build_object('thread_id', t.id, 'batch_id', ob.id, 'deal_id', deal, 'labelled_by', source_in), actor);
    perform public.notify(t.workspace_id, 'outreach.interested',
      left(who || case when label_in = 'interested' then ' is interested' else ' booked a meeting' end, 200),
      left(coalesce(t.snippet, ''), 300), public.workspace_path(t.workspace_id, 'outreach/unibox?thread=' || t.id::text), 'editors');
  end if;

  -- A follow-on sequence for this label, if the campaign has one and the person may still be emailed.
  if it.id is not null and ob.engine = 'v2' and label_in <> 'unsubscribe' and it.sub_label is null
     and it.status in ('emailed', 'replied') and public.outreach_item_stop_reason(it) is null then
    select s.value into sub from jsonb_array_elements(coalesce(ob.settings -> 'subsequences', '[]'::jsonb)) s where s.value ->> 'label' = label_in limit 1;
    if sub is not null then
      update public.outreach_items set sub_label = label_in, sub_sent = 0,
        sub_next_at = now() + make_interval(days => greatest(1, least(30, coalesce((sub -> 'steps' -> 0 ->> 'delay_days')::numeric::integer, 2))))
      where id = it.id;
    end if;
  end if;
  perform public.write_audit(t.workspace_id, 'outreach.labelled', 'outreach_thread', t.id::text,
    jsonb_build_object('label', label_in, 'source', source_in));
end;
$$;
