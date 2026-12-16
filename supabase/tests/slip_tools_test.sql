-- TEST ONLY. Runs the tool rules as each kind of person on a throwaway Postgres.
-- Usage: see README. Needs 005, 006 and 008 applied.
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
select t.set('wh1', 'a0000000-0000-0000-0000-000000000004');
select t.as_root();
create function t.tstatus(p text) returns text language sql security definer as $$ select status from public.tools where code = p $$;
insert into public.materials (code, name, unit) values ('MAT-A', 'Wire', 'ft');
insert into public.stock (material_code, location_id, qty, min_qty) values ('MAT-A', t.get('loc')::uuid, 100, 0);
select t.as_root();
create function t.outq(p text) returns integer language sql security definer as $$ select public._tool_out_qty((select id from public.tools where code = p)) $$;
create function t.slip_tools(k text) returns integer language sql security definer as $$ select count(*)::integer from public.tool_checkouts where slip_id = t.get(k)::uuid and returned_at is null $$;
select t.as_user('a0000000-0000-0000-0000-000000000002');
select public.add_tool('Hilti drill','Power','serial','SN1',1,t.get('loc')::uuid,450,null,null,null,null);
select public.add_tool('Extension cord','Cords','bulk',null,10,t.get('loc')::uuid,30,null,null,null,null);
select public.add_tool('Megger','Test','serial','M9',1,t.get('loc')::uuid,2000,null,null,null,null);

-- 1. material + tools together, tools held for the job at staging
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ declare r jsonb; begin
  r := public.create_slip_with_tools(t.get('loc')::uuid, 'c-500', '[{"code":"MAT-A","qty":10}]'::jsonb, 2, now() + interval '1 day', 'Pat', '1 Main St', null, null,
        '[{"code":"T-0001","qty":1},{"code":"T-0002","qty":4}]'::jsonb);
  perform t.set('s1', r->>'id');
  perform t.expect('1a slip created', r->>'slip_no' like 'PS-%', r::text);
end $$;
select t.expect('1b stock dropped', (select qty from public.stock where material_code='MAT-A') = 90);
select t.expect('1c serial tool out', t.outq('T-0001') = 1);
select t.expect('1d bulk tool qty out', t.outq('T-0002') = 4);
select t.expect('1e tools tied to the slip', t.slip_tools('s1') = 2);
select t.expect('1f tools go to the job', (select bool_and(to_type = 'job' and to_ref = 'C-500') from public.tool_checkouts where slip_id = t.get('s1')::uuid));

-- 2. a bad tool fails the whole slip, nothing is taken
select t.expect_error('2a unavailable tool blocks the slip', $q$ select public.create_slip_with_tools(t.get('loc')::uuid, 'C-501', '[{"code":"MAT-A","qty":5}]'::jsonb, 1, now(), 'Pat', '2 Main', null, null, '[{"code":"T-0001","qty":1}]'::jsonb) $q$, 'Already checked out');
select t.expect('2b stock untouched by the failed slip', (select qty from public.stock where material_code='MAT-A') = 90);
select t.expect_error('2c bulk over quantity', $q$ select public.create_slip_with_tools(t.get('loc')::uuid, 'C-501', '[{"code":"MAT-A","qty":5}]'::jsonb, 1, now(), 'Pat', '2 Main', null, null, '[{"code":"T-0002","qty":7}]'::jsonb) $q$, 'Only 6');
select t.expect_error('2d empty slip', $q$ select public.create_slip_with_tools(t.get('loc')::uuid, 'C-501', '[]'::jsonb, 1, now(), 'Pat', '2 Main', null, null, '[]'::jsonb) $q$, 'material or a tool');

-- 3. tools-only slip
do $$ declare r jsonb; begin
  r := public.create_slip_with_tools(t.get('loc')::uuid, 'c-502', '[]'::jsonb, 1, now() + interval '1 day', 'Lee', '3 Main St', null, null, '[{"code":"T-0003","qty":1}]'::jsonb);
  perform t.set('s2', r->>'id');
end $$;
select t.expect('3a tools-only slip holds the tool', t.outq('T-0003') = 1 and t.slip_tools('s2') = 1);
select t.expect('3b no stock moved', (select qty from public.stock where material_code='MAT-A') = 90);
select t.expect_error('3c no tools-only for nobody', $q$ select public.create_slip_with_tools(t.get('loc')::uuid, 'C-9', '[]'::jsonb, 1, now(), 'Lee', '3 Main St', null, null, null) $q$, 'material or a tool');

-- 4. cancel needs a second manager, then returns stock AND tools
select t.as_user('a0000000-0000-0000-0000-000000000002');
select public.request_cancel(t.get('s1')::uuid, 'job postponed');
select t.expect('4a still held until sign-off', t.outq('T-0001') = 1 and t.outq('T-0002') = 4);
select t.expect_error('4b requester can''t sign off', $q$ select public.approve_cancel(t.get('s1')::uuid) $q$, 'Someone else');
select t.as_user('a0000000-0000-0000-0000-000000000003');
select public.approve_cancel(t.get('s1')::uuid);
select t.expect('4c stock back', (select qty from public.stock where material_code='MAT-A') = 100);
select t.expect('4d tools back', t.outq('T-0001') = 0 and t.outq('T-0002') = 0);
select t.expect('4e other slip tools untouched', t.outq('T-0003') = 1);
select t.expect('4f tools usable again', (select (public.checkout_tool('T-0001', 1, 'job', 'C-1', 'C-1', null, null))->>'code') = 'T-0001');

-- 5. plain create_slip still works
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect('5a plain slip', (public.create_slip(t.get('loc')::uuid, 'C-600', '[{"code":"MAT-A","qty":1}]'::jsonb, 1, now(), 'Pat', '9 Main', null, null))->>'slip_no' like 'PS-%');
select t.as_root();
\echo
\echo ===== RESULTS =====
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t.results;
select name, detail from t.results where not ok order by name;
