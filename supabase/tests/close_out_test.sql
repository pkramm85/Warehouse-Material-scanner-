-- TEST ONLY. Closing out loaded slips as Completed, and Admin reopen (012).
-- Usage: psql -d scan -f 00_stub_auth.sql -f ../schema.sql -f ../005_pack_slips.sql -f ../012_close_out.sql -f close_out_test.sql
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

-- three slips: s1 and s2 fully loaded by wh1, s3 sent out short (override pending)
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ declare r jsonb; k text; begin
  foreach k in array array['s1','s2','s3'] loop
    r := public.create_slip(t.get('loc')::uuid, 'C-' || k, '[{"code":"MAT-A","qty":1}]'::jsonb, 2, now() + interval '1 day', 'Pat', '1 Main', null, null);
    perform t.set(k, r->>'id'); perform t.set(k || 'no', r->>'slip_no');
  end loop;
end $$;
select t.as_user('a0000000-0000-0000-0000-000000000002');
select public.approve_slip(t.get(k)::uuid, t.get('t12')::uuid) from unnest(array['s1','s2','s3']) k;
select t.expect_error('1a approved (not loaded) slip can''t be closed',
  $q$ select public.complete_slips(array[t.get('s1')::uuid]) $q$, 'Only loaded');
select t.as_user('a0000000-0000-0000-0000-000000000004');
select public.scan_box(t.get(k || 'no') || '-' || b) from unnest(array['s1','s2']) k, generate_series(1, 2) b;
select t.as_user('a0000000-0000-0000-0000-000000000002');
select public.scan_box(t.get('s3no') || '-1');
select public.override_load(t.get('s3')::uuid, 'second piece tomorrow');

select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('1b warehouse can''t close out', $q$ select public.complete_slips(array[t.get('s1')::uuid]) $q$, 'Managers only');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('1c pending override can''t be closed', $q$ select public.complete_slips(array[t.get('s3')::uuid]) $q$, 'Admin has to approve');
select t.expect_error('1d all or nothing (s1 + pending s3)', $q$ select public.complete_slips(array[t.get('s1')::uuid, t.get('s3')::uuid]) $q$, 'Admin has to approve');
select t.as_root();
select t.expect('1e s1 still loaded after the failed batch', t.status('s1') = 'loaded');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect('2a two slips closed at once', public.complete_slips(array[t.get('s1')::uuid, t.get('s2')::uuid]) = 2);
select t.as_root();
select t.expect('2b s1 completed', t.status('s1') = 'completed');
select t.expect('2c who and when saved', (select completed_by_name is not null and completed_at is not null from public.pack_slips where id = t.get('s1')::uuid));
select t.expect('2d loaded by remembered', (select loaded_by_name from public.pack_slips where id = t.get('s1')::uuid) is not null,
  (select coalesce(loaded_by_name, 'null') from public.pack_slips where id = t.get('s1')::uuid));
select t.expect('2e history logged', exists (select 1 from public.slip_events where slip_id = t.get('s1')::uuid and event = 'completed'));
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('2f can''t close twice', $q$ select public.complete_slips(array[t.get('s1')::uuid]) $q$, 'completed');
select t.expect('2g reprint still allowed after close out', public.log_print(t.get('s1')::uuid, 'labels') >= 0);

-- admin approves the override, then it can be closed
select t.as_user('a0000000-0000-0000-0000-000000000001');
select public.review_override(t.get('s3')::uuid, true, null);
select t.as_user('a0000000-0000-0000-0000-000000000003');
select t.expect('3a approved override can be closed', public.complete_slips(array[t.get('s3')::uuid]) = 1);

-- reopen
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('4a manager can''t reopen', $q$ select public.reopen_slip(t.get('s1')::uuid, 'oops') $q$, 'Admins only');
select t.as_user('a0000000-0000-0000-0000-000000000001');
select t.expect_error('4b reopen needs a note', $q$ select public.reopen_slip(t.get('s1')::uuid, ' ') $q$, 'note');
select public.reopen_slip(t.get('s1')::uuid, 'closed by mistake');
select t.as_root();
select t.expect('4c reopened to loaded', t.status('s1') = 'loaded');
select t.expect('4d completed fields cleared', (select completed_at is null from public.pack_slips where id = t.get('s1')::uuid));
select t.as_user('a0000000-0000-0000-0000-000000000001');
select t.expect('5a dashboard loaded today counts closed-out slips', (public.dashboard_summary(null) -> 'slips' ->> 'loaded_today')::int = 3,
  public.dashboard_summary(null) -> 'slips' ->> 'loaded_today');

select t.as_root();
\echo
\echo ===== RESULTS =====
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t.results;
select name, detail from t.results where not ok order by name;
