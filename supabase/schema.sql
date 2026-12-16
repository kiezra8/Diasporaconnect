-- ════════════════════════════════════════════════════════════════════════════
--  Diaspora Connect SACCO & Farm — Supabase database (Postgres + Auth)
--  Project: cbohtkesgaxuixbdsucw
--
--  Run this whole file once in Supabase → SQL Editor → New query → Run.
--  It is safe to run again (everything is "if not exists" / "or replace").
--
--  How the app uses it
--    • Every record type has its own table. Each row keeps the full record in
--      `data` (jsonb) plus typed columns generated from it for reports and
--      filtering, and a running number `seq` (1, 2, 3 …).
--    • Sign-in is Supabase Auth. Each login has a row in `profiles` with its
--      role (ADMIN, ACCOUNTANT, SECRETARY, BOARD_MEMBER, FARM_WORKER, MEMBER)
--      and, for members, their member number (DC-001 …).
--    • Row Level Security: staff see the SACCO; a member sees only their own
--      records. The Board is read-only. Members can only submit requests.
--      Writing is allowed only to the people who hold the task (Settings → Task
--      Assignments): money, member records and farm are separate areas, and
--      verify → approve is enforced here in the database, not only in the app.
--    • Roles are never in the app code. They are set in Supabase — see roles.sql.
--    • Realtime is on for every table, so a change made by staff appears on the
--      member's page immediately.
-- ════════════════════════════════════════════════════════════════════════════

-- gen_random_uuid() is built into Postgres 13+

-- ── Roles ───────────────────────────────────────────────────────────────────
do $$ begin
  create type public.app_role as enum ('ADMIN', 'ACCOUNTANT', 'SECRETARY', 'BOARD_MEMBER', 'FARM_WORKER', 'MEMBER');
exception when duplicate_object then null; end $$;

-- Lenient number cast for generated columns (bad input → null instead of an error)
create or replace function public.jnum(v text) returns numeric
language plpgsql immutable as $$
begin
  return nullif(trim(v), '')::numeric;
exception when others then
  return null;
end $$;

create or replace function public.jbool(v text) returns boolean
language plpgsql immutable as $$
begin
  return nullif(trim(v), '')::boolean;
exception when others then
  return null;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
--  1. PROFILES (one per login)
-- ════════════════════════════════════════════════════════════════════════════
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  seq         bigint generated always as identity unique,
  email       text not null unique,
  full_name   text,
  phone       text,
  role        public.app_role not null default 'MEMBER',
  member_id   text,                       -- DC-001 … for members
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists profiles_member_idx on public.profiles (member_id);

-- Two-step login: true when this session was confirmed with an authenticator-app code.
-- Staff powers only work in such a session; a staff password alone opens nothing.
create or replace function public.mfa_ok() returns boolean
language sql stable as $$
  select coalesce(auth.jwt()->>'aal', '') = 'aal2'
$$;

-- Members: two-step login is their choice. Once they turn it on, the password alone opens nothing.
create or replace function public.two_step_ok() returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if public.mfa_ok() then return true; end if;
  if to_regclass('auth.mfa_factors') is null then return true; end if;
  return not exists (select 1 from auth.mfa_factors where user_id = auth.uid() and status::text = 'verified');
end $$;
-- stops here, changing nothing, if this project does not let the database read who has two-step login
do $$ begin
  if to_regclass('auth.mfa_factors') is not null then perform 1 from auth.mfa_factors limit 1; end if;
end $$;

-- Helpers used by the access rules (security definer so they can read profiles)
create or replace function public.my_role() returns public.app_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and active and (case when role = 'MEMBER' then public.two_step_ok() else public.mfa_ok() end)
$$;

create or replace function public.my_member_id() returns text
language sql stable security definer set search_path = public as $$
  select p.member_id from public.profiles p where p.id = auth.uid() and p.active and public.two_step_ok()
$$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role <> 'MEMBER' from public.profiles where id = auth.uid() and active), false) and public.mfa_ok()
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'ADMIN' from public.profiles where id = auth.uid() and active), false) and public.mfa_ok()
$$;

-- Staff who may change SACCO / farm records (the Board is read-only)
create or replace function public.can_write() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role in ('ADMIN', 'ACCOUNTANT', 'SECRETARY', 'FARM_WORKER') from public.profiles where id = auth.uid() and active), false) and public.mfa_ok()
$$;

-- ════════════════════════════════════════════════════════════════════════════
--  2. SACCO TABLES
-- ════════════════════════════════════════════════════════════════════════════

-- Members (DC-001, DC-002 …)
create table if not exists public.members (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  member_id   text generated always as (coalesce(data->>'memberId', id)) stored unique,
  name        text generated always as (data->>'name') stored,
  email       text generated always as (lower(data->>'email')) stored,
  phone       text generated always as (data->>'phone') stored,
  status      text generated always as (data->>'status') stored,
  shares      numeric generated always as (public.jnum(data->>'shares')) stored,
  savings     numeric generated always as (public.jnum(data->>'savings')) stored,
  join_date   text generated always as (data->>'joinDate') stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);
create index if not exists members_email_idx on public.members (email);

-- Membership applications from the sign-up page
create sequence if not exists public.member_application_no;
create table if not exists public.member_applications (
  id                  text primary key,
  seq                 bigint generated always as identity unique,
  user_id             uuid references auth.users(id) on delete set null,
  data                jsonb not null,
  email               text generated always as (lower(data->>'email')) stored,
  full_name           text generated always as (data->>'fullName') stored,
  status              text generated always as (data->>'status') stored,
  member_id           text generated always as (data->>'memberId') stored,
  secretary_approved  boolean generated always as (public.jbool(data->>'secretaryApproved')) stored,
  admin_approved      boolean generated always as (public.jbool(data->>'adminApproved')) stored,
  submitted_at        text generated always as (data->>'submittedAt') stored,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  updated_by          uuid default auth.uid()
);
create index if not exists member_applications_user_idx on public.member_applications (user_id);

-- Deposits & withdrawals submitted by members (verify → approve)
create table if not exists public.payment_requests (
  id            text primary key,
  seq           bigint generated always as identity unique,
  data          jsonb not null,
  member_id     text generated always as (data->>'memberId') stored,
  kind          text generated always as (data->>'kind') stored,
  purpose       text generated always as (data->>'purpose') stored,
  amount        numeric generated always as (public.jnum(data->>'amount')) stored,
  method        text generated always as (data->>'method') stored,
  reference     text generated always as (data->>'reference') stored,
  status        text generated always as (data->>'status') stored,
  submitted_at  text generated always as (data->>'submittedAt') stored,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  updated_by    uuid default auth.uid()
);
create index if not exists payment_requests_member_idx on public.payment_requests (member_id);

-- Savings → share capital conversions
create table if not exists public.share_conversions (
  id           text primary key,
  seq          bigint generated always as identity unique,
  data         jsonb not null,
  member_id    text generated always as (data->>'memberId') stored,
  share_count  numeric generated always as (public.jnum(data->>'shareCount')) stored,
  amount       numeric generated always as (public.jnum(data->>'amount')) stored,
  status       text generated always as (data->>'status') stored,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid default auth.uid()
);
create index if not exists share_conversions_member_idx on public.share_conversions (member_id);

-- Loans (repayment history with principal / interest split is inside data)
create table if not exists public.loans (
  id                   text primary key,
  seq                  bigint generated always as identity unique,
  data                 jsonb not null,
  loan_number          text generated always as (data->>'loanNumber') stored,
  member_id            text generated always as (data->>'memberId') stored,
  principal            numeric generated always as (public.jnum(data->>'principal')) stored,
  interest_rate        numeric generated always as (public.jnum(data->>'interestRate')) stored,
  outstanding_balance  numeric generated always as (public.jnum(data->>'outstandingBalance')) stored,
  principal_paid       numeric generated always as (public.jnum(data->>'principalPaid')) stored,
  interest_paid        numeric generated always as (public.jnum(data->>'interestPaid')) stored,
  status               text generated always as (data->>'status') stored,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  updated_by           uuid default auth.uid()
);
create index if not exists loans_member_idx on public.loans (member_id);

-- Income, expenses, transfers and journals (the general ledger)
create table if not exists public.transactions (
  id              text primary key,
  seq             bigint generated always as identity unique,
  data            jsonb not null,
  tx_date         text generated always as (data->>'date') stored,
  type            text generated always as (data->>'type') stored,
  source          text generated always as (data->>'source') stored,
  category        text generated always as (data->>'category') stored,
  amount          numeric generated always as (public.jnum(data->>'amount')) stored,
  reference       text generated always as (data->>'reference') stored,
  debit_account   text generated always as (data->>'debitAccount') stored,
  credit_account  text generated always as (data->>'creditAccount') stored,
  member_id       text generated always as (coalesce(
                    nullif(data->>'memberId', ''),
                    substring((coalesce(data->>'description', '') || ' ' || coalesce(data->>'reference', '') || ' ' || coalesce(data->>'category', '')) from 'DC-[0-9]+')
                  )) stored,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  updated_by      uuid default auth.uid()
);
create index if not exists transactions_date_idx on public.transactions (tx_date);
create index if not exists transactions_member_idx on public.transactions (member_id);

-- Money Maker (dairy unit) investors
create table if not exists public.investors (
  id                 text primary key,
  seq                bigint generated always as identity unique,
  data               jsonb not null,
  member_id          text generated always as (data->>'memberId') stored,
  name               text generated always as (data->>'name') stored,
  units              numeric generated always as (public.jnum(data->>'units')) stored,
  investment_amount  numeric generated always as (public.jnum(data->>'investmentAmount')) stored,
  status             text generated always as (data->>'status') stored,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  updated_by         uuid default auth.uid()
);

-- Dividend declarations (per-member amounts are inside data.rows)
create table if not exists public.dividends (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  year        numeric generated always as (public.jnum(data->>'year')) stored,
  surplus     numeric generated always as (public.jnum(data->>'surplus')) stored,
  pool        numeric generated always as (public.jnum(data->>'pool')) stored,
  status      text generated always as (data->>'status') stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

-- Month-end closes (id = YYYY-MM)
create table if not exists public.period_closes (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  status      text generated always as (data->>'status') stored,
  revenue     numeric generated always as (public.jnum(data->>'revenue')) stored,
  expenses    numeric generated always as (public.jnum(data->>'expenses')) stored,
  surplus     numeric generated always as (public.jnum(data->>'surplus')) stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

-- SMS alerts sent to members
create table if not exists public.sms_messages (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  member_id   text generated always as (data->>'memberId') stored,
  event       text generated always as (data->>'event') stored,
  to_phone    text generated always as (data->>'to') stored,
  status      text generated always as (data->>'status') stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

-- Audit trail (append-only: rows can never be edited or deleted)
create table if not exists public.audit_log (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  at          text generated always as (data->>'at') stored,
  actor       text generated always as (data->>'actor') stored,
  role        text generated always as (data->>'role') stored,
  action      text generated always as (data->>'action') stored,
  entity      text generated always as (data->>'entity') stored,
  entity_id   text generated always as (data->>'entityId') stored,
  summary     text generated always as (data->>'summary') stored,
  user_id     uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);
create index if not exists audit_at_idx on public.audit_log (at);

-- Staff directory (used for task assignment) and who does which task
create table if not exists public.staff (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  email       text generated always as (lower(data->>'email')) stored,
  name        text generated always as (data->>'name') stored,
  role        text generated always as (data->>'role') stored,
  active      boolean generated always as (public.jbool(data->>'active')) stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

create table if not exists public.task_assignments (
  id          text primary key,          -- task id, e.g. approve_payments
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

-- Settings (share par value, SMS settings)
create table if not exists public.app_settings (
  key         text primary key,
  seq         bigint generated always as identity unique,
  value       jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

-- Mobile money collections (written only by the API server on the VPS)
create table if not exists public.mobile_money_payments (
  id                uuid primary key default gen_random_uuid(),
  seq               bigint generated always as identity unique,
  provider          text not null check (provider in ('MTN', 'AIRTEL')),
  provider_ref      text not null unique,
  external_id       text not null unique,
  msisdn            text not null,
  amount            numeric not null check (amount > 0),
  currency          text not null default 'UGX',
  member_id         text not null,
  purpose           text not null,
  month             text,
  other_label       text,
  status            text not null default 'PENDING' check (status in ('PENDING', 'SUCCESSFUL', 'FAILED')),
  reason            text,
  financial_txn_id  text,
  request_id        text,
  initiated_by      text,
  raw               jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists momo_member_idx on public.mobile_money_payments (member_id);

-- ════════════════════════════════════════════════════════════════════════════
--  3. FARM TABLES
-- ════════════════════════════════════════════════════════════════════════════
create table if not exists public.cattle (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  tag_number  text generated always as (data->>'tagNumber') stored,
  name        text generated always as (data->>'name') stored,
  breed       text generated always as (data->>'breed') stored,
  stage       text generated always as (data->>'stage') stored,
  has_calf    boolean generated always as (public.jbool(data->>'hasCalf')) stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

create table if not exists public.milk_logs (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  log_date    text generated always as (data->>'date') stored,
  morning     numeric generated always as (public.jnum(data->>'morning')) stored,
  afternoon   numeric generated always as (public.jnum(data->>'afternoon')) stored,
  evening     numeric generated always as (public.jnum(data->>'evening')) stored,
  net_sold    numeric generated always as (public.jnum(data->>'netSold')) stored,
  revenue     numeric generated always as (public.jnum(data->>'revenue')) stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

create table if not exists public.cow_milk_records (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  cow_tag     text generated always as (data->>'cowTag') stored,
  record_date text generated always as (data->>'date') stored,
  session     text generated always as (data->>'session') stored,
  litres      numeric generated always as (public.jnum(data->>'litres')) stored,
  revenue     numeric generated always as (public.jnum(data->>'revenue')) stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

create table if not exists public.health_records (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  tag_number  text generated always as (data->>'tagNumber') stored,
  type        text generated always as (data->>'type') stored,
  record_date text generated always as (data->>'date') stored,
  cost        numeric generated always as (public.jnum(data->>'cost')) stored,
  status      text generated always as (data->>'status') stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

create table if not exists public.breeding_records (
  id                text primary key,
  seq               bigint generated always as identity unique,
  data              jsonb not null,
  tag_number        text generated always as (data->>'tagNumber') stored,
  record_date       text generated always as (data->>'date') stored,
  expected_calving  text generated always as (data->>'expectedCalving') stored,
  status            text generated always as (data->>'status') stored,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  updated_by        uuid default auth.uid()
);

create table if not exists public.feed_inventory (
  id             text primary key,
  seq            bigint generated always as identity unique,
  data           jsonb not null,
  feed_type      text generated always as (data->>'feedType') stored,
  current_stock  numeric generated always as (public.jnum(data->>'currentStock')) stored,
  min_stock      numeric generated always as (public.jnum(data->>'minStock')) stored,
  unit           text generated always as (data->>'unit') stored,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  updated_by     uuid default auth.uid()
);

-- In-app chat: one conversation per member. Photos and voice notes are kept in Storage (bucket "chat").
create table if not exists public.chat_messages (
  id          text primary key,
  seq         bigint generated always as identity unique,
  data        jsonb not null,
  member_id   text,
  request_id  text generated always as (data->>'requestId') stored,
  kind        text generated always as (data->>'kind') stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);
create index if not exists chat_member_idx on public.chat_messages (member_id, seq desc);
create index if not exists chat_request_idx on public.chat_messages (request_id);

-- ════════════════════════════════════════════════════════════════════════════
--  4. WHO MAY DO WHAT (same task list the Admin manages in Settings)
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.my_email() returns text
language sql stable security definer set search_path = public as $$
  select email from public.profiles where id = auth.uid() and active
$$;

-- Default roles for each task until the Admin assigns it to named people
create or replace function public.task_default_roles(p_task text) returns text[]
language sql immutable as $$
  select case p_task
    when 'verify_payments'     then array['ACCOUNTANT']
    when 'approve_payments'    then array['ADMIN']
    when 'payment_instructions' then array['ADMIN']
    when 'record_income'       then array['ACCOUNTANT']
    when 'record_expenses'     then array['ACCOUNTANT']
    when 'post_journals'       then array['ACCOUNTANT']
    when 'loan_processing'     then array['ACCOUNTANT', 'ADMIN']
    when 'member_registration' then array['SECRETARY']
    when 'month_end_close'     then array['ACCOUNTANT']
    when 'dividends'           then array['ADMIN']
    when 'sms_broadcast'       then array['SECRETARY', 'ADMIN']
    when 'milk_recording'      then array['FARM_WORKER']
    when 'herd_register'       then array['FARM_WORKER']
    when 'animal_health'       then array['FARM_WORKER']
    when 'feeds_stock'         then array['FARM_WORKER']
    when 'breeding'            then array['FARM_WORKER']
    else array[]::text[]
  end
$$;

-- The Admin may do everything. Anyone else needs the task: assigned to their email in
-- Settings → Task Assignments, or (while a task is unassigned) the default role in the staff directory.
create or replace function public.has_task(p_task text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare me record;
begin
  select role, lower(email) as email into me from public.profiles where id = auth.uid() and active;
  if not found or me.role = 'MEMBER' or not public.mfa_ok() then return false; end if;
  if me.role = 'ADMIN' then return true; end if;
  if exists (select 1 from public.task_assignments where id = p_task) then
    return exists (
      select 1 from public.task_assignments ta,
             jsonb_array_elements_text(case when jsonb_typeof(ta.data->'assigneeEmails') = 'array' then ta.data->'assigneeEmails' else '[]'::jsonb end) e
       where ta.id = p_task and lower(e) = me.email);
  end if;
  return exists (select 1 from public.staff s
                  where s.email = me.email and coalesce(s.active, true) and s.role = any(public.task_default_roles(p_task)));
end $$;

create or replace function public.has_any_task(p_tasks text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(bool_or(public.has_task(t)), false) from unnest(p_tasks) t
$$;

-- Money: payments, loans, income, expenses, journals, closes, dividends
create or replace function public.sacco_finance() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_any_task(array['verify_payments','approve_payments','record_income','record_expenses',
                                   'post_journals','loan_processing','month_end_close','dividends'])
$$;

-- Member records: registration, SMS (plus everyone with money tasks)
create or replace function public.sacco_records() returns boolean
language sql stable security definer set search_path = public as $$
  select public.sacco_finance() or public.has_any_task(array['member_registration','sms_broadcast'])
$$;

-- Farm: milk, herd, health, feeds, breeding
create or replace function public.farm_writer() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_any_task(array['milk_recording','herd_register','animal_health','feeds_stock','breeding'])
$$;

-- Chat: the Secretary and the Admin see every conversation
create or replace function public.chat_desk() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() in ('ADMIN', 'SECRETARY'), false)
$$;
-- Payment numbers: only the Admin, or whoever the Admin assigns "Send payment details"
create or replace function public.pay_desk() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_task('payment_instructions')
$$;

-- Staff who work with the SACCO. Farm staff see the farm only, unless the Admin gives them a SACCO task.
create or replace function public.sacco_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_staff() and (coalesce(public.my_role() <> 'FARM_WORKER', false) or public.sacco_records())
$$;
-- Registering members and their applications
create or replace function public.member_desk() returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_task('member_registration')
$$;

-- Money figures and shares of members: only the Admin and the Secretary
create or replace function public.money_desk() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() in ('ADMIN', 'SECRETARY'), false)
$$;

create or replace function public.is_approved_member() returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_member_id() is not null
$$;

-- ════════════════════════════════════════════════════════════════════════════
--  5. TRIGGERS
-- ════════════════════════════════════════════════════════════════════════════

-- member_id is a normal column kept up to date by a trigger (not a generated column), because
-- Realtime only sees normal columns — members' portals listen only for changes to their own member_id.
create or replace function public.set_member_id() returns trigger
language plpgsql as $$
begin
  if tg_table_name = 'members' then
    new.member_id := coalesce(new.data->>'memberId', new.id);
  elsif tg_table_name = 'transactions' then
    new.member_id := coalesce(
      nullif(new.data->>'memberId', ''),
      substring((coalesce(new.data->>'description', '') || ' ' || coalesce(new.data->>'reference', '') || ' ' || coalesce(new.data->>'category', '')) from 'DC-[0-9]+'));
  else
    new.member_id := new.data->>'memberId';
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['members','payment_requests','share_conversions','loans','transactions','investors'] loop
    if exists (select 1 from pg_attribute where attrelid = format('public.%I', t)::regclass and attname = 'member_id' and attgenerated = 's') then
      execute format('alter table public.%I alter column member_id drop expression', t);
    end if;
    execute format('drop trigger if exists set_member_id on public.%I', t);
    execute format('create trigger set_member_id before insert or update on public.%I for each row execute function public.set_member_id()', t);
  end loop;
end $$;

-- Every save: server time and the real user are stamped; text can never carry HTML or
-- script tags (so nothing typed in can run in a report); oversized records are refused.
create or replace function public.stamp_and_clean() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then new.created_at := now(); else new.created_at := old.created_at; end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  if auth.uid() is not null then
    new.data := regexp_replace(new.data::text, '[<>]', '', 'g')::jsonb;
    if octet_length(new.data::text) > 6000000 then raise exception 'This record is too large to save.'; end if;
  end if;
  return new;
end $$;

create or replace function public.stamp_settings() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then new.created_at := now(); else new.created_at := old.created_at; end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  if auth.uid() is not null and new.value is not null then
    new.value := regexp_replace(new.value::text, '[<>]', '', 'g')::jsonb;
    if octet_length(new.value::text) > 200000 then raise exception 'This setting is too large to save.'; end if;
  end if;
  return new;
end $$;

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- old trigger function from earlier versions of this file
drop function if exists public.touch_row() cascade;

do $$
declare t text;
begin
  foreach t in array array['members','member_applications','payment_requests','share_conversions','loans',
    'transactions','investors','dividends','period_closes','sms_messages','staff','task_assignments',
    'cattle','milk_logs','cow_milk_records','health_records','breeding_records','feed_inventory']
  loop
    execute format('drop trigger if exists touch_%1$s on public.%1$I', t);
    execute format('drop trigger if exists stamp_%1$s on public.%1$I', t);
    execute format('create trigger stamp_%1$s before insert or update on public.%1$I for each row execute function public.stamp_and_clean()', t);
  end loop;
  drop trigger if exists touch_app_settings on public.app_settings;
  drop trigger if exists stamp_app_settings on public.app_settings;
  create trigger stamp_app_settings before insert or update on public.app_settings for each row execute function public.stamp_settings();
  foreach t in array array['mobile_money_payments','profiles']
  loop
    execute format('drop trigger if exists touch_%1$s on public.%1$I', t);
    execute format('create trigger touch_%1$s before update on public.%1$I for each row execute function public.touch_updated_at()', t);
  end loop;
end $$;

-- Audit entries carry the real user from the server, never what the browser claims
create or replace function public.stamp_audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare p record;
begin
  new.created_at := now();
  new.updated_at := now();
  if auth.uid() is not null then
    new.user_id := auth.uid();
    new.updated_by := auth.uid();
    select full_name, role, email into p from public.profiles where id = auth.uid();
    new.data := regexp_replace(new.data::text, '[<>]', '', 'g')::jsonb
             || jsonb_build_object('actor', coalesce(nullif(p.full_name, ''), p.email, 'Unknown'),
                                   'role', coalesce(p.role::text, 'UNKNOWN'), 'email', p.email, 'recordedAt', now());
    if octet_length(new.data::text) > 200000 then raise exception 'Audit entry too large.'; end if;
  end if;
  return new;
end $$;
drop trigger if exists stamp_audit on public.audit_log;
create trigger stamp_audit before insert on public.audit_log
  for each row execute function public.stamp_audit();

-- The audit trail can never be edited or deleted
create or replace function public.audit_is_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'The audit trail is append-only';
end $$;
drop trigger if exists audit_append_only on public.audit_log;
create trigger audit_append_only before update or delete on public.audit_log
  for each row execute function public.audit_is_append_only();

-- Members may change only their own contact details and photo
create or replace function public.guard_member_self_edit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.sacco_records() or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then
    return new;
  end if;
  new.data := old.data || jsonb_strip_nulls(jsonb_build_object(
    'name', new.data->'name', 'phone', new.data->'phone', 'avatar', new.data->'avatar'));
  return new;
end $$;
drop trigger if exists guard_member_self_edit on public.members;
create trigger guard_member_self_edit before update on public.members
  for each row execute function public.guard_member_self_edit();

-- The email decides which login owns a member record, and the status decides who may sign in:
-- only the Admin changes them, and one email belongs to one member.
create or replace function public.guard_member_identity() returns trigger
language plpgsql security definer set search_path = public as $$
declare e text := lower(trim(coalesce(new.data->>'email', ''))); k text;
begin
  -- "loginAllowed": may this member have a login? Only the Admin decides.
  if tg_op = 'INSERT' and coalesce(current_setting('app.bypass_guard', true), '') <> 'on' then
    new.data := (new.data - 'loginAllowed')
      || case when auth.uid() is null or public.is_admin()
           or exists (select 1 from public.member_applications x where x.member_id = coalesce(new.data->>'memberId', new.id) and x.status = 'APPROVED' and x.admin_approved)
         then '{"loginAllowed": true}'::jsonb else '{}'::jsonb end;
  end if;
  if auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  if tg_op = 'UPDATE' then
    new.id := old.id;
    if not public.is_admin() or not (new.data ? 'loginAllowed') then
      new.data := (new.data - 'loginAllowed') || case when old.data ? 'loginAllowed' then jsonb_build_object('loginAllowed', old.data->'loginAllowed') else '{}'::jsonb end;
    end if;
    foreach k in array array['id','memberId'] loop
      new.data := case when old.data ? k then jsonb_set(new.data, array[k], old.data->k) else new.data - k end;
    end loop;
    if not public.is_admin() then
      foreach k in array array['email','status'] loop
        new.data := case when old.data ? k then jsonb_set(new.data, array[k], old.data->k) else new.data - k end;
      end loop;
      return new;
    end if;
    if e = lower(trim(coalesce(old.data->>'email', ''))) then return new; end if;
  end if;
  if e <> '' and exists (select 1 from public.members m where m.email = e and m.id <> new.id) then
    raise exception 'Another member already has the email %.', e;
  end if;
  return new;
end $$;
drop trigger if exists guard_member_identity on public.members;
create trigger guard_member_identity before insert or update on public.members
  for each row execute function public.guard_member_identity();

-- A suspended or deleted member cannot use their login
create or replace function public.member_access() returns trigger
language plpgsql security definer set search_path = public as $$
declare mid text; ok boolean;
begin
  if tg_op = 'DELETE' then mid := old.member_id; ok := false;
  else
    if tg_op = 'UPDATE' and new.status is not distinct from old.status then return new; end if;
    mid := new.member_id; ok := coalesce(new.status, 'ACTIVE') <> 'SUSPENDED';
  end if;
  perform set_config('app.bypass_guard', 'on', true);
  if tg_op = 'DELETE' then
    update public.profiles set active = false, member_id = null where member_id = mid and role = 'MEMBER';
  else
    update public.profiles set active = ok where member_id = mid and role = 'MEMBER' and active is distinct from ok;
  end if;
  perform set_config('app.bypass_guard', 'off', true);
  return coalesce(new, old);
end $$;
drop trigger if exists member_access on public.members;
create trigger member_access after update or delete on public.members for each row execute function public.member_access();
update public.profiles p set active = false
  from public.members m where m.member_id = p.member_id and p.role = 'MEMBER' and p.active and m.status = 'SUSPENDED';

-- Member numbers are never used twice, even after a member is deleted (old records stay under the old number)
create table if not exists public.retired_member_nos (member_id text primary key, retired_at timestamptz not null default now());
create or replace function public.member_number() returns trigger
language plpgsql security definer set search_path = public as $$
declare n bigint;
begin
  if tg_op = 'DELETE' then
    insert into public.retired_member_nos (member_id) values (old.member_id) on conflict do nothing;
    return old;
  end if;
  if tg_when = 'BEFORE' then
    if exists (select 1 from public.retired_member_nos where member_id = coalesce(new.data->>'memberId', new.id)) and auth.uid() is not null then
      raise exception 'The number % belonged to a deleted member. Add the member again to get a new number.', coalesce(new.data->>'memberId', new.id);
    end if;
    return new;
  end if;
  n := substring(new.member_id from '^DC-([0-9]{1,9})$')::bigint;
  if n is not null then
    insert into public.app_settings (key, value) values ('last_member_no', to_jsonb(n))
    on conflict (key) do update set value = to_jsonb(greatest(n, coalesce(public.jnum(app_settings.value #>> '{}'), 0)::bigint));
  end if;
  return new;
end $$;
drop trigger if exists a1_member_number on public.members;
create trigger a1_member_number before insert on public.members for each row execute function public.member_number();
drop trigger if exists member_number_after on public.members;
create trigger member_number_after after insert or delete on public.members for each row execute function public.member_number();
insert into public.app_settings (key, value)
select 'last_member_no', to_jsonb(max(n)) from (
  select substring(member_id from '^DC-([0-9]{1,9})$')::bigint n from public.members
  union all select substring(member_id from '^DC-([0-9]{1,9})$')::bigint from public.profiles
  union all select substring(member_id from '^DC-([0-9]{1,9})$')::bigint from public.payment_requests
  union all select substring(member_id from '^DC-([0-9]{1,9})$')::bigint from public.transactions) x
having max(n) is not null
on conflict (key) do update set value = to_jsonb(greatest(coalesce(public.jnum(app_settings.value #>> '{}'), 0)::bigint, (excluded.value #>> '{}')::bigint));

-- The next member number, given to one person only
create or replace function public.reserve_member_no() returns text
language plpgsql security definer set search_path = public as $$
declare n bigint;
begin
  if not public.member_desk() then raise exception 'Only the Secretary or Admin can add members.'; end if;
  insert into public.app_settings (key, value) values ('last_member_no', to_jsonb(1))
  on conflict (key) do update set value = to_jsonb(coalesce(public.jnum(app_settings.value #>> '{}'), 0)::bigint + 1)
  returning (value #>> '{}')::bigint into n;
  return 'DC-' || lpad(n::text, greatest(3, length(n::text)), '0');
end $$;

-- Savings, shares and monthly contributions change only through an approved order (below), a dividend, or the Admin
create or replace function public.guard_member_money() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  if auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  if tg_op = 'INSERT' and public.is_admin() then return new; end if;
  foreach k in array array['savings','shares','sharesValue','total','withdrawable','adminFee','broughtForward',
                           'jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec']
  loop
    if tg_op = 'UPDATE' then
      new.data := case when old.data ? k then jsonb_set(new.data, array[k], old.data->k) else new.data - k end;
    elsif k <> 'adminFee' then
      new.data := jsonb_set(new.data, array[k], '0'::jsonb);
    end if;
  end loop;
  if tg_op = 'UPDATE' then
    new.data := new.data || jsonb_build_object('sharesValue', coalesce(public.jnum(new.data->>'shares'), 0)
      * coalesce((select public.jnum(value #>> '{}') from public.app_settings where key = 'share_par_value'), 0));
  end if;
  return new;
end $$;
drop trigger if exists guard_member_money on public.members;
create trigger guard_member_money before insert or update on public.members
  for each row execute function public.guard_member_money();

-- What a member submits is cleaned: their own member number and name, no approvals, positive amounts
create or replace function public.clean_member_request() returns trigger
language plpgsql security definer set search_path = public as $$
declare nm text; mine text := public.my_member_id();
begin
  if auth.uid() is null or public.is_staff() or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  select data->>'name' into nm from public.members where member_id = mine;
  new.data := new.data || jsonb_build_object('memberId', mine, 'memberName', coalesce(nm, new.data->>'memberName'));
  if tg_table_name = 'payment_requests' then
    new.data := (new.data - 'verifiedBy' - 'verifiedAt' - 'approvedBy' - 'approvedAt' - 'rejectionReason' - 'postedTransactionId')
             || jsonb_build_object('status', 'PENDING_VERIFICATION', 'viaChat', true);
    -- once payment has been arranged in the chat, the order itself can no longer be altered
    if tg_op = 'UPDATE' and (old.data ? 'payTo' or old.data ? 'tid') then new.data := old.data; end if;
    if coalesce(public.jnum(new.data->>'amount'), 0) <= 0 then raise exception 'The amount must be more than zero.'; end if;
  elsif tg_table_name = 'share_conversions' then
    new.data := (new.data - 'accountantApprovedAt' - 'accountantApprovedBy' - 'adminApprovedAt' - 'adminApprovedBy' - 'rejectionReason')
             || jsonb_build_object('status', 'PENDING', 'accountantApproved', false, 'adminApproved', false);
    if coalesce(public.jnum(new.data->>'shareCount'), 0) <= 0 then raise exception 'The number of shares must be more than zero.'; end if;
  end if;
  return new;
end $$;
do $$
declare t text;
begin
  foreach t in array array['payment_requests','share_conversions'] loop
    execute format('drop trigger if exists clean_member_request on public.%I', t);
    execute format('create trigger clean_member_request before insert or update on public.%I for each row execute function public.clean_member_request()', t);
  end loop;
end $$;

-- Nobody checks or approves their own records (a staff member who is also a SACCO member)
create or replace function public.is_own_member(p_member_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members m
                  where m.member_id = p_member_id and m.email is not null and m.email = public.my_email())
$$;

-- Filled in only by the chat (payment details sent, transaction ID, payout, receipt); a save from
-- anywhere else keeps what the chat recorded.
create or replace function public.keep_chat_fields() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  if auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  foreach k in array array['payTo','payToBy','tid','tidAt','payoutTid','payoutAt','payoutBy','receivedAt','verifiedUid','postedTransactionId'] loop
    if tg_op = 'UPDATE' and old.data ? k then new.data := jsonb_set(new.data, array[k], old.data->k);
    else new.data := new.data - k; end if;
  end loop;
  -- what was ordered never changes after it is sent (the member may still correct it before payment is arranged)
  if tg_op = 'UPDATE' and (public.is_staff() or old.data->>'status' <> 'PENDING_VERIFICATION') then
    foreach k in array array['id','memberId','memberName','kind','purpose','purposeLabel','month','shareCount','amount','method','destination','notes','submittedAt','loanId'] loop
      new.data := case when old.data ? k then jsonb_set(new.data, array[k], old.data->k) else new.data - k end;
    end loop;
  end if;
  if tg_op = 'UPDATE' and old.data ? 'viaChat' then new.data := jsonb_set(new.data, '{viaChat}', old.data->'viaChat'); end if;
  if tg_op = 'UPDATE' and old.data ? 'tid' and old.data ? 'reference' then new.data := jsonb_set(new.data, '{reference}', old.data->'reference'); end if;
  return new;
end $$;
drop trigger if exists a_keep_chat_fields on public.payment_requests;
create trigger a_keep_chat_fields before insert or update on public.payment_requests
  for each row execute function public.keep_chat_fields();

-- Deposits / withdrawals: verify first, then approve, each by the person assigned that task
create or replace function public.guard_payment_workflow() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  was text := case when tg_op = 'UPDATE' then old.data->>'status' end;
  now_status text := new.data->>'status';
  amt numeric := public.jnum(new.data->>'amount');
  mid text := coalesce(new.member_id, new.data->>'memberId');
begin
  if auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  -- a withdrawal (with the member's other open ones) can never be more than they may withdraw
  if new.data->>'kind' = 'WITHDRAWAL' and (tg_op = 'INSERT' or now_status = 'VERIFIED_AWAITING_ADMIN') and now_status is distinct from was then
    if coalesce(amt, 0) <= 0 or amt + coalesce((select sum(o.amount) from public.payment_requests o where o.member_id = mid and o.kind = 'WITHDRAWAL'
         and o.status in ('PENDING_VERIFICATION', 'VERIFIED_AWAITING_ADMIN') and o.id <> new.id), 0)
       > coalesce((select public.jnum(m.data->>'withdrawable') from public.members m where m.member_id = mid), 0) then
      raise exception 'This is more than the member can withdraw (including orders already waiting).';
    end if;
  end if;
  if now_status is not distinct from was then return new; end if;
  if now_status in ('VERIFIED_AWAITING_ADMIN', 'APPROVED', 'REJECTED') and public.is_own_member(coalesce(new.member_id, new.data->>'memberId')) then
    raise exception 'You cannot verify or approve your own request. Another officer must do it.';
  end if;
  if now_status = 'VERIFIED_AWAITING_ADMIN' then
    -- money received at the office is entered already checked, and still needs the Admin's approval
    if not (public.has_task('verify_payments') or (tg_op = 'INSERT' and new.data->>'kind' = 'DEPOSIT' and public.has_task('record_income'))) then
      raise exception 'Only the person assigned "Verify member payments" can verify this request.';
    end if;
    if coalesce(amt, 0) <= 0 then raise exception 'The amount must be more than zero.'; end if;
    new.data := new.data || jsonb_build_object('verifiedUid', auth.uid());
    if coalesce(public.jbool(new.data->>'viaChat'), false) and new.data->>'kind' = 'DEPOSIT' and coalesce(new.data->>'tid', '') = '' then
      raise exception 'The member has not sent the transaction ID in the chat yet.';
    end if;
  elsif now_status = 'APPROVED' then
    raise exception 'Payments are approved with the Approve button, which posts the money at the same time.';
  elsif now_status = 'REJECTED' then
    if was = 'APPROVED' then raise exception 'An approved payment cannot be rejected.'; end if;
    if not (public.has_task('verify_payments') or public.has_task('approve_payments')) then
      raise exception 'You are not allowed to reject payment requests.';
    end if;
  elsif tg_op = 'UPDATE' then
    raise exception 'A request cannot be moved back.';
  elsif tg_op = 'INSERT' and now_status is distinct from 'PENDING_VERIFICATION' then
    raise exception 'New requests must start as pending.';
  end if;
  return new;
end $$;
drop trigger if exists guard_payment_workflow on public.payment_requests;
create trigger guard_payment_workflow before insert or update on public.payment_requests
  for each row execute function public.guard_payment_workflow();

-- Share conversions: Accountant check, then Admin approval
create or replace function public.guard_share_conversion() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  acc_was boolean := case when tg_op = 'UPDATE' then coalesce(public.jbool(old.data->>'accountantApproved'), false) else false end;
  adm_was boolean := case when tg_op = 'UPDATE' then coalesce(public.jbool(old.data->>'adminApproved'), false) else false end;
  acc_now boolean := coalesce(public.jbool(new.data->>'accountantApproved'), false);
  adm_now boolean := coalesce(public.jbool(new.data->>'adminApproved'), false);
begin
  if auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  if ((acc_now and not acc_was) or (adm_now and not adm_was)) and public.is_own_member(coalesce(new.member_id, new.data->>'memberId')) then
    raise exception 'You cannot approve your own share conversion. Another officer must do it.';
  end if;
  if acc_now and not acc_was and not public.has_task('verify_payments') then
    raise exception 'Only the person assigned "Verify member payments" can check share conversions.';
  end if;
  if (adm_now and not adm_was) or (new.data->>'status' = 'APPROVED' and (tg_op = 'INSERT' or old.data->>'status' is distinct from 'APPROVED')) then
    raise exception 'Share conversions are approved with the Approve button, after the Accountant check.';
  end if;
  if tg_op = 'UPDATE' then
    if old.data->>'status' <> 'PENDING' and new.data->>'status' is distinct from old.data->>'status' then
      raise exception 'A finished share conversion cannot be changed.';
    end if;
    new.data := new.data || jsonb_strip_nulls(jsonb_build_object('id', old.data->'id', 'memberId', old.data->'memberId', 'memberName', old.data->'memberName',
      'shareCount', old.data->'shareCount', 'amount', old.data->'amount', 'date', old.data->'date'));
  end if;
  new.data := new.data - 'accountantUid';
  if acc_now then new.data := new.data || jsonb_build_object('accountantUid', case when acc_was then old.data->>'accountantUid' else auth.uid()::text end); end if;
  return new;
end $$;
drop trigger if exists guard_share_conversion on public.share_conversions;
create trigger guard_share_conversion before insert or update on public.share_conversions
  for each row execute function public.guard_share_conversion();

-- The ledger: after an entry is posted, only "banked" can change (the Admin corrects; the farm keeps its own entries)
create or replace function public.guard_ledger() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  if auth.uid() is null or public.is_admin() or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  if public.farm_writer() and old.data->>'reference' ~ '^(MLK|VET|FEED|FD-PUR)-' then return new; end if;
  foreach k in array array['id','date','type','source','category','amount','description','reference','debitAccount','creditAccount','memberId','payee','recordedBy'] loop
    new.data := case when old.data ? k then jsonb_set(new.data, array[k], old.data->k) else new.data - k end;
  end loop;
  return new;
end $$;
drop trigger if exists guard_ledger on public.transactions;
create trigger guard_ledger before update on public.transactions for each row execute function public.guard_ledger();

-- Nobody works on their own loan
create or replace function public.guard_own_loan() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and public.is_own_member(coalesce(new.member_id, new.data->>'memberId')) and public.is_staff() then
    raise exception 'You cannot work on your own loan. Another officer must do it.';
  end if;
  return new;
end $$;
drop trigger if exists guard_own_loan on public.loans;
create trigger guard_own_loan before insert or update on public.loans for each row execute function public.guard_own_loan();

-- Only the Admin issues loans and sets the amount, interest and months. Other staff record repayments:
-- the terms always stay as the Admin set them, also when their device still has older figures.
create or replace function public.guard_loan_terms() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text; owed numeric;
begin
  if auth.uid() is null or public.is_admin() or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  if tg_op = 'INSERT' then raise exception 'Only the Admin can issue a loan.'; end if;
  -- an application waits for the Admin: nobody else changes or approves it
  if old.data->>'status' = 'PENDING_APPROVAL' then new.data := old.data; return new; end if;
  foreach k in array array['id','loanNumber','memberId','memberName','principal','interestRate','durationMonths','totalPayable','monthlyRepayment'] loop
    new.data := case when old.data ? k then jsonb_set(new.data, array[k], old.data->k) else new.data - k end;
  end loop;
  owed := greatest(0, coalesce(public.jnum(new.data->>'totalPayable'), 0) - coalesce(public.jnum(new.data->>'amountPaid'), 0));
  new.data := new.data || jsonb_build_object('outstandingBalance', owed)
    || case when new.data->>'status' = 'CLEARED' and owed > 0 then '{"status":"ACTIVE"}'::jsonb else '{}'::jsonb end;
  return new;
end $$;
drop trigger if exists guard_loan_terms on public.loans;
create trigger guard_loan_terms before insert or update on public.loans for each row execute function public.guard_loan_terms();

-- Flood protection: how many new rows one login may add per hour (member limit, staff limit)
create or replace function public.limit_rate() returns trigger
language plpgsql security definer set search_path = public as $$
declare n bigint; cap bigint;
begin
  if auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  cap := (case when public.is_staff() then tg_argv[2] else tg_argv[1] end)::bigint;
  perform pg_advisory_xact_lock(hashtext(tg_table_name || auth.uid()::text));
  execute format('select count(*) from public.%I where %I = $1 and created_at > now() - interval ''1 hour''', tg_table_name, tg_argv[0]) into n using auth.uid();
  if n >= cap then raise exception 'Too many in a short time. Please wait a while and try again.'; end if;
  if tg_table_name = 'payment_requests' and not public.is_staff()
     and (select count(*) from public.payment_requests where member_id = public.my_member_id() and status = 'PENDING_VERIFICATION') >= 5 then
    raise exception 'You already have 5 orders waiting.';
  end if;
  return new;
end $$;
do $$
declare r record;
begin
  for r in select * from (values ('chat_messages','updated_by',120,1500), ('payment_requests','updated_by',20,600),
                                 ('share_conversions','updated_by',10,100), ('audit_log','user_id',300,5000)) v(t, c, m, st) loop
    execute format('create index if not exists %I on public.%I (%I, created_at)', r.t || '_rate_idx', r.t, r.c);
    execute format('drop trigger if exists a0_limit_rate on public.%I', r.t);
    execute format('create trigger a0_limit_rate before insert on public.%I for each row execute function public.limit_rate(%L, %L, %L)', r.t, r.c, r.m, r.st);
  end loop;
end $$;

-- ── Money history: every change of a member's savings or shares has a ledger entry, whoever made it ──
-- Months plus what the member had before (brought forward)
create or replace function public.member_paid_in(d jsonb) returns numeric
language sql immutable set search_path = public as $$
  select coalesce(public.jnum(d->>'broughtForward'), 0) + coalesce(sum(coalesce(public.jnum(d->>k), 0)), 0)
    from unnest(array['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec']) k
$$;

create or replace function public.post_member_entry(p_member text, p_name text, p_label text, p_descr text, p_amount numeric, p_shares numeric, p_up boolean, p_id text default null) returns void
language plpgsql security definer set search_path = public as $$
declare txid text := coalesce(p_id, 'TX-ADJ-' || replace(gen_random_uuid()::text, '-', '')); acc text := case when p_shares is null then '3010 — Member Savings' else '3020 — Share Capital' end;
  was text := coalesce(current_setting('app.bypass_guard', true), ''); me text;
begin
  select coalesce(nullif(full_name, ''), email) into me from public.profiles where id = auth.uid();
  perform set_config('app.bypass_guard', 'on', true);
  insert into public.transactions (id, data) values (txid, jsonb_strip_nulls(jsonb_build_object('id', txid, 'memberId', p_member,
    'date', to_char(now() at time zone 'Africa/Kampala', 'YYYY-MM-DD'), 'type', 'Journal', 'source', 'Bank',
    'debitAccount', case when p_up then '3090 — Member Balance Adjustments' else acc end, 'creditAccount', case when p_up then acc else '3090 — Member Balance Adjustments' end,
    'category', p_label || ': ' || coalesce(p_name, '') || ' (' || p_member || ')', 'amount', p_amount, 'shareCount', p_shares, 'description', p_descr,
    'reference', left(txid, 16), 'isBanked', true, 'recordedBy', coalesce(me, 'System')))) on conflict (id) do nothing;
  perform set_config('app.bypass_guard', was, true);
end $$;

create or replace function public.member_money_history() returns trigger
language plpgsql security definer set search_path = public as $$
declare o jsonb := case when tg_op = 'UPDATE' then old.data else '{}'::jsonb end; d numeric; par numeric; k text; note text;
begin
  if coalesce(current_setting('app.money_posted', true), '') = 'on' then return new; end if;
  d := public.member_paid_in(new.data) - public.member_paid_in(o);
  select string_agg(initcap(case when x = 'broughtForward' then 'brought forward' else x end) || ': ' || trim(to_char(coalesce(public.jnum(o->>x), 0), 'FM999,999,999,999,990')) || ' to ' || trim(to_char(coalesce(public.jnum(new.data->>x), 0), 'FM999,999,999,999,990')), ', ')
    into note from unnest(array['broughtForward','jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec']) x
   where coalesce(public.jnum(o->>x), 0) <> coalesce(public.jnum(new.data->>x), 0);
  if d <> 0 then perform public.post_member_entry(new.member_id, new.data->>'name', 'Savings updated', coalesce(note, 'Savings updated'), abs(d), null, d > 0); end if;
  d := coalesce(public.jnum(new.data->>'shares'), 0) - coalesce(public.jnum(o->>'shares'), 0);
  if d <> 0 then
    select coalesce(public.jnum(value #>> '{}'), 0) into par from public.app_settings where key = 'share_par_value';
    perform public.post_member_entry(new.member_id, new.data->>'name', 'Shares updated',
      'Shares: ' || coalesce(public.jnum(o->>'shares'), 0) || ' to ' || coalesce(public.jnum(new.data->>'shares'), 0), abs(d) * coalesce(par, 0), d, d > 0);
  end if;
  if tg_op = 'UPDATE' then
    d := coalesce(nullif(public.jnum(new.data->>'adminFee'), 0), 50000) - coalesce(nullif(public.jnum(o->>'adminFee'), 0), 50000);
    if d <> 0 then perform public.post_member_entry(new.member_id, new.data->>'name', 'Admin fee updated', 'Admin fee updated', abs(d), null, d < 0); end if;
  end if;
  return new;
end $$;
drop trigger if exists zz_member_money_history on public.members;
create trigger zz_member_money_history after insert or update on public.members for each row execute function public.member_money_history();

-- Money the office records for a member. The entry itself credits the balance, on top of whatever the database
-- holds at that moment, so a device with old figures can never overwrite the amount a member had.
create or replace function public.member_entry_kind(d jsonb) returns text
language sql immutable set search_path = public as $$
  select case
    when d->>'type' = 'Income' and d->>'category' like 'Member Savings: %' then 'savings'
    when d->>'type' = 'Income' and d->>'category' like 'Share Capital Purchase: %' then 'shares'
    when d->>'type' = 'Expense' and d->>'category' like 'Member Savings Withdrawal: %' then 'withdrawal'
    when d->>'type' = 'Journal' and d->>'reference' ~ '^DIV-[0-9]{4}-PAY-' then 'dividend' end
$$;
create or replace function public.guard_member_entry() returns trigger
language plpgsql security definer set search_path = public as $$
declare kind text := public.member_entry_kind(new.data);
begin
  if auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  if coalesce(new.data->>'debitAccount', '') like '3090%' or coalesce(new.data->>'creditAccount', '') like '3090%' then raise exception 'This account is kept by the system.'; end if;
  if kind is null then return new; end if;
  if not (public.is_admin() or (kind = 'dividend' and public.money_desk() and public.has_task('dividends'))) then
    raise exception 'Only the Admin can post money to a member.';
  end if;
  if coalesce(public.jnum(new.data->>'amount'), 0) <= 0 then raise exception 'The amount must be more than zero.'; end if;
  return new;
end $$;
drop trigger if exists guard_member_entry on public.transactions;
create trigger guard_member_entry before insert on public.transactions for each row execute function public.guard_member_entry();

create or replace function public.apply_member_entry() returns trigger
language plpgsql security definer set search_path = public as $$
declare kind text := public.member_entry_kind(new.data); m record; d jsonb; mon text; n numeric; par numeric; amt numeric := public.jnum(new.data->>'amount');
begin
  if kind is null or auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  select * into m from public.members where member_id = new.member_id for update;
  if not found then raise exception 'Member not found.'; end if;
  d := m.data;
  if kind = 'shares' then
    n := coalesce(public.jnum(new.data->>'shareCount'), public.jnum(substring(new.data->>'description' from 'Purchased ([0-9]+) share')));
    if coalesce(n, 0) < 1 or n <> floor(n) then raise exception 'The number of shares is not valid.'; end if;
    d := jsonb_set(d, '{shares}', to_jsonb(coalesce(public.jnum(d->>'shares'), 0) + n));
  elsif kind = 'withdrawal' then
    if amt > coalesce(public.jnum(d->>'withdrawable'), 0) then raise exception 'This is more than the member can withdraw.'; end if;
    d := public.member_take(d, amt);
  else
    mon := lower(coalesce(new.data->>'month', substring(new.data->>'description' from 'Monthly savings for ([A-Za-z]{3})'), ''));
    if mon not in ('jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec') then mon := lower(to_char(now() at time zone 'Africa/Kampala', 'Mon')); end if;
    d := jsonb_set(d, array[mon], to_jsonb(coalesce(public.jnum(d->>mon), 0) + amt));
  end if;
  perform set_config('app.money_posted', 'on', true);
  perform set_config('app.bypass_guard', 'on', true);
  update public.members set data = public.member_totals(d) where id = m.id;
  perform set_config('app.bypass_guard', 'off', true);
  perform set_config('app.money_posted', 'off', true);
  return new;
end $$;
drop trigger if exists zz_apply_member_entry on public.transactions;
create trigger zz_apply_member_entry after insert on public.transactions for each row execute function public.apply_member_entry();

create or replace function public.member_of_entry(d jsonb) returns text
language sql immutable set search_path = public as $$
  select coalesce(nullif(d->>'memberId', ''), substring((coalesce(d->>'description', '') || ' ' || coalesce(d->>'reference', '') || ' ' || coalesce(d->>'category', '')) from 'DC-[0-9]+'))
$$;
-- What one ledger entry does to a member: savings (and the month), shares, admin fee
create or replace function public.member_effect(d jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare kind text := public.member_entry_kind(d); amt numeric := coalesce(public.jnum(d->>'amount'), 0); c text := coalesce(d->>'category', ''); mon text; n numeric; up boolean;
begin
  mon := lower(coalesce(nullif(d->>'month', ''), substring(d->>'description' from 'Monthly savings for ([A-Za-z]{3})'), ''));
  if mon not in ('jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec') then
    mon := (array['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'])[coalesce(substring(d->>'date' from '^[0-9]{4}-(0[1-9]|1[0-2])')::int, 1)];
  end if;
  n := coalesce(public.jnum(d->>'shareCount'), public.jnum(substring(d->>'description' from '(?:Purchased|to) ([0-9]+) share')), 0);
  if kind in ('savings', 'dividend') then return jsonb_build_object('pay', amt, 'mon', mon); end if;
  if kind = 'withdrawal' then return jsonb_build_object('pay', -amt, 'mon', mon); end if;
  if kind = 'shares' then return jsonb_build_object('sh', n); end if;
  if d->>'type' = 'Journal' and c like 'Share Conversion: %' then return jsonb_build_object('pay', -amt, 'mon', mon, 'sh', n); end if;
  if d->>'type' = 'Journal' and (d->>'debitAccount' like '3090%' or d->>'creditAccount' like '3090%') then
    up := coalesce(d->>'debitAccount' like '3090%', false);
    if c like 'Admin fee updated: %' then return jsonb_build_object('fee', case when up then -amt else amt end); end if;
    if c like 'Shares %' then return jsonb_build_object('sh', coalesce(public.jnum(d->>'shareCount'), 0)); end if;
    return jsonb_build_object('pay', case when up then amt else -amt end, 'mon', 'broughtForward');
  end if;
  return '{}'::jsonb;
end $$;

create or replace function public.change_member_effect(p_member text, p_add jsonb, p_remove jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare m record; d jsonb; e record; cur numeric; t numeric; sh numeric; fee numeric;
begin
  p_add := coalesce(p_add, '{}'::jsonb); p_remove := coalesce(p_remove, '{}'::jsonb);
  if p_add = p_remove then return; end if;
  select * into m from public.members where member_id = p_member for update;
  if not found then
    if p_add <> '{}'::jsonb then raise exception 'Member not found.'; end if;
    return; -- the member was deleted earlier
  end if;
  d := m.data;
  -- what is added first, so that a correction is not refused half way
  for e in select mon, sum(pay) pay from (values (p_add->>'mon', coalesce((p_add->>'pay')::numeric, 0)), (p_remove->>'mon', -coalesce((p_remove->>'pay')::numeric, 0))) v(mon, pay)
            where pay <> 0 group by mon order by sum(pay) desc loop
    cur := coalesce(public.jnum(d->>e.mon), 0);
    if e.pay >= 0 then d := jsonb_set(d, array[e.mon], to_jsonb(cur + e.pay));
    else
      t := least(cur, -e.pay);
      d := jsonb_set(d, array[e.mon], to_jsonb(cur - t));
      if -e.pay - t > 0 then d := public.member_take(d, -e.pay - t); end if;
    end if;
  end loop;
  sh := coalesce(public.jnum(d->>'shares'), 0) + coalesce((p_add->>'sh')::numeric, 0) - coalesce((p_remove->>'sh')::numeric, 0);
  if sh < 0 or sh <> floor(sh) then raise exception 'The number of shares is not valid.'; end if;
  fee := coalesce(nullif(public.jnum(d->>'adminFee'), 0), 50000) + coalesce((p_add->>'fee')::numeric, 0) - coalesce((p_remove->>'fee')::numeric, 0);
  if fee < 0 then raise exception 'The admin fee is not valid.'; end if;
  perform set_config('app.money_posted', 'on', true);
  perform set_config('app.bypass_guard', 'on', true);
  update public.members set data = public.member_totals(d || jsonb_build_object('shares', sh, 'adminFee', fee)) where id = m.id;
  perform set_config('app.money_posted', 'off', true);
end $$;

-- ── Approving money: checked, credited and posted to the ledger together, or not at all ──
-- How much of the savings a member may withdraw, in percent: set only by the Admin in Settings (90 until it is set)
create or replace function public.withdrawable_percent() returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select public.jnum(value #>> '{}') from public.app_settings where key = 'withdrawable_percent'), 90);
$$;
revoke all on function public.withdrawable_percent() from public, anon, authenticated;

-- A new percentage reaches every member at once. Only "withdrawable" is worked out again: savings, shares and the ledger stay as they are.
create or replace function public.apply_withdrawable_percent() returns trigger
language plpgsql security definer set search_path = public as $$
declare pct numeric; was text := coalesce(current_setting('app.bypass_guard', true), '');
begin
  if new.key <> 'withdrawable_percent' then return new; end if;
  pct := public.jnum(new.value #>> '{}');
  if pct is null or pct < 0 or pct > 100 then raise exception 'The percentage must be from 0 to 100.'; end if;
  perform set_config('app.bypass_guard', 'on', true);
  update public.members set data = data || jsonb_build_object('withdrawable', round(coalesce(public.jnum(data->>'savings'), 0) * pct / 100))
   where public.jnum(data->>'withdrawable') is distinct from round(coalesce(public.jnum(data->>'savings'), 0) * pct / 100);
  perform set_config('app.bypass_guard', was, true);
  return new;
end $$;
revoke all on function public.apply_withdrawable_percent() from public, anon, authenticated;
drop trigger if exists apply_withdrawable_percent on public.app_settings;
create trigger apply_withdrawable_percent after insert or update on public.app_settings for each row execute function public.apply_withdrawable_percent();
-- if the Admin had already set it, use it now
update public.app_settings set value = value where key = 'withdrawable_percent';

create or replace function public.member_totals(d jsonb) returns jsonb
language plpgsql stable set search_path = public as $$
declare total numeric := public.member_paid_in(d); fee numeric; sav numeric; sh numeric; par numeric;
begin
  fee := coalesce(nullif(public.jnum(d->>'adminFee'), 0), 50000);
  sav := greatest(0, total - fee);
  sh := coalesce(public.jnum(d->>'shares'), 0);
  select coalesce(public.jnum(value #>> '{}'), 0) into par from public.app_settings where key = 'share_par_value';
  return d || jsonb_build_object('total', total, 'adminFee', fee, 'savings', sav, 'shares', sh,
    'sharesValue', sh * coalesce(par, 0), 'withdrawable', round(sav * public.withdrawable_percent() / 100));
end $$;

-- takes an amount from the member's latest months first
create or replace function public.member_take(d jsonb, p_amount numeric) returns jsonb
language plpgsql immutable set search_path = public as $$
declare k text; cur numeric; left_ numeric := p_amount; t numeric;
begin
  foreach k in array array['dec','nov','oct','sep','aug','jul','jun','may','apr','mar','feb','jan','broughtForward'] loop
    cur := coalesce(public.jnum(d->>k), 0);
    t := least(cur, left_);
    if t > 0 then d := jsonb_set(d, array[k], to_jsonb(cur - t)); left_ := left_ - t; end if;
  end loop;
  if left_ > 0 then raise exception 'Not enough savings.'; end if;
  return d;
end $$;

-- A loan payment ordered by a member: their own running loan, and never more than is left on it
create or replace function public.guard_loan_order() returns trigger
language plpgsql security definer set search_path = public as $$
declare l jsonb; free numeric; mid text := new.data->>'memberId';
begin
  if auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' or new.data->>'purpose' is distinct from 'loan' then return new; end if;
  -- saving an order that is already there is not a new order
  if exists (select 1 from public.payment_requests where id = new.id) then return new; end if;
  if new.data->>'kind' is distinct from 'DEPOSIT' then raise exception 'A loan payment must be a deposit.'; end if;
  select data into l from public.loans where id = new.data->>'loanId' and member_id = mid;
  if l is null or l->>'status' not in ('ACTIVE', 'DEFAULTED') then raise exception 'This loan is not open for payment.'; end if;
  free := coalesce(public.jnum(l->>'outstandingBalance'), 0) - coalesce((select sum(o.amount) from public.payment_requests o
    where o.member_id = mid and o.purpose = 'loan' and o.data->>'loanId' = new.data->>'loanId' and o.status in ('PENDING_VERIFICATION', 'VERIFIED_AWAITING_ADMIN')), 0);
  if coalesce(public.jnum(new.data->>'amount'), 0) > free then raise exception 'Only UGX % is left to pay on this loan.', to_char(greatest(0, free), 'FM999,999,999,999,990'); end if;
  return new;
end $$;
drop trigger if exists guard_loan_order on public.payment_requests;
create trigger guard_loan_order before insert on public.payment_requests for each row execute function public.guard_loan_order();

-- The Admin confirms a loan payment: the loan, its history and the ledger change together, or not at all.
-- Interest due so far is cleared first, then the money lent (the same sums as recordLoanRepayment in the app).
create or replace function public.approve_loan_payment(p_id text) returns text
language plpgsql security definer set search_path = public as $$
declare
  r record; l record; d jsonb; hist jsonb; amt numeric; me text; ref text; who text; is_bank boolean;
  today date := (now() at time zone 'Africa/Kampala')::date; given date; months int;
  principal numeric; total numeric; interest numeric; i_paid numeric; p_paid numeric; paid numeric; rest numeric; due numeric;
  i_part numeric; p_part numeric; p_txid text; i_txid text;
begin
  if not (public.money_desk() and public.has_task('approve_payments')) then raise exception 'Only the Admin (or the Secretary, if assigned) can approve this request.'; end if;
  select * into r from public.payment_requests where id = p_id for update;
  if not found then raise exception 'Request not found.'; end if;
  if r.purpose is distinct from 'loan' or r.kind is distinct from 'DEPOSIT' then raise exception 'This is not a loan payment.'; end if;
  if r.status <> 'VERIFIED_AWAITING_ADMIN' then raise exception 'This request is not waiting for approval.'; end if;
  if public.is_own_member(r.member_id) then raise exception 'You cannot verify or approve your own request. Another officer must do it.'; end if;
  if r.data->>'verifiedUid' = auth.uid()::text then raise exception 'You verified this request. A different person must approve it.'; end if;
  select * into l from public.loans where id = r.data->>'loanId' and member_id = r.member_id for update;
  if not found then raise exception 'The loan was not found. It may be deleted.'; end if;
  d := l.data;
  if coalesce(d->>'status', '') not in ('ACTIVE', 'DEFAULTED') then raise exception 'This loan is not open for payment.'; end if;
  amt := public.jnum(r.data->>'amount');
  rest := coalesce(public.jnum(d->>'outstandingBalance'), 0);
  if coalesce(amt, 0) <= 0 then raise exception 'The amount must be more than zero.'; end if;
  if amt > rest then raise exception 'Only UGX % is left to pay on this loan.', to_char(rest, 'FM999,999,999,999,990'); end if;

  principal := coalesce(public.jnum(d->>'principal'), 0);
  total := coalesce(public.jnum(d->>'totalPayable'), 0);
  paid := coalesce(public.jnum(d->>'amountPaid'), 0);
  months := greatest(1, coalesce(public.jnum(d->>'durationMonths'), 1)::int);
  hist := case when jsonb_typeof(d->'repaymentHistory') = 'array' then d->'repaymentHistory' else '[]'::jsonb end;
  interest := greatest(0, total - principal);
  i_paid := coalesce(public.jnum(d->>'interestPaid'), (select sum(coalesce(public.jnum(h->>'interestPortion'), 0)) from jsonb_array_elements(hist) h), 0);
  p_paid := coalesce(public.jnum(d->>'principalPaid'), greatest(0, paid - i_paid));
  given := left(coalesce(nullif(d->>'disbursementDate', ''), nullif(d->>'applicationDate', ''), today::text), 10)::date;
  due := least(interest, round(interest / months * greatest(1, (extract(year from today) - extract(year from given)) * 12 + extract(month from today) - extract(month from given) + 1)));
  i_part := least(amt, greatest(0, due - i_paid));
  p_part := least(amt - i_part, greatest(0, principal - p_paid));
  i_part := amt - p_part;

  select coalesce(nullif(full_name, ''), email) into me from public.profiles where id = auth.uid();
  ref := coalesce(nullif(r.data->>'reference', ''), p_id);
  who := (d->>'memberName') || ' (' || (d->>'loanNumber') || ')';
  is_bank := coalesce(r.data->>'method', '') ~* 'bank';
  paid := paid + amt;
  rest := greatest(0, total - paid);
  perform set_config('app.bypass_guard', 'on', true);
  update public.loans set data = d || jsonb_build_object('interestPaid', i_paid + i_part, 'principalPaid', p_paid + p_part, 'amountPaid', paid, 'outstandingBalance', rest,
      'status', case when rest = 0 then 'CLEARED' else d->>'status' end,
      'nextDueDate', to_char(given + make_interval(months => least(months, case when total > 0 then floor(paid * months / total)::int else 0 end + 1)), 'YYYY-MM-DD'),
      'repaymentHistory', jsonb_build_array(jsonb_build_object('id', 'RPM-' || p_id, 'date', to_char(today, 'YYYY-MM-DD'), 'amount', amt, 'principalPortion', p_part, 'interestPortion', i_part,
        'remainingBalance', rest, 'reference', ref, 'paymentMethod', coalesce(r.data->>'method', ''), 'notes', 'Paid by the member')) || hist)
   where id = l.id;
  if p_part > 0 then
    p_txid := 'TX-' || p_id;
    perform set_config('app.bypass_guard', 'on', true);
    insert into public.transactions (id, data) values (p_txid, jsonb_build_object('id', p_txid, 'memberId', r.member_id, 'date', to_char(today, 'YYYY-MM-DD'), 'type', 'Income',
      'source', case when is_bank then 'Bank' else 'Petty Cash' end, 'category', 'Loan Repayment (Principal): ' || who, 'amount', p_part,
      'description', 'Principal repaid on ' || (d->>'loanNumber') || ' via ' || coalesce(r.data->>'method', '') || '. Ref: ' || ref, 'reference', ref, 'isBanked', is_bank, 'recordedBy', me));
  end if;
  if i_part > 0 then
    i_txid := 'TX-' || p_id || '-INT';
    perform set_config('app.bypass_guard', 'on', true);
    insert into public.transactions (id, data) values (i_txid, jsonb_build_object('id', i_txid, 'memberId', r.member_id, 'date', to_char(today, 'YYYY-MM-DD'), 'type', 'Income',
      'source', case when is_bank then 'Bank' else 'Petty Cash' end, 'category', 'Loan Interest Income: ' || who, 'amount', i_part,
      'description', 'Interest earned on ' || (d->>'loanNumber') || ' via ' || coalesce(r.data->>'method', '') || '. Ref: ' || ref, 'reference', ref || '-INT', 'isBanked', is_bank, 'recordedBy', me));
  end if;
  perform set_config('app.bypass_guard', 'on', true);
  update public.payment_requests set data = data || jsonb_build_object('status', 'APPROVED', 'approvedBy', me,
    'approvedAt', to_char(now() at time zone 'Africa/Kampala', 'DD/MM/YYYY, HH24:MI'), 'postedTransactionId', coalesce(p_txid, i_txid)) where id = p_id;
  perform set_config('app.bypass_guard', 'off', true);
  return p_id || ' approved. UGX ' || to_char(rest, 'FM999,999,999,999,990') || ' is left on loan ' || (d->>'loanNumber') || '.';
end $$;
revoke all on function public.approve_loan_payment(text) from public, anon;
grant execute on function public.approve_loan_payment(text) to authenticated;

-- ── Loan applications: a member applies, the Admin approves or refuses ──
-- The next loan number. A number is never used twice, also not that of a deleted loan.
create or replace function public.next_loan_no() returns text
language plpgsql security definer set search_path = public as $$
declare n bigint; top bigint;
begin
  perform pg_advisory_xact_lock(hashtext('loan_no'));
  select count(*) + 1000 into top from public.loans;
  select coalesce(max(x), 0) into n from (
    select substring(s from '\mLN-(\d{3,5})\M')::bigint x from (
      select data->>'loanNumber' s from public.loans
      union all select data->>'category' from public.transactions where data->>'category' ilike '%loan%'
      union all select substring(data->>'reference' from 9) from public.transactions where data->>'reference' like 'LN-DISB-LN-%'
      union all select data->>'entityId' from public.audit_log where data->>'entityId' like 'LN-%'
      union all select row_id from public.deleted_records where tbl = 'loans') a) b
   where x <= top;
  return 'LN-' || lpad((n + 1)::text, greatest(3, length((n + 1)::text)), '0');
end $$;
revoke all on function public.next_loan_no() from public, anon, authenticated;

-- The true yearly cost (APR) of a loan with flat interest, paid back in equal months.
create or replace function public.loan_apr(p_rate numeric, p_months int) returns numeric
language plpgsql immutable as $$
declare lo float8 := 0; hi float8 := 2; mid float8; pay float8;
begin
  if coalesce(p_rate, 0) <= 0 or coalesce(p_months, 0) < 1 then return 0; end if;
  pay := (1 + p_rate * p_months / 1200.0) / p_months;
  for i in 1..60 loop
    mid := (lo + hi) / 2;
    if pay * (1 - power(1 + mid, -p_months)) / mid > 1 then lo := mid; else hi := mid; end if;
  end loop;
  return round((lo * 1200)::numeric, 4);
end $$;
-- What the app stores allow: at least 3 months to pay, and an APR of at most 36%.
create or replace function public.check_loan_limits(p_rate numeric, p_months int) returns void
language plpgsql immutable as $$
begin
  if p_months is null or p_months < 3 or p_months > 60 then raise exception 'The months must be from 3 to 60.'; end if;
  if public.loan_apr(p_rate, p_months) > 36 then raise exception 'The APR of this loan is %, above the limit of 36%%. The interest must be lower.', round(public.loan_apr(p_rate, p_months), 1) || '%'; end if;
end $$;

-- The member applies. The interest is the one set by the Admin; nothing is paid out yet.
create or replace function public.apply_for_loan(p_amount numeric, p_months int, p_purpose text, p_collateral text, p_guarantor text) returns text
language plpgsql security definer set search_path = public as $$
declare
  mine text := public.my_member_id(); m jsonb; rate numeric; no text; total numeric; cid text;
  today text := to_char(now() at time zone 'Africa/Kampala', 'YYYY-MM-DD');
  tidy text[] := array[regexp_replace(left(trim(coalesce(p_purpose, '')), 300), '[<>]', '', 'g'), regexp_replace(left(trim(coalesce(p_collateral, '')), 300), '[<>]', '', 'g'),
                       regexp_replace(left(trim(coalesce(p_guarantor, '')), 200), '[<>]', '', 'g')];
begin
  if mine is null or public.is_staff() then raise exception 'Only members can apply for a loan here.'; end if;
  select data into m from public.members where member_id = mine for update;
  if m is null then raise exception 'Member not found.'; end if;
  if p_amount is null or p_amount < 1 or p_amount <> floor(p_amount) or p_amount > 100000000000 then raise exception 'Enter a valid amount.'; end if;
  if length(tidy[1]) < 3 then raise exception 'Write what the loan is for.'; end if;
  select public.jnum(value #>> '{}') into rate from public.app_settings where key = 'loan_interest_rate';
  if rate is null then raise exception 'The loan interest has not been set yet. The Admin sets it in Loans.'; end if;
  perform public.check_loan_limits(rate, p_months);
  if exists (select 1 from public.loans where member_id = mine and status = 'PENDING_APPROVAL') then raise exception 'You already have an application waiting for the Admin.'; end if;
  if (select count(*) from public.chat_messages where member_id = mine and data->>'kind' = 'loan' and created_at > now() - interval '1 day') >= 5 then
    raise exception 'Too many applications today. Try again tomorrow.';
  end if;
  no := public.next_loan_no();
  total := p_amount + round(p_amount * rate * p_months / 12 / 100);
  perform set_config('app.bypass_guard', 'on', true);
  insert into public.loans (id, data) values (no, jsonb_build_object('id', no, 'loanNumber', no, 'memberId', mine, 'memberName', m->>'name',
    'principal', p_amount, 'interestRate', rate, 'durationMonths', p_months, 'totalPayable', total, 'monthlyRepayment', round(total / p_months),
    'amountPaid', 0, 'outstandingBalance', total, 'purpose', tidy[1], 'collateral', tidy[2], 'guarantor', tidy[3],
    'status', 'PENDING_APPROVAL', 'applicationDate', today, 'nextDueDate', ''));
  cid := 'CHT-' || replace(gen_random_uuid()::text, '-', '');
  perform set_config('app.bypass_guard', 'on', true);
  insert into public.chat_messages (id, data) values (cid, jsonb_build_object('id', cid, 'memberId', mine, 'from', 'MEMBER', 'senderName', m->>'name', 'kind', 'loan', 'loanId', no,
    'text', 'Loan application ' || no || ': UGX ' || to_char(p_amount, 'FM999,999,999,999,990') || ' for ' || p_months || ' month' || case when p_months = 1 then '' else 's' end,
    'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  perform set_config('app.bypass_guard', 'off', true);
  return 'Loan application ' || no || ' sent. You will be told in the chat.';
end $$;
revoke all on function public.apply_for_loan(numeric, int, text, text, text) from public, anon;
grant execute on function public.apply_for_loan(numeric, int, text, text, text) to authenticated;

-- Only the Admin decides. Approved: the loan starts and the money paid out is in the ledger, together. Refused: it goes to the Bin.
create or replace function public.decide_loan(p_id text, p_approve boolean, p_paid_from text, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare
  l record; d jsonb; me text; why text := trim(coalesce(p_reason, '')); txid text; say text; cid text;
  today date := (now() at time zone 'Africa/Kampala')::date; amt numeric; bank boolean := p_paid_from = 'Bank';
  aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', '');
begin
  if not public.is_admin() then raise exception 'Only the Admin can approve or refuse a loan.'; end if;
  select * into l from public.loans where id = p_id for update;
  if not found then raise exception 'The loan was not found. It may already be refused.'; end if;
  if l.status is distinct from 'PENDING_APPROVAL' then raise exception 'This loan is already approved.'; end if;
  if public.is_own_member(l.member_id) then raise exception 'You cannot work on your own loan. Another officer must do it.'; end if;
  if p_approve is null then raise exception 'Choose approve or refuse.'; end if;
  if not p_approve and length(why) < 3 then raise exception 'Give a reason.'; end if;
  d := l.data; amt := coalesce(public.jnum(d->>'principal'), 0);
  select coalesce(nullif(full_name, ''), email) into me from public.profiles where id = auth.uid();
  perform set_config('app.bypass_guard', 'on', true);
  if p_approve then
    if p_paid_from is null or p_paid_from not in ('Bank', 'Petty Cash') then raise exception 'Choose where the money is paid from.'; end if;
    if amt <= 0 then raise exception 'Enter a valid amount.'; end if;
    perform public.check_loan_limits(public.jnum(d->>'interestRate'), public.jnum(d->>'durationMonths')::int);
    update public.loans set data = d || jsonb_build_object('status', 'ACTIVE', 'disbursementDate', to_char(today, 'YYYY-MM-DD'),
      'nextDueDate', to_char(today + make_interval(months => 1), 'YYYY-MM-DD')) where id = p_id;
    txid := 'TX-LN-DISB-' || p_id;
    perform set_config('app.bypass_guard', 'on', true);
    insert into public.transactions (id, data) values (txid, jsonb_build_object('id', txid, 'memberId', l.member_id, 'date', to_char(today, 'YYYY-MM-DD'), 'type', 'Expense',
      'source', p_paid_from, 'category', 'Loan Facility Disbursement', 'amount', amt,
      'description', 'Loan ' || (d->>'loanNumber') || ' paid to ' || (d->>'memberName') || coalesce(' for ' || nullif(d->>'purpose', ''), ''),
      'reference', 'LN-DISB-' || (d->>'loanNumber'), 'isBanked', bank, 'recordedBy', me));
    say := 'Your loan ' || (d->>'loanNumber') || ' of UGX ' || to_char(amt, 'FM999,999,999,999,990') || ' is approved.';
  else
    perform set_config('app.bin_reason', left(why, 300), true);
    delete from public.loans where id = p_id;
    perform set_config('app.bin_reason', '', true);
    say := 'Your loan application ' || (d->>'loanNumber') || ' is not approved: ' || regexp_replace(left(why, 300), '[<>]', '', 'g');
  end if;
  cid := 'CHT-' || replace(gen_random_uuid()::text, '-', '');
  perform set_config('app.bypass_guard', 'on', true);
  insert into public.chat_messages (id, data) values (cid, jsonb_build_object('id', cid, 'memberId', l.member_id, 'from', 'STAFF', 'senderName', me, 'senderRole', 'ADMIN',
    'kind', 'text', 'text', say, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  perform set_config('app.bypass_guard', 'off', true);
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'actor', me, 'role', 'ADMIN', 'action', case when p_approve then 'approveLoan' else 'refuseLoan' end, 'entity', 'Loan', 'entityId', p_id,
    'summary', case when p_approve then 'Approved loan ' else 'Refused loan ' end || p_id || ' of UGX ' || to_char(amt, 'FM999,999,999,999,990') || ' for ' || (d->>'memberName'),
    'reason', left(coalesce(nullif(why, ''), 'Approved'), 300)));
  return 'Loan ' || (d->>'loanNumber') || case when p_approve then ' is approved. The money paid out is in Accounting.' else ' is refused. The member was told in the chat.' end;
end $$;
revoke all on function public.decide_loan(text, boolean, text, text) from public, anon;
grant execute on function public.decide_loan(text, boolean, text, text) to authenticated;

create or replace function public.approve_payment(p_id text) returns text
language plpgsql security definer set search_path = public as $$
declare
  r record; m record; d jsonb; amt numeric; par numeric; cnt numeric; mon text; who text; me text;
  is_bank boolean; cat text; descr text; today date := (now() at time zone 'Africa/Kampala')::date; txid text := 'TX-' || p_id;
begin
  if not (public.money_desk() and public.has_task('approve_payments')) then raise exception 'Only the Admin (or the Secretary, if assigned) can approve this request.'; end if;
  select * into r from public.payment_requests where id = p_id for update;
  if not found then raise exception 'Request not found.'; end if;
  if r.purpose = 'loan' then return public.approve_loan_payment(p_id); end if;
  if r.status <> 'VERIFIED_AWAITING_ADMIN' then raise exception 'This request is not waiting for approval.'; end if;
  if public.is_own_member(r.member_id) then raise exception 'You cannot verify or approve your own request. Another officer must do it.'; end if;
  if r.data->>'verifiedUid' = auth.uid()::text then raise exception 'You verified this request. A different person must approve it.'; end if;
  select * into m from public.members where member_id = r.member_id for update;
  if not found then raise exception 'Member not found.'; end if;
  amt := public.jnum(r.data->>'amount');
  if coalesce(amt, 0) <= 0 then raise exception 'The amount must be more than zero.'; end if;
  select coalesce(nullif(full_name, ''), email) into me from public.profiles where id = auth.uid();
  d := m.data;
  who := (d->>'name') || ' (' || r.member_id || ')';
  is_bank := coalesce(r.data->>'method', '') ~* 'bank';
  if r.kind = 'WITHDRAWAL' then
    if amt > coalesce(public.jnum(d->>'withdrawable'), 0) then raise exception 'This is more than the member can withdraw.'; end if;
    d := public.member_take(d, amt);
    cat := 'Member Savings Withdrawal: ' || who;
    descr := 'Savings withdrawal. Ref: ' || coalesce(r.data->>'reference', p_id);
  elsif r.kind = 'DEPOSIT' then
    if r.purpose = 'shares' then
      select public.jnum(value #>> '{}') into par from public.app_settings where key = 'share_par_value';
      if coalesce(par, 0) <= 0 then raise exception 'The share price has not been set yet. The Admin sets it in Settings.'; end if;
      cnt := floor(amt / par);
      if cnt < 1 then raise exception 'The amount is below the price of one share.'; end if;
      d := jsonb_set(d, '{shares}', to_jsonb(coalesce(public.jnum(d->>'shares'), 0) + cnt));
      cat := 'Share Capital Purchase: ' || who;
      descr := 'Purchased ' || cnt || ' share(s) @ UGX ' || par || '. Ref: ' || coalesce(r.data->>'reference', p_id);
    elsif r.purpose = 'savings' then
      mon := lower(coalesce(r.data->>'month', ''));
      if mon not in ('jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec') then mon := lower(to_char(today, 'Mon')); end if;
      d := jsonb_set(d, array[mon], to_jsonb(coalesce(public.jnum(d->>mon), 0) + amt));
      cat := 'Member Savings: ' || who;
      descr := 'Monthly savings for ' || upper(mon) || '. Ref: ' || coalesce(r.data->>'reference', p_id);
    else
      cat := coalesce(r.data->>'purposeLabel', 'Member deposit') || ': ' || who;
      descr := cat || '. Ref: ' || coalesce(r.data->>'reference', p_id);
    end if;
  else raise exception 'Unknown request.';
  end if;

  perform set_config('app.bypass_guard', 'on', true);
  if r.kind = 'WITHDRAWAL' or r.purpose in ('shares', 'savings') then
    perform set_config('app.money_posted', 'on', true);
    update public.members set data = public.member_totals(d) where id = m.id;
    perform set_config('app.money_posted', 'off', true);
  end if;
  perform set_config('app.bypass_guard', 'on', true);
  insert into public.transactions (id, data) values (txid, jsonb_build_object('id', txid, 'memberId', r.member_id, 'date', to_char(today, 'YYYY-MM-DD'),
    'type', case when r.kind = 'DEPOSIT' then 'Income' else 'Expense' end, 'source', case when is_bank then 'Bank' else 'Petty Cash' end,
    'category', cat, 'amount', amt, 'description', descr || ' (' || coalesce(r.data->>'method', '') || ')',
    'reference', coalesce(r.data->>'reference', p_id), 'isBanked', is_bank, 'recordedBy', me));
  perform set_config('app.bypass_guard', 'on', true);
  update public.payment_requests set data = data || jsonb_build_object('status', 'APPROVED', 'approvedBy', me,
    'approvedAt', to_char(now() at time zone 'Africa/Kampala', 'DD/MM/YYYY, HH24:MI'), 'postedTransactionId', txid)
    || case when r.kind = 'DEPOSIT' and r.purpose = 'shares' then jsonb_build_object('shareCount', cnt) else '{}'::jsonb end where id = p_id;
  perform set_config('app.bypass_guard', 'off', true);
  return p_id || ' approved and posted to the ledger.';
end $$;

create or replace function public.approve_share_conversion(p_id text) returns text
language plpgsql security definer set search_path = public as $$
declare r record; m record; d jsonb; par numeric; cnt numeric; cost numeric; me text; txid text := 'TX-' || p_id;
begin
  if not (public.money_desk() and public.has_task('approve_payments')) then raise exception 'Only the Admin (or the Secretary, if assigned) can approve share conversions.'; end if;
  select * into r from public.share_conversions where id = p_id for update;
  if not found then raise exception 'Request not found.'; end if;
  if r.data->>'status' <> 'PENDING' then raise exception 'This request is already finished.'; end if;
  if not coalesce(public.jbool(r.data->>'accountantApproved'), false) then raise exception 'The Accountant must check this request first.'; end if;
  if public.is_own_member(r.member_id) then raise exception 'You cannot approve your own share conversion. Another officer must do it.'; end if;
  if r.data->>'accountantUid' = auth.uid()::text then raise exception 'You checked this request. A different person must approve it.'; end if;
  select * into m from public.members where member_id = r.member_id for update;
  if not found then raise exception 'Member not found.'; end if;
  select public.jnum(value #>> '{}') into par from public.app_settings where key = 'share_par_value';
  cnt := public.jnum(r.data->>'shareCount');
  if coalesce(par, 0) <= 0 then raise exception 'The share price has not been set yet. The Admin sets it in Settings.'; end if;
  if coalesce(cnt, 0) <= 0 or cnt <> floor(cnt) then raise exception 'The number of shares is not valid.'; end if;
  cost := cnt * par;
  if cost is distinct from public.jnum(r.data->>'amount') then raise exception 'The share price has changed. Reject this request so the member can send a new one.'; end if;
  if cost > coalesce(public.jnum(m.data->>'savings'), 0) then raise exception 'Not enough savings.'; end if;
  d := public.member_take(m.data, cost);
  d := jsonb_set(d, '{shares}', to_jsonb(coalesce(public.jnum(d->>'shares'), 0) + cnt));
  select coalesce(nullif(full_name, ''), email) into me from public.profiles where id = auth.uid();
  perform set_config('app.bypass_guard', 'on', true);
  perform set_config('app.money_posted', 'on', true);
  update public.members set data = public.member_totals(d) where id = m.id;
  perform set_config('app.money_posted', 'off', true);
  perform set_config('app.bypass_guard', 'on', true);
  insert into public.transactions (id, data) values (txid, jsonb_build_object('id', txid, 'memberId', r.member_id, 'date', to_char(now() at time zone 'Africa/Kampala', 'YYYY-MM-DD'),
    'type', 'Journal', 'source', 'Bank', 'debitAccount', '3010 — Member Savings', 'creditAccount', '3020 — Share Capital',
    'category', 'Share Conversion: ' || (d->>'name'), 'amount', cost, 'description', 'Converted savings to ' || cnt || ' share(s) for ' || (d->>'name') || ' (' || r.member_id || ').',
    'reference', p_id, 'isBanked', true, 'recordedBy', me));
  perform set_config('app.bypass_guard', 'on', true);
  update public.share_conversions set data = data || jsonb_build_object('status', 'APPROVED', 'adminApproved', true, 'adminApprovedBy', me,
    'adminApprovedAt', to_char(now() at time zone 'Africa/Kampala', 'DD/MM/YYYY, HH24:MI')) where id = p_id;
  perform set_config('app.bypass_guard', 'off', true);
  return p_id || ' approved: ' || cnt || ' share(s) credited.';
end $$;

-- The Admin or Secretary corrects a member's monthly savings, shares or admin fee. Only the changed figures
-- are saved (so a payment approved at the same moment is never lost), with the reason in the audit trail.
create or replace function public.set_member_money(p_member_id text, p_patch jsonb, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare m record; k text; v numeric; patch jsonb := '{}'::jsonb; was jsonb := '{}'::jsonb; why text := trim(coalesce(p_reason, '')); aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', '');
begin
  if not public.money_desk() then raise exception 'Only the Admin or the Secretary can change money and shares.'; end if;
  if length(why) < 3 then raise exception 'Give a reason.'; end if;
  if jsonb_typeof(coalesce(p_patch, '[]'::jsonb)) <> 'object' then raise exception 'Nothing was changed.'; end if;
  select * into m from public.members where member_id = p_member_id for update;
  if not found then raise exception 'Member not found.'; end if;
  if not public.is_admin() and public.is_own_member(p_member_id) then raise exception 'You cannot change your own figures. The Admin must do it.'; end if;
  for k in select jsonb_object_keys(p_patch) loop
    if k <> all (array['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec','shares','adminFee','broughtForward']) then
      raise exception '% cannot be changed here.', k;
    end if;
    v := case when jsonb_typeof(p_patch->k) = 'number' then (p_patch->>k)::numeric end;
    if v is null or v < 0 or v > 1000000000000 then raise exception '%: enter a number.', k; end if;
    if k = 'shares' and v <> floor(v) then raise exception 'Shares must be a whole number.'; end if;
    patch := patch || jsonb_build_object(k, v);
    was := was || jsonb_build_object(k, coalesce(public.jnum(m.data->>k), 0));
  end loop;
  if patch = '{}'::jsonb then raise exception 'Nothing was changed.'; end if;
  perform set_config('app.bypass_guard', 'on', true);
  update public.members set data = public.member_totals(m.data || patch) where id = m.id;
  perform set_config('app.bypass_guard', 'off', true);
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'setMemberMoney', 'entity', 'Member', 'entityId', p_member_id, 'reason', left(why, 300),
    'summary', 'Changed money or shares of ' || coalesce(m.name, '') || ' (' || p_member_id || ')', 'details', jsonb_build_object('before', was, 'after', patch)::text));
  return 'Saved.';
end $$;

-- ── The Admin edits or deletes any record, always with a reason. The change and the audit entry are saved together. ──
create or replace function public.audit_brief(d jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_object_agg(e.key, case when length(e.value::text) > 300 then to_jsonb('(long value)'::text) else e.value end), '{}'::jsonb)
    from jsonb_each(coalesce(d, '{}'::jsonb)) e
$$;
create or replace function public.admin_change(p_table text, p_id text, p_action text, p_patch jsonb, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare
  was jsonb; now_ jsonb; patch jsonb := coalesce(p_patch, '{}'::jsonb); why text := trim(coalesce(p_reason, ''));
  k text; aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', ''); before_ jsonb;
begin
  if not public.is_admin() then raise exception 'Only the Admin can do this.'; end if;
  if length(why) < 3 then raise exception 'Give a reason.'; end if;
  if p_table <> all (array['members','member_applications','payment_requests','share_conversions','loans','transactions','investors',
      'dividends','period_closes','sms_messages','staff','task_assignments','chat_messages','cattle','milk_logs','cow_milk_records','health_records',
      'breeding_records','feed_inventory']) then raise exception 'This record cannot be changed here.'; end if;
  execute format('select data from public.%I where id = $1 for update', p_table) into was using p_id;
  if was is null then raise exception 'The record was not found. It may already be deleted.'; end if;

  if p_action = 'delete' then
    perform set_config('app.bypass_guard', 'on', true);
    perform set_config('app.bin_reason', left(why, 300), true);
    perform set_config('app.bin_effect', case when p_table = 'transactions' then 'on' else 'off' end, true);
    execute format('delete from public.%I where id = $1', p_table) using p_id;
    perform set_config('app.bin_reason', '', true);
    perform set_config('app.bin_effect', 'off', true);
    if p_table = 'transactions' then
      perform public.change_member_effect(public.member_of_entry(was), null, public.member_effect(was));
      -- a deleted repayment is owed again
      if was->>'type' = 'Income' and was->>'category' ~ '^Loan (Repayment \(Principal\)|Interest Income): ' then
        perform set_config('app.bypass_guard', 'on', true);
        update public.loans l set data = l.data || jsonb_build_object(
            'amountPaid', greatest(0, coalesce(public.jnum(l.data->>'amountPaid'), 0) - coalesce(public.jnum(was->>'amount'), 0)),
            'outstandingBalance', least(coalesce(public.jnum(l.data->>'totalPayable'), 0), coalesce(public.jnum(l.data->>'outstandingBalance'), 0) + coalesce(public.jnum(was->>'amount'), 0)),
            'status', case when l.data->>'status' = 'CLEARED' then 'ACTIVE' else l.data->>'status' end)
          || case when was->>'category' like 'Loan Interest%' then jsonb_build_object('interestPaid', greatest(0, coalesce(public.jnum(l.data->>'interestPaid'), 0) - coalesce(public.jnum(was->>'amount'), 0)))
                  else jsonb_build_object('principalPaid', greatest(0, coalesce(public.jnum(l.data->>'principalPaid'), 0) - coalesce(public.jnum(was->>'amount'), 0))) end
          || jsonb_build_object('repaymentHistory', coalesce((
               select jsonb_agg(x order by ord) from (
                 select ord, case when h->>'reference' = regexp_replace(coalesce(was->>'reference', ''), '-INT$', '')
                   then h || jsonb_build_object('amount', greatest(0, coalesce(public.jnum(h->>'amount'), 0) - coalesce(public.jnum(was->>'amount'), 0)))
                          || case when was->>'category' like 'Loan Interest%' then '{"interestPortion":0}'::jsonb else '{"principalPortion":0}'::jsonb end
                   else h end x
                 from jsonb_array_elements(case when jsonb_typeof(l.data->'repaymentHistory') = 'array' then l.data->'repaymentHistory' else '[]'::jsonb end) with ordinality y(h, ord)) z
               where coalesce(public.jnum(x->>'amount'), 0) > 0), '[]'::jsonb))
         where l.data->>'loanNumber' = substring(was->>'category' from '\(([^()]+)\)\s*$');
      end if;
    end if;
    before_ := public.audit_brief(was);
  elsif p_action = 'edit' then
    if p_table = 'chat_messages' then raise exception 'A chat message can be deleted, not rewritten.'; end if;
    if jsonb_typeof(patch) <> 'object' then raise exception 'Nothing to change.'; end if;
    patch := patch - 'id' - 'verifiedUid' - 'accountantUid' - 'postedTransactionId' - 'viaChat';
    if p_table in ('members', 'payment_requests', 'share_conversions', 'member_applications') then patch := patch - 'memberId'; end if;
    -- money moves only through Approve: an order's progress is never typed in
    if p_table in ('payment_requests', 'share_conversions') then
      patch := patch - 'status' - 'accountantApproved' - 'adminApproved' - 'verifiedBy' - 'approvedBy' - 'tid' - 'payTo' - 'payoutTid' - 'receivedAt';
    end if;
    if p_table = 'member_applications' then patch := patch - 'status' - 'secretaryApproved' - 'adminApproved' - 'userId'; end if;
    if patch = '{}'::jsonb then raise exception 'Nothing to change.'; end if;
    now_ := was || patch;
    if p_table = 'transactions' and coalesce(public.jnum(now_->>'amount'), case when patch ? 'amount' then -1 else 0 end) < 0 then raise exception 'Enter a valid amount.'; end if;
    if p_table = 'members' then
      if lower(trim(coalesce(now_->>'email', ''))) <> '' and exists (select 1 from public.members m where m.email = lower(trim(now_->>'email')) and m.id <> p_id) then
        raise exception 'Another member already has this email.';
      end if;
      now_ := public.member_totals(now_);
    elsif p_table = 'payment_requests' then
      if coalesce(public.jnum(now_->>'amount'), 0) <= 0 then raise exception 'The amount must be more than zero.'; end if;
      -- changed after it was checked: it must be checked again
      if was->>'status' = 'VERIFIED_AWAITING_ADMIN' then
        now_ := (now_ - 'verifiedUid' - 'verifiedBy' - 'verifiedAt') || jsonb_build_object('status', 'PENDING_VERIFICATION');
      end if;
    elsif p_table = 'share_conversions' and was->>'status' = 'PENDING' then
      now_ := (now_ - 'accountantUid' - 'accountantApprovedBy' - 'accountantApprovedAt') || jsonb_build_object('accountantApproved', false);
    end if;
    perform set_config('app.bypass_guard', 'on', true);
    execute format('update public.%I set data = $2 where id = $1', p_table) using p_id, now_;
    if p_table = 'transactions' then
      -- the member's balance follows the corrected entry (also when it moves to another member)
      if public.member_of_entry(was) is not distinct from public.member_of_entry(now_) then
        perform public.change_member_effect(public.member_of_entry(was), public.member_effect(now_), public.member_effect(was));
      else
        perform public.change_member_effect(public.member_of_entry(was), null, public.member_effect(was));
        perform public.change_member_effect(public.member_of_entry(now_), public.member_effect(now_), null);
      end if;
    end if;
    select jsonb_object_agg(e.key, was->e.key) into before_ from jsonb_each(patch) e;
    before_ := jsonb_build_object('before', public.audit_brief(before_), 'after', public.audit_brief(patch));
  else raise exception 'Unknown action.';
  end if;
  perform set_config('app.bypass_guard', 'off', true);
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', case when p_action = 'delete' then 'adminDelete' else 'adminEdit' end, 'entity', p_table, 'entityId', p_id,
    'summary', case when p_action = 'delete' then 'Deleted ' else 'Edited ' end || p_table || ' ' || p_id
       || coalesce(' (' || coalesce(was->>'name', was->>'memberName', was->>'fullName') || ')', ''),
    'reason', left(why, 300), 'details', left(before_::text, 20000)));
  return case when p_action = 'delete' then 'Deleted.' else 'Saved.' end;
end $$;

-- Membership applications: only the Admin approves or rejects; applicants change only contact details
create or replace function public.guard_application() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  adm_was boolean := case when tg_op = 'UPDATE' then coalesce(public.jbool(old.data->>'adminApproved'), false) else false end;
  adm_now boolean := coalesce(public.jbool(new.data->>'adminApproved'), false);
begin
  if tg_op = 'UPDATE' then new.user_id := old.user_id; end if;   -- the login an application belongs to never changes
  if auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then return new; end if;
  if not public.is_admin() then
    if tg_op = 'INSERT' then raise exception 'Use the sign-up page to apply.'; end if;
    if new.user_id is distinct from auth.uid() then return old; end if;   -- other staff change nothing
    new.data := old.data || jsonb_strip_nulls(jsonb_build_object(
      'fullName', new.data->'fullName', 'phone', new.data->'phone', 'photoUrl', new.data->'photoUrl'));
    return new;
  end if;
  if adm_now and not adm_was and new.user_id = auth.uid() then
    raise exception 'You cannot approve your own application.';
  end if;
  if new.data->>'status' = 'APPROVED' and (tg_op = 'INSERT' or old.data->>'status' is distinct from 'APPROVED')
     and not (adm_now and coalesce(new.data->>'memberId', '') <> '') then
    raise exception 'An application is approved only by the Admin.';
  end if;
  return new;
end $$;
drop trigger if exists guard_application_self_edit on public.member_applications;
drop function if exists public.guard_application_self_edit();
drop trigger if exists guard_application on public.member_applications;
create trigger guard_application before insert or update on public.member_applications
  for each row execute function public.guard_application();

-- ── Chat safety: report a message, block a person ──
create table if not exists public.chat_reports (
  id          bigint generated always as identity primary key,
  message_id  text not null,
  member_id   text not null,
  said_by     text,
  said        text,
  reason      text not null,
  reporter    text,
  reported_by uuid not null default auth.uid(),
  status      text not null default 'OPEN',
  created_at  timestamptz not null default now(),
  closed_at   timestamptz,
  closed_by   text,
  unique (message_id, reported_by)
);
-- who = 'MEMBER': the office blocked this member. Otherwise: the staff login this member blocked.
create table if not exists public.chat_blocks (
  member_id   text not null,
  who         text not null,
  who_name    text,
  created_at  timestamptz not null default now(),
  primary key (member_id, who)
);
alter table public.chat_reports enable row level security;
alter table public.chat_blocks enable row level security;

create or replace function public.bad_words(t text) returns boolean
language sql immutable as $$
  select coalesce(t, '') ~* '\m(fuck\w*|motherfuck\w*|bullshit|shit|shitty|bitch\w*|cunts?|whores?|sluts?|nigg(er|a)s?|faggots?|(kill|rape) (you|u))\M'
$$;

create or replace function public.report_message(p_id text, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare m record; why text := regexp_replace(left(trim(coalesce(p_reason, '')), 300), '[<>]', '', 'g'); me text;
begin
  select * into m from public.chat_messages where id = p_id;
  if not found or auth.uid() is null or not (public.chat_desk() or m.member_id is not distinct from public.my_member_id()) then raise exception 'The message was not found.'; end if;
  if m.updated_by is not distinct from auth.uid() then raise exception 'This is your own message.'; end if;
  if length(why) < 3 then raise exception 'Write what is wrong.'; end if;
  if (select count(*) from public.chat_reports where reported_by = auth.uid() and created_at > now() - interval '1 day') >= 30 then raise exception 'Too many reports today. Call the office.'; end if;
  select coalesce(nullif(full_name, ''), email) into me from public.profiles where id = auth.uid();
  insert into public.chat_reports (message_id, member_id, said_by, said, reason, reporter) values (p_id, m.member_id, m.data->>'senderName',
    case m.kind when 'image' then 'Photo' when 'voice' then 'Voice note' else left(coalesce(m.data->>'text', m.kind), 500) end, why, me)
    on conflict (message_id, reported_by) do nothing;
  return 'Reported. The Admin will check it.';
end $$;

create or replace function public.close_report(p_id bigint) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Only the Admin can close a report.'; end if;
  update public.chat_reports set status = 'CLOSED', closed_at = now(), closed_by = (select coalesce(nullif(full_name, ''), email) from public.profiles where id = auth.uid())
   where id = p_id and status = 'OPEN';
  return 'Closed.';
end $$;

-- A member blocks the staff person who sent a message. Payments and loan decisions still arrive.
create or replace function public.block_sender(p_message_id text) returns text
language plpgsql security definer set search_path = public as $$
declare m record;
begin
  select * into m from public.chat_messages where id = p_message_id and member_id = public.my_member_id();
  if not found or m.data->>'from' <> 'STAFF' or m.updated_by is null or m.updated_by = auth.uid() then raise exception 'This person cannot be blocked.'; end if;
  insert into public.chat_blocks (member_id, who, who_name) values (m.member_id, m.updated_by::text, m.data->>'senderName') on conflict do nothing;
  return (m.data->>'senderName') || ' is blocked.';
end $$;
create or replace function public.unblock_sender(p_who text) returns text
language plpgsql security definer set search_path = public as $$
begin
  delete from public.chat_blocks where member_id = public.my_member_id() and who = p_who and who <> 'MEMBER';
  if not found then raise exception 'This person is not blocked by you.'; end if;
  return 'Unblocked.';
end $$;

-- The Secretary or the Admin blocks a member from writing in the chat. Deposits, withdrawals and loans still work.
create or replace function public.block_member_chat(p_member_id text, p_block boolean, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare why text := trim(coalesce(p_reason, '')); nm text; me record; aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', '');
begin
  if not public.chat_desk() then raise exception 'Only the Secretary or the Admin can do this.'; end if;
  if public.is_own_member(p_member_id) then raise exception 'You cannot do this for yourself.'; end if;
  if length(why) < 3 then raise exception 'Give a reason.'; end if;
  select data->>'name' into nm from public.members where member_id = p_member_id;
  if not found then raise exception 'Member not found.'; end if;
  if p_block then insert into public.chat_blocks (member_id, who, who_name) values (p_member_id, 'MEMBER', nm) on conflict do nothing;
  else delete from public.chat_blocks where member_id = p_member_id and who = 'MEMBER'; end if;
  select coalesce(nullif(full_name, ''), email) as name, role::text as role into me from public.profiles where id = auth.uid();
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'actor', me.name, 'role', me.role,
    'action', case when p_block then 'blockChat' else 'unblockChat' end, 'entity', 'Member', 'entityId', p_member_id,
    'summary', case when p_block then 'Blocked ' else 'Unblocked ' end || coalesce(nm, '') || ' (' || p_member_id || ') in the chat', 'reason', left(why, 300)));
  return coalesce(nm, p_member_id) || case when p_block then ' is blocked in the chat.' else ' can write in the chat again.' end;
end $$;

-- ── AI advisor: a member decides if their name, phone and email may be sent to it ──
create or replace function public.keep_ai_choice() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.ai_choice', true), '') = 'on' then return new; end if;
  -- only the member's own answer counts: a save from anywhere else cannot set or change it
  if tg_op = 'UPDATE' and old.data ? 'aiAllowed' then new.data := jsonb_set(new.data, '{aiAllowed}', old.data->'aiAllowed');
  else new.data := new.data - 'aiAllowed'; end if;
  return new;
end $$;
drop trigger if exists zz_keep_ai_choice on public.members;
create trigger zz_keep_ai_choice before insert or update on public.members for each row execute function public.keep_ai_choice();

create or replace function public.set_ai_choice(p_allow boolean) returns text
language plpgsql security definer set search_path = public as $$
declare mine text := public.my_member_id(); aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', '');
begin
  if mine is null or public.is_staff() then raise exception 'Only members can answer this.'; end if;
  if p_allow is null then raise exception 'Choose yes or no.'; end if;
  perform set_config('app.ai_choice', 'on', true);
  perform set_config('app.bypass_guard', 'on', true);
  update public.members set data = data || jsonb_build_object('aiAllowed', p_allow) where member_id = mine;
  perform set_config('app.bypass_guard', 'off', true);
  perform set_config('app.ai_choice', 'off', true);
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'aiChoice', 'entity', 'Member', 'entityId', mine, 'summary', mine || case when p_allow then ' allowed' else ' did not allow' end || ' the AI advisor to use their name, phone and email', 'reason', 'Chosen by the member'));
  return 'Saved.';
end $$;

do $$
declare f text;
begin
  foreach f in array array['report_message(text, text)','close_report(bigint)','block_sender(text)','unblock_sender(text)','block_member_chat(text, boolean, text)','set_ai_choice(boolean)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $$;

-- ── Chat rules ──
create or replace function public.guard_chat() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p record; r jsonb; k text := new.data->>'kind'; rid text := nullif(new.data->>'requestId', '');
  mine text := public.my_member_id(); as_member boolean; path text := new.data->>'path';
begin
  new.created_at := now(); new.updated_at := now();
  if auth.uid() is null or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then
    new.member_id := new.data->>'memberId';
    return new;
  end if;
  new.updated_by := auth.uid();
  new.data := regexp_replace(new.data::text, '[<>]', '', 'g')::jsonb;
  if octet_length(new.data::text) > 12000 then raise exception 'This message is too long.'; end if;
  select role, coalesce(nullif(full_name, ''), email) as name into p from public.profiles where id = auth.uid() and active;

  -- a staff member who is also a SACCO member writes in their own conversation as a member
  as_member := not public.is_staff() or (new.data->>'from' = 'MEMBER' and public.is_own_member(new.data->>'memberId'));
  if as_member and public.is_staff() then mine := new.data->>'memberId'; end if;
  if as_member then
    if mine is null then raise exception 'Only members can use the chat.'; end if;
    new.data := new.data || jsonb_build_object('memberId', mine, 'from', 'MEMBER', 'senderRole', 'MEMBER');
    if k not in ('text', 'image', 'voice', 'tid', 'received') then raise exception 'This message is not allowed.'; end if;
  else
    new.data := new.data || jsonb_build_object('from', 'STAFF', 'senderRole', p.role::text);
    if k not in ('text', 'image', 'voice', 'payment_details', 'payout') then raise exception 'This message is not allowed.'; end if;
    if k in ('payment_details', 'payout') and not public.pay_desk() then
      raise exception 'Only the Admin (or the person the Admin assigns) can send payment details.';
    end if;
  end if;
  new.data := new.data || jsonb_build_object('senderName', p.name, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  new.member_id := new.data->>'memberId';
  if not exists (select 1 from public.members where member_id = new.member_id) then raise exception 'Member not found.'; end if;

  if rid is not null then
    select data into r from public.payment_requests where id = rid and member_id = new.member_id;
    if r is null then raise exception 'This order was not found.'; end if;
  elsif k in ('tid', 'received', 'payment_details', 'payout') then
    raise exception 'This message must belong to an order.';
  end if;
  if k in ('text', 'image', 'voice') then
    if as_member and exists (select 1 from public.chat_blocks where member_id = new.member_id and who = 'MEMBER') then
      raise exception 'You cannot write in the chat now. Call or email the office.';
    elsif not as_member and exists (select 1 from public.chat_blocks where member_id = new.member_id and who = auth.uid()::text) then
      raise exception 'This member has blocked your messages. Another officer can write to them.';
    end if;
  end if;
  if k = 'text' and public.bad_words(new.data->>'text') then raise exception 'This message has words that are not allowed.'; end if;
  if k in ('image', 'voice') and (path is null or split_part(path, '/', 1) <> new.member_id) then
    raise exception 'The attachment is not valid.';
  end if;
  if k in ('payment_details', 'payout') and public.is_own_member(new.member_id) then
    raise exception 'You cannot handle your own order. Another officer must do it.';
  end if;
  if k in ('text', 'payment_details', 'payout', 'tid') and length(trim(coalesce(new.data->>'text', ''))) < 1 then
    raise exception 'The message is empty.';
  end if;
  if k = 'text' and not as_member and not public.pay_desk()
     and regexp_replace(new.data->>'text', '[ .()+-]', '', 'g') ~ '[0-9]{7,}' then
    raise exception 'Only the Admin (or the person the Admin assigns) can send payment numbers.';
  end if;
  if k = 'payment_details' and (r->>'kind' <> 'DEPOSIT' or r->>'status' <> 'PENDING_VERIFICATION') then
    raise exception 'Payment details can only be sent for a deposit that is waiting.';
  elsif k = 'tid' and (r->>'kind' <> 'DEPOSIT' or r->>'status' <> 'PENDING_VERIFICATION' or not (r ? 'payTo')) then
    raise exception 'Wait for the payment details before sending the transaction ID.';
  elsif k = 'tid' and exists (select 1 from public.payment_requests o where o.id <> rid and o.status <> 'REJECTED'
                                and upper(trim(o.data->>'tid')) = upper(trim(new.data->>'text'))) then
    raise exception 'This transaction ID has already been used for another deposit.';
  elsif k = 'payout' and (r->>'kind' <> 'WITHDRAWAL' or r->>'status' <> 'APPROVED') then
    raise exception 'A withdrawal is paid out only after it is approved.';
  elsif k = 'received' and (r->>'kind' <> 'WITHDRAWAL' or not (r ? 'payoutTid')) then
    raise exception 'This withdrawal has not been paid out yet.';
  end if;
  return new;
end $$;
drop trigger if exists guard_chat on public.chat_messages;
create trigger guard_chat before insert on public.chat_messages for each row execute function public.guard_chat();

drop trigger if exists chat_append_only on public.chat_messages;
create or replace function public.chat_is_append_only() returns trigger
language plpgsql as $$
begin
  if auth.uid() is not null and not (tg_op = 'DELETE' and coalesce(current_setting('app.bypass_guard', true), '') = 'on') then
    raise exception 'Chat messages cannot be changed or deleted.';
  end if;
  return coalesce(new, old);
end $$;
create trigger chat_append_only before update or delete on public.chat_messages
  for each row execute function public.chat_is_append_only();

-- What happens in the chat is recorded on the order
create or replace function public.chat_to_order() returns trigger
language plpgsql security definer set search_path = public as $$
declare add jsonb; t text := trim(new.data->>'text');
begin
  add := case new.kind
    when 'payment_details' then jsonb_build_object('payTo', t, 'payToBy', new.data->>'senderName')
    when 'tid'      then jsonb_build_object('tid', t, 'reference', t, 'tidAt', new.data->>'at')
    when 'payout'   then jsonb_build_object('payoutTid', t, 'payoutAt', new.data->>'at', 'payoutBy', new.data->>'senderName')
    when 'received' then jsonb_build_object('receivedAt', new.data->>'at')
  end;
  if add is not null and new.request_id is not null then
    perform set_config('app.bypass_guard', 'on', true);
    update public.payment_requests set data = data || add where id = new.request_id;
    perform set_config('app.bypass_guard', 'off', true);
  end if;
  return new;
end $$;
drop trigger if exists chat_to_order on public.chat_messages;
create trigger chat_to_order after insert on public.chat_messages for each row execute function public.chat_to_order();

-- A member's deposit / withdrawal order goes straight into their chat, and so does the decision
create or replace function public.order_to_chat() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text; mid text;
begin
  if not coalesce(public.jbool(new.data->>'viaChat'), false) then return new; end if;
  if tg_op = 'INSERT' then k := 'order'; mid := 'CHT-' || new.id;
  elsif new.status is distinct from old.status then k := 'status'; mid := 'CHT-' || new.id || '-' || new.status;
  else return new; end if;
  perform set_config('app.bypass_guard', 'on', true);
  insert into public.chat_messages (id, data) values (mid, jsonb_strip_nulls(jsonb_build_object(
    'id', mid, 'memberId', new.data->>'memberId', 'from', case when k = 'order' then 'MEMBER' else 'SYSTEM' end,
    'senderName', case when k = 'order' then new.data->>'memberName' else 'Diaspora Connect' end, 'kind', k, 'requestId', new.id,
    'text', case when k = 'status' then new.status end,
    'reason', case when new.status = 'REJECTED' then new.data->>'rejectionReason' end,
    'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))) on conflict (id) do nothing;
  perform set_config('app.bypass_guard', 'off', true);
  return new;
end $$;
drop trigger if exists order_to_chat on public.payment_requests;
create trigger order_to_chat after insert or update on public.payment_requests for each row execute function public.order_to_chat();

-- Only the Admin can reopen a closed month
create or replace function public.guard_period_reopen() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and new.data->>'status' = 'REOPENED' and old.data->>'status' is distinct from 'REOPENED' and not public.is_admin() then
    raise exception 'Only the Admin can reopen a closed month.';
  end if;
  return new;
end $$;
drop trigger if exists guard_period_reopen on public.period_closes;
create trigger guard_period_reopen before update on public.period_closes
  for each row execute function public.guard_period_reopen();

-- Only the Admin can change roles, member links, emails or deactivate a login
create or replace function public.guard_profile_edit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_admin() or coalesce(current_setting('app.bypass_guard', true), '') = 'on' then
    return new;
  end if;
  new.role := old.role;
  new.member_id := old.member_id;
  new.active := old.active;
  new.email := old.email;
  new.full_name := regexp_replace(coalesce(new.full_name, ''), '[<>]', '', 'g');
  new.phone := regexp_replace(coalesce(new.phone, ''), '[<>]', '', 'g');
  return new;
end $$;
drop trigger if exists guard_profile_edit on public.profiles;
create trigger guard_profile_edit before update on public.profiles
  for each row execute function public.guard_profile_edit();

-- Sets a confirmed login's role. Keeps at least one Admin and stops an Admin removing their own access.
create or replace function public.set_profile_role(p_email text, p_role public.app_role, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and lower(p_email) = public.my_email() and public.is_admin() and (p_role <> 'ADMIN' or not p_active) then
    raise exception 'You cannot remove your own Admin access. Ask another Admin to do it.';
  end if;
  perform set_config('app.bypass_guard', 'on', true);
  update public.profiles p set role = p_role, active = p_active
   where p.email = lower(p_email)
     and exists (select 1 from auth.users u where u.id = p.id and u.email_confirmed_at is not null);
  perform set_config('app.bypass_guard', 'off', true);
  if auth.uid() is not null and not exists (select 1 from public.profiles where role = 'ADMIN' and active) then
    raise exception 'There must always be at least one active Admin.';
  end if;
end $$;

-- Link a confirmed login to the member record with the same email
create or replace function public.link_member_by_email(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p record; m text;
begin
  select * into p from public.profiles where id = p_user;
  if not found or p.role <> 'MEMBER' or p.member_id is not null then return; end if;
  if not exists (select 1 from auth.users where id = p_user and email_confirmed_at is not null) then return; end if;
  select member_id into m from public.members
   where trim(email) = lower(trim(p.email)) and coalesce(public.jbool(data->>'loginAllowed'), false) order by seq limit 1;
  if m is not null then
    perform set_config('app.bypass_guard', 'on', true);
    update public.profiles set member_id = m,
           full_name = coalesce((select nullif(x.name, '') from public.members x where x.member_id = m), full_name),
           active = active and not exists (select 1 from public.members x where x.member_id = m and x.status = 'SUSPENDED') where id = p_user;
    perform set_config('app.bypass_guard', 'off', true);
  end if;
end $$;

-- Staff role from the directory, applied only once the email address is confirmed
create or replace function public.apply_directory_role(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s record; e text;
begin
  select lower(email) into e from auth.users where id = p_user and email_confirmed_at is not null;
  if e is null then return; end if;
  select role, coalesce(active, true) as active, name into s from public.staff where trim(email) = e order by seq limit 1;
  if found and s.role in ('ADMIN','ACCOUNTANT','SECRETARY','BOARD_MEMBER','FARM_WORKER') then
    perform set_config('app.bypass_guard', 'on', true);
    update public.profiles set role = s.role::public.app_role, active = s.active, full_name = coalesce(nullif(s.name, ''), full_name) where id = p_user;
    perform set_config('app.bypass_guard', 'off', true);
  end if;
end $$;

-- New login → profile (always starts as MEMBER; staff roles only after the email is confirmed)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, phone, role)
  values (
    new.id, lower(new.email),
    -- a Google account's name is not used: the person types their real names, or the SACCO's record has them
    case when coalesce(to_jsonb(new)->'raw_app_meta_data'->>'provider', 'email') = 'email'
         then regexp_replace(coalesce(new.raw_user_meta_data->>'full_name', ''), '[<>]', '', 'g') else '' end,
    regexp_replace(coalesce(new.raw_user_meta_data->>'phone', ''), '[<>]', '', 'g'),
    'MEMBER'
  )
  on conflict (id) do nothing;
  perform public.apply_directory_role(new.id);
  perform public.link_member_by_email(new.id);
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Logins created before this file was first run get their profile now
insert into public.profiles (id, email, full_name, role)
select u.id, lower(u.email), regexp_replace(coalesce(u.raw_user_meta_data->>'full_name', ''), '[<>]', '', 'g'), 'MEMBER'
  from auth.users u
 where u.email is not null and not exists (select 1 from public.profiles p where p.id = u.id)
on conflict do nothing;

-- A name that came from a Google account is replaced by the SACCO's own record of the person
do $$ begin
  perform set_config('app.bypass_guard', 'on', true);
  update public.profiles p set full_name = coalesce(
      (select nullif(s.name, '') from public.staff s where trim(s.email) = p.email and s.name is distinct from p.full_name order by s.seq limit 1),
      (select nullif(m.name, '') from public.members m where m.member_id = p.member_id limit 1),
      (select nullif(a.full_name, '') from public.member_applications a where a.user_id = p.id order by a.seq desc limit 1), '')
    from auth.users u
   where u.id = p.id and coalesce(p.full_name, '') <> '' and coalesce(to_jsonb(u)->'raw_app_meta_data'->'providers', '[]'::jsonb) ? 'google'
     and p.full_name in (u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name');
  perform set_config('app.bypass_guard', 'off', true);
end $$;

create or replace function public.handle_user_confirmed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email_confirmed_at is not null and old.email_confirmed_at is null then
    perform public.apply_directory_role(new.id);
    perform public.link_member_by_email(new.id);
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_confirmed on auth.users;
create trigger on_auth_user_confirmed after update of email_confirmed_at on auth.users
  for each row execute function public.handle_user_confirmed();

-- Admin adds / edits / removes staff in Settings → their login's role follows
create or replace function public.apply_staff_role() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if old.email is not null then
      -- a suspended member stays suspended
      perform public.set_profile_role(old.email, 'MEMBER', not exists (select 1 from public.members m where m.email = lower(trim(old.email)) and m.status = 'SUSPENDED'));
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and old.email is not null and old.email is distinct from new.email then
    perform public.set_profile_role(old.email, 'MEMBER', true);
  end if;
  if new.email is not null and new.role in ('ADMIN','ACCOUNTANT','SECRETARY','BOARD_MEMBER','FARM_WORKER') then
    perform public.set_profile_role(new.email, new.role::public.app_role, coalesce(new.active, true));
  end if;
  return new;
end $$;
drop trigger if exists apply_staff_role on public.staff;
create trigger apply_staff_role after insert or update or delete on public.staff
  for each row execute function public.apply_staff_role();

-- A member record created or edited by staff is linked to the confirmed login with the same email
create or replace function public.link_new_member() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_staff() then return new; end if;
  if new.email is not null and new.email <> '' and coalesce(public.jbool(new.data->>'loginAllowed'), false) then
    perform set_config('app.bypass_guard', 'on', true);
    update public.profiles p set member_id = new.member_id, full_name = coalesce(nullif(new.name, ''), p.full_name), active = (tg_op = 'INSERT' or p.active) and coalesce(new.status, 'ACTIVE') <> 'SUSPENDED'
     where p.email = new.email and p.role = 'MEMBER' and p.member_id is null
       and exists (select 1 from auth.users u where u.id = p.id and u.email_confirmed_at is not null);
    perform set_config('app.bypass_guard', 'off', true);
  end if;
  return new;
end $$;
drop trigger if exists link_new_member on public.members;
create trigger link_new_member after insert or update on public.members
  for each row execute function public.link_new_member();

-- Members who already sign in keep their access
do $$ begin
  perform set_config('app.bypass_guard', 'on', true);
  update public.members m set data = m.data || '{"loginAllowed": true}'::jsonb
   where not (m.data ? 'loginAllowed') and exists (select 1 from public.profiles p where p.member_id = m.member_id and p.role = 'MEMBER');
  perform set_config('app.bypass_guard', 'off', true);
end $$;

-- When the Admin approves an application, the applicant's login is linked to the new member
create or replace function public.on_application_approved() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'APPROVED' and new.member_id is not null and new.user_id is not null then
    perform set_config('app.bypass_guard', 'on', true);
    update public.profiles set member_id = new.member_id, full_name = coalesce(nullif(new.full_name, ''), full_name)
     where id = new.user_id and role = 'MEMBER'
       -- never to a number that turned out to be someone else's
       and not exists (select 1 from public.members x where x.member_id = new.member_id and coalesce(trim(x.email), '') <> '' and trim(x.email) <> coalesce(trim(new.email), ''));
    -- the Admin approved this application, which authorizes the login
    perform set_config('app.bypass_guard', 'on', true);
    update public.members set data = data || '{"loginAllowed": true}'::jsonb where member_id = new.member_id and trim(email) = trim(new.email);
    perform set_config('app.bypass_guard', 'off', true);
  end if;
  return new;
end $$;
drop trigger if exists on_application_approved on public.member_applications;
create trigger on_application_approved after insert or update on public.member_applications
  for each row execute function public.on_application_approved();

-- ════════════════════════════════════════════════════════════════════════════
--  6. SIGN-UP: an application needs the personal details; the Admin approves it
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.submit_membership_application(p_user_id uuid, p_application jsonb)
returns text
language plpgsql security definer set search_path = public as $$
declare
  u record;
  app jsonb;
  missing text;
  app_id text;
begin
  if p_application is null or jsonb_typeof(p_application) <> 'object' then raise exception 'Invalid application'; end if;
  if octet_length(p_application::text) > 3000000 then raise exception 'The photos are too large. Use smaller images.'; end if;
  if (select count(*) from public.member_applications where created_at > now() - interval '1 hour') >= 300 then
    raise exception 'Too many applications right now. Please try again in an hour.';
  end if;
  app := regexp_replace(p_application::text, '[<>]', '', 'g')::jsonb;

  select id, email, created_at, email_confirmed_at into u from auth.users where id = p_user_id;
  if not found then raise exception 'Account not found'; end if;
  -- allowed for a brand-new, not yet confirmed account (right after sign-up) or by the signed-in applicant
  if auth.uid() is distinct from p_user_id
     and (u.email_confirmed_at is not null or u.created_at < now() - interval '2 hours') then
    raise exception 'Sign in to complete your application';
  end if;
  if coalesce(array_length(regexp_split_to_array(trim(coalesce(app->>'fullName', '')), '\s+'), 1), 0) < 2 then
    raise exception 'Type your real names, as on your ID.';
  end if;
  -- members and staff never need an application
  if exists (select 1 from public.profiles where id = p_user_id and (role <> 'MEMBER' or member_id is not null)) then
    raise exception 'This account already has access';
  end if;
  if lower(coalesce(app->>'email', '')) <> lower(u.email) then
    raise exception 'The application email does not match the account';
  end if;
  if exists (select 1 from public.member_applications where user_id = p_user_id and status <> 'REJECTED') then
    raise exception 'An application already exists for this account';
  end if;

  select string_agg(f, ', ') into missing
    from unnest(array['fullName','phone','dob','gender']) f
   where coalesce(trim(app->>f), '') = '';
  if missing is not null then raise exception 'Missing personal details: %', missing; end if;

  -- nobody chooses their own member type or role, and the photo must be a small picture
  app := app - 'memberType' - 'role';
  if coalesce(app->>'photoUrl', '') !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$' or length(app->>'photoUrl') > 150000 then app := app - 'photoUrl'; end if;

  app_id := 'REG-' || lpad(nextval('public.member_application_no')::text, 4, '0');
  perform set_config('app.bypass_guard', 'on', true);
  insert into public.member_applications (id, user_id, data)
  values (app_id, p_user_id,
          (app - 'password' - 'nextOfKin') || jsonb_build_object(
            'id', app_id, 'email', lower(u.email), 'status', 'PENDING_APPROVAL',
            'secretaryApproved', false, 'adminApproved', false, 'memberId', null,
            'userId', p_user_id, 'submittedAt', to_char(now(), 'YYYY-MM-DD')));
  if p_application ? 'nextOfKin' then
    insert into public.next_of_kin (owner, data, updated_by) values (app_id, public.clean_kin(p_application->'nextOfKin'), p_user_id);
  end if;
  perform set_config('app.bypass_guard', 'off', true);
  return app_id;
end $$;

-- Sign-up without an email code (for now): the login is made here, unconfirmed, and the Admin's approval confirms it.
-- The Admin is warned to check by phone that the person really owns the email.
create table if not exists public.signup_attempts (ip text not null, at timestamptz not null default now());
create index if not exists signup_attempts_idx on public.signup_attempts (ip, at);
alter table public.signup_attempts enable row level security;
create or replace function public.apply_without_email(p_email text, p_password text, p_application jsonb) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  e text := lower(trim(coalesce(p_email, ''))); pw text := coalesce(p_password, ''); u record; uid uuid; app_id text;
  h json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  caller text := left(coalesce(nullif(h->>'cf-connecting-ip', ''), nullif(trim(split_part(coalesce(h->>'x-forwarded-for', ''), ',', 1)), ''), 'unknown'), 100);
begin
  if e !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then raise exception 'Enter a valid email address.'; end if;
  if length(pw) < 10 or octet_length(pw) > 72 or pw !~ '[A-Za-z]' or pw !~ '[0-9]' then raise exception 'Use at least 10 characters, with letters and numbers.'; end if;
  if lower(coalesce(p_application->>'email', '')) <> e then raise exception 'The application email does not match.'; end if;
  perform pg_advisory_xact_lock(hashtext('signup:' || e));
  delete from public.signup_attempts where at < now() - interval '1 day';
  if (select count(*) from public.signup_attempts where ip = caller and at > now() - interval '1 hour') >= 10
     or (select count(*) from public.signup_attempts where at > now() - interval '1 hour') >= 150 then
    raise exception 'Too many applications right now. Please try again in an hour.';
  end if;
  insert into public.signup_attempts (ip) values (caller);
  if exists (select 1 from public.staff where lower(trim(email)) = e) then raise exception 'This email belongs to SACCO staff. Ask the Admin for your login.'; end if;
  select id, email_confirmed_at, last_sign_in_at into u from auth.users where lower(email) = e;
  if found then
    if u.email_confirmed_at is not null or u.last_sign_in_at is not null then raise exception 'An account with this email already exists. Sign in instead.'; end if;
    if exists (select 1 from public.member_applications where user_id = u.id and status <> 'REJECTED') then raise exception 'Your application was already sent. The SACCO will contact you.'; end if;
    delete from auth.users where id = u.id;   -- an earlier sign-up that never finished
  end if;
  uid := gen_random_uuid();
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at, confirmation_token, recovery_token, email_change, email_change_token_new)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', e, crypt(pw, gen_salt('bf', 10)), null,
    '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', left(coalesce(p_application->>'fullName', ''), 120), 'phone', left(coalesce(p_application->>'phone', ''), 40)),
    now(), now(), '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text, 'email', jsonb_build_object('sub', uid::text, 'email', e, 'email_verified', false), now(), now());
  app_id := public.submit_membership_application(uid, p_application);
  perform set_config('app.bypass_guard', 'on', true);
  update public.member_applications set data = data || '{"emailUnconfirmed": true}'::jsonb where id = app_id;
  perform set_config('app.bypass_guard', 'off', true);
  return app_id;
end $$;

-- Members approved before this rule whose email code never arrived can sign in now
update auth.users u set email_confirmed_at = now()
 where u.email_confirmed_at is null
   and exists (select 1 from public.member_applications a where a.user_id = u.id and a.status = 'APPROVED' and coalesce(a.admin_approved, false));

-- ── Next of kin: kept apart from the member lists (photo), one per member; an applicant's is kept under the application number until approval ──
create table if not exists public.next_of_kin (
  owner      text primary key,
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.next_of_kin enable row level security;
create or replace function public.clean_kin(p jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare d jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'Fill in the next of kin.'; end if;
  if octet_length(p::text) > 400000 then raise exception 'The photo is too large.'; end if;
  d := jsonb_strip_nulls(jsonb_build_object('name', left(trim(p->>'name'), 120), 'relationship', left(trim(p->>'relationship'), 60), 'phone', left(trim(p->>'phone'), 40),
    'email', nullif(left(trim(p->>'email'), 120), ''), 'address', nullif(left(trim(p->>'address'), 200), '')));
  d := regexp_replace(d::text, '[<>]', '', 'g')::jsonb;
  if coalesce(d->>'name', '') = '' or coalesce(d->>'relationship', '') = '' or coalesce(d->>'phone', '') = '' then raise exception 'Fill in the next of kin: name, relationship and phone.'; end if;
  if coalesce(p->>'photo', '') <> '' then
    if p->>'photo' !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$' then raise exception 'The next of kin photo must be a picture.'; end if;
    d := d || jsonb_build_object('photo', p->>'photo');
  end if;
  return d;
end $$;
create or replace function public.save_next_of_kin(p_owner text, p_data jsonb, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare mine boolean := not public.is_staff() and p_owner = public.my_member_id(); d jsonb; was jsonb; aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', '');
begin
  if not (coalesce(mine, false) or public.is_admin() or public.member_desk()) then raise exception 'You are not allowed to change this.'; end if;
  if not exists (select 1 from public.members where member_id = p_owner) and not exists (select 1 from public.member_applications where id = p_owner) then raise exception 'Member not found.'; end if;
  if not coalesce(mine, false) and length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason.'; end if;
  d := public.clean_kin(p_data);
  select data into was from public.next_of_kin where owner = p_owner;
  insert into public.next_of_kin (owner, data, updated_by) values (p_owner, d, auth.uid())
  on conflict (owner) do update set data = excluded.data, updated_at = now(), updated_by = auth.uid();
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'saveNextOfKin', 'entity', 'Member', 'entityId', p_owner, 'reason', left(coalesce(nullif(trim(p_reason), ''), 'Own profile'), 300),
    'summary', 'Saved the next of kin of ' || p_owner, 'details', jsonb_build_object('before', coalesce(was, '{}'::jsonb) - 'photo', 'after', d - 'photo')::text));
  return 'Saved.';
end $$;
create or replace function public.kin_goes_with_member() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.next_of_kin where owner = case when tg_table_name = 'members' then to_jsonb(old)->>'member_id' else old.id end;
  return old;
end $$;
drop trigger if exists kin_goes_with_member on public.members;
create trigger kin_goes_with_member after delete on public.members for each row execute function public.kin_goes_with_member();
drop trigger if exists kin_goes_with_application on public.member_applications;
create trigger kin_goes_with_application after delete on public.member_applications for each row execute function public.kin_goes_with_member();

-- ── Bin: everything deleted is kept here; the Admin restores it or deletes it for good ──
create table if not exists public.deleted_records (
  id          bigint generated always as identity primary key,
  tbl         text not null,
  row_id      text not null,
  data        jsonb not null,
  reason      text,
  effect      boolean not null default false,   -- deleted by the Admin, with its effect on the member's balance or loan taken back
  deleted_by  uuid,
  deleted_at  timestamptz not null default now()
);
create index if not exists deleted_records_at_idx on public.deleted_records (deleted_at desc);
alter table public.deleted_records enable row level security;
create or replace function public.keep_deleted() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.deleted_records (tbl, row_id, data, reason, effect, deleted_by)
  values (tg_table_name, coalesce(to_jsonb(old)->>'id', to_jsonb(old)->>'owner'), to_jsonb(old),
          nullif(current_setting('app.bin_reason', true), ''), coalesce(current_setting('app.bin_effect', true), '') = 'on', auth.uid());
  return old;
end $$;
do $$
declare t text;
begin
  foreach t in array array['members','member_applications','payment_requests','share_conversions','loans','transactions','investors',
      'dividends','period_closes','sms_messages','staff','task_assignments','chat_messages','cattle','milk_logs','cow_milk_records','health_records',
      'breeding_records','feed_inventory','mobile_money_payments','next_of_kin']
  loop
    execute format('drop trigger if exists keep_deleted on public.%I', t);
    execute format('create trigger keep_deleted before delete on public.%I for each row execute function public.keep_deleted()', t);
  end loop;
end $$;

create or replace function public.restore_deleted(p_id bigint, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare b record; cols text; d jsonb; amt numeric; there boolean; interest boolean; who text;
        aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', ''); why text := trim(coalesce(p_reason, ''));
begin
  if not public.is_admin() then raise exception 'Only the Admin can do this.'; end if;
  if length(why) < 3 then raise exception 'Give a reason.'; end if;
  select * into b from public.deleted_records where id = p_id for update;
  if not found then raise exception 'This is no longer in the bin.'; end if;
  if b.tbl = 'next_of_kin' then
    there := exists (select 1 from public.next_of_kin where owner = b.row_id);
  else
    execute format('select exists (select 1 from public.%I where id = $1)', b.tbl) into there using b.row_id;
  end if;
  if there then raise exception 'A record with the number % is already there.', b.row_id; end if;
  select string_agg(quote_ident(column_name), ', ') into cols from information_schema.columns
   where table_schema = 'public' and table_name = b.tbl and is_generated = 'NEVER' and is_identity = 'NO' and b.data ? column_name;
  d := b.data->'data';
  who := coalesce(b.data->>'member_id', b.row_id);
  perform set_config('app.bypass_guard', 'on', true);
  perform set_config('app.money_posted', 'on', true);
  if b.tbl = 'members' then delete from public.retired_member_nos where member_id = who; end if;
  execute format('insert into public.%1$I (%2$s) select %2$s from jsonb_populate_record(null::public.%1$I, $1)', b.tbl, cols) using b.data;
  if b.tbl = 'transactions' and b.effect then
    perform public.change_member_effect(public.member_of_entry(d), public.member_effect(d), null);
    -- a repayment counts again on its loan
    if d->>'type' = 'Income' and d->>'category' ~ '^Loan (Repayment \(Principal\)|Interest Income): ' then
      amt := coalesce(public.jnum(d->>'amount'), 0);
      interest := d->>'category' like 'Loan Interest%';
      perform set_config('app.bypass_guard', 'on', true);
      update public.loans l set data = l.data || jsonb_build_object(
          'amountPaid', coalesce(public.jnum(l.data->>'amountPaid'), 0) + amt,
          'outstandingBalance', greatest(0, coalesce(public.jnum(l.data->>'outstandingBalance'), 0) - amt),
          'status', case when coalesce(public.jnum(l.data->>'outstandingBalance'), 0) - amt <= 0 then 'CLEARED' else l.data->>'status' end,
          case when interest then 'interestPaid' else 'principalPaid' end,
          coalesce(public.jnum(l.data->>case when interest then 'interestPaid' else 'principalPaid' end), 0) + amt,
          'repaymentHistory', coalesce(case when jsonb_typeof(l.data->'repaymentHistory') = 'array' then l.data->'repaymentHistory' end, '[]'::jsonb)
            || jsonb_build_array(jsonb_build_object('reference', regexp_replace(coalesce(d->>'reference', ''), '-INT$', ''), 'date', d->>'date', 'amount', amt,
                 'principalPortion', case when interest then 0 else amt end, 'interestPortion', case when interest then amt else 0 end)))
       where l.data->>'loanNumber' = substring(d->>'category' from '\(([^()]+)\)\s*$');
    end if;
  end if;
  -- a member comes back with their next of kin
  if b.tbl = 'members' then
    insert into public.next_of_kin (owner, data, updated_at, updated_by)
    select x.row_id, x.data->'data', now(), auth.uid() from public.deleted_records x
     where x.tbl = 'next_of_kin' and x.row_id = who order by x.id desc limit 1
    on conflict (owner) do nothing;
    delete from public.deleted_records x where x.tbl = 'next_of_kin' and x.row_id = who and exists (select 1 from public.next_of_kin n where n.owner = who);
  end if;
  perform set_config('app.money_posted', 'off', true);
  perform set_config('app.bypass_guard', 'off', true);
  delete from public.deleted_records where id = p_id;
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'restore', 'entity', b.tbl, 'entityId', b.row_id, 'reason', left(why, 300),
    'summary', 'Restored ' || b.tbl || ' ' || b.row_id || coalesce(' (' || coalesce(d->>'name', d->>'memberName', d->>'fullName', d->>'category') || ')', '')));
  return 'Restored.';
end $$;

create or replace function public.purge_deleted(p_id bigint, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare b record; aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', '');
begin
  if not public.is_admin() then raise exception 'Only the Admin can do this.'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason.'; end if;
  delete from public.deleted_records where id = p_id returning * into b;
  if not found then raise exception 'This is no longer in the bin.'; end if;
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'deleteForGood', 'entity', b.tbl, 'entityId', b.row_id, 'reason', left(trim(p_reason), 300), 'summary', 'Deleted for good from the bin: ' || b.tbl || ' ' || b.row_id));
  return 'Deleted for good.';
end $$;

-- ── AI advisor: only an active Admin who passed two-step login, up to 400 questions a day ──
create table if not exists public.ai_usage (user_id uuid not null, at timestamptz not null default now());
create index if not exists ai_usage_idx on public.ai_usage (user_id, at);
alter table public.ai_usage enable row level security;
create or replace function public.ai_use() returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise insufficient_privilege using message = 'Only the Admin can use this.'; end if;
  perform pg_advisory_xact_lock(hashtext('ai' || auth.uid()::text));
  delete from public.ai_usage where at < now() - interval '2 days';
  if (select count(*) from public.ai_usage where user_id = auth.uid() and at > now() - interval '1 day') >= 400 then raise exception 'The advisor''s daily limit was reached. Try again tomorrow.'; end if;
  insert into public.ai_usage (user_id) values (auth.uid());
  return true;
end $$;

-- A member deletes their own account (required by Google Play and the App Store).
-- The login, photo, next of kin and any unfinished application go; savings, shares, loans and the ledger stay,
-- because the SACCO must keep financial records. The Admin is told in the member's chat.
create or replace function public.delete_my_account(p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare p record; why text := left(trim(coalesce(p_reason, '')), 300); aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', '');
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  select * into p from public.profiles where id = auth.uid();
  if not found then raise exception 'Account not found.'; end if;
  if p.role <> 'MEMBER' then raise exception 'Staff logins are removed by the Admin.'; end if;
  perform set_config('app.bypass_guard', 'on', true);
  if p.member_id is not null then
    insert into public.chat_messages (id, data) values ('CHT-DEL-' || replace(auth.uid()::text, '-', ''), jsonb_build_object(
      'id', 'CHT-DEL-' || replace(auth.uid()::text, '-', ''), 'memberId', p.member_id, 'from', 'MEMBER', 'senderName', coalesce(nullif(p.full_name, ''), p.email),
      'kind', 'text', 'text', 'I deleted my account in the app.' || case when why <> '' then ' Reason: ' || why else '' end
        || ' My login, photo and next of kin are removed. Please remove the rest of my personal details when the SACCO no longer has to keep them.',
      'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) on conflict (id) do nothing;
    perform set_config('app.ai_choice', 'on', true);
    update public.members set data = (data - 'avatar' - 'loginAllowed' - 'aiAllowed') where member_id = p.member_id;
    perform set_config('app.ai_choice', 'off', true);
    delete from public.chat_blocks where member_id = p.member_id;
    delete from public.next_of_kin where owner = p.member_id;
  end if;
  delete from public.next_of_kin where owner in (select id from public.member_applications where user_id = auth.uid() and status <> 'APPROVED');
  delete from public.member_applications where user_id = auth.uid() and status <> 'APPROVED';
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'deleteMyAccount', 'entity', 'Member', 'entityId', coalesce(p.member_id, p.email), 'reason', coalesce(nullif(why, ''), 'Deleted by the member'),
    'summary', 'Deleted their own account: ' || coalesce(p.member_id, p.email)));
  perform set_config('app.bypass_guard', 'off', true);
  delete from auth.users where id = auth.uid();
  return 'Your account is deleted.';
end $$;

-- Connects an approved applicant's login to their member record, making the record if it was never saved.
-- Runs at approval and at sign-in, so an approval that was only half saved repairs itself.
create or replace function public.link_applicant(p_user uuid) returns text
language plpgsql security definer set search_path = public as $$
declare p record; a record; m record; no text; n bigint;
begin
  perform pg_advisory_xact_lock(hashtext('applicant:' || p_user::text));
  select * into p from public.profiles where id = p_user;
  if not found or p.role <> 'MEMBER' then return null; end if;
  if p.member_id is not null and exists (select 1 from public.members where member_id = p.member_id) then return p.member_id; end if;
  if not exists (select 1 from auth.users where id = p_user and email_confirmed_at is not null) then return null; end if;
  select * into a from public.member_applications where user_id = p_user order by seq desc limit 1;
  if not found or a.status <> 'APPROVED' or not coalesce(a.admin_approved, false) then return null; end if;
  select * into m from public.members where trim(email) = lower(trim(p.email)) order by seq limit 1;
  if found then
    if exists (select 1 from public.profiles x where x.member_id = m.member_id and x.id <> p_user and x.role = 'MEMBER') then return null; end if;
    no := m.member_id;
    perform set_config('app.bypass_guard', 'on', true);
    update public.members set data = data || '{"loginAllowed": true}'::jsonb
      || case when coalesce(data->>'avatar', '') not like 'data:image/%' and coalesce(a.data->>'photoUrl', '') <> '' then jsonb_build_object('avatar', a.data->>'photoUrl') else '{}'::jsonb end where id = m.id;
  else
    -- the Admin deleted this member on purpose: not brought back
    if exists (select 1 from public.retired_member_nos where member_id = a.member_id) then return null; end if;
    insert into public.app_settings (key, value) values ('last_member_no', to_jsonb(1))
    on conflict (key) do update set value = to_jsonb(coalesce(public.jnum(app_settings.value #>> '{}'), 0)::bigint + 1)
    returning (value #>> '{}')::bigint into n;
    no := 'DC-' || lpad(n::text, greatest(3, length(n::text)), '0');
    perform set_config('app.bypass_guard', 'on', true);
    insert into public.members (id, data) values (no, public.member_totals(jsonb_strip_nulls(jsonb_build_object(
      'id', no, 'memberId', no, 'name', coalesce(nullif(a.full_name, ''), p.email), 'phone', coalesce(a.data->>'phone', ''), 'email', lower(trim(p.email)),
      'category', coalesce(nullif(a.data->>'memberType', ''), nullif(a.data->>'chapter', ''), 'Ordinary Member'),
      'nin', '', 'joinDate', to_char(now() at time zone 'Africa/Kampala', 'YYYY-MM-DD'), 'status', 'ACTIVE', 'avatar', nullif(a.data->>'photoUrl', ''),
      'shares', 0, 'adminFee', 50000, 'loginAllowed', true,
      'jan', 0, 'feb', 0, 'mar', 0, 'apr', 0, 'may', 0, 'jun', 0, 'jul', 0, 'aug', 0, 'sep', 0, 'oct', 0, 'nov', 0, 'dec', 0))));
  end if;
  perform set_config('app.bypass_guard', 'on', true);
  update public.profiles set member_id = no, full_name = coalesce(nullif(a.full_name, ''), full_name),
         active = not exists (select 1 from public.members x where x.member_id = no and x.status = 'SUSPENDED') where id = p_user;
  perform set_config('app.bypass_guard', 'on', true);
  update public.member_applications set data = data || jsonb_build_object('memberId', no) where id = a.id and member_id is distinct from no;
  insert into public.next_of_kin (owner, data, updated_by) select no, data, updated_by from public.next_of_kin where owner = a.id on conflict (owner) do nothing;
  perform set_config('app.bypass_guard', 'off', true);
  return no;
end $$;

-- The Admin approves an application: the member record, the login and the audit entry are saved together, or not at all
create or replace function public.approve_application(p_id text, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare a record; no text; why text := trim(coalesce(p_reason, '')); aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', ''); mail text;
begin
  if not public.is_admin() then raise exception 'Only the Admin approves new members.'; end if;
  if length(why) < 3 then raise exception 'Give a reason.'; end if;
  select * into a from public.member_applications where id = p_id for update;
  if not found then raise exception 'Application not found.'; end if;
  if a.status <> 'PENDING_APPROVAL' then raise exception 'This application is already finished.'; end if;
  if a.user_id = auth.uid() then raise exception 'You cannot approve your own application.'; end if;
  if a.user_id is null then raise exception 'This login was deleted. Add the person as a member, then give them a login.'; end if;
  -- the Admin's approval also confirms the email (sign-up sends no email code for now)
  update auth.users set email_confirmed_at = now() where id = a.user_id and email_confirmed_at is null;
  perform set_config('app.bypass_guard', 'on', true);
  update public.member_applications set data = data || jsonb_build_object('status', 'APPROVED', 'adminApproved', true, 'adminReason', left(why, 300)) where id = p_id;
  perform set_config('app.bypass_guard', 'off', true);
  no := public.link_applicant(a.user_id);
  select email into mail from auth.users where id = a.user_id and email_confirmed_at is null;
  if no is null and mail is null then raise exception 'This email already belongs to another login. Check Members for %.', a.email; end if;
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'approveApplication', 'entity', 'Application', 'entityId', p_id, 'summary', 'Approved the application of ' || coalesce(a.full_name, '') || coalesce(' (' || no || ')', ''), 'reason', left(why, 300)));
  if no is null then return coalesce(a.full_name, mail) || ' is approved, but has not confirmed their email. They become a member when they confirm it and sign in.'; end if;
  return coalesce(a.full_name, no) || ' is now member ' || no || ' and can sign in.';
end $$;

-- At sign-in, for a login with no member record yet: links it if the SACCO has a member with the same
-- (confirmed) email, and says what is missing otherwise. It never gives a staff role.
create or replace function public.relink_me() returns text
language plpgsql security definer set search_path = public as $$
declare p record; e text;
begin
  select * into p from public.profiles where id = auth.uid();
  if not found then return 'none'; end if;
  if p.role <> 'MEMBER' then return 'linked'; end if;
  if p.member_id is not null and exists (select 1 from public.members where member_id = p.member_id) then return 'linked'; end if;
  select lower(trim(email)) into e from auth.users where id = auth.uid() and email_confirmed_at is not null;
  if e is null then return 'none'; end if;
  -- a login closed when an old record was deleted opens again once the Admin authorizes a new one
  if not p.active and p.member_id is null and exists (select 1 from public.members where trim(email) = e and coalesce(status, '') <> 'SUSPENDED' and coalesce(public.jbool(data->>'loginAllowed'), false)) then
    perform set_config('app.bypass_guard', 'on', true);
    update public.profiles set active = true where id = auth.uid();
    perform set_config('app.bypass_guard', 'off', true);
  end if;
  if public.link_applicant(auth.uid()) is null then perform public.link_member_by_email(auth.uid()); end if;
  if exists (select 1 from public.profiles where id = auth.uid() and member_id is not null) then return 'linked'; end if;
  if exists (select 1 from public.staff where trim(email) = e and coalesce(active, true)) then return 'staff'; end if;
  if exists (select 1 from public.members where trim(email) = e) then return 'waiting'; end if;
  return 'none';
end $$;

-- password hashing (already on in Supabase projects)
do $$ begin
  create extension if not exists pgcrypto with schema extensions;
exception when others then raise notice 'pgcrypto: %', sqlerrm;
end $$;

-- Only the Admin gives a member an email + password to sign in with, or a new password. The login is made
-- here, so no email is sent and no email or sign-up limit applies. Never for staff.
drop function if exists public.staff_activate_member_login(text);
drop function if exists public.staff_activate_member_login(text, text);
drop function if exists public.staff_prepare_member_login(text);
create or replace function public.set_member_login(p_email text, p_password text, p_name text, p_reason text, p_member_id text default null) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  e text := lower(trim(coalesce(p_email, ''))); pw text := coalesce(p_password, ''); why text := trim(coalesce(p_reason, ''));
  u record; m record; lid uuid; uid uuid; done text; aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', ''); hash text; mid text;
begin
  if not public.is_admin() then raise exception 'Only the Admin can give members a login.'; end if;
  if e !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then raise exception 'Enter a valid email.'; end if;
  if length(pw) < 10 or octet_length(pw) > 72 or pw !~ '[A-Za-z]' or pw !~ '[0-9]' then
    raise exception 'Password: at least 10 characters, with letters and numbers.';
  end if;
  if length(why) < 3 then raise exception 'Give a reason.'; end if;
  if exists (select 1 from public.staff where lower(trim(email)) = e) then raise exception '% is a staff email. Staff logins are made by the Admin in Supabase.', e; end if;
  perform pg_advisory_xact_lock(hashtext('login:' || e));
  select id, email_confirmed_at, last_sign_in_at into u from auth.users where lower(email) = e;
  if found and exists (select 1 from public.profiles where id = u.id and role <> 'MEMBER') then
    raise exception '% is a staff login.', e;
  end if;
  if found and exists (select 1 from public.member_applications where user_id = u.id and status = 'PENDING_APPROVAL') then
    raise exception '% has applied on the website. Approve or reject the application first.', e;
  end if;
  if found and u.email_confirmed_at is null and u.last_sign_in_at is null then
    delete from auth.users where id = u.id;   -- an unfinished sign-up that was never confirmed or used
    select null::uuid as id, null::timestamptz as email_confirmed_at, null::timestamptz as last_sign_in_at into u;
  end if;
  if p_member_id is not null then
    select * into m from public.members where member_id = p_member_id for update;
    if not found then raise exception 'Member not found.'; end if;
    if lower(trim(coalesce(m.email, ''))) <> e then
      if not public.is_admin() then raise exception 'Only the Admin can change a member''s email.'; end if;
      if exists (select 1 from public.members x where trim(x.email) = e and x.id <> m.id) then raise exception 'Another member already has the email %.', e; end if;
    end if;
    select id into lid from public.profiles where member_id = p_member_id and role = 'MEMBER' order by seq limit 1;
    -- the member already signs in with another email: that login moves to the new email
    if lid is not null and u.id is distinct from lid then
      if not public.is_admin() then raise exception 'This member already has a login. Ask the Admin, or use "Forgot password?".'; end if;
      if u.id is not null then raise exception 'Someone else already signs in with %.', e; end if;
      update auth.users set email = e where id = lid;
      update auth.identities set identity_data = identity_data || jsonb_build_object('email', e) where user_id = lid and provider = 'email';
      perform set_config('app.bypass_guard', 'on', true);
      update public.profiles set email = e where id = lid;
      perform set_config('app.bypass_guard', 'off', true);
      select id, email_confirmed_at, last_sign_in_at into u from auth.users where id = lid;
    end if;
    if u.id is not null and exists (select 1 from public.profiles where id = u.id and member_id is not null and member_id <> p_member_id) then
      raise exception 'That login belongs to another member.';
    end if;
  end if;
  hash := crypt(pw, gen_salt('bf', 10));
  if u.id is not null then
    if not public.is_admin() then raise exception '% already has a login. Ask the Admin, or use "Forgot password?".', e; end if;
    uid := u.id; done := 'New password set.';
    update auth.users set encrypted_password = hash, email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now() where id = uid;
    if to_regclass('auth.sessions') is not null then delete from auth.sessions where user_id = uid; end if;   -- signed out everywhere
  else
    uid := gen_random_uuid(); done := 'Login created.';
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
      created_at, updated_at, confirmation_token, recovery_token, email_change, email_change_token_new)
    values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', e, hash, now(),
      '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', left(coalesce(p_name, ''), 120)), now(), now(), '', '', '', '');
  end if;
  if not exists (select 1 from auth.identities where user_id = uid and provider = 'email') then
    insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at, last_sign_in_at)
    values (gen_random_uuid(), uid, uid::text, 'email', jsonb_build_object('sub', uid::text, 'email', e, 'email_verified', true), now(), now(), now());
  end if;
  if p_member_id is not null then
    perform set_config('app.bypass_guard', 'on', true);
    update public.members set data = data || jsonb_build_object('email', e, 'loginAllowed', true) where id = m.id;
    perform set_config('app.bypass_guard', 'off', true);
  end if;
  perform public.link_member_by_email(uid);
  select member_id into mid from public.profiles where id = uid;
  perform set_config('app.bypass_guard', 'on', true);
  update public.profiles set active = true where member_id = mid and role = 'MEMBER' and not active
     and exists (select 1 from public.members x where x.member_id = mid and coalesce(x.status, '') <> 'SUSPENDED');
  perform set_config('app.bypass_guard', 'off', true);
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'setMemberLogin', 'entity', 'Member', 'entityId', coalesce(mid, e), 'summary', done || ' ' || e || coalesce(' (' || mid || ')', ''), 'reason', left(why, 300)));
  return done;
end $$;

-- The Admin authorizes a member's login without choosing a password (for example they use Google, or sign
-- up themselves with that email and confirm it)
create or replace function public.authorize_member_login(p_member_id text, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare m record; why text := trim(coalesce(p_reason, '')); aid text := 'AUD-' || replace(gen_random_uuid()::text, '-', '');
begin
  if not public.is_admin() then raise exception 'Only the Admin can authorize a member login.'; end if;
  if length(why) < 3 then raise exception 'Give a reason.'; end if;
  select * into m from public.members where member_id = p_member_id for update;
  if not found then raise exception 'Member not found.'; end if;
  if coalesce(trim(m.email), '') = '' then raise exception 'Add the member''s email first.'; end if;
  perform set_config('app.bypass_guard', 'on', true);
  update public.members set data = data || '{"loginAllowed": true}'::jsonb where id = m.id;
  perform set_config('app.bypass_guard', 'on', true);
  update public.profiles set active = true where member_id = p_member_id and role = 'MEMBER' and not active
     and exists (select 1 from public.members x where x.member_id = p_member_id and coalesce(x.status, '') <> 'SUSPENDED');
  perform set_config('app.bypass_guard', 'off', true);
  insert into public.audit_log (id, data) values (aid, jsonb_build_object('id', aid, 'at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'action', 'authorizeMemberLogin', 'entity', 'Member', 'entityId', p_member_id, 'summary', 'Authorized the login of ' || coalesce(m.name, '') || ' (' || p_member_id || ')', 'reason', left(why, 300)));
  return 'Login authorized for ' || coalesce(m.name, p_member_id) || '.';
end $$;

-- ════════════════════════════════════════════════════════════════════════════
--  7. ACCESS RULES (Row Level Security)
-- ════════════════════════════════════════════════════════════════════════════
do $$
declare t text;
begin
  foreach t in array array['profiles','members','member_applications','payment_requests','share_conversions','loans',
    'transactions','investors','dividends','period_closes','sms_messages','audit_log','staff','task_assignments','app_settings',
    'mobile_money_payments','chat_messages','retired_member_nos','cattle','milk_logs','cow_milk_records','health_records','breeding_records','feed_inventory']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- start clean so re-running this file never leaves old rules behind
do $$
declare r record;
begin
  for r in select policyname, tablename from pg_policies where schemaname = 'public' loop
    execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- KYC is no longer used: its table, rules and data are removed
drop table if exists public.kyc_submissions cascade;
drop function if exists public.guard_kyc_review() cascade;
drop function if exists public.kyc_desk() cascade;
alter table public.profiles drop column if exists kyc_exempt;
delete from public.task_assignments where id = 'kyc_review';
delete from public.deleted_records where tbl = 'kyc_submissions';
do $$ begin
  perform set_config('app.bypass_guard', 'on', true);
  update public.member_applications set data = data - 'kyc' where data ? 'kyc';
  perform set_config('app.bypass_guard', 'off', true);
end $$;

-- Profiles: your own; staff see all; only the Admin changes roles (trigger above)
create policy profiles_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_staff()));
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid()) or (select public.is_admin())) with check (id = (select auth.uid()) or (select public.is_admin()));

do $$
declare t text;
begin
  -- reading: a member sees only their own rows; staff see everything
  foreach t in array array['members','payment_requests','share_conversions','loans','transactions','investors','mobile_money_payments']
  loop
    execute format('create policy %1$s_read on public.%1$I for select to authenticated using ((select public.sacco_staff()) or member_id = (select public.my_member_id()))', t);
  end loop;
  foreach t in array array['dividends','sms_messages']
  loop
    execute format('create policy %1$s_read on public.%1$I for select to authenticated using ((select public.sacco_staff()))', t);
  end loop;
  foreach t in array array['period_closes','staff','task_assignments']
  loop
    execute format('create policy %1$s_read on public.%1$I for select to authenticated using ((select public.is_staff()))', t);
  end loop;
  foreach t in array array['cattle','milk_logs','cow_milk_records','health_records','breeding_records','feed_inventory','app_settings']
  loop
    execute format('create policy %1$s_read on public.%1$I for select to authenticated using ((select public.is_staff()) or (select public.is_approved_member()))', t);
  end loop;

  -- the farm posts and sees only its own ledger entries
  create policy transactions_farm_read on public.transactions for select to authenticated
    using ((select public.farm_writer()) and member_id is null
           and (reference like 'MLK-%' or reference like 'VET-%' or reference like 'FEED-%' or reference like 'FD-PUR-%'));

  -- writing, by area of work
  foreach t in array array['members','sms_messages']
  loop
    execute format('create policy %1$s_write_ins on public.%1$I for insert to authenticated with check ((select public.%2$s))', t,
      case when t = 'members' then 'member_desk()' else 'sacco_records()' end);
    execute format('create policy %1$s_write_upd on public.%1$I for update to authenticated using ((select public.sacco_records())) with check ((select public.sacco_records()))', t);
    execute format('create policy %1$s_write_del on public.%1$I for delete to authenticated using ((select public.is_admin()))', t);
  end loop;
  foreach t in array array['payment_requests','share_conversions','loans','investors','transactions']
  loop
    execute format('create policy %1$s_write_ins on public.%1$I for insert to authenticated with check ((select public.sacco_finance()))', t);
    execute format('create policy %1$s_write_upd on public.%1$I for update to authenticated using ((select public.sacco_finance())) with check ((select public.sacco_finance()))', t);
    execute format('create policy %1$s_write_del on public.%1$I for delete to authenticated using ((select public.is_admin()))', t);
  end loop;
  foreach t in array array['cattle','milk_logs','cow_milk_records','health_records','breeding_records','feed_inventory']
  loop
    execute format('create policy %1$s_write_ins on public.%1$I for insert to authenticated with check ((select public.farm_writer()))', t);
    execute format('create policy %1$s_write_upd on public.%1$I for update to authenticated using ((select public.farm_writer())) with check ((select public.farm_writer()))', t);
    execute format('create policy %1$s_write_del on public.%1$I for delete to authenticated using ((select public.farm_writer()))', t);
  end loop;
  foreach t in array array['staff','task_assignments','app_settings']
  loop
    execute format('create policy %1$s_admin_ins on public.%1$I for insert to authenticated with check ((select public.is_admin()))', t);
    execute format('create policy %1$s_admin_upd on public.%1$I for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()))', t);
    execute format('create policy %1$s_admin_del on public.%1$I for delete to authenticated using ((select public.is_admin()))', t);
  end loop;
end $$;

-- Month-end close and dividends: only the people assigned those tasks
create policy period_closes_write_ins on public.period_closes for insert to authenticated with check ((select public.has_task('month_end_close')));
create policy period_closes_write_upd on public.period_closes for update to authenticated
  using ((select public.has_task('month_end_close')) or (select public.is_admin())) with check ((select public.has_task('month_end_close')) or (select public.is_admin()));
create policy period_closes_write_del on public.period_closes for delete to authenticated using ((select public.is_admin()));
create policy dividends_write_ins on public.dividends for insert to authenticated with check ((select public.money_desk()) and (select public.has_task('dividends')));
create policy dividends_write_upd on public.dividends for update to authenticated
  using ((select public.money_desk()) and (select public.has_task('dividends'))) with check ((select public.money_desk()) and (select public.has_task('dividends')));
create policy dividends_write_del on public.dividends for delete to authenticated using ((select public.is_admin()));

-- The farm posts its own milk sales, vet and feed costs to the ledger (and nothing else)
create policy transactions_farm_ins on public.transactions for insert to authenticated
  with check ((select public.farm_writer()) and member_id is null
              and (reference like 'MLK-%' or reference like 'VET-%' or reference like 'FEED-%' or reference like 'FD-PUR-%'));
create policy transactions_farm_upd on public.transactions for update to authenticated
  using ((select public.farm_writer()) and member_id is null
         and (reference like 'MLK-%' or reference like 'VET-%' or reference like 'FEED-%' or reference like 'FD-PUR-%'))
  with check ((select public.farm_writer()) and member_id is null
              and (reference like 'MLK-%' or reference like 'VET-%' or reference like 'FEED-%' or reference like 'FD-PUR-%'));
create policy transactions_farm_del on public.transactions for delete to authenticated
  using ((select public.farm_writer()) and member_id is null
         and (reference like 'MLK-%' or reference like 'VET-%' or reference like 'FEED-%' or reference like 'FD-PUR-%'));

-- What a member can do from their own portal (requests are cleaned by triggers above)
create policy members_self_update on public.members for update to authenticated
  using (member_id = (select public.my_member_id())) with check (member_id = (select public.my_member_id()));
create policy payment_requests_member_insert on public.payment_requests for insert to authenticated
  with check (member_id = (select public.my_member_id()) and status = 'PENDING_VERIFICATION');
create policy payment_requests_member_update on public.payment_requests for update to authenticated
  using (member_id = (select public.my_member_id()) and status = 'PENDING_VERIFICATION')
  with check (member_id = (select public.my_member_id()) and status = 'PENDING_VERIFICATION');
create policy share_conversions_member_insert on public.share_conversions for insert to authenticated
  with check (member_id = (select public.my_member_id()) and status = 'PENDING');

-- Applications: the applicant sees their own; staff with member tasks manage them
create policy member_applications_read on public.member_applications for select to authenticated
  using ((select public.member_desk()) or user_id = (select auth.uid()));
create policy member_applications_staff_insert on public.member_applications for insert to authenticated
  with check ((select public.member_desk()));
create policy member_applications_update on public.member_applications for update to authenticated
  using ((select public.member_desk()) or user_id = (select auth.uid()))
  with check ((select public.member_desk()) or user_id = (select auth.uid()));
create policy member_applications_admin_delete on public.member_applications for delete to authenticated
  using ((select public.is_admin()));

create policy deleted_records_read on public.deleted_records for select to authenticated using ((select public.is_admin()));
create policy next_of_kin_read on public.next_of_kin for select to authenticated
  using ((not (select public.is_staff()) and owner = (select public.my_member_id())) or (select public.is_admin()) or (select public.member_desk()));

-- Chat: a member sees and writes their own conversation; Secretary and Admin all of them;
-- a person assigned "Send payment details" only the messages about orders
create policy chat_read on public.chat_messages for select to authenticated
  using (member_id = (select public.my_member_id()) or (select public.chat_desk()) or ((select public.is_staff()) and public.is_own_member(member_id))
         or (request_id is not null and (select public.pay_desk())));
create policy chat_insert on public.chat_messages for insert to authenticated
  with check ((not (select public.is_staff()) and member_id = (select public.my_member_id())) or (select public.chat_desk()) or ((select public.is_staff()) and public.is_own_member(member_id))
              or (request_id is not null and (select public.pay_desk())));

-- Chat safety: only the Admin reads the reports; changes go through the functions above
revoke all on public.chat_reports, public.chat_blocks from anon, authenticated;
grant select on public.chat_reports, public.chat_blocks to authenticated;
create policy chat_reports_read on public.chat_reports for select to authenticated using ((select public.is_admin()));
create policy chat_blocks_read on public.chat_blocks for select to authenticated
  using (member_id = (select public.my_member_id()) or (select public.chat_desk()));

-- Audit trail: everyone signed in adds entries (stamped with their real identity) and sees their own; Admin and Board see all
create policy audit_insert on public.audit_log for insert to authenticated
  with check ((select public.is_staff()) or (select public.my_member_id()) is not null);
create policy audit_read on public.audit_log for select to authenticated
  using ((select public.my_role()) in ('ADMIN', 'BOARD_MEMBER') or user_id = (select auth.uid()));

-- Privileges: visitors who are not signed in get no tables; nobody can empty a table through the API
revoke all on all tables in schema public from anon;
revoke truncate, references, trigger on all tables in schema public from authenticated;
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- Internal helpers cannot be called directly through the API
revoke execute on function public.link_member_by_email(uuid) from public, anon, authenticated;
revoke execute on function public.apply_directory_role(uuid) from public, anon, authenticated;
revoke execute on function public.set_profile_role(text, public.app_role, boolean) from public, anon, authenticated;
revoke all on function public.submit_membership_application(uuid, jsonb) from public;
grant execute on function public.submit_membership_application(uuid, jsonb) to anon, authenticated;
revoke all on function public.admin_change(text, text, text, jsonb, text) from public, anon;
grant execute on function public.admin_change(text, text, text, jsonb, text) to authenticated;
revoke all on function public.relink_me() from public, anon;
grant execute on function public.relink_me() to authenticated;
revoke all on function public.set_member_money(text, jsonb, text) from public, anon;
grant execute on function public.set_member_money(text, jsonb, text) to authenticated;
revoke all on function public.link_applicant(uuid) from public, anon, authenticated;
revoke all on function public.approve_application(text, text) from public, anon;
grant execute on function public.approve_application(text, text) to authenticated;
revoke all on function public.reserve_member_no() from public, anon;
grant execute on function public.reserve_member_no() to authenticated;
revoke all on function public.audit_brief(jsonb) from public, anon, authenticated;
revoke all on public.retired_member_nos from anon, authenticated;
revoke all on public.ai_usage from anon, authenticated;
revoke insert, update, delete on public.next_of_kin from authenticated;
revoke all on function public.clean_kin(jsonb) from public, anon, authenticated;
revoke all on function public.save_next_of_kin(text, jsonb, text) from public, anon;
grant execute on function public.save_next_of_kin(text, jsonb, text) to authenticated;
revoke all on function public.ai_use() from public, anon;
grant execute on function public.ai_use() to authenticated;
revoke all on public.signup_attempts from anon, authenticated;
revoke insert, update, delete on public.chat_reports, public.chat_blocks from anon, authenticated;
revoke all on function public.apply_without_email(text, text, jsonb) from public;
grant execute on function public.apply_without_email(text, text, jsonb) to anon, authenticated;
revoke all on function public.delete_my_account(text) from public, anon;
grant execute on function public.delete_my_account(text) to authenticated;
revoke insert, update, delete on public.deleted_records from authenticated;
revoke all on public.deleted_records from anon;
revoke all on function public.keep_deleted() from public, anon, authenticated;
revoke all on function public.restore_deleted(bigint, text) from public, anon;
grant execute on function public.restore_deleted(bigint, text) to authenticated;
revoke all on function public.purge_deleted(bigint, text) from public, anon;
grant execute on function public.purge_deleted(bigint, text) to authenticated;
revoke all on function public.approve_payment(text) from public, anon;
grant execute on function public.approve_payment(text) to authenticated;
revoke all on function public.approve_share_conversion(text) from public, anon;
grant execute on function public.approve_share_conversion(text) to authenticated;
revoke all on function public.member_totals(jsonb) from public, anon, authenticated;
revoke all on function public.member_paid_in(jsonb) from public, anon, authenticated;
revoke all on function public.member_entry_kind(jsonb) from public, anon, authenticated;
revoke all on function public.post_member_entry(text, text, text, text, numeric, numeric, boolean, text) from public, anon, authenticated;
revoke all on function public.member_effect(jsonb) from public, anon, authenticated;
revoke all on function public.member_of_entry(jsonb) from public, anon, authenticated;
revoke all on function public.change_member_effect(text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.member_take(jsonb, numeric) from public, anon, authenticated;
revoke all on function public.authorize_member_login(text, text) from public, anon;
grant execute on function public.authorize_member_login(text, text) to authenticated;
revoke all on function public.set_member_login(text, text, text, text, text) from public, anon;
grant execute on function public.set_member_login(text, text, text, text, text) to authenticated;

-- ════════════════════════════════════════════════════════════════════════════
--  8. REALTIME — changes reach every open portal immediately (access rules still apply)
-- ════════════════════════════════════════════════════════════════════════════
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['profiles','members','member_applications','payment_requests','share_conversions','loans',
    'transactions','investors','dividends','period_closes','sms_messages','audit_log','staff','task_assignments','app_settings',
    'mobile_money_payments','chat_messages','cattle','milk_logs','cow_milk_records','health_records','breeding_records','feed_inventory']
  loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
--  8b. CHAT PHOTOS AND VOICE NOTES (private Storage bucket; path = member number / chat|order / file)
-- ════════════════════════════════════════════════════════════════════════════
create or replace function public.chat_upload_ok(p_folder text) returns boolean
language plpgsql volatile security definer set search_path = public as $$
begin
  -- at most 60 files an hour in one conversation
  return (select count(*) from storage.objects where bucket_id = 'chat' and split_part(name, '/', 1) = p_folder and created_at > now() - interval '1 hour') < 60;
end $$;
revoke all on function public.chat_upload_ok(text) from public, anon;
grant execute on function public.chat_upload_ok(text) to authenticated;
do $$
begin
  if to_regclass('storage.objects') is null then return; end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('chat', 'chat', false, 5242880, array['image/jpeg','audio/webm','audio/mp4','audio/ogg','audio/mpeg'])
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
  execute 'drop policy if exists dc_chat_read on storage.objects';
  execute 'drop policy if exists dc_chat_add on storage.objects';
  execute $p$create policy dc_chat_read on storage.objects for select to authenticated
    using (bucket_id = 'chat' and (split_part(name, '/', 1) = (select public.my_member_id()) or (select public.chat_desk())
           or (split_part(name, '/', 2) = 'order' and (select public.pay_desk()))))$p$;
  execute $p$create policy dc_chat_add on storage.objects for insert to authenticated
    with check (bucket_id = 'chat' and split_part(name, '/', 2) in ('chat', 'order') and public.chat_upload_ok(split_part(name, '/', 1))
           and (split_part(name, '/', 1) = (select public.my_member_id()) or (select public.chat_desk())
           or (split_part(name, '/', 2) = 'order' and (select public.pay_desk()))))$p$;
end $$;

-- ════════════════════════════════════════════════════════════════════════════
--  8d. ONCE: amounts members already had get their place in the records and the history
-- ════════════════════════════════════════════════════════════════════════════
do $$
declare m record; d jsonb; fee numeric; sav numeric; net numeric; n numeric; par numeric;
begin
  if exists (select 1 from public.app_settings where key = 'member_history_v1') then return; end if;
  perform set_config('app.bypass_guard', 'on', true);
  -- loans given out before the member's number was kept on the entry (only when exactly one member has that name)
  update public.transactions t set data = t.data || jsonb_build_object('memberId', x.mid)
    from (select t2.id, min(m2.member_id) mid from public.transactions t2 join public.members m2
            on length(trim(coalesce(m2.data->>'name', ''))) > 2 and left(t2.data->>'description', length('Loan disbursement to ' || (m2.data->>'name') || ' for ')) = 'Loan disbursement to ' || (m2.data->>'name') || ' for '
           where t2.member_id is null and t2.data->>'category' = 'Loan Facility Disbursement' group by t2.id having count(*) = 1) x
   where t.id = x.id;
  select coalesce(public.jnum(value #>> '{}'), 0) into par from public.app_settings where key = 'share_par_value';
  for m in select * from public.members loop
    d := m.data;
    fee := coalesce(nullif(public.jnum(d->>'adminFee'), 0), 50000);
    sav := coalesce(public.jnum(d->>'savings'), 0);
    -- savings not explained by the months: kept as brought forward, or the next payment would lose them
    if sav > greatest(0, public.member_paid_in(d) - fee) then
      d := d || jsonb_build_object('broughtForward', coalesce(public.jnum(d->>'broughtForward'), 0) + sav + fee - public.member_paid_in(d));
      perform set_config('app.money_posted', 'on', true);
      perform set_config('app.bypass_guard', 'on', true);
      update public.members set data = public.member_totals(d) where id = m.id;
      perform set_config('app.money_posted', 'off', true);
    end if;
    select coalesce(sum(case when public.member_entry_kind(t.data) in ('savings', 'dividend') then t.amount
                             when public.member_entry_kind(t.data) = 'withdrawal' or t.data->>'category' like 'Share Conversion: %' then -t.amount else 0 end), 0),
           coalesce(sum(case when public.member_entry_kind(t.data) = 'shares' then public.jnum(substring(t.data->>'description' from 'Purchased ([0-9]+) share'))
                             when t.data->>'category' like 'Share Conversion: %' then public.jnum(substring(t.data->>'description' from 'to ([0-9]+) share')) end), 0)
      into net, n from public.transactions t where t.member_id = m.member_id;
    if public.member_paid_in(d) > net then
      perform public.post_member_entry(m.member_id, d->>'name', 'Balance brought forward', 'Savings before this history started', public.member_paid_in(d) - net, null, true, 'TX-BF-' || m.member_id);
    end if;
    if coalesce(public.jnum(d->>'shares'), 0) > n then
      n := public.jnum(d->>'shares') - n;
      perform public.post_member_entry(m.member_id, d->>'name', 'Shares brought forward', n || ' share(s) before this history started', n * coalesce(par, 0), n, true, 'TX-BFS-' || m.member_id);
    end if;
  end loop;
  perform set_config('app.bypass_guard', 'off', true);
  insert into public.app_settings (key, value) values ('member_history_v1', 'true'::jsonb) on conflict (key) do nothing;
end $$;

-- Every run: each member's history adds up to their savings and shares. Balances are never changed here; a
-- difference becomes one visible entry. If the balance is what was wrong, the Admin deletes that entry and the balance follows.
do $$
declare m record; net numeric; n numeric; par numeric; gap numeric; stamp text := to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS');
begin
  perform set_config('app.bypass_guard', 'on', true);
  -- money received from a member but written without their number (only when exactly one member has that full name)
  update public.transactions t set data = t.data || jsonb_build_object('memberId', x.mid)
    from (select t2.id, min(m2.member_id) mid
            from public.transactions t2 join public.members m2
              on trim(coalesce(m2.data->>'name', '')) ~ '\S\s+\S'
             and lower(' ' || regexp_replace(coalesce(t2.data->>'category', '') || ' ' || coalesce(t2.data->>'description', ''), '[^[:alnum:]]+', ' ', 'g') || ' ')
                 like '% ' || lower(trim(regexp_replace(m2.data->>'name', '[^[:alnum:]]+', ' ', 'g'))) || ' %'
           where t2.member_id is null and t2.data->>'type' = 'Income' and coalesce(t2.reference, '') !~ '^(MLK|VET|FEED|FD-PUR)-'
           group by t2.id having count(*) = 1) x
   where t.id = x.id;
  select coalesce(public.jnum(value #>> '{}'), 0) into par from public.app_settings where key = 'share_par_value';
  for m in select * from public.members loop
    select coalesce(sum((e->>'pay')::numeric), 0), coalesce(sum((e->>'sh')::numeric), 0) into net, n
      from (select public.member_effect(t.data) e from public.transactions t where t.member_id = m.member_id) x;
    gap := public.member_paid_in(m.data) - net;
    if gap <> 0 then
      perform public.post_member_entry(m.member_id, m.data->>'name', 'Balance correction', 'The entries added up to ' || trim(to_char(net, 'FM999,999,999,999,990')) || ', the savings paid in are ' || trim(to_char(net + gap, 'FM999,999,999,999,990')),
        abs(gap), null, gap > 0, 'TX-FIX-' || m.member_id || '-' || stamp);
    end if;
    gap := coalesce(public.jnum(m.data->>'shares'), 0) - n;
    if gap <> 0 then
      perform public.post_member_entry(m.member_id, m.data->>'name', 'Shares correction', 'Shares: ' || n || ' to ' || (n + gap), abs(gap) * coalesce(par, 0), gap, gap > 0, 'TX-FIXS-' || m.member_id || '-' || stamp);
    end if;
  end loop;
  perform set_config('app.bypass_guard', 'off', true);
end $$;

-- ════════════════════════════════════════════════════════════════════════════
--  8c. REMOVES THE TEMPORARY TEST ACCOUNTS (their password is public). Only these six emails and DC-TEST.
-- ════════════════════════════════════════════════════════════════════════════
do $$
declare t text; mails text[] := array['test.admin@diasporaconnectt.com','test.accountant@diasporaconnectt.com','test.secretary@diasporaconnectt.com',
  'test.board@diasporaconnectt.com','test.farm@diasporaconnectt.com','test.member@diasporaconnectt.com'];
begin
  foreach t in array array['chat_messages','payment_requests','share_conversions','loans','transactions','members'] loop
    execute format('delete from public.%I where member_id = ''DC-TEST''', t);
  end loop;
  delete from public.staff where email = any(mails);
  delete from auth.users where lower(email) = any(mails);
end $$;

-- ════════════════════════════════════════════════════════════════════════════
--  9. REPORT VIEWS (handy in the Supabase table editor; they follow the same access rules)
-- ════════════════════════════════════════════════════════════════════════════
create or replace view public.v_member_balances with (security_invoker = true) as
  select seq as no, member_id, name, phone, email, status, shares, savings, join_date
    from public.members order by seq;

create or replace view public.v_income_expense_by_month with (security_invoker = true) as
  select substring(tx_date from 1 for 7) as month, type, category, count(*) as entries, sum(amount) as total
    from public.transactions
   where type in ('Income', 'Expense')
   group by 1, 2, 3
   order by 1 desc, 2, 5 desc;

create or replace view public.v_loan_book with (security_invoker = true) as
  select seq as no, loan_number, member_id, data->>'memberName' as member_name, principal, interest_rate,
         principal_paid, interest_paid, outstanding_balance, status
    from public.loans order by seq;
revoke all on public.v_member_balances, public.v_income_expense_by_month, public.v_loan_book from anon;

-- ════════════════════════════════════════════════════════════════════════════
--  10. ROLES ARE SET IN SUPABASE, NEVER IN THE APP CODE — see supabase/roles.sql
-- ════════════════════════════════════════════════════════════════════════════
