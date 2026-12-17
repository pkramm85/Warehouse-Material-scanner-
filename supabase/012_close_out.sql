-- 012: Close out loaded slips as Completed, and the end-of-day report.
-- Life of a slip is now: staged -> approved -> loaded -> completed.
--   * Managers and Admins close out loaded slips (one or many at once). Who and when are saved.
--   * A short load whose override is still waiting on the Admin can't be closed yet.
--   * Only an Admin can reopen a completed slip back to loaded. The slip history notes it.
--   * Completed slips are kept forever; the end-of-day report reads them by date.
-- Safe to run more than once. Paste the CONTENTS of this file into the Supabase SQL Editor and click Run.
-- Needs 005 first.

alter table public.pack_slips add column if not exists completed_at timestamptz;
alter table public.pack_slips add column if not exists completed_by uuid references auth.users(id) on delete set null;
alter table public.pack_slips add column if not exists completed_by_name text;
alter table public.pack_slips add column if not exists loaded_by_name text;

-- Allow the new status.
alter table public.pack_slips drop constraint if exists pack_slips_status_check;
alter table public.pack_slips add constraint pack_slips_status_check
  check (status in ('staged','approved','loaded','completed','rejected','cancel_requested','cancelled'));
create index if not exists pack_slips_completed_idx on public.pack_slips (location_id, completed_at);

-- Manager+: close out one or more loaded slips. All succeed or none do. Returns how many were closed.
create or replace function public.complete_slips(p_slips uuid[]) returns integer
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips; who text; n integer := 0;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  if p_slips is null or cardinality(p_slips) = 0 then raise exception 'Pick at least one slip to close out.'; end if;
  for s in select * from public.pack_slips where id = any(p_slips) order by slip_no for update loop
    perform public.assert_loc(s.location_id);
    if s.status <> 'loaded' then raise exception 'Slip % is % and can''t be closed out. Only loaded slips can.', s.slip_no, s.status; end if;
    if s.override_state = 'pending' then raise exception 'Slip % went out short. An Admin has to approve that before it can be closed out.', s.slip_no; end if;
    -- Remember who scanned it onto the truck, so the report doesn't need the scan rows.
    select string_agg(distinct scanned_by_name, ', ') into who from public.slip_boxes where slip_id = s.id;
    update public.pack_slips set status = 'completed', completed_at = now(), completed_by = auth.uid(),
      completed_by_name = public.my_name(), loaded_by_name = coalesce(who, s.override_by_name)
    where id = s.id;
    perform public.slip_log(s.id, 'completed', 'closed out');
    n := n + 1;
  end loop;
  if n <> cardinality(p_slips) then raise exception 'One of those slips wasn''t found. Reload and try again.'; end if;
  return n;
end $$;

-- Admin: undo a close out. The slip goes back to loaded.
create or replace function public.reopen_slip(p_slip uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if nullif(trim(coalesce(p_note, '')), '') is null then raise exception 'Add a note saying why it''s being reopened.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  if s.status <> 'completed' then raise exception 'Only a completed slip can be reopened (this one is %).', s.status; end if;
  update public.pack_slips set status = 'loaded', completed_at = null, completed_by = null, completed_by_name = null where id = p_slip;
  perform public.slip_log(p_slip, 'reopened', trim(p_note));
end $$;

-- Labels and the pack slip can still be reprinted after close out.
create or replace function public.log_print(p_slip uuid, p_kind text) returns integer
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips; prior integer;
begin
  if not public.is_manager() then raise exception 'Managers print the labels and slip.'; end if;
  if p_kind not in ('labels', 'slip') then raise exception 'Bad print type.'; end if;
  select * into s from public.pack_slips where id = p_slip;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status not in ('approved', 'loaded', 'completed') then raise exception 'Labels and the pack slip print after approval.'; end if;
  select count(*) into prior from public.slip_events where slip_id = p_slip and event = 'printed_' || p_kind;
  perform public.slip_log(p_slip, 'printed_' || p_kind, case when prior > 0 then 'reprint' else 'first print' end);
  return prior;
end $$;

-- Dashboard: "loaded today" still counts slips that were closed out today.
create or replace function public.dashboard_summary(p_location uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare res jsonb; low_list jsonb; pipe jsonb; wait jsonb; held integer; mats integer; lowc integer; outc integer;
begin
  if not public.can_see_dashboard() then raise exception 'You don''t have dashboard access.'; end if;
  if p_location is not null then perform public.assert_loc(p_location); end if;

  with m as (
    select mt.code, mt.name, mt.unit, coalesce(st.qty, 0) as qty, coalesce(st.min_qty, 0) as mn, l.id as loc
    from public.materials mt cross join public.locations l
    left join public.stock st on st.material_code = mt.code and st.location_id = l.id
    where l.active and public.can_access(l.id) and (p_location is null or l.id = p_location)
  )
  select count(*), count(*) filter (where mn > 0 and qty > 0 and qty <= mn), count(*) filter (where qty <= 0)
    into mats, lowc, outc from m;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into low_list from (
    select mt.code, mt.name, mt.unit, st.qty, st.min_qty as min, l.name as location
    from public.stock st join public.materials mt on mt.code = st.material_code join public.locations l on l.id = st.location_id
    where st.min_qty > 0 and st.qty <= st.min_qty and l.active and public.can_access(l.id) and (p_location is null or l.id = p_location)
    order by st.qty, mt.name limit 12) t;

  select jsonb_build_object(
    'staged',   count(*) filter (where status = 'staged'),
    'approved', count(*) filter (where status = 'approved'),
    'loaded_today', count(*) filter (where status in ('loaded', 'completed') and loaded_at >= date_trunc('day', now())),
    'rejected', count(*) filter (where status = 'rejected'),
    'cancel_waiting', count(*) filter (where status = 'cancel_requested'),
    'overrides_waiting', count(*) filter (where status = 'loaded' and override_state = 'pending'),
    'incomplete_loads', count(*) filter (where status = 'approved'
        and exists (select 1 from public.slip_boxes b where b.slip_id = pack_slips.id)))
    into pipe
  from public.pack_slips where public.can_access(location_id) and (p_location is null or location_id = p_location);

  select coalesce(sum(-sc.delta), 0)::integer into held
  from public.scans sc join public.pack_slips s on s.req_id = sc.req_id
  where sc.type = 'out' and s.status in ('staged', 'approved', 'rejected', 'cancel_requested')
    and public.can_access(s.location_id) and (p_location is null or s.location_id = p_location);

  select jsonb_build_object('reminders', count(*) filter (where level = 1), 'escalated', count(*) filter (where level = 2),
                            'total', count(*))
    into wait
  from public._slip_waiting() w where p_location is null or w.location_id = p_location;

  res := jsonb_build_object('materials', mats, 'low', lowc, 'out', outc, 'low_list', low_list,
                            'slips', pipe, 'held_units', held, 'waiting', wait);
  return res;
end $$;

revoke all on function public.complete_slips(uuid[]), public.reopen_slip(uuid, text) from public, anon;
grant execute on function public.complete_slips(uuid[]), public.reopen_slip(uuid, text) to authenticated;
