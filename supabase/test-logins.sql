-- ════════════════════════════════════════════════════════════════════════════
--  TEMPORARY TEST LOGINS: one for every role. Delete them with test-logins-delete.sql.
--
--  Supabase → SQL Editor → New query → paste all → Run. The result table shows each email
--  and password ONCE (passwords are made up here, nothing is kept in the code).
--  Running it again gives new passwords. Run schema.sql first.
-- ════════════════════════════════════════════════════════════════════════════
drop table if exists pg_temp.dc_test;
create temp table dc_test (n int, email text, name text, role text, password text);
insert into dc_test
select n, 'test.' || who || '@diasporaconnectt.com', 'Test ' || label, role,
       'Dc7-' || left(replace(gen_random_uuid()::text, '-', ''), 12)
  from (values (1, 'admin', 'Admin', 'ADMIN'), (2, 'accountant', 'Accountant', 'ACCOUNTANT'),
               (3, 'secretary', 'Secretary', 'SECRETARY'), (4, 'board', 'Board', 'BOARD_MEMBER'),
               (5, 'farm', 'Farm', 'FARM_WORKER'), (6, 'member', 'Member', 'MEMBER')) v(n, who, label, role);

do $$
declare t record; uid uuid; sid text;
begin
  if to_regclass('public.chat_messages') is null then
    raise exception 'Run the latest schema.sql first, then run this again.';
  end if;

  for t in select * from dc_test order by n loop
    if t.role = 'MEMBER' then
      insert into public.members (id, data) values ('DC-TEST', jsonb_build_object(
        'id', 'DC-TEST', 'memberId', 'DC-TEST', 'name', t.name, 'email', t.email, 'phone', '', 'nin', '',
        'category', 'Test', 'joinDate', to_char(now(), 'YYYY-MM-DD'), 'status', 'ACTIVE', 'shares', 0, 'sharesValue', 0,
        'jan', 1000000, 'feb', 0, 'mar', 0, 'apr', 0, 'may', 0, 'jun', 0, 'jul', 0, 'aug', 0, 'sep', 0, 'oct', 0, 'nov', 0, 'dec', 0,
        'adminFee', 50000, 'total', 1000000, 'savings', 950000, 'withdrawable', 855000))
      on conflict (id) do nothing;
    else
      sid := 'STF-TEST-' || t.role;
      insert into public.staff (id, data) values (sid, jsonb_build_object(
        'id', sid, 'email', t.email, 'name', t.name, 'role', t.role, 'active', true))
      on conflict (id) do update set data = excluded.data;
    end if;

    select id into uid from auth.users where email = t.email;
    if uid is null then
      uid := gen_random_uuid();
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change, email_change_token_new)
      values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', t.email,
        extensions.crypt(t.password, extensions.gen_salt('bf', 10)), now(),
        '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', t.name), now(), now(), '', '', '', '');
      insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at, last_sign_in_at)
      values (gen_random_uuid(), uid, uid::text, 'email',
        jsonb_build_object('sub', uid::text, 'email', t.email, 'email_verified', true), now(), now(), now());
    else
      update auth.users set encrypted_password = extensions.crypt(t.password, extensions.gen_salt('bf', 10)) where id = uid;
    end if;

    update public.profiles set active = true, kyc_exempt = true, role = t.role::public.app_role,
           member_id = case when t.role = 'MEMBER' then 'DC-TEST' end
     where id = uid;
  end loop;
end $$;

-- Copy these now
select t.n as no, p.role, t.email, t.password from dc_test t join public.profiles p on p.email = t.email order by t.n;
