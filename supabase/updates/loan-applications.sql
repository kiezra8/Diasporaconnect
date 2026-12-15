-- Diaspora Connect: members apply for a loan, and only the Admin approves or refuses it.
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
  if p_months is null or p_months < 1 or p_months > 60 then raise exception 'The months must be from 1 to 60.'; end if;
  if length(tidy[1]) < 3 then raise exception 'Write what the loan is for.'; end if;
  select public.jnum(value #>> '{}') into rate from public.app_settings where key = 'loan_interest_rate';
  if rate is null then raise exception 'The loan interest has not been set yet. The Admin sets it in Loans.'; end if;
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

commit;
