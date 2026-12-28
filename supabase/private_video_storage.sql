-- My Video Cloud: private video metadata + private Storage bucket
-- Run this file in the Supabase SQL Editor for your own project.
-- This is additive; it does not drop or modify the existing MiniTok tables.
create extension if not exists pgcrypto;

create table if not exists public.private_videos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_name text not null,
  object_path text not null unique,
  size_bytes bigint not null check (size_bytes > 0),
  mime_type text not null,
  created_at timestamptz not null default now()
);

alter table public.private_videos enable row level security;

drop policy if exists "Users read own private video records" on public.private_videos;
create policy "Users read own private video records"
on public.private_videos for select to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users insert own private video records" on public.private_videos;
create policy "Users insert own private video records"
on public.private_videos for insert to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users delete own private video records" on public.private_videos;
create policy "Users delete own private video records"
on public.private_videos for delete to authenticated
using ((select auth.uid()) = user_id);

-- Private bucket. The free plan quota and max file size are enforced by Supabase.
insert into storage.buckets (id, name, public, file_size_limit)
values ('private-videos', 'private-videos', false, 52428800)
on conflict (id) do update
set public = false, file_size_limit = 52428800;

drop policy if exists "Users read own private video objects" on storage.objects;
create policy "Users read own private video objects"
on storage.objects for select to authenticated
using (
  bucket_id = 'private-videos'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

drop policy if exists "Users upload own private video objects" on storage.objects;
create policy "Users upload own private video objects"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'private-videos'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

drop policy if exists "Users delete own private video objects" on storage.objects;
create policy "Users delete own private video objects"
on storage.objects for delete to authenticated
using (
  bucket_id = 'private-videos'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
