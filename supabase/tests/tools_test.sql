-- TEST ONLY. Runs the tool rules as each kind of person on a throwaway Postgres.
-- Usage (see supabase/tests/README.md):  psql -d scan -f 00_stub_auth.sql -f ../schema.sql -f ../005_pack_slips -f ../006_tools.sql -f tools_test.sql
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
create function t.outq(p text) returns integer language sql security definer as $$ select public._tool_out_qty((select id from public.tools where code = p)) $$;

-- ============ 1. only managers add tools ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('1a warehouse can''t add tools', $q$ select public.add_tool('Drill','Power','serial',null,1,t.get('loc')::uuid,null,null,null,null,null) $q$, 'Managers only');
select t.as_user('a0000000-0000-0000-0000-000000000002');
do $$ declare r jsonb; begin
  r := public.add_tool('Hilti drill','Power','serial','SN123',1,t.get('loc')::uuid,450,null,180,null,null);
  perform t.expect('1b auto ID', r->>'code' = 'T-0001', r->>'code');
  r := public.add_tool('Extension cord 50ft','Cords','bulk',null,10,t.get('loc')::uuid,30,null,null,null,null);
  perform t.expect('1c second ID', r->>'code' = 'T-0002', r->>'code');
  r := public.add_tool('Megger','Test','serial','M9',1,t.get('loc')::uuid,2000,null,365,current_date + 3,null);
end $$;
select t.expect_error('1d duplicate ID blocked', $q$ select public.add_tool('X','','serial',null,1,t.get('loc')::uuid,null,null,null,null,null,'t-0001') $q$, 'already used');
select t.as_root();
select t.expect('1e service date defaulted from interval', (select next_service from public.tools where code='T-0001') = current_date + 180);

-- ============ 2. serial check out / in ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
select public.checkout_tool('t-0001', 1, 'job', 'x', 'c-100', 'Pat Foreman', now() + interval '1 day', null);
select t.expect('2a serial out', t.outq('T-0001') = 1);
select t.expect_error('2b can''t check out twice', $q$ select public.checkout_tool('T-0001', 1, 'truck', 'Truck 12', null, null, null) $q$, 'Already checked out to C-100');
select t.expect_error('2c job needs a number', $q$ select public.checkout_tool('T-0003', 1, 'job', '', '', null, null) $q$, 'job number');
select t.expect_error('2d person needs a name', $q$ select public.checkout_tool('T-0003', 1, 'person', '', null, null, null) $q$, 'who or what');
select t.expect_error('2e unknown tool', $q$ select public.checkout_tool('T-9999', 1, 'truck', 'Truck 12', null, null, null) $q$, 'No tool');
select t.expect_error('2f direct table write blocked', $q$ update public.tools set status = 'retired' $q$, 'permission denied');
select public.return_tool('T-0001', null, 'needs_repair', 'chuck is loose');
select t.expect('2g returned', t.outq('T-0001') = 0);
select t.expect('2h needs_repair puts it in repair', t.tstatus('T-0001') = 'repair');
select t.expect_error('2i repair tools can''t go out', $q$ select public.checkout_tool('T-0001', 1, 'job', null, 'C-1', null, null) $q$, 'in repair');
select t.expect_error('2j can''t return what isn''t out', $q$ select public.return_tool('T-0003', null) $q$, 'isn''t checked out');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select public.log_service((select id from public.tools where code='T-0001'), 'new chuck', null);
select t.expect('2k service puts it back', t.tstatus('T-0001') = 'active');

-- ============ 3. bulk counts ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
select public.checkout_tool('T-0002', 4, 'job', null, 'C-200', null, null);
select public.checkout_tool('T-0002', 3, 'truck', 'Truck 12', null, null, null);
select t.expect('3a seven out', t.outq('T-0002') = 7);
select t.expect_error('3b can''t take more than available', $q$ select public.checkout_tool('T-0002', 4, 'person', 'Sam', null, null, null) $q$, 'Only 3 available');
select public.return_tool('T-0002', 2, 'ok', null);
select t.expect('3c partial return leaves five', t.outq('T-0002') = 5);
select t.expect('3d oldest checkout consumed first', (select sum(qty) from public.tool_checkouts where to_ref='C-200' and returned_at is null) = 2);
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('3e total can''t drop below out', $q$ select public.update_tool((select id from public.tools where code='T-0002'),'Cord','Cords',null,3,30,null,null,null,null) $q$, 'currently checked out');
select t.as_root();
select t.expect('3f closed history kept', (select count(*) from public.tool_checkouts where returned_at is not null and tool_id=(select id from public.tools where code='T-0002')) = 1);

-- ============ 4. loss, status, access ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
select public.checkout_tool('T-0003', 1, 'person', 'Sam Sparks', null, null, null);
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('4a can''t retire a tool that is out', $q$ select public.set_tool_status((select id from public.tools where code='T-0003'), 'retired') $q$, 'checked out');
select t.as_user('a0000000-0000-0000-0000-000000000004');
select public.return_tool('T-0003', null, 'lost', 'left on site');
select t.expect('4b lost retires it', t.tstatus('T-0003') = 'retired');
select t.as_user('a0000000-0000-0000-0000-000000000005');
select t.expect('4c no-location user sees no tools', (select count(*) from public.tools) = 0);
select t.expect_error('4d ...and can''t check out', $q$ select public.checkout_tool('T-0002', 1, 'job', null, 'C-1', null, null) $q$, 'access');
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect('4e staff can read tools and history', (select count(*) from public.tools) = 3 and (select count(*) from public.tool_checkouts) >= 4);

select t.as_root();
\echo
\echo ===== RESULTS =====
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t.results;
select name, detail from t.results where not ok order by name;
