-- Diaspora Connect: loan applications, loan limits (3 to 60 months, APR up to 36%), chat Report and Block,
-- and each member's choice about the AI advisor. It replaces loan-applications.sql.
-- Adds rules only. No records are changed or deleted. Safe to run more than once.
begin;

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

-- ── Chat rules, now with blocks and refused words ──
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

-- Deleting the account also clears the AI choice and the blocks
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

-- Chat safety: only the Admin reads the reports; changes go through the functions above
drop policy if exists chat_reports_read on public.chat_reports;
drop policy if exists chat_blocks_read on public.chat_blocks;
revoke all on public.chat_reports, public.chat_blocks from anon, authenticated;
grant select on public.chat_reports, public.chat_blocks to authenticated;
create policy chat_reports_read on public.chat_reports for select to authenticated using ((select public.is_admin()));
create policy chat_blocks_read on public.chat_blocks for select to authenticated
  using (member_id = (select public.my_member_id()) or (select public.chat_desk()));

commit;
