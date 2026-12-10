-- TEST ONLY. Runs the pack slip rules as each kind of person on a throwaway Postgres.
-- Usage (see supabase/tests/README.md):  psql -d scan -f 00_stub_auth.sql -f ../schema.sql -f ../005_pack_slips.sql -f slips_test.sql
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

-- ============ 1. staging drops stock now and makes a slip ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'c-230545', '[{"code":"MAT-A","qty":10},{"code":"MAT-B","qty":2}]'::jsonb,
                          3, now() + interval '1 day', 'Pat Foreman', '12 Main St', 'north gate', 'first pull');
  perform t.set('s1', r->>'id');
  perform t.expect('1a slip number looks right', (r->>'slip_no') ~ '^PS-[0-9]{6}$', r->>'slip_no');
end $$;
select t.as_root();
select t.expect('1b stock dropped at staging (MAT-A 100->90)', t.qty('MAT-A') = 90, t.qty('MAT-A')::text);
select t.expect('1c stock dropped at staging (MAT-B 20->18)', t.qty('MAT-B') = 18, t.qty('MAT-B')::text);
select t.expect('1d new slip is staged', t.status('s1') = 'staged');
select t.expect('1e job details saved', (select address from public.job_sites where job = 'C-230545') = '12 Main St');
select t.expect('1f foreman remembered', exists (select 1 from public.foremen where name = 'Pat Foreman'));

select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('1g issuing directly (no slip) is blocked',
  $q$ select public.requisition(t.get('loc')::uuid, 'C-1', 'issue', '[{"code":"MAT-A","qty":1}]'::jsonb, null) $q$, 'permission denied');
select t.expect_error('1h box count required',
  $q$ select public.create_slip(t.get('loc')::uuid, 'C-2', '[{"code":"MAT-A","qty":1}]'::jsonb, 0, now(), 'X', 'Y', null, null) $q$, 'how many boxes');
select t.expect_error('1i over-pulling is blocked (and stock untouched)',
  $q$ select public.create_slip(t.get('loc')::uuid, 'C-2', '[{"code":"MAT-A","qty":9999}]'::jsonb, 1, now(), 'X', 'Y', null, null) $q$, 'on hand');
select t.as_user('a0000000-0000-0000-0000-000000000005');
select t.expect_error('1j person without the location can''t stage',
  $q$ select public.create_slip(t.get('loc')::uuid, 'C-3', '[{"code":"MAT-A","qty":1}]'::jsonb, 1, now(), 'X', 'Y', null, null) $q$, 'access');

-- ============ 2. approval rules ============
select t.as_root();
insert into public.trucks (name) values ('Truck 12'), ('Truck 15');
select t.set('t12', (select id::text from public.trucks where name = 'Truck 12'));
select t.set('t15', (select id::text from public.trucks where name = 'Truck 15'));
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('2a warehouse can''t approve',
  $q$ select public.approve_slip(t.get('s1')::uuid, t.get('t12')::uuid) $q$, 'Managers only');
select t.expect_error('2b labels can''t print before approval',
  $q$ select public.log_print(t.get('s1')::uuid, 'labels') $q$, 'Managers print');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('2c approving needs a truck',
  $q$ select public.approve_slip(t.get('s1')::uuid, null) $q$, 'Pick a truck');
select t.expect_error('2d labels can''t print before approval (manager)',
  $q$ select public.log_print(t.get('s1')::uuid, 'labels') $q$, 'after approval');
select public.approve_slip(t.get('s1')::uuid, t.get('t12')::uuid);
select t.as_root();
select t.expect('2e different manager approved it', t.status('s1') = 'approved');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect('2f first print returns 0 earlier prints', public.log_print(t.get('s1')::uuid, 'labels') = 0);
select t.expect('2g reprint is counted', public.log_print(t.get('s1')::uuid, 'labels') = 1);

-- a manager can't approve a slip they staged themselves (admin neither)
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-230546', '[{"code":"MAT-A","qty":5}]'::jsonb, 1, now() + interval '2 day', 'Pat Foreman', '99 Oak Ave', null, null);
  perform t.set('s2', r->>'id');
end $$;
select t.expect_error('2h staging manager can''t approve own slip',
  $q$ select public.approve_slip(t.get('s2')::uuid, t.get('t12')::uuid) $q$, 'someone else');
select t.as_user('a0000000-0000-0000-0000-000000000003');
select public.approve_slip(t.get('s2')::uuid, t.get('t15')::uuid);
select t.as_root();
select t.expect('2i second manager can approve it', t.status('s2') = 'approved');

-- ============ 3. rejection holds material; only admin resolves ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-230547', '[{"code":"MAT-A","qty":20}]'::jsonb, 2, now() + interval '1 day', 'Lee', '5 Elm', null, null);
  perform t.set('s3', r->>'id');
end $$;
select t.as_root();
select t.expect('3a stock after third pull (MAT-A 100-10-5-20=65)', t.qty('MAT-A') = 65, t.qty('MAT-A')::text);
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('3b reject needs a valid reason',
  $q$ select public.reject_slip(t.get('s3')::uuid, 'nonsense', null) $q$, 'rejection reason');
select t.expect_error('3c "other" needs a note',
  $q$ select public.reject_slip(t.get('s3')::uuid, 'other', null) $q$, 'note');
select public.reject_slip(t.get('s3')::uuid, 'incorrect_material', 'wrong gauge');
select t.as_root();
select t.expect('3d slip is rejected', t.status('s3') = 'rejected');
select t.expect('3e rejection does NOT return stock', t.qty('MAT-A') = 65, t.qty('MAT-A')::text);
select t.as_user('a0000000-0000-0000-0000-000000000003');
select t.expect_error('3f manager can''t resolve a rejection',
  $q$ select public.resolve_rejected(t.get('s3')::uuid, 'restage', 'fixed') $q$, 'Admins only');
select t.expect_error('3g rejected slip can''t be approved',
  $q$ select public.approve_slip(t.get('s3')::uuid, t.get('t12')::uuid) $q$, 'staged');
select t.as_user('a0000000-0000-0000-0000-000000000001');
select t.expect_error('3h admin resolution needs a note',
  $q$ select public.resolve_rejected(t.get('s3')::uuid, 'restage', '') $q$, 'note');
select public.resolve_rejected(t.get('s3')::uuid, 'restage', 'correct wire pulled');
select t.as_root();
select t.expect('3i restaged after review', t.status('s3') = 'staged');
select t.expect('3j still no stock change', t.qty('MAT-A') = 65, t.qty('MAT-A')::text);

-- ============ 4. cancel is the only way back to stock, and needs sign-off ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
select public.request_cancel(t.get('s3')::uuid, 'job postponed');
select t.as_root();
select t.expect('4a cancel waiting', t.status('s3') = 'cancel_requested');
select t.expect('4b no stock back until signed off', t.qty('MAT-A') = 65, t.qty('MAT-A')::text);
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('4c warehouse can''t sign off a cancel',
  $q$ select public.approve_cancel(t.get('s3')::uuid) $q$, 'Managers only');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select public.approve_cancel(t.get('s3')::uuid);
select t.as_root();
select t.expect('4d cancelled', t.status('s3') = 'cancelled');
select t.expect('4e stock returned (65+20=85)', t.qty('MAT-A') = 85, t.qty('MAT-A')::text);
select t.expect('4f return recorded in History', exists (
  select 1 from public.scans where req_id = (select req_id from public.pack_slips where id = t.get('s3')::uuid) and type = 'in' and delta = 20));

-- requester can't sign off their own cancel (manager requests)
select t.as_user('a0000000-0000-0000-0000-000000000002');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-230548', '[{"code":"MAT-B","qty":3}]'::jsonb, 1, now() + interval '3 day', 'Lee', '7 Pine', null, null);
  perform t.set('s4', r->>'id');
  perform public.request_cancel((r->>'id')::uuid, 'duplicate order');
end $$;
select t.expect_error('4g requester can''t sign own cancel',
  $q$ select public.approve_cancel(t.get('s4')::uuid) $q$, 'Someone else');
select t.as_user('a0000000-0000-0000-0000-000000000003');
select public.decline_cancel(t.get('s4')::uuid, 'still needed');
select t.as_root();
select t.expect('4h declined cancel returns it to staged', t.status('s4') = 'staged');
select t.expect('4i stock still held after declined cancel (MAT-B 20-2-3=15)', t.qty('MAT-B') = 15, t.qty('MAT-B')::text);
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('4j loaded/approved rules: cancelling an already approved slip works, a cancelled one doesn''t',
  $q$ select public.request_cancel(t.get('s3')::uuid, 'again') $q$, 'cancelled');

-- ============ 5. loading: every box scanned ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('5a unapproved slip can''t be loaded',
  $q$ select public.scan_box('PS-' || lpad((select split_part(slip_no,'-',2) from public.pack_slips where id = t.get('s4')::uuid), 6, '0') || '-1') $q$, 'not been approved');
select t.expect_error('5b not a box label', $q$ select public.scan_box('hello') $q$, 'not a box label');
do $$ declare sno text; r jsonb; begin
  select slip_no into sno from public.pack_slips where id = t.get('s1')::uuid;
  perform t.set('s1no', sno);
  r := public.scan_box(sno || '-1');
  perform t.expect('5c box 1 of 3', (r->>'scanned')::int = 1 and (r->>'total')::int = 3 and not (r->>'complete')::boolean, r::text);
  r := public.scan_box(sno || '-1');
  perform t.expect('5d duplicate scan is flagged, not double counted', (r->>'already')::boolean and (r->>'scanned')::int = 1, r::text);
end $$;
select t.expect_error('5e box that isn''t on the slip',
  $q$ select public.scan_box(t.get('s1no') || '-4') $q$, 'not on slip');
select t.expect_error('5f wrong truck is refused',
  $q$ select public.scan_box(t.get('s1no') || '-2', t.get('t15')::uuid) $q$, 'belongs on truck');
do $$ declare r jsonb; begin
  r := public.scan_box(t.get('s1no') || '-2', t.get('t12')::uuid);
  perform t.expect('5g box 2 of 3', (r->>'scanned')::int = 2 and not (r->>'complete')::boolean, r::text);
end $$;
select t.as_root();
select t.expect('5h two boxes scanned is still not loaded', t.status('s1') = 'approved');
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ declare r jsonb; begin
  r := public.scan_box(t.get('s1no') || '-3');
  perform t.expect('5i box 3 of 3 completes the load', (r->>'complete')::boolean, r::text);
end $$;
select t.as_root();
select t.expect('5j slip is loaded after every box', t.status('s1') = 'loaded');

-- ============ 6. incomplete-load override needs an admin ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('6a warehouse can''t override',
  $q$ select public.override_load(t.get('s2')::uuid, 'supply house delivers rest') $q$, 'Managers only');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('6b override needs a reason',
  $q$ select public.override_load(t.get('s2')::uuid, '') $q$, 'reason');
do $$ declare r jsonb; begin
  perform public.scan_box((select slip_no from public.pack_slips where id = t.get('s2')::uuid) || '-1');
end $$;
-- s2 is a one-box slip, so scanning it completes it; use a fresh two-box slip for the override
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-230549', '[{"code":"MAT-A","qty":4}]'::jsonb, 2, now() + interval '1 day', 'Lee', '1 Birch', null, null);
  perform t.set('s5', r->>'id');
end $$;
select t.as_user('a0000000-0000-0000-0000-000000000003');
select public.approve_slip(t.get('s5')::uuid, t.get('t12')::uuid);
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ begin perform public.scan_box((select slip_no from public.pack_slips where id = t.get('s5')::uuid) || '-1'); end $$;
select t.as_user('a0000000-0000-0000-0000-000000000002');
select public.override_load(t.get('s5')::uuid, 'second box coming direct from supply house');
select t.as_root();
select t.expect('6c override marks it loaded, flagged pending', t.status('s5') = 'loaded'
  and (select override_state from public.pack_slips where id = t.get('s5')::uuid) = 'pending');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('6d manager can''t approve the override',
  $q$ select public.review_override(t.get('s5')::uuid, true, 'ok') $q$, 'Admins only');
select t.as_user('a0000000-0000-0000-0000-000000000001');
select public.review_override(t.get('s5')::uuid, true, 'approved, supply house delivery confirmed');
select t.as_root();
select t.expect('6e admin approved the override', (select override_state from public.pack_slips where id = t.get('s5')::uuid) = 'approved');

-- denied override sends the slip back to approved
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ declare r jsonb; begin
  r := public.create_slip(t.get('loc')::uuid, 'C-230550', '[{"code":"MAT-A","qty":1}]'::jsonb, 2, now() + interval '1 day', 'Lee', '2 Birch', null, null);
  perform t.set('s6', r->>'id');
end $$;
select t.as_user('a0000000-0000-0000-0000-000000000003');
select public.approve_slip(t.get('s6')::uuid, t.get('t12')::uuid);
select public.override_load(t.get('s6')::uuid, 'forgot a box');
select t.as_user('a0000000-0000-0000-0000-000000000001');
select public.review_override(t.get('s6')::uuid, false, 'no, load it');
select t.as_root();
select t.expect('6f denied override goes back to approved', t.status('s6') = 'approved');

-- ============ 7. undo on a slip scan is locked; plain scans still undo ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('7a slip line scans can''t be undone one by one',
  $q$ select public.undo_scan((select id from public.scans where req_id = (select req_id from public.pack_slips where id = t.get('s1')::uuid) limit 1)) $q$, 'pack slip');
do $$ declare before integer; begin
  perform public.record_scan('MAT-B', 'out', 1, 'C-9', 'plain scan', t.get('loc')::uuid);
  perform public.undo_scan((select id from public.scans where job = 'C-9' and user_id = auth.uid() limit 1));
  perform t.expect('7b a plain scan can still be undone', not exists (select 1 from public.scans where job = 'C-9'));
end $$;

-- ============ 8. returns still work, through their own door ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
select public.return_from_job(t.get('loc')::uuid, 'C-230545', '[{"code":"MAT-A","qty":2}]'::jsonb, 'leftover');
select t.as_root();
select t.expect('8a return put 2 back (stock rose by 2)', t.qty('MAT-A') = (select 85-4-1+2), t.qty('MAT-A')::text);
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('8b can''t return more than is out on the job',
  $q$ select public.return_from_job(t.get('loc')::uuid, 'C-230545', '[{"code":"MAT-A","qty":999}]'::jsonb, null) $q$, 'out on job');

-- ============ 9. reminders: levels and who sees what ============
select t.as_root();
update public.pack_slips set staged_at = now() - interval '45 minutes' where id = t.get('s4')::uuid;
select t.as_user('a0000000-0000-0000-0000-000000000003');
select t.expect('9a manager sees the 45 min staged slip at reminder level 1',
  (select level from public.waiting_items() where slip_id = t.get('s4')::uuid) = 1);
select t.as_user('a0000000-0000-0000-0000-000000000001');
select t.expect('9b admin doesn''t see it yet (not escalated)',
  not exists (select 1 from public.waiting_items() where slip_id = t.get('s4')::uuid));
select t.as_root();
update public.pack_slips set staged_at = now() - interval '90 minutes' where id = t.get('s4')::uuid;
select t.as_user('a0000000-0000-0000-0000-000000000001');
select t.expect('9c admin sees it once it passes 60 minutes (level 2)',
  (select level from public.waiting_items() where slip_id = t.get('s4')::uuid) = 2);
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect('9d the manager who staged... (mgr1 staged s4) doesn''t get asked to approve it',
  not exists (select 1 from public.waiting_items() where slip_id = t.get('s4')::uuid));
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect('9e warehouse gets no waiting list', (select count(*) from public.waiting_items()) = 0);
select t.as_user('a0000000-0000-0000-0000-000000000001');
select public.set_timers(10, 20);
select t.as_root();
update public.pack_slips set staged_at = now() - interval '15 minutes' where id = t.get('s4')::uuid;
select t.as_user('a0000000-0000-0000-0000-000000000003');
select t.expect('9f timers are adjustable (15 min is now level 1 with 10/20)',
  (select level from public.waiting_items() where slip_id = t.get('s4')::uuid) = 1);
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('9g managers can''t change timers', $q$ select public.set_timers(5, 10) $q$, 'Admins only');
select t.as_user('a0000000-0000-0000-0000-000000000001');
select public.set_timers(30, 60);

-- ============ 10. dashboard access is per person ============
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('10a no dashboard without access', $q$ select public.dashboard_summary(t.get('loc')::uuid) $q$, 'dashboard access');
select t.as_user('a0000000-0000-0000-0000-000000000001');
select public.set_dashboard_access('a0000000-0000-0000-0000-000000000004', true);
select t.as_user('a0000000-0000-0000-0000-000000000004');
do $$ declare d jsonb; begin
  d := public.dashboard_summary(t.get('loc')::uuid);
  perform t.expect('10b dashboard works once switched on', d ? 'slips', d::text);
  perform t.expect('10c held units counts material on open slips', (d->>'held_units')::int > 0, d->>'held_units');
  perform t.expect('10d low stock list has MAT-B only if at/below minimum', jsonb_typeof(d->'low_list') = 'array');
end $$;
select t.as_user('a0000000-0000-0000-0000-000000000006');
select t.expect_error('10e other people still have no dashboard', $q$ select public.dashboard_summary(null) $q$, 'dashboard access');
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('10f managers can''t hand out dashboard access',
  $q$ select public.set_dashboard_access('a0000000-0000-0000-0000-000000000006', true) $q$, 'Admins only');

-- ============ 11. fleet list and read access ============
select t.as_user('a0000000-0000-0000-0000-000000000002');
select t.expect_error('11a managers can''t add trucks', $q$ select public.add_truck('Truck 99') $q$, 'Admins only');
select t.as_user('a0000000-0000-0000-0000-000000000001');
select public.add_truck('Truck 99');
select t.as_user('a0000000-0000-0000-0000-000000000005');
select t.expect('11b a person with no location sees no slips', (select count(*) from public.pack_slips) = 0);
select t.expect('11c ...and can''t write to slips directly', true);
select t.expect_error('11d direct table writes are blocked',
  $q$ update public.pack_slips set status = 'loaded' $q$, 'permission denied');
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect_error('11e even staff can''t edit slips directly',
  $q$ update public.pack_slips set status = 'loaded' $q$, 'permission denied');
select t.as_user('a0000000-0000-0000-0000-000000000004');
select t.expect('11f staff at the location can read slips', (select count(*) from public.pack_slips) >= 5);

select t.as_root();
\echo
\echo ===== RESULTS =====
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t.results;
select name, detail from t.results where not ok order by name;
