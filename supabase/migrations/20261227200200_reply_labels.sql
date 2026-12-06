-- Reply labels act beyond Interested and Unsubscribe (docs/gaps-2026-12.md G23).
--
-- apply_outreach_label() (patched as it stands: 20261225200100_person_label_wins.sql) now also acts on:
--  * Not interested: no more emails from this campaign (status stopped, outcome not_interested) and a line on the
--    person's timeline. The Unibox offers "Mark Not a fit" (set_lead_status): it isn't set by itself, because the
--    label may come from the AI.
--  * Wrong person: no more emails, and a task "Ask <name> who to talk to instead" for the person's owner (else the
--    conversation's, else whoever made the campaign), due tomorrow. If their reply names another address, the task
--    says so.
--  * Not now: no more emails now, and a task "Follow up with <name>" due in 60 days (the task's due date can be
--    moved like any task's).
-- When the campaign has a follow-on sequence for the label, that runs instead (as before); nothing is stopped and
-- no task is made. A label set again (the same one) does nothing twice.
--
-- tasks.source gains 'outreach' for these tasks (and the sequence's task steps, 20261227200500).

alter table public.tasks drop constraint if exists tasks_source_check;
alter table public.tasks add constraint tasks_source_check check (source in ('manual', 'opportunity', 'call', 'meeting', 'unibox', 'outreach'));

-- A task about an outreach reply, for whoever looks after the person.
create function public.outreach_reply_task(t public.outreach_threads, c public.contacts, ob public.outreach_batches, title_in text,
  notes_in text, due timestamptz, kind text, actor uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  id_out uuid;
begin
  if exists (select 1 from public.tasks x where x.workspace_id = t.workspace_id and x.source = 'outreach' and x.status = 'open'
             and x.details ->> 'thread_id' = t.id::text and x.details ->> 'kind' = kind) then
    return null;
  end if;
  insert into public.tasks (workspace_id, title, notes, due_at, assignee, contact_id, company_id, source, details, created_by)
  values (t.workspace_id, left(title_in, 200), left(notes_in, 4000), due,
    coalesce(c.assignee, t.assignee, ob.created_by, actor), c.id, c.company_id, 'outreach',
    jsonb_build_object('thread_id', t.id, 'batch_id', ob.id, 'kind', kind), actor)
  returning id into id_out;
  return id_out;
end;
$$;

-- An address the person's reply points to: the first one that isn't theirs or one of this workspace's mailboxes.
create function public.outreach_referred_address(t public.outreach_threads)
returns text
language sql stable security definer set search_path = ''
as $$
  select lower(m[1])
  from (select body_text from public.outreach_messages
        where thread_id = t.id and direction = 'in' and kind = 'reply' and body_text is not null
        order by created_at desc limit 1) b
  cross join lateral regexp_matches(b.body_text, '([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})', 'g') m
  where lower(m[1]) is distinct from lower(t.counterpart)
    and not exists (select 1 from public.outreach_mailboxes mb where mb.workspace_id = t.workspace_id and lower(mb.address) = lower(m[1]))
  limit 1
$$;

do $$
declare
  def text;
  anchor constant text := E'      left(coalesce(t.snippet, ''''), 300), public.workspace_path(t.workspace_id, ''outreach/unibox?thread='' || t.id::text), ''editors'');\n  end if;\n';
  added constant text := $add$
  elsif label_in in ('not_interested', 'wrong_person', 'not_now')
        and not exists (select 1 from jsonb_array_elements(coalesce(ob.settings -> 'subsequences', '[]'::jsonb)) s where s.value ->> 'label' = label_in) then
    -- No more emails from this campaign (a reply has usually stopped them already).
    if it.id is not null then
      update public.outreach_items set status = 'stopped', outcome = label_in, next_send_at = null, sub_next_at = null,
        finished_at = coalesce(finished_at, now()), updated_at = now()
      where id = it.id and status in ('queued', 'emailed');
    end if;
    if label_in = 'not_interested' then
      if c.id is not null then
        insert into public.activities (workspace_id, contact_id, company_id, kind, title, details, actor_id)
        values (t.workspace_id, c.id, c.company_id, 'outreach.not_interested', 'Not interested in your outreach',
          jsonb_build_object('thread_id', t.id, 'batch_id', ob.id, 'labelled_by', source_in), actor);
      end if;
    elsif label_in = 'wrong_person' then
      perform public.outreach_reply_task(t, c, ob, 'Ask ' || who || ' who to talk to instead',
        case when public.outreach_referred_address(t) is not null
          then 'Their reply points to ' || public.outreach_referred_address(t) || '. Add them as a person, then to a campaign (that needs approval).'
          else 'They said they''re not the right person. Ask who looks after this.' end,
        now() + interval '1 day', 'wrong_person', actor);
    else
      perform public.outreach_reply_task(t, c, ob, 'Follow up with ' || who,
        'They said not now. Check in again.', now() + interval '60 days', 'not_now', actor);
    end if;
$add$;
begin
  def := pg_catalog.pg_get_functiondef('public.apply_outreach_label(uuid, text, text, uuid)'::regprocedure);
  if position('outreach_reply_task' in def) > 0 then return; end if;
  if position(anchor in def) = 0 then
    raise exception 'apply_outreach_label() no longer reads as expected; update this migration.';
  end if;
  def := replace(def, anchor, replace(anchor, E'  end if;\n', '') || added || E'  end if;\n');
  execute def;
end;
$$;

revoke all on function public.outreach_reply_task(public.outreach_threads, public.contacts, public.outreach_batches, text, text, timestamptz, text, uuid),
  public.outreach_referred_address(public.outreach_threads) from public, anon, authenticated;
grant execute on function public.outreach_reply_task(public.outreach_threads, public.contacts, public.outreach_batches, text, text, timestamptz, text, uuid),
  public.outreach_referred_address(public.outreach_threads) to service_role;
