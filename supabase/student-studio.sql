-- Student Studio: own profile, own issued certificate files, and moderated portfolio assets.
-- Run after supabase/certificates.sql in the Supabase SQL Editor.
begin;

-- A student may see their own profile even while it is not public.
drop policy if exists "Student reads own profile" on public.alumni_profiles;
create policy "Student reads own profile" on public.alumni_profiles for select to authenticated
using (exists (select 1 from public.alumni_drafts d
 where d.profile_id=alumni_profiles.id and d.owner_id=(select auth.uid())));

drop policy if exists "Student reads own certificate" on public.alumni_certificates;
create policy "Student reads own certificate" on public.alumni_certificates for select to authenticated
using (exists (select 1 from public.alumni_drafts d
 where d.profile_id=alumni_certificates.profile_id and d.owner_id=(select auth.uid())));

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('certificate-files','certificate-files',false,20971520,array['image/png'])
on conflict (id) do update set public=false,file_size_limit=20971520,allowed_mime_types=array['image/png'];

-- Authorize only finalized certificate images. No access to signature originals.
create or replace function public.can_access_certificate_file(object_name text, admin_only boolean)
returns boolean language sql stable security definer set search_path=''
as $$
 select auth.uid() is not null
   and object_name ~ '^NP-[0-9]{4}-[0-9]{3,}/(ru|en)\.png$'
   and exists (
     select 1 from public.alumni_certificates c
     where c.profile_id=split_part(object_name,'/',1)
       and (c.language='both' or c.language=split_part(split_part(object_name,'/',2),'.',1))
   )
   and (
     exists (select 1 from public.alumni_admins a where a.user_id=auth.uid())
     or (not admin_only and exists (
       select 1 from public.alumni_drafts d
       where d.profile_id=split_part(object_name,'/',1) and d.owner_id=auth.uid()
     ))
   );
$$;
revoke all on function public.can_access_certificate_file(text,boolean) from public,anon,authenticated;
grant execute on function public.can_access_certificate_file(text,boolean) to authenticated;

drop policy if exists "Certificate files authorized read" on storage.objects;
create policy "Certificate files authorized read" on storage.objects for select to authenticated
using (bucket_id='certificate-files' and public.can_access_certificate_file(name,false));
drop policy if exists "Certificate files read boundary" on storage.objects;
create policy "Certificate files read boundary" on storage.objects as restrictive for select to authenticated
using (bucket_id<>'certificate-files' or public.can_access_certificate_file(name,false));

drop policy if exists "Certificate files admin insert" on storage.objects;
create policy "Certificate files admin insert" on storage.objects for insert to authenticated
with check (bucket_id='certificate-files' and public.can_access_certificate_file(name,true));
drop policy if exists "Certificate files insert boundary" on storage.objects;
create policy "Certificate files insert boundary" on storage.objects as restrictive for insert to authenticated
with check (bucket_id<>'certificate-files' or public.can_access_certificate_file(name,true));

drop policy if exists "Certificate files admin update" on storage.objects;
create policy "Certificate files admin update" on storage.objects for update to authenticated
using (bucket_id='certificate-files' and public.can_access_certificate_file(name,true))
with check (bucket_id='certificate-files' and public.can_access_certificate_file(name,true));
drop policy if exists "Certificate files update boundary" on storage.objects;
create policy "Certificate files update boundary" on storage.objects as restrictive for update to authenticated
using (bucket_id<>'certificate-files' or public.can_access_certificate_file(name,true))
with check (bucket_id<>'certificate-files' or public.can_access_certificate_file(name,true));

drop policy if exists "Certificate files delete boundary" on storage.objects;
create policy "Certificate files delete boundary" on storage.objects as restrictive for delete to authenticated
using (bucket_id<>'certificate-files');
drop policy if exists "Certificate files anonymous boundary" on storage.objects;
create policy "Certificate files anonymous boundary" on storage.objects as restrictive for all to anon
using (bucket_id<>'certificate-files') with check (bucket_id<>'certificate-files');

-- Enable admin review of student draft photos and publishing approved copies.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('alumni-public','alumni-public',true,2097152,array['image/webp'])
on conflict (id) do update set public=true,file_size_limit=2097152,allowed_mime_types=array['image/webp'];
drop policy if exists "Admin reviews draft assets" on storage.objects;
create policy "Admin reviews draft assets" on storage.objects for select to authenticated
using (bucket_id='alumni-drafts' and exists
 (select 1 from public.alumni_admins a where a.user_id=(select auth.uid())));
drop policy if exists "Admin publishes approved alumni assets" on storage.objects;
create policy "Admin publishes approved alumni assets" on storage.objects for all to authenticated
using (bucket_id='alumni-public' and exists
 (select 1 from public.alumni_admins a where a.user_id=(select auth.uid())))
with check (bucket_id='alumni-public' and exists
 (select 1 from public.alumni_admins a where a.user_id=(select auth.uid())));
drop policy if exists "Alumni public asset insert boundary" on storage.objects;
create policy "Alumni public asset insert boundary" on storage.objects as restrictive for insert to authenticated
with check (bucket_id<>'alumni-public' or exists
 (select 1 from public.alumni_admins a where a.user_id=(select auth.uid())));
drop policy if exists "Alumni public asset update boundary" on storage.objects;
create policy "Alumni public asset update boundary" on storage.objects as restrictive for update to authenticated
using (bucket_id<>'alumni-public' or exists
 (select 1 from public.alumni_admins a where a.user_id=(select auth.uid())))
with check (bucket_id<>'alumni-public' or exists
 (select 1 from public.alumni_admins a where a.user_id=(select auth.uid())));
drop policy if exists "Alumni public asset delete boundary" on storage.objects;
create policy "Alumni public asset delete boundary" on storage.objects as restrictive for delete to authenticated
using (bucket_id<>'alumni-public' or exists
 (select 1 from public.alumni_admins a where a.user_id=(select auth.uid())));
notify pgrst,'reload schema';
commit;
