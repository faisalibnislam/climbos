-- Admin › Demo requests in the Mac app (docs/gaps-2026-12.md G38, owner decision 2026-12-07).
--
-- The landing page's "Request a demo" now posts to the team's relay (apps/relay/src/demo.ts); the Mac holding the
-- sending lease pulls the requests into public.demo_requests (the table from 20261129360000_invite_only), which team
-- sync carries to the other Macs. Approve invites the person through the sign-in service (apps/auth); Decline only
-- records the decision. The engine reads and writes these rows itself (apps/mac/src-tauri/src/tasks/demo_requests.rs),
-- so RLS stays on with no policies, as before.
--
-- New columns:
--   history           what happened, oldest first: [{at, what, by?, role?}] with what = asked | asked_again |
--                     approved | declined. The page shows the latest as the request's history line.
--   handled_by_email  who approved or declined (the team's people are known by their Google email).
--   invited_role      the role an approved person was invited with (admin or member).

alter table public.demo_requests
  add column if not exists history jsonb not null default '[]'::jsonb,
  add column if not exists handled_by_email text check (handled_by_email is null or char_length(handled_by_email) <= 254),
  add column if not exists invited_role text check (invited_role is null or invited_role in ('admin', 'member'));

alter table public.demo_requests
  add constraint demo_requests_history_array check (jsonb_typeof(history) = 'array');

-- Requests from before this migration: their "asked" line.
update public.demo_requests
set history = jsonb_build_array(jsonb_build_object('at', created_at, 'what', 'asked'))
where history = '[]'::jsonb;

-- The bell's demo-request notifications, found again when the request is handled (to mark them read everywhere).
create index if not exists notifications_demo_link_idx on public.notifications (link) where kind = 'demo.request';
