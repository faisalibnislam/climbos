-- The climbOS assistant (docs/assistant.md): the floating chat that answers
-- and acts for the signed-in person.
--
-- 1. AI feature assistant_chat (1 credit a model step, the cheapest tier),
--    added to ai_feature_cost() and the ai_runs feature check as they stand.
-- 2. History per person: assistant_conversations and assistant_messages. Each
--    row belongs to one person (user_id); row-level security lets only that
--    person read, write or delete it. Others on the team can't see it.
-- 3. assistant_record_action(): every action the assistant takes goes to the
--    workspace's audit log as the person, "via assistant".
-- 4. assistant_clear_history(): the person clears their own history.

-- ---------------------------------------------------------------------------
-- 1. The AI feature, extended from what is there so other features are kept
-- ---------------------------------------------------------------------------

do $$
declare
  def text;
  features text[];
begin
  select pg_get_constraintdef(c.oid) into def from pg_constraint c
  where c.conname = 'ai_runs_feature_check' and c.conrelid = 'public.ai_runs'::regclass;
  select array_agg(distinct f order by f) into features
  from (
    select (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] as f
    union
    select unnest(string_to_array((regexp_match(def, '''\{([a-z_,]*)\}'''))[1], ','))
    union
    select 'assistant_chat'
  ) x
  where f <> '';
  if coalesce(cardinality(features), 0) < 10 or not ('opportunity_explain' = any (features)) then
    raise exception 'ai_runs_feature_check lists fewer features than expected (%); update this migration.', def;
  end if;
  alter table public.ai_runs drop constraint ai_runs_feature_check;
  execute format('alter table public.ai_runs add constraint ai_runs_feature_check check (feature = any (%L::text[]))', features);
end $$;

do $$
declare
  def text := pg_get_functiondef('public.ai_feature_cost(text)'::regprocedure);
  patched text;
begin
  if def ~ 'assistant_chat' then
    return;
  end if;
  patched := replace(def, $q$when 'opportunity_explain' then 1$q$, $q$when 'opportunity_explain' then 1
    when 'assistant_chat' then 1$q$);
  if patched = def then
    raise exception 'ai_feature_cost() no longer lists opportunity_explain as expected; update this migration.';
  end if;
  execute patched;
end $$;

-- ---------------------------------------------------------------------------
-- 2. History, per person
-- ---------------------------------------------------------------------------
-- Rows sync to the team's Macs like every public table (sealed with the team
-- key in transit); row-level security keeps them to their person on every Mac.
-- There is no per-person key yet, so they aren't encrypted per person at rest
-- (docs/assistant.md, "History").

create table public.assistant_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete cascade,
  title text not null default '' check (char_length(title) <= 200),
  -- Cloud AI cost of the conversation in US dollars, at list price.
  cost_usd numeric(12, 6) not null default 0 check (cost_usd >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index assistant_conversations_user_idx on public.assistant_conversations (user_id, updated_at desc);

create table public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.assistant_conversations (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('user', 'assistant', 'action', 'confirm', 'notice')),
  body jsonb not null check (jsonb_typeof(body) = 'object' and octet_length(body::text) <= 40000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index assistant_messages_conversation_idx on public.assistant_messages (conversation_id, created_at);
create index assistant_messages_user_idx on public.assistant_messages (user_id);

alter table public.assistant_conversations enable row level security;
alter table public.assistant_messages enable row level security;

create policy assistant_conversations_own on public.assistant_conversations for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and (workspace_id is null or public.is_workspace_member(workspace_id)));

create policy assistant_messages_own on public.assistant_messages for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.assistant_conversations c where c.id = conversation_id and c.user_id = (select auth.uid()))
  );

grant select, insert, update, delete on public.assistant_conversations, public.assistant_messages to authenticated;
grant all on public.assistant_conversations, public.assistant_messages to service_role;

-- ---------------------------------------------------------------------------
-- 3. The audit line for each action ("by <person> via assistant")
-- ---------------------------------------------------------------------------

create function public.assistant_record_action(ws uuid, tool text, summary text, detail jsonb default '{}')
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not public.is_workspace_member(ws) then
    raise exception 'Not a member of this workspace.' using errcode = '42501';
  end if;
  if tool is null or tool !~ '^[a-z][a-z0-9_]{1,63}$' then
    raise exception 'Unknown assistant tool.' using errcode = '22023';
  end if;
  perform public.write_audit(
    ws,
    'assistant.' || tool,
    'assistant',
    null,
    jsonb_build_object(
      'via', 'assistant',
      'summary', left(coalesce(summary, ''), 500),
      'detail', case when octet_length(coalesce(detail, '{}')::text) <= 4000 then coalesce(detail, '{}') else '{"cut": true}'::jsonb end
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Clearing one's own history
-- ---------------------------------------------------------------------------

create function public.assistant_clear_history()
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  n integer;
begin
  delete from public.assistant_conversations where user_id = (select auth.uid());
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.assistant_record_action(uuid, text, text, jsonb), public.assistant_clear_history() from public, anon;
grant execute on function public.assistant_record_action(uuid, text, text, jsonb), public.assistant_clear_history() to authenticated, service_role;
