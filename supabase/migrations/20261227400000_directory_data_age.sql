-- How old the Directory's data is (docs/gaps-2026-12.md G19).
--
-- A dataset's "Data as of" date: when its data was collected, which the
-- import time doesn't say (an Apollo 2018 file imported today isn't fresh).
-- Staff set it in Admin › Directory › Datasets; the person sheet shows "Data
-- from Mar 2018 (Apollo US)" and Find's "Data newer than" filter keeps people
-- seen in a dataset at least that recent. Without a date, a dataset counts
-- as of its import day, and says so. Additive: nothing else reads it.

alter table public.directory_datasets
  add column if not exists data_as_of date check (data_as_of is null or data_as_of between date '1970-01-01' and date '2100-01-01');
