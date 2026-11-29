-- UX pass. Sections are appended by area; keep each one self-contained.

-- Deals: an expected close date and the next step, edited on the deal page.
alter table public.deals
  add column if not exists expected_close_on date,
  add column if not exists next_step text check (next_step is null or char_length(next_step) <= 300);

-- Business profile branding: a logo and up to five brand colours. The business
-- name is the workspace's name (owners rename it). Logos live in brand-assets,
-- a public bucket so emails and landing pages can show them without signed
-- links. Paths are "ws/<workspace uuid>/<file>", the shape content-media uses;
-- only editors of that workspace write there.
alter table public.business_profiles
  add column if not exists logo_path text
    check (logo_path is null or public.content_media_workspace(logo_path) = workspace_id),
  add column if not exists brand_colors text[] not null default '{}'
    check (cardinality(brand_colors) = 0
      or (cardinality(brand_colors) <= 5 and array_to_string(brand_colors, ',') ~ '^#[0-9a-f]{6}(,#[0-9a-f]{6}){0,4}$'));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('brand-assets', 'brand-assets', true, 2000000, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy brand_assets_select on storage.objects for select to authenticated
  using (bucket_id = 'brand-assets' and public.is_workspace_member(public.content_media_workspace(name)));
create policy brand_assets_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'brand-assets' and public.can_edit_workspace(public.content_media_workspace(name)));
create policy brand_assets_update on storage.objects for update to authenticated
  using (bucket_id = 'brand-assets' and public.can_edit_workspace(public.content_media_workspace(name)))
  with check (bucket_id = 'brand-assets' and public.can_edit_workspace(public.content_media_workspace(name)));
create policy brand_assets_delete on storage.objects for delete to authenticated
  using (bucket_id = 'brand-assets' and public.can_edit_workspace(public.content_media_workspace(name)));
