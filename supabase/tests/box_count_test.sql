-- TEST ONLY. Changing the box (label) count on an approved slip (011).
-- Usage: psql -d scan -f 00_stub_auth.sql -f ../schema.sql -f ../005_pack_slips.sql -f ../011_box_count.sql -f box_count_test.sql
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
create function t.boxes(p_key text) returns integer language sql security definer as $$
  select box_count from public.pack_slips where id = t.get(p_key)::uuid $$;
grant execute on function t.boxes(text) to public;

-- staged by wh1 with 1 box
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-1', '[{"code":"MAT-A","qty":5}]'::jsonb, 1, now() + interval '1 day', 'Pat', '1 Main', null, null);
  perform t.set('s1', r->>'id'); perform t.set('s1no', r->>'slip_no');
end $$;
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('1a staged slip can''t change count', $q$ select public.set_box_count(t.get('s1')::uuid, 3) $q$, 'approved slip');
select public.approve_slip(t.get('s1')::uuid, t.get('t12')::uuid);
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('1b warehouse can''t change count', $q$ select public.set_box_count(t.get('s1')::uuid, 3) $q$, 'Managers only');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('1c 0 is refused', $q$ select public.set_box_count(t.get('s1')::uuid, 0) $q$, '1 to 99');
select public.set_box_count(t.get('s1')::uuid, 3);
select t.expect('1d box count now 3', t.boxes('s1') = 3);
select t.expect('1e change is in slip history', exists (select 1 from public.slip_events where slip_id = t.get('s1')::uuid and event = 'box_count_changed' and detail = 'labels from 1 to 3'));

-- loading uses the new count
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect('2a box 3 of 3 scans', (public.scan_box(t.get('s1no') || '-3') ->> 'total')::int = 3);
select t.expect('2b box 1 of 3 scans, not loaded yet', (public.scan_box(t.get('s1no') || '-1') ->> 'complete')::boolean = false);
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('2c can''t go below a scanned box number', $q$ select public.set_box_count(t.get('s1')::uuid, 2) $q$, 'already scanned');
-- 3 -> 3 does nothing; drop the scanned box 3 scenario: set a fresh slip to the scanned count
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-2', '[{"code":"MAT-B","qty":1}]'::jsonb, 3, now() + interval '1 day', 'Pat', '1 Main', null, null);
  perform t.set('s2', r->>'id'); perform t.set('s2no', r->>'slip_no');
end $$;
select t.as_user('a0000000-0000-0000-0000-000000000002');
select public.approve_slip(t.get('s2')::uuid, t.get('t12')::uuid);
select public.scan_box(t.get('s2no') || '-1');
select public.scan_box(t.get('s2no') || '-2');
select public.set_box_count(t.get('s2')::uuid, 2);
select t.as_root();
select t.expect('3a lowering to the scanned count marks it loaded', t.status('s2') = 'loaded');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('3b loaded slip can''t change count', $q$ select public.set_box_count(t.get('s2')::uuid, 4) $q$, 'approved slip');

select t.as_root();
\echo
\echo ===== RESULTS =====
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t.results;
select name, detail from t.results where not ok order by name;
