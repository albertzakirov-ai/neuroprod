-- BRITNEY: verified payment + durable, immutable welcome-email outbox.
-- Apply separately from GitHub Pages. No browser access to these tables/RPCs.
-- No access entitlement is created by this migration.
begin;

create table if not exists public.britney_welcome_payments (
  payment_id text primary key check (payment_id ~ '^[1-9][0-9]{0,29}$'),
  terminal_key text not null check (length(terminal_key) between 1 and 64),
  order_id text not null check (length(order_id) between 1 and 128),
  amount bigint not null check (amount in (2000000,2700000,3500000,2500000,3200000,4000000)),
  email text check (email is null or length(email) between 3 and 254),
  state text not null check (state in ('paid_email_pending','paid')),
  confirmed_at timestamptz not null default clock_timestamp(),
  verified_at timestamptz not null default clock_timestamp(),
  check ((email is null and state='paid_email_pending') or (email is not null and state='paid'))
);

create table if not exists public.britney_welcome_outbox (
  payment_id text not null references public.britney_welcome_payments(payment_id),
  message_kind text not null default 'welcome' check (message_kind='welcome'),
  message_id uuid not null default gen_random_uuid() unique,
  template_version text not null,
  -- Store TEXT, not a re-serialized JSONB object: all retry bytes remain identical.
  payload text not null check (octet_length(payload) <= 32768 and jsonb_typeof(payload::jsonb)='object'),
  status text not null default 'queued' check (status in ('queued','sending','sent','review')),
  attempts integer not null default 0 check (attempts >= 0),
  first_attempt_at timestamptz,
  next_attempt_at timestamptz not null default clock_timestamp(),
  lease_token uuid,
  lease_until timestamptz,
  provider_id text,
  last_error_code text,
  created_at timestamptz not null default clock_timestamp(),
  accepted_at timestamptz,
  primary key (payment_id,message_kind),
  check (status <> 'sent' or (provider_id is not null and accepted_at is not null))
);

alter table public.britney_welcome_payments enable row level security;
alter table public.britney_welcome_outbox enable row level security;
revoke all on public.britney_welcome_payments from public,anon,authenticated;
revoke all on public.britney_welcome_outbox from public,anon,authenticated;

-- Caller MUST already verify the secret path, Token, fixed-bank GetState,
-- CONFIRMED, and matching terminal/payment/order/amount. The RPC is service-only.
create or replace function public.britney_welcome_claim(
  p_payment_id text, p_terminal_key text, p_order_id text, p_amount bigint,
  p_email text, p_payload text, p_template_version text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  payment public.britney_welcome_payments%rowtype;
  mail public.britney_welcome_outbox%rowtype;
  moment timestamptz;
  document jsonb;
begin
  if p_payment_id is null or p_payment_id !~ '^[1-9][0-9]{0,29}$'
     or p_terminal_key is null or length(p_terminal_key) not between 1 and 64
     or p_order_id is null or length(p_order_id) not between 1 and 128
     or p_amount is null or p_amount not in (2000000,2700000,3500000,2500000,3200000,4000000)
     or p_template_version is null or length(p_template_version) not between 1 and 80 then
    raise exception 'Invalid verified payment' using errcode='22023';
  end if;
  if p_email is not null then
    if length(p_email) not between 3 and 254 or p_email ~ '[[:cntrl:][:space:]<>;,]'
       or p_email !~ '^[^@]+@[^@]+[.][^@]+$' or p_payload is null or octet_length(p_payload)>32768 then
      raise exception 'Invalid recipient/payload' using errcode='22023';
    end if;
    document := p_payload::jsonb;
    if jsonb_typeof(document) is distinct from 'object'
       or document->'to' is distinct from jsonb_build_array(p_email)
       or jsonb_typeof(document->'from') is distinct from 'string'
       or jsonb_typeof(document->'subject') is distinct from 'string'
       or jsonb_typeof(document->'html') is distinct from 'string'
       or jsonb_typeof(document->'text') is distinct from 'string' then
      raise exception 'Invalid immutable payload' using errcode='22023';
    end if;
  elsif p_payload is not null then
    raise exception 'Payload requires recipient' using errcode='22023';
  end if;

  insert into public.britney_welcome_payments(payment_id,terminal_key,order_id,amount,email,state)
  values (p_payment_id,p_terminal_key,p_order_id,p_amount,p_email,
          case when p_email is null then 'paid_email_pending' else 'paid' end)
  on conflict (payment_id) do nothing;
  -- A payment-row lock serializes all claimers, including the first insert.
  select * into strict payment from public.britney_welcome_payments
  where payment_id=p_payment_id for update;
  -- Read the clock after acquiring the lock, not before a possible wait.
  moment := clock_timestamp();
  if payment.terminal_key<>p_terminal_key or payment.order_id<>p_order_id or payment.amount<>p_amount then
    raise exception 'Verified payment identity changed' using errcode='23514';
  end if;
  if payment.email is not null and p_email is not null and payment.email<>p_email then
    raise exception 'Confirmed recipient cannot change' using errcode='23514';
  end if;
  update public.britney_welcome_payments
  set email=coalesce(email,p_email),
      state=case when coalesce(email,p_email) is null then 'paid_email_pending' else 'paid' end,
      verified_at=moment
  where payment_id=p_payment_id returning * into payment;
  if payment.email is null then return jsonb_build_object('action','missing'); end if;

  if p_payload is not null then
    -- The first attempt is due now; a later DEFAULT clock_timestamp() would
    -- otherwise compare greater than this invocation's earlier moment.
    insert into public.britney_welcome_outbox(payment_id,template_version,payload,next_attempt_at)
    values (p_payment_id,p_template_version,p_payload,moment)
    on conflict (payment_id,message_kind) do nothing;
  end if;
  select * into strict mail from public.britney_welcome_outbox
  where payment_id=p_payment_id and message_kind='welcome' for update;
  moment := clock_timestamp();
  if mail.status='sent' then return jsonb_build_object('action','sent'); end if;
  if mail.status='review' then return jsonb_build_object('action','review'); end if;
  -- A duplicate must not invalidate the lease of the last allowed attempt.
  -- Its owner may still finish successfully; limits govern only new claims.
  if mail.status='sending' and mail.lease_until>moment then
    return jsonb_build_object('action','busy');
  end if;
  -- 23h is deliberately shorter than Resend's 24h idempotency retention.
  if (mail.first_attempt_at is not null and moment>=mail.first_attempt_at+interval '23 hours')
     or mail.attempts>=20 then
    update public.britney_welcome_outbox set status='review',lease_token=null,lease_until=null,
      last_error_code='retry_limit_reached' where payment_id=p_payment_id and message_kind='welcome';
    return jsonb_build_object('action','review');
  end if;
  if mail.next_attempt_at>moment then return jsonb_build_object('action','retry'); end if;
  update public.britney_welcome_outbox
  set status='sending', attempts=attempts+1,
      first_attempt_at=coalesce(first_attempt_at,moment),
      lease_token=gen_random_uuid(), lease_until=moment+interval '60 seconds'
  where payment_id=p_payment_id and message_kind='welcome' returning * into mail;
  return jsonb_build_object('action','send','lease_token',mail.lease_token,
    'idempotency_key','britney-welcome/'||mail.message_id::text,
    'payload',mail.payload,'first_attempt_at',mail.first_attempt_at);
end;
$$;

create or replace function public.britney_welcome_finish(
  p_payment_id text, p_lease_token uuid, p_outcome text,
  p_provider_id text, p_error_code text
) returns boolean language plpgsql security definer set search_path='' as $$
declare
  mail public.britney_welcome_outbox%rowtype;
  moment timestamptz;
begin
  if p_outcome is null or p_outcome not in ('sent','retry','review')
     or (p_outcome='sent' and (p_provider_id is null or length(p_provider_id) not between 1 and 128))
     or (p_error_code is not null and p_error_code !~ '^[a-z0-9_]{1,80}$') then
    raise exception 'Invalid mail result' using errcode='22023';
  end if;
  select * into mail from public.britney_welcome_outbox
  where payment_id=p_payment_id and message_kind='welcome' for update;
  if not found or mail.status<>'sending' or mail.lease_token is distinct from p_lease_token then return false; end if;
  moment := clock_timestamp();
  update public.britney_welcome_outbox
  set status=case when p_outcome='sent' then 'sent'
                 when p_outcome='review' or moment>=first_attempt_at+interval '23 hours' or attempts>=20 then 'review'
                 else 'queued' end,
      provider_id=case when p_outcome='sent' then p_provider_id else provider_id end,
      accepted_at=case when p_outcome='sent' then moment else accepted_at end,
      last_error_code=case when p_outcome='sent' then null else p_error_code end,
      next_attempt_at=moment+interval '60 seconds', lease_token=null,lease_until=null
  where payment_id=p_payment_id and message_kind='welcome';
  return true;
end;
$$;

-- Called only by the Edge Function. The browser never receives a database row.
-- This reports the recorded confirmation event, not a live refund/access ledger.
create or replace function public.britney_welcome_status(
  p_payment_id text, p_order_id text, p_terminal_key text
) returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce((
    select jsonb_build_object('payment','confirmed','email',
      case when p.email is null then 'missing' when m.status='sent' then 'sent'
           when m.status='review' then 'delayed' else 'queued' end)
    from public.britney_welcome_payments p
    left join public.britney_welcome_outbox m on m.payment_id=p.payment_id and m.message_kind='welcome'
    where p.payment_id=p_payment_id and p.order_id=p_order_id and p.terminal_key=p_terminal_key
  ),jsonb_build_object('payment','pending','email','missing'));
$$;

revoke all on function public.britney_welcome_claim(text,text,text,bigint,text,text,text) from public,anon,authenticated;
revoke all on function public.britney_welcome_finish(text,uuid,text,text,text) from public,anon,authenticated;
revoke all on function public.britney_welcome_status(text,text,text) from public,anon,authenticated;
grant execute on function public.britney_welcome_claim(text,text,text,bigint,text,text,text) to service_role;
grant execute on function public.britney_welcome_finish(text,uuid,text,text,text) to service_role;
grant execute on function public.britney_welcome_status(text,text,text) to service_role;

comment on table public.britney_welcome_payments is 'Bank-verified confirmation events; email is never public. Not an entitlement/refund ledger.';
comment on table public.britney_welcome_outbox is 'Immutable Resend payload; retries require a fresh bank verification. Review rows need operator reconciliation, never a blind resend.';
notify pgrst,'reload schema';
commit;
