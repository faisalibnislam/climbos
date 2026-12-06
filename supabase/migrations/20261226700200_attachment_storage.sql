-- How much room Unibox files take (follow-up to docs/audit-basics-2026-12.md items 10-12). Files on emails are kept
-- in the database (outreach_attachments.data, bytea) and go through team sync and backups. Admin › Data › Storage
-- shows their total (sum of octet_length(data): the stored size, read from each value's header without loading
-- it) with a soft warning above 1 GB. Nothing is deleted automatically. This index keeps the sum to the rows that
-- hold a file, per workspace.
create index outreach_attachments_stored_idx on public.outreach_attachments (workspace_id) where data is not null;
