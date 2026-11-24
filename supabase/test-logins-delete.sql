-- ════════════════════════════════════════════════════════════════════════════
--  DELETES THE TEST LOGINS and everything recorded for the test member.
--  Only touches emails like  test.…@diasporaconnectt.com  and the test members they belong to.
--  Supabase → SQL Editor → paste all → Run. The last line must show 0.
--  The audit trail keeps its entries (it can never be edited).
-- ════════════════════════════════════════════════════════════════════════════
do $$
declare ids text[]; t text;
begin
  -- never leave the SACCO without an Admin
  if not exists (select 1 from public.profiles where role = 'ADMIN' and active and email not like 'test.%@diasporaconnectt.com') then
    raise exception 'Make yourself Admin first (roles.sql): the test Admin is the only Admin.';
  end if;

  select coalesce(array_agg(member_id), '{}') into ids from public.members where email like 'test.%@diasporaconnectt.com';
  foreach t in array array['chat_messages','payment_requests','share_conversions','kyc_submissions','loans','transactions','investors','sms_messages'] loop
    execute format('delete from public.%I where member_id = any($1)', t) using ids;
  end loop;
  delete from public.mobile_money_payments where member_id = any(ids);
  delete from public.member_applications where email like 'test.%@diasporaconnectt.com';
  delete from public.members where member_id = any(ids);

  -- tasks given to test staff
  update public.task_assignments a set data = jsonb_set(a.data, '{assigneeEmails}', coalesce(
    (select jsonb_agg(e) from jsonb_array_elements_text(a.data->'assigneeEmails') e where lower(e) not like 'test.%@diasporaconnectt.com'), '[]'::jsonb))
   where jsonb_typeof(a.data->'assigneeEmails') = 'array' and (a.data->'assigneeEmails')::text ilike '%"test.%@diasporaconnectt.com"%';

  delete from public.staff where email like 'test.%@diasporaconnectt.com';
  delete from auth.users where email like 'test.%@diasporaconnectt.com';   -- their profiles go with them
end $$;

select (select count(*) from auth.users where email like 'test.%@diasporaconnectt.com')
     + (select count(*) from public.staff where email like 'test.%@diasporaconnectt.com')
     + (select count(*) from public.members where email like 'test.%@diasporaconnectt.com') as test_accounts_left;
