-- Live progress for background jobs. The worker writes the current step (and a percent
-- when it knows one) while a job runs; the page shows it through Supabase Realtime,
-- which already delivers job_requests updates to workspace members.
--   { "stage": "Reading the website", "detail": "page 3 of 8", "percent": 40,
--     "history": ["Looking up Austin, TX", "Searching the map"], "at": "…" }

alter table public.job_requests add column progress jsonb
  check (progress is null or (jsonb_typeof(progress) = 'object' and octet_length(progress::text) <= 4096));
