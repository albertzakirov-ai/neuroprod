-- NEURO/PRODUCTION: one official certificate per graduate.
-- Run once in Supabase SQL Editor as project owner. Safe to rerun.
begin;

create table if not exists public.alumni_certificates (
  profile_id text primary key references public.alumni_profiles(id) on delete restrict,
  name_ru text not null check (char_length(btrim(name_ru)) between 1 and 100),
  name_en text check (name_en is null or char_length(btrim(name_en)) between 1 and 100),
  cohort text not null check (char_length(btrim(cohort)) between 1 and 40),
  graduation_date date not null check (graduation_date between date '2000-01-01' and date '2099-12-31'),
  language text not null check (language in ('ru','en','both')),
  issued_at timestamptz not null default now(),
  design_version text not null default 'v1',
  check (profile_id ~ '^NP-[0-9]{4}-[0-9]{3,}$'),
  check (language = 'ru' or name_en is not null)
);

alter table public.alumni_certificates enable row level security;
revoke all on public.alumni_certificates from public, anon, authenticated;
grant select on public.alumni_certificates to anon, authenticated;

drop policy if exists "Public certificates of published graduates" on public.alumni_certificates;
create policy "Public certificates of published graduates"
on public.alumni_certificates for select to anon, authenticated
using (exists (
  select 1 from public.alumni_profiles p
  where p.id = alumni_certificates.profile_id and p.published = true
));

drop policy if exists "Admins read certificates" on public.alumni_certificates;
create policy "Admins read certificates"
on public.alumni_certificates for select to authenticated
using (exists (
  select 1 from public.alumni_admins a
  where a.user_id = (select auth.uid())
));

create or replace function public.issue_alumni_certificate(
  p_profile_id text, p_name_en text, p_date date, p_language text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.alumni_profiles%rowtype;
  cert public.alumni_certificates%rowtype;
  en text := nullif(btrim(p_name_en), '');
begin
  if auth.uid() is null or not exists (
    select 1 from public.alumni_admins a where a.user_id = auth.uid()
  ) then
    raise exception 'Administrator required' using errcode = '42501';
  end if;

  if p_profile_id is null or p_profile_id !~ '^NP-[0-9]{4}-[0-9]{3,}$' then
    raise exception 'Invalid graduate ID';
  end if;

  select * into p from public.alumni_profiles
  where id = p_profile_id for update;
  if not found or p.published is distinct from true then
    raise exception 'Publish the graduate profile with consent first';
  end if;

  if exists (select 1 from public.alumni_certificates where profile_id = p.id) then
    raise exception 'Certificate already issued. Reload to download the existing record.';
  end if;

  if p.name is null or char_length(btrim(p.name)) not between 1 and 100
    or p.cohort is null or btrim(p.cohort) = ''
    or lower(btrim(p.cohort)) = 'уточняется' then
    raise exception 'Set the official name and cohort in Control Room first';
  end if;

  if p_language is null or p_language not in ('ru','en','both')
    or p_date is null or p_date not between date '2000-01-01' and date '2099-12-31'
    or (p_language in ('en','both') and en is null)
    or char_length(en) > 100 then
    raise exception 'Check certificate language, English name and graduation date';
  end if;

  insert into public.alumni_certificates
    (profile_id,name_ru,name_en,cohort,graduation_date,language)
  values (p.id,btrim(p.name),case when p_language = 'ru' then null else en end,
          btrim(p.cohort),p_date,p_language)
  returning * into cert;

  update public.alumni_profiles
  set certificate_issued = true, graduation_date = p_date
  where id = p.id;

  return to_jsonb(cert);
end;
$$;

revoke all on function public.issue_alumni_certificate(text,text,date,text)
from public, anon, authenticated;
grant execute on function public.issue_alumni_certificate(text,text,date,text)
to authenticated;

notify pgrst, 'reload schema';
commit;
