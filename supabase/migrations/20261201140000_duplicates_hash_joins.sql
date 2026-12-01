-- The duplicates checks without nested loops (performance pass, docs/mac-architecture-plan.md
-- "Performance and memory").
--
-- has_duplicates() runs on every Companies and People page. Inside its EXISTS the planner chose
-- nested loops over the workspace's keys, comparing every company with every other: 4 million
-- comparisons at 2,000 companies, 0.55 s, growing with the square of the list. In the Mac app
-- PGlite runs on the engine's thread, so that half second also held up every other request.
-- With hash joins it takes 50 ms. The Duplicates page's full scan had the same plan (0.83 s ->
-- 0.34 s). Only the plan changes: same queries, same answers.

alter function public.has_duplicates(uuid, text) set enable_nestloop = off;
alter function public.duplicate_companies(uuid, integer) set enable_nestloop = off;
alter function public.duplicate_contacts(uuid, integer) set enable_nestloop = off;
