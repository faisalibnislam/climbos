-- Slice 6, "Convert": landing pages built with Puck.
--
-- * landing_pages hold the Puck document (`data`) that owners and editors
--   edit freely. What visitors see is `published_data` (and `published_seo`),
--   a snapshot that only the approval trigger writes.
-- * Publishing is an Action: request_page_publish() creates an approval of
--   kind 'page.publish' pinning a SHA-256 of the content (Puck data, title,
--   SEO and theme). When an owner or editor approves, the trigger copies the
--   content into the snapshot only if the hash still matches. Editing the
--   page while the request waits expires it.
-- * Visitors (anon) can only call three functions: get_published_page(),
--   submit_landing_form() and record_page_view(). They never read tables.
-- * page_submissions keep the form fields and the consent wording shown.
--   IP addresses are never stored; a hash of the user agent is optional.
-- * page_views are daily counters; nothing about the visitor is kept.

create type public.page_status as enum ('draft', 'published');

create table public.landing_pages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$'),
  title text not null check (char_length(title) between 1 and 120),
  template text check (char_length(template) <= 40),
  -- The Puck document being edited: { root, content, zones }.
  data jsonb not null default '{"root":{"props":{}},"content":[]}'
    check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 500000),
  status public.page_status not null default 'draft',
  -- What visitors see. Written only by the approval trigger.
  published_data jsonb,
  published_seo jsonb,
  published_at timestamptz,
  publish_approval_id uuid references public.approvals (id) on delete set null,
  seo_title text check (char_length(seo_title) <= 70),
  seo_description text check (char_length(seo_description) <= 200),
  theme_color text not null default '#2f3c29' check (theme_color ~ '^#[0-9a-fA-F]{6}$'),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, slug),
  check ((status = 'published') = (published_data is not null))
);
create index landing_pages_workspace_idx on public.landing_pages (workspace_id, created_at desc);

create table public.page_submissions (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references public.landing_pages (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  fields jsonb not null default '{}' check (jsonb_typeof(fields) = 'object' and octet_length(fields::text) <= 8000),
  consent boolean not null default false,
  consent_text text check (char_length(consent_text) <= 1000),
  -- SHA-256 (hex) of the browser's user agent, if the server sent one. No IP addresses.
  user_agent_hash text check (user_agent_hash is null or user_agent_hash ~ '^[0-9a-f]{64}$'),
  contact_id uuid references public.contacts (id) on delete set null,
  created_at timestamptz not null default now()
);
create index page_submissions_page_idx on public.page_submissions (page_id, created_at desc);
create index page_submissions_workspace_idx on public.page_submissions (workspace_id, created_at desc);

create table public.page_views (
  page_id uuid not null references public.landing_pages (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  day date not null,
  views integer not null default 0 check (views >= 0),
  primary key (page_id, day)
);
create index page_views_workspace_idx on public.page_views (workspace_id, day desc);

alter table public.landing_pages enable row level security;
alter table public.page_submissions enable row level security;
alter table public.page_views enable row level security;

-- ---------------------------------------------------------------------------
-- Policies: members read; owners and editors write drafts and remove
-- submissions (for example when someone asks to be forgotten).
-- ---------------------------------------------------------------------------

create policy landing_pages_select on public.landing_pages for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy landing_pages_insert on public.landing_pages for insert to authenticated
  with check (public.can_edit_workspace(workspace_id));
create policy landing_pages_update on public.landing_pages for update to authenticated
  using (public.can_edit_workspace(workspace_id)) with check (public.can_edit_workspace(workspace_id));
create policy landing_pages_delete on public.landing_pages for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

create policy page_submissions_select on public.page_submissions for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy page_submissions_delete on public.page_submissions for delete to authenticated
  using (public.can_edit_workspace(workspace_id));

create policy page_views_select on public.page_views for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- Content hash and guards
-- ---------------------------------------------------------------------------

-- Everything an approver signs off: the Puck document and what shows in
-- search results and the browser tab. jsonb::text is canonical, so the same
-- content always gives the same hash.
create function public.landing_page_hash(p public.landing_pages)
returns text
language sql immutable set search_path = ''
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'data', p.data,
    'seo', jsonb_build_object('title', p.title, 'seo_title', p.seo_title,
      'seo_description', p.seo_description, 'theme_color', p.theme_color)
  )::text, 'UTF8')), 'hex')
$$;

create function public.landing_pages_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- New pages start as drafts with no snapshot, whoever inserts them.
    new.status := 'draft';
    new.published_data := null;
    new.published_seo := null;
    new.published_at := null;
    new.publish_approval_id := null;
    return new;
  end if;
  if new.workspace_id <> old.workspace_id then
    raise exception 'Pages can''t move between workspaces.' using errcode = '23514';
  end if;
  new.updated_at := now();
  -- Changing the content while a publish request waits expires the request.
  if old.publish_approval_id is not null
     and public.landing_page_hash(new) is distinct from public.landing_page_hash(old) then
    update public.approvals set status = 'expired', decided_at = now(),
      decision_note = coalesce(decision_note, 'The page changed after the request.')
    where id = old.publish_approval_id and status = 'pending';
    new.publish_approval_id := null;
  end if;
  return new;
end;
$$;
create trigger landing_pages_guard before insert or update on public.landing_pages
  for each row execute function public.landing_pages_guard();

-- ---------------------------------------------------------------------------
-- Publishing through approvals
-- ---------------------------------------------------------------------------

create function public.request_page_publish(page uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  p public.landing_pages;
  appr uuid;
  h text;
  blocks integer;
begin
  select * into p from public.landing_pages where id = page for update;
  if p.id is null or not public.is_workspace_member(p.workspace_id) then
    raise exception 'Page not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(p.workspace_id) then
    raise exception 'Only owners and editors can ask to publish a page.' using errcode = '42501';
  end if;
  blocks := coalesce(jsonb_array_length(case when jsonb_typeof(p.data -> 'content') = 'array' then p.data -> 'content' end), 0);
  if blocks = 0 then
    raise exception 'Add at least one block to the page first.' using errcode = 'P0001';
  end if;
  h := public.landing_page_hash(p);
  if p.status = 'published' and p.published_data is not distinct from p.data
     and p.published_seo is not distinct from jsonb_build_object('title', p.title, 'seo_title', p.seo_title,
       'seo_description', p.seo_description, 'theme_color', p.theme_color) then
    raise exception 'This version is already live.' using errcode = 'P0001';
  end if;

  if p.publish_approval_id is not null then
    update public.approvals set status = 'expired', decided_at = now(),
      decision_note = coalesce(decision_note, 'Replaced by a newer request.')
    where id = p.publish_approval_id and status = 'pending';
  end if;
  insert into public.approvals (workspace_id, kind, title, summary, payload, payload_hash, requested_by)
  values (p.workspace_id, 'page.publish', 'Publish page: ' || p.title,
    blocks || ' ' || case when blocks = 1 then 'block' else 'blocks' end
      || '. Goes live at /p/' || (select w.slug from public.workspaces w where w.id = p.workspace_id) || '/' || p.slug
      || '. Form responses become contacts, with the consent they gave.',
    jsonb_build_object('page_id', p.id, 'slug', p.slug, 'content_hash', h, 'blocks', blocks),
    h, (select auth.uid()))
  returning id into appr;
  -- Set directly: the guard only expires requests when the content changes.
  update public.landing_pages set publish_approval_id = appr where id = p.id;
  perform public.write_audit(p.workspace_id, 'page.publish_requested', 'landing_page', p.id::text,
    jsonb_build_object('approval_id', appr, 'content_hash', h));
  return appr;
end;
$$;

-- Runs when decide_approval() approves: copies the content into the public
-- snapshot if it still matches what was approved.
create function public.apply_page_approval()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  pid uuid;
begin
  if new.kind <> 'page.publish' or new.status <> 'approved' or old.status <> 'pending' then
    return new;
  end if;
  pid := (new.payload ->> 'page_id')::uuid;
  update public.landing_pages p
  set published_data = p.data,
      published_seo = jsonb_build_object('title', p.title, 'seo_title', p.seo_title,
        'seo_description', p.seo_description, 'theme_color', p.theme_color),
      status = 'published',
      published_at = now(),
      publish_approval_id = null
  where p.id = pid and p.workspace_id = new.workspace_id
    and p.publish_approval_id = new.id
    and public.landing_page_hash(p) = new.payload_hash;
  if found then
    perform public.write_audit(new.workspace_id, 'page.published', 'landing_page', pid::text,
      jsonb_build_object('approval_id', new.id, 'content_hash', new.payload_hash));
  end if;
  return new;
end;
$$;
create trigger approvals_page_publish after update of status on public.approvals
  for each row execute function public.apply_page_approval();

-- Taking a page down needs no approval.
create function public.unpublish_page(page uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  p public.landing_pages;
begin
  select * into p from public.landing_pages where id = page for update;
  if p.id is null or not public.is_workspace_member(p.workspace_id) then
    raise exception 'Page not found.' using errcode = 'P0002';
  end if;
  if not public.can_edit_workspace(p.workspace_id) then
    raise exception 'Only owners and editors can take a page down.' using errcode = '42501';
  end if;
  update public.landing_pages
  set status = 'draft', published_data = null, published_seo = null, published_at = null
  where id = p.id;
  perform public.write_audit(p.workspace_id, 'page.unpublished', 'landing_page', p.id::text, '{}');
end;
$$;

-- ---------------------------------------------------------------------------
-- What visitors can do
-- ---------------------------------------------------------------------------

-- The approved snapshot of a published page, or nothing.
create function public.get_published_page(ws_slug text, page_slug text)
returns table (page_id uuid, workspace_name text, data jsonb, seo jsonb, published_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select p.id, w.name, p.published_data, p.published_seo, p.published_at
  from public.landing_pages p
  join public.workspaces w on w.id = p.workspace_id
  where w.slug = ws_slug and p.slug = page_slug and p.status = 'published' and p.published_data is not null
$$;

-- A form on a published page. Caps every field, limits each page to 30
-- responses a minute, records the response and adds or updates the contact.
-- Consent is 'opted_in' only when the visitor ticked the box; an existing
-- contact's consent is never lowered here. Returns the submission id.
create function public.submit_landing_form(
  ws_slug text, page_slug text, fields jsonb, consent boolean, consent_text text, ua_hash text default null
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  p public.landing_pages;
  clean jsonb := '{}';
  k text;
  v text;
  limits constant jsonb := '{"name": 200, "email": 254, "phone": 40, "message": 5000}';
  em text;
  nm text;
  ph text;
  cid uuid;
  sid uuid;
  recent integer;
  ok_consent boolean := coalesce(consent, false);
begin
  select lp.* into p from public.landing_pages lp
  join public.workspaces w on w.id = lp.workspace_id
  where w.slug = ws_slug and lp.slug = page_slug and lp.status = 'published';
  if p.id is null then
    raise exception 'This page isn''t published.' using errcode = 'P0002';
  end if;
  if fields is null or jsonb_typeof(fields) <> 'object' then
    raise exception 'Fill in the form first.' using errcode = '22023';
  end if;

  -- Only known fields, as trimmed text, within their size limits.
  for k, v in select key, value #>> '{}' from jsonb_each(fields) loop
    if limits ? k and v is not null and btrim(v) <> '' then
      if char_length(btrim(v)) > (limits ->> k)::integer then
        raise exception 'The % is too long.', k using errcode = '22001';
      end if;
      clean := clean || jsonb_build_object(k, btrim(v));
    end if;
  end loop;
  em := lower(clean ->> 'email');
  nm := clean ->> 'name';
  ph := clean ->> 'phone';
  if em is null and ph is null then
    raise exception 'Leave an email address or phone number.' using errcode = '22023';
  end if;
  if em is not null and em !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if ua_hash is not null and ua_hash !~ '^[0-9a-f]{64}$' then
    ua_hash := null;
  end if;

  -- Rate limit per page. The lock makes concurrent submissions count in turn.
  perform pg_advisory_xact_lock(hashtextextended(p.id::text, 42));
  select count(*) into recent from public.page_submissions
  where page_id = p.id and created_at > now() - interval '1 minute';
  if recent >= 30 then
    raise exception 'Too many responses right now. Try again in a minute.' using errcode = '54000';
  end if;

  if em is not null then
    select c.id into cid from public.contacts c
    where c.workspace_id = p.workspace_id and lower(c.email) = em
    limit 1 for update;
  end if;
  if cid is null then
    insert into public.contacts (workspace_id, full_name, email, phone, kind, consent, consent_source, consent_at, source)
    values (p.workspace_id, nm, em, ph, 'consumer',
      case when ok_consent then 'opted_in'::public.consent_basis else 'none'::public.consent_basis end,
      case when ok_consent then 'landing_page:' || p.slug end,
      case when ok_consent then now() end,
      jsonb_build_object('kind', 'landing_page', 'page_id', p.id, 'slug', p.slug))
    returning id into cid;
  else
    update public.contacts c
    set full_name = coalesce(c.full_name, nm),
        phone = coalesce(c.phone, ph),
        consent = case when ok_consent then 'opted_in'::public.consent_basis else c.consent end,
        consent_source = case when ok_consent then 'landing_page:' || p.slug else c.consent_source end,
        consent_at = case when ok_consent then now() else c.consent_at end,
        updated_at = now()
    where c.id = cid;
  end if;

  insert into public.page_submissions (page_id, workspace_id, fields, consent, consent_text, user_agent_hash, contact_id)
  values (p.id, p.workspace_id, clean, ok_consent, left(consent_text, 1000), ua_hash, cid)
  returning id into sid;
  insert into public.activities (workspace_id, contact_id, kind, title, details)
  values (p.workspace_id, cid, 'page.submission', 'Filled in the form on ' || p.title,
    jsonb_build_object('page_id', p.id, 'submission_id', sid, 'consent', ok_consent));
  return sid;
end;
$$;

-- Adds one to today's view count of a published page. Nothing else.
create function public.record_page_view(ws_slug text, page_slug text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  p public.landing_pages;
begin
  select lp.* into p from public.landing_pages lp
  join public.workspaces w on w.id = lp.workspace_id
  where w.slug = ws_slug and lp.slug = page_slug and lp.status = 'published';
  if p.id is null then return; end if;
  insert into public.page_views (page_id, workspace_id, day, views)
  values (p.id, p.workspace_id, (now() at time zone 'utc')::date, 1)
  on conflict (page_id, day) do update set views = public.page_views.views + 1;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.landing_pages, public.page_submissions, public.page_views from anon, authenticated;
revoke all on function
  public.landing_page_hash(public.landing_pages), public.landing_pages_guard(),
  public.request_page_publish(uuid), public.apply_page_approval(), public.unpublish_page(uuid),
  public.get_published_page(text, text), public.submit_landing_form(text, text, jsonb, boolean, text, text),
  public.record_page_view(text, text)
  from public, anon, authenticated;

grant all on public.landing_pages, public.page_submissions, public.page_views to service_role;

grant select, delete on public.landing_pages to authenticated;
grant insert (workspace_id, slug, title, template, data, seo_title, seo_description, theme_color, created_by)
  on public.landing_pages to authenticated;
grant update (slug, title, data, seo_title, seo_description, theme_color) on public.landing_pages to authenticated;
grant select, delete on public.page_submissions to authenticated;
grant select on public.page_views to authenticated;

grant execute on function public.request_page_publish(uuid), public.unpublish_page(uuid) to authenticated, service_role;
grant execute on function public.landing_page_hash(public.landing_pages) to service_role;
grant execute on function public.get_published_page(text, text) to anon, authenticated, service_role;
grant execute on function public.submit_landing_form(text, text, jsonb, boolean, text, text) to anon, authenticated, service_role;
grant execute on function public.record_page_view(text, text) to anon, authenticated, service_role;
-- Trigger functions run as their owner; no one calls them directly.
