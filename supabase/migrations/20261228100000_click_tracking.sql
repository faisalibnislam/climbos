-- Click tracking only (docs/gaps-2026-12.md G10, owner decision 2026-12-07).
--
-- Open tracking is removed for good: emails stay plain text, and the campaign's numbers no longer report opens
-- (an old campaign's `track_opens` setting is ignored by the engine and isn't touched here, so approvals still match).
-- Clicks: a campaign with "Track link clicks" sends its links through the team's relay (sync.climbos.app, or the
-- sending domain's own tracking CNAME), signed so they can't be forged; the relay queues each click and the sending
-- Mac pulls them (tasks/outreach_clicks.rs) into record_outreach_click():
--
-- 1. outreach_clicks: one row per click (the email, the person, the link, when), for the campaign's People tab and
--    the person's history. Unique per email, link and moment, so a re-pulled batch never counts twice.
-- 2. record_outreach_click(): records a click, raises the email's click count (clicked_at is the first), adds a
--    timeline line on the person's first click of that email, and a website visit when the link went to the team's
--    own site (record_intent_visit). A click within 20 seconds of sending is a mail scanner's, not a person's.
-- 3. outreach_campaign_analytics(): opens are off for every campaign (Clicked stays, for campaigns that track clicks).
-- 4. set_outreach_tracking_host(): the optional per-domain tracking subdomain (Deliverability), checked by the daily
--    domain check (a CNAME to the relay that answers over https) before links use it.

-- ---------------------------------------------------------------------------
-- 1. Clicks
-- ---------------------------------------------------------------------------

create table public.outreach_clicks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  message_id uuid not null references public.outreach_messages (id) on delete cascade,
  batch_id uuid references public.outreach_batches (id) on delete set null,
  item_id uuid references public.outreach_items (id) on delete set null,
  contact_id uuid references public.contacts (id) on delete set null,
  url text not null check (char_length(url) <= 2000),
  clicked_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (message_id, url, clicked_at)
);
create index outreach_clicks_batch_idx on public.outreach_clicks (batch_id, item_id, clicked_at desc);
create index outreach_clicks_contact_idx on public.outreach_clicks (contact_id, clicked_at desc) where contact_id is not null;
create index if not exists outreach_messages_rfc_out_idx on public.outreach_messages (rfc_message_id) where direction = 'out';

alter table public.outreach_clicks enable row level security;
create policy outreach_clicks_select on public.outreach_clicks for select to authenticated
  using (public.is_workspace_member(workspace_id));

revoke all on public.outreach_clicks from anon, authenticated;
grant select on public.outreach_clicks to authenticated;
grant all on public.outreach_clicks to service_role;

-- ---------------------------------------------------------------------------
-- 2. Recording one click (the sending Mac, service role)
-- ---------------------------------------------------------------------------

create function public.record_outreach_click(rfc text, url_in text, at timestamptz)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  m public.outreach_messages;
  n integer;
begin
  if rfc is null or url_in is null or url_in !~* '^https?://' or char_length(url_in) > 2000 or at is null then
    return 'unknown';
  end if;
  select * into m from public.outreach_messages where rfc_message_id = rfc and direction = 'out' order by created_at desc limit 1;
  if m.id is null then
    return 'unknown';
  end if;
  -- Mail security scanners follow every link the moment an email arrives; people don't.
  if m.sent_at is not null and at < m.sent_at + interval '20 seconds' then
    return 'scanner';
  end if;
  insert into public.outreach_clicks (workspace_id, message_id, batch_id, item_id, contact_id, url, clicked_at)
  values (m.workspace_id, m.id, m.batch_id, m.item_id, m.contact_id, url_in, at)
  on conflict (message_id, url, clicked_at) do nothing;
  get diagnostics n = row_count;
  if n = 0 then
    return 'duplicate';
  end if;
  update public.outreach_messages set clicked_at = least(coalesce(clicked_at, at), at), click_count = click_count + 1 where id = m.id;
  if m.clicked_at is null and m.contact_id is not null then
    insert into public.activities (workspace_id, contact_id, company_id, kind, title, details)
    values (m.workspace_id, m.contact_id, (select c.company_id from public.contacts c where c.id = m.contact_id), 'outreach.clicked',
      'Clicked a link in your outreach email',
      jsonb_build_object('message_id', m.id, 'batch_id', m.batch_id, 'item_id', m.item_id, 'step', m.step, 'url', left(url_in, 500)));
  end if;
  perform public.record_intent_visit(rfc, url_in);
  return 'recorded';
end;
$$;

revoke all on function public.record_outreach_click(text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.record_outreach_click(text, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 3. The campaign's numbers: no opens
-- ---------------------------------------------------------------------------

do $$
declare
  def text;
  anchor text := 'coalesce((ob.settings ->> ''track_opens'')::boolean, false) as opens';
begin
  def := pg_catalog.pg_get_functiondef('public.outreach_campaign_analytics(uuid)'::regprocedure);
  if position('false as opens' in def) > 0 then
    return;
  end if;
  if position(anchor in def) = 0 then
    raise exception 'outreach_campaign_analytics() no longer reads as expected; update this migration.';
  end if;
  def := replace(def, anchor, 'false as opens');
  execute def;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. A sending domain's own tracking subdomain (optional)
-- ---------------------------------------------------------------------------

-- Empty clears it. The next domain check sets tracking_verified_at once the CNAME points at the relay and the relay
-- answers on it over https; until then links use the relay's own address.
create function public.set_outreach_tracking_host(ws uuid, domain_in text, host_in text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  d text := lower(btrim(coalesce(domain_in, '')));
  h text := nullif(lower(trim(trailing '.' from btrim(coalesce(host_in, '')))), '');
begin
  if not public.is_workspace_owner(ws) then
    raise exception 'Only the Owner or an Admin can change the tracking domain.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.outreach_mailboxes m where m.workspace_id = ws and split_part(m.address, '@', 2) = d) then
    raise exception 'No mailbox sends from that domain.' using errcode = 'P0002';
  end if;
  if h is not null and (h !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' or char_length(h) > 253) then
    raise exception 'Enter a subdomain like track.%.', d using errcode = '22023';
  end if;
  if h is not null and h <> d and right(h, char_length(d) + 1) <> '.' || d then
    raise exception 'Use a subdomain of %, like track.%.', d, d using errcode = '22023';
  end if;
  if h = d then
    raise exception 'Use a subdomain of %, like track.%, not the domain itself.', d, d using errcode = '22023';
  end if;
  insert into public.outreach_domains (workspace_id, domain, tracking_host)
  values (ws, d, h)
  on conflict (workspace_id, domain) do update set tracking_host = excluded.tracking_host,
    tracking_verified_at = case when outreach_domains.tracking_host is not distinct from excluded.tracking_host then outreach_domains.tracking_verified_at end;
  perform public.write_audit(ws, 'outreach.tracking_host', 'outreach_domain', d, jsonb_build_object('host', h));
end;
$$;

revoke all on function public.set_outreach_tracking_host(uuid, text, text) from public, anon;
grant execute on function public.set_outreach_tracking_host(uuid, text, text) to authenticated;
