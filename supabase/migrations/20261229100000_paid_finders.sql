-- Paid contact finders (docs/gaps-2026-12.md G1; owner, 2026-12-07): paid finders run on demand only (someone
-- clicks with "Include paid lookups"; an Owner or Admin, or their approval), never in the background, inside ONE
-- team-wide monthly cap in dollars that an Owner or Admin sets (a warning at 80%, a hard stop at 100%). The cap is
-- held in the relay's budget ledger (bucket "paid_finders", api/paid_finders.rs) so no two Macs overspend together.
--
-- paid_finder_calls: every paid call with what it cost, and every answer reused instead of paying again. It is a
-- public table, so it syncs to the whole team: a lookup one Mac paid for is never paid for again on another.

create table if not exists public.paid_finder_calls (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces (id) on delete set null,
  -- hunter, tomba, snov, pdl, bettercontact
  provider text not null check (provider ~ '^[a-z0-9_]{2,40}$'),
  -- find_email, verify_email, phone, firmographics
  kind text not null check (kind in ('find_email', 'verify_email', 'phone', 'firmographics')),
  -- What was looked up, normalised (api/paid_finders.rs lookup_key): the same lookup always has the same key.
  lookup_key text not null check (char_length(lookup_key) between 3 and 600),
  -- found, not_found, failed (charged nothing), reused (a stored answer, nothing paid)
  outcome text not null check (outcome in ('found', 'not_found', 'failed', 'reused')),
  credits numeric not null default 0 check (credits >= 0),
  cost_usd numeric(12, 4) not null default 0 check (cost_usd >= 0),
  -- The provider's answer as stored (email, status, phone, facts), reused for the same lookup.
  result jsonb,
  requested_by uuid references auth.users (id) on delete set null,
  request_id uuid,
  device_id text,
  created_at timestamptz not null default now()
);

create index if not exists paid_finder_calls_lookup on public.paid_finder_calls (lookup_key, created_at desc);
create index if not exists paid_finder_calls_month on public.paid_finder_calls (created_at desc);

alter table public.paid_finder_calls enable row level security;

-- Owners and Admins see the log (Admin › Data sources); the app writes it as the service.
drop policy if exists paid_finder_calls_select on public.paid_finder_calls;
create policy paid_finder_calls_select on public.paid_finder_calls for select to authenticated
  using (public.is_team_admin());

grant select on public.paid_finder_calls to authenticated;
grant select, insert, update, delete on public.paid_finder_calls to service_role;

-- The team's monthly cap for paid finders: $25 until an Owner or Admin changes it (Admin › Data sources).
insert into public.platform_settings (key, value) values ('paid_finders_monthly_cap_usd', '25'::jsonb)
on conflict (key) do nothing;
