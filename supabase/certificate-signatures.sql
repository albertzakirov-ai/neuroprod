-- Run once in Supabase SQL Editor. Private, per-administrator signature storage.
begin;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('certificate-signatures','certificate-signatures',false,5242880,array['image/png'])
on conflict (id) do update set public=false, file_size_limit=5242880,
  allowed_mime_types=array['image/png'];

drop policy if exists "Certificate signature owner access" on storage.objects;
create policy "Certificate signature owner access"
on storage.objects for all to authenticated
using (
  bucket_id='certificate-signatures'
  and name=(select auth.uid())::text || '/signature.png'
  and exists (select 1 from public.alumni_admins a where a.user_id=(select auth.uid()))
)
with check (
  bucket_id='certificate-signatures'
  and name=(select auth.uid())::text || '/signature.png'
  and exists (select 1 from public.alumni_admins a where a.user_id=(select auth.uid()))
);

-- Defense in depth: no other permissive storage policy can open this bucket.
drop policy if exists "Certificate signatures private boundary" on storage.objects;
create policy "Certificate signatures private boundary"
on storage.objects as restrictive for all to authenticated
using (
  bucket_id <> 'certificate-signatures'
  or (
    (select auth.uid()) is not null
    and name=(select auth.uid())::text || '/signature.png'
    and exists (select 1 from public.alumni_admins a where a.user_id=(select auth.uid()))
  )
)
with check (
  bucket_id <> 'certificate-signatures'
  or (
    (select auth.uid()) is not null
    and name=(select auth.uid())::text || '/signature.png'
    and exists (select 1 from public.alumni_admins a where a.user_id=(select auth.uid()))
  )
);
drop policy if exists "No anonymous certificate signatures" on storage.objects;
create policy "No anonymous certificate signatures"
on storage.objects as restrictive for all to anon
using (bucket_id <> 'certificate-signatures')
with check (bucket_id <> 'certificate-signatures');
commit;
