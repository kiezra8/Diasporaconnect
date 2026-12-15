-- Diaspora Connect: loans, and the withdrawable percentage set by the Admin.
-- Nothing is deleted. Safe to run more than once. Replaces the earlier loans and withdrawals files.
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

commit;
