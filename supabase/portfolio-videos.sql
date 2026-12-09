-- Run once in SQL Editor before testing Creator Studio / 06.
begin;
update storage.buckets set allowed_mime_types=array['image/webp','image/jpeg','image/png']
where id in ('alumni-drafts','alumni-public');
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('alumni-video-drafts','alumni-video-drafts',false,41943040,array['video/mp4']),
       ('alumni-video-public','alumni-video-public',true,41943040,array['video/mp4'])
on conflict (id) do update set public=excluded.public,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

create or replace function public.alumni_video_access(object_name text, admin_only boolean)
returns boolean language sql stable security definer set search_path=''
as $$
 select auth.uid() is not null and object_name ~ '^[0-9a-fA-F-]{36}/video-[0-9a-fA-F-]{36}\.mp4$'
 and (exists(select 1 from public.alumni_admins a where a.user_id=auth.uid())
 or (not admin_only and split_part(object_name,'/',1)=auth.uid()::text
 and exists(select 1 from public.alumni_drafts d where d.owner_id=auth.uid())));
$$;
revoke all on function public.alumni_video_access(text,boolean) from public,anon,authenticated;
grant execute on function public.alumni_video_access(text,boolean) to authenticated;

drop policy if exists "NP video draft read" on storage.objects;
create policy "NP video draft read" on storage.objects for select to authenticated
using (bucket_id='alumni-video-drafts' and public.alumni_video_access(name,false));
drop policy if exists "NP video draft read boundary" on storage.objects;
create policy "NP video draft read boundary" on storage.objects as restrictive for select to authenticated
using (bucket_id<>'alumni-video-drafts' or public.alumni_video_access(name,false));
drop policy if exists "NP video draft insert" on storage.objects;
create policy "NP video draft insert" on storage.objects for insert to authenticated
with check (bucket_id='alumni-video-drafts' and public.alumni_video_access(name,false) and split_part(name,'/',1)=auth.uid()::text);
drop policy if exists "NP video draft insert boundary" on storage.objects;
create policy "NP video draft insert boundary" on storage.objects as restrictive for insert to authenticated
with check (bucket_id<>'alumni-video-drafts' or (public.alumni_video_access(name,false) and split_part(name,'/',1)=auth.uid()::text));
-- Immutable draft uploads; deletion only via controlled admin cleanup.
drop policy if exists "NP video draft update boundary" on storage.objects;
create policy "NP video draft update boundary" on storage.objects as restrictive for update to authenticated
using (bucket_id<>'alumni-video-drafts') with check (bucket_id<>'alumni-video-drafts');
drop policy if exists "NP video draft delete" on storage.objects;
create policy "NP video draft delete" on storage.objects for delete to authenticated
using (bucket_id='alumni-video-drafts' and public.alumni_video_access(name,true));
drop policy if exists "NP video draft delete boundary" on storage.objects;
create policy "NP video draft delete boundary" on storage.objects as restrictive for delete to authenticated
using (bucket_id<>'alumni-video-drafts' or public.alumni_video_access(name,true));

drop policy if exists "NP video public admin" on storage.objects;
create policy "NP video public admin" on storage.objects for all to authenticated
using (bucket_id='alumni-video-public' and exists(select 1 from public.alumni_admins a where a.user_id=auth.uid()))
with check (bucket_id='alumni-video-public' and name ~ '^NP-[0-9]{4}-[0-9]{3,}/[0-9a-fA-F-]{36}\.mp4$' and exists(select 1 from public.alumni_admins a where a.user_id=auth.uid()));
drop policy if exists "NP video public insert boundary" on storage.objects;
create policy "NP video public insert boundary" on storage.objects as restrictive for insert to authenticated
with check (bucket_id<>'alumni-video-public' or (name ~ '^NP-[0-9]{4}-[0-9]{3,}/[0-9a-fA-F-]{36}\.mp4$' and exists(select 1 from public.alumni_admins a where a.user_id=auth.uid())));
drop policy if exists "NP video public update boundary" on storage.objects;
create policy "NP video public update boundary" on storage.objects as restrictive for update to authenticated
using (bucket_id<>'alumni-video-public') with check (bucket_id<>'alumni-video-public');
drop policy if exists "NP video public delete boundary" on storage.objects;
create policy "NP video public delete boundary" on storage.objects as restrictive for delete to authenticated
using (bucket_id<>'alumni-video-public' or exists(select 1 from public.alumni_admins a where a.user_id=auth.uid()));
drop policy if exists "NP video anonymous boundary" on storage.objects;
create policy "NP video anonymous boundary" on storage.objects as restrictive for all to anon
using (bucket_id not in ('alumni-video-drafts','alumni-video-public'))
with check (bucket_id not in ('alumni-video-drafts','alumni-video-public'));
-- Preserve private avatars; admin read only.
drop policy if exists "Admin reviews draft assets" on storage.objects;
create policy "Admin reviews draft assets" on storage.objects for select to authenticated
using (bucket_id='alumni-drafts' and exists(select 1 from public.alumni_admins a where a.user_id=auth.uid()));
commit;
