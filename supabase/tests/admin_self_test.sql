-- TEST ONLY. Admin can approve or reject their own activity (010). Managers still can't.
-- Usage: psql -d scan -f 00_stub_auth.sql -f ../schema.sql -f ../005_pack_slips.sql -f ../006_tools.sql -f ../008_slip_tools.sql -f ../010_admin_self_approve.sql -f admin_self_test.sql
\set ON_ERROR_STOP on
\pset pager off

drop schema if exists t cascade;
create schema t;
create table t.results (name text, ok boolean, detail text);
create table t.vars (k text primary key, v text);
grant usage on schema t to public;
grant all on all tables in schema t to public;

create function t.set(k text, v text) returns void language sql as $$
  insert into t.vars values (k, v) on conflict (k) do update set v = excluded.v $$;
create function t.get(k text) returns text language sql as $$ select v from t.vars where t.vars.k = $1 $$;
create function t.as_user(u uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', u::text, false); execute 'set role authenticated'; end $$;
create function t.as_root() returns void language plpgsql as $$ begin execute 'reset role'; end $$;
create function t.expect(p_label text, p_cond boolean, p_detail text default '') returns void language sql as $$
  insert into t.results values (p_label, coalesce(p_cond, false), p_detail) $$;
create function t.expect_error(p_label text, p_sql text, p_expect text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    insert into t.results values (p_label, false, 'expected an error containing [' || p_expect || '] but it succeeded');
  exception when others then
    insert into t.results values (p_label, sqlerrm ilike '%' || p_expect || '%', sqlerrm);
  end;
end $$;
-- Reads bypass row security so assertions see the truth.
create function t.qty(p_code text) returns integer language sql security definer as $$
  select qty from public.stock where material_code = p_code and location_id = t.get('loc')::uuid $$;
create function t.status(p_key text) returns text language sql security definer as $$
  select status from public.pack_slips where id = t.get(p_key)::uuid $$;
grant execute on all functions in schema t to public;

-- ============ people, location, materials, trucks ============
select t.as_root();
insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'admin@carrduff.com'),
  ('a0000000-0000-0000-0000-000000000002', 'mgr1@carrduff.com'),
  ('a0000000-0000-0000-0000-000000000003', 'mgr2@carrduff.com'),
  ('a0000000-0000-0000-0000-000000000004', 'wh1@carrduff.com'),
  ('a0000000-0000-0000-0000-000000000005', 'wh2@carrduff.com'),
  ('a0000000-0000-0000-0000-000000000006', 'wh3@carrduff.com');
update public.profiles set role = 'admin'     where email = 'admin@carrduff.com';
update public.profiles set role = 'manager'   where email in ('mgr1@carrduff.com', 'mgr2@carrduff.com');
update public.profiles set role = 'warehouse' where email in ('wh1@carrduff.com', 'wh2@carrduff.com', 'wh3@carrduff.com');
select t.set('loc', (select id::text from public.locations where name = '2100 Byberry'));
insert into public.user_locations (user_id, location_id)
  select p.id, t.get('loc')::uuid from public.profiles p where p.email in ('mgr1@carrduff.com','mgr2@carrduff.com','wh1@carrduff.com','wh3@carrduff.com');
-- wh2 deliberately has no location.
insert into public.materials (code, name, unit) values ('MAT-A', 'Wire', 'ft'), ('MAT-B', 'Box', 'pcs');
insert into public.stock (material_code, location_id, qty, min_qty) values
  ('MAT-A', t.get('loc')::uuid, 100, 0), ('MAT-B', t.get('loc')::uuid, 20, 5);
select t.set('wh1', 'a0000000-0000-0000-0000-000000000004');
select t.as_root();
insert into public.trucks (name) values ('Truck 12');
select t.set('t12', (select id::text from public.trucks where name = 'Truck 12'));

-- ============ 1. admin approves a slip they staged ============
select t.as_user('a0000000-0000-0000-0000-000000000001');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-900001', '[{"code":"MAT-A","qty":5}]'::jsonb, 1, now() + interval '1 day', 'Pat', '1 Main', null, null);
  perform t.set('a1', r->>'id');
end $$;
select public.approve_slip(t.get('a1')::uuid, t.get('t12')::uuid);
select t.as_root();
select t.expect('1a admin approved own slip', t.status('a1') = 'approved');
select t.expect('1b slip history says admin approved own slip', exists (
  select 1 from public.slip_events where slip_id = t.get('a1')::uuid and detail like '%Admin approved own slip%'));

-- ============ 2. a manager still can't approve their own ============
select t.as_user('a0000000-0000-0000-0000-000000000002');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-900002', '[{"code":"MAT-A","qty":5}]'::jsonb, 1, now() + interval '1 day', 'Pat', '1 Main', null, null);
  perform t.set('m1', r->>'id');
end $$;
select t.expect_error('2a manager still can''t approve own slip',
  $q$ select public.approve_slip(t.get('m1')::uuid, t.get('t12')::uuid) $q$, 'someone else');
select t.as_user('a0000000-0000-0000-0000-000000000003');
select public.approve_slip(t.get('m1')::uuid, t.get('t12')::uuid);
select t.as_root();
select t.expect('2b a different manager can', t.status('m1') = 'approved');
select t.expect('2c no admin note when someone else approves', not exists (
  select 1 from public.slip_events where slip_id = t.get('m1')::uuid and detail like '%Admin approved own%'));

-- ============ 3. admin rejects own slip ============
select t.as_user('a0000000-0000-0000-0000-000000000001');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-900003', '[{"code":"MAT-B","qty":1}]'::jsonb, 1, now() + interval '1 day', 'Pat', '1 Main', null, null);
  perform t.set('a2', r->>'id');
  perform public.reject_slip((r->>'id')::uuid, 'wrong_quantity', null);
end $$;
select t.as_root();
select t.expect('3a admin rejected own slip', t.status('a2') = 'rejected');

-- ============ 4. admin signs off their own cancel; manager still can't ============
select t.as_user('a0000000-0000-0000-0000-000000000001');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-900004', '[{"code":"MAT-A","qty":7}]'::jsonb, 1, now() + interval '1 day', 'Pat', '1 Main', null, null);
  perform t.set('a3', r->>'id');
  perform public.request_cancel((r->>'id')::uuid, 'test run');
  perform public.approve_cancel((r->>'id')::uuid);
end $$;
select t.as_root();
select t.expect('4a admin signed off own cancel', t.status('a3') = 'cancelled');
select t.expect('4b stock back (100-5-5=90)', t.qty('MAT-A') = 90, t.qty('MAT-A')::text);
select t.as_user('a0000000-0000-0000-0000-000000000002');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-900005', '[{"code":"MAT-A","qty":1}]'::jsonb, 1, now() + interval '1 day', 'Pat', '1 Main', null, null);
  perform t.set('m2', r->>'id');
  perform public.request_cancel((r->>'id')::uuid, 'test');
end $$;
select t.expect_error('4c manager still can''t sign own cancel',
  $q$ select public.approve_cancel(t.get('m2')::uuid) $q$, 'Someone else');
select t.expect_error('4d manager still can''t answer own cancel',
  $q$ select public.decline_cancel(t.get('m2')::uuid, 'no') $q$, 'Someone else');

-- ============ 5. admin reviews their own incomplete-load override ============
select t.as_user('a0000000-0000-0000-0000-000000000001');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-900006', '[{"code":"MAT-B","qty":1}]'::jsonb, 2, now() + interval '1 day', 'Pat', '1 Main', null, null);
  perform t.set('a4', r->>'id');
  perform public.approve_slip((r->>'id')::uuid, t.get('t12')::uuid);
  perform public.override_load((r->>'id')::uuid, 'second box next trip');
  perform public.review_override((r->>'id')::uuid, true, null);
end $$;
select t.as_root();
select t.expect('5a admin approved own override', (select override_state from public.pack_slips where id = t.get('a4')::uuid) = 'approved');

select t.as_root();
\echo
\echo ===== RESULTS =====
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t.results;
select name, detail from t.results where not ok order by name;
