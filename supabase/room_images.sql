begin;

alter table public.rooms
  add column if not exists image_paths text[] not null default '{}'
  check (cardinality(image_paths) <= 10);

grant insert (studio_id, name, description, hourly_rate, image_paths) on public.rooms to authenticated;
grant update (name, description, hourly_rate, is_active, image_paths) on public.rooms to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'site-images',
  'site-images',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public can view site images" on storage.objects;

drop policy if exists "Studio managers can upload site images" on storage.objects;
create policy "Studio managers can upload site images"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'site-images'
    and exists (
      select 1
      from public.studios s
      where s.singleton
        and public.user_manages_studio(s.id)
    )
  );

drop policy if exists "Studio managers can delete site images" on storage.objects;
create policy "Studio managers can delete site images"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'site-images'
    and exists (
      select 1
      from public.studios s
      where s.singleton
        and public.user_manages_studio(s.id)
    )
  );

commit;
