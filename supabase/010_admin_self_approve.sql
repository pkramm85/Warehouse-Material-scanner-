-- 010: Admin can approve or reject anything, including their own activity.
-- Managers still need a DIFFERENT person to approve their slip, sign off their cancel, or review their override.
-- Admins skip that check. When an Admin approves a slip they staged, the slip history says so.
-- Safe to run more than once. Paste the CONTENTS of this file into the Supabase SQL Editor and click Run.
-- Needs 005 and 008 to be run first.

-- ===== approve_slip (from 005_pack_slips.sql) =====
create or replace function public.approve_slip(p_slip uuid, p_truck uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips; t public.trucks;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status <> 'staged' then raise exception 'Only a staged slip can be approved (this one is %).', s.status; end if;
  if s.staged_by = auth.uid() and not public.is_admin() then raise exception 'You staged this slip, so someone else has to approve it.'; end if;
  select * into t from public.trucks where id = p_truck and active;
  if not found then raise exception 'Pick a truck from the fleet list.'; end if;
  update public.pack_slips set status = 'approved', approved_by = auth.uid(), approved_by_name = public.my_name(),
    approved_at = now(), truck_id = t.id, truck_name = t.name where id = p_slip;
  perform public.slip_log(p_slip, 'approved', 'truck ' || t.name
    || case when s.staged_by = auth.uid() then ' (Admin approved own slip)' else '' end);
end $$;

-- ===== decline_cancel (from 005_pack_slips.sql) =====
create or replace function public.decline_cancel(p_slip uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status <> 'cancel_requested' then raise exception 'No cancel is waiting on this slip.'; end if;
  if s.cancel_requested_by = auth.uid() and not public.is_admin() then raise exception 'Someone else has to answer your cancel request.'; end if;
  update public.pack_slips set status = coalesce(s.status_before_cancel, 'staged'), status_before_cancel = null,
    cancel_reason = null, cancel_requested_by = null, cancel_requested_by_name = null, cancel_requested_at = null,
    -- Restart the waiting clock for a slip that goes back to a waiting state.
    staged_at = case when coalesce(s.status_before_cancel, 'staged') = 'staged' then now() else s.staged_at end,
    rejected_at = case when s.status_before_cancel = 'rejected' then now() else s.rejected_at end
  where id = p_slip;
  perform public.slip_log(p_slip, 'cancel_declined', p_note);
end $$;

-- ===== approve_cancel (from 008_slip_tools.sql) =====
create or replace function public.approve_cancel(p_slip uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips; l record; st public.stock; uname text := public.my_name(); lname text; c record; k integer := 0;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status <> 'cancel_requested' then raise exception 'No cancel is waiting on this slip.'; end if;
  if s.cancel_requested_by = auth.uid() and not public.is_admin() then raise exception 'Someone else has to sign off your cancel request.'; end if;
  select name into lname from public.locations where id = s.location_id;
  for l in
    select code, min(name) as name, min(unit) as unit, -sum(delta) as qty
    from public.scans where req_id = s.req_id and location_id = s.location_id
    group by code having -sum(delta) > 0 order by code
  loop
    insert into public.stock (material_code, location_id) values (l.code, s.location_id) on conflict do nothing;
    select * into st from public.stock where material_code = l.code and location_id = s.location_id for update;
    update public.stock set qty = qty + l.qty, updated_at = now() where material_code = l.code and location_id = s.location_id;
    insert into public.scans (user_id, user_name, location_id, location_name, code, name, unit, type, delta, after_qty, job, note, req_id)
    values (auth.uid(), uname, s.location_id, lname, l.code, l.name, l.unit, 'in', l.qty, st.qty + l.qty, s.job,
            'Returned to stock: slip ' || s.slip_no || ' cancelled', s.req_id);
  end loop;
  for c in select * from public.tool_checkouts where slip_id = p_slip and returned_at is null loop
    update public.tool_checkouts set returned_at = now(), returned_by = auth.uid(), returned_by_name = coalesce(uname, 'Unknown'),
      condition_in = 'ok', return_note = 'Slip ' || s.slip_no || ' cancelled' where id = c.id;
    k := k + 1;
  end loop;
  update public.pack_slips set status = 'cancelled', cancelled_by_name = uname, cancelled_at = now() where id = p_slip;
  perform public.slip_log(p_slip, 'cancelled', 'material returned to stock' || case when k > 0 then ' and ' || k || ' tool(s) returned' else '' end);
end $$;

-- ===== review_override (from 005_pack_slips.sql) =====
create or replace function public.review_override(p_slip uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  if s.status <> 'loaded' or s.override_state is distinct from 'pending' then raise exception 'No override is waiting on this slip.'; end if;
  if s.override_by = auth.uid() and not public.is_admin() then raise exception 'Someone else has to review your override.'; end if;
  if p_approve then
    update public.pack_slips set override_state = 'approved', override_review_by_name = public.my_name(), override_review_at = now()
    where id = p_slip;
  else
    update public.pack_slips set status = 'approved', loaded_at = null, override_state = 'denied',
      override_review_by_name = public.my_name(), override_review_at = now() where id = p_slip;
  end if;
  perform public.slip_log(p_slip, case when p_approve then 'override_approved' else 'override_denied' end, p_note);
end $$;

-- ===== waiting_items (from 005_pack_slips.sql) =====
create or replace function public.waiting_items()
returns table (slip_id uuid, slip_no text, job text, location_id uuid, action text, handler text,
               waiting_since timestamptz, waiting_minutes integer, level integer)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not public.is_manager() then return; end if;
  return query
  select w.slip_id, w.slip_no, w.job, w.location_id, w.action, w.handler, w.waiting_since, w.waiting_minutes, w.level
  from public._slip_waiting() w
  where ((public.is_admin() and (w.handler = 'admin' or w.level >= 2))
         or (not public.is_admin() and w.handler = 'manager'))
    and (public.is_admin() or not (w.action = 'Approve' and w.staged_by = auth.uid()))
    and (public.is_admin() or not (w.action = 'Sign off cancel' and w.cancel_requested_by = auth.uid()))
  order by w.waiting_since;
end $$;

