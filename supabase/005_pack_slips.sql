-- Carr & Duff Material Scanner: pack slips, sign-off, box scans, trucks, job details, dashboard (migration 005).
-- Run AFTER schema.sql (or 002 to 004). Safe to run more than once.
--
-- What this adds (Spec v2):
--   * Issuing material to a job now creates a PACK SLIP (PS-000123). Stock still drops immediately.
--   * Slip life: staged -> approved (a DIFFERENT manager, with a truck) -> loaded (every box scanned).
--   * Rejected slips keep their material held; only an admin can resolve them.
--   * Cancelling is the only way material returns to stock, and it needs a second person's sign-off.
--   * A manager can sign off an incomplete load with a reason; an admin must approve that override.
--   * Saved job details (address, notes, foreman), a fleet list of trucks, per-person dashboard access,
--     and 30/60 minute reminder timers.
-- Every rule below is enforced here in the database, not just in the app.

create sequence if not exists public.slip_seq;

-- ============ people: dashboard access ============
alter table public.profiles add column if not exists can_dashboard boolean not null default false;

-- ============ settings (reminder timers) ============
create table if not exists public.settings (
  key text primary key,
  int_value integer not null
);
insert into public.settings (key, int_value) values ('remind_minutes', 30), ('escalate_minutes', 60)
  on conflict (key) do nothing;

-- ============ fleet, foremen, saved job details ============
create table if not exists public.trucks (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.foremen (
  name text primary key
);

create table if not exists public.job_sites (
  job text primary key,
  address text,
  notes text,
  foreman text,
  updated_at timestamptz not null default now(),
  updated_by text
);

-- ============ pack slips ============
create table if not exists public.pack_slips (
  id uuid primary key default gen_random_uuid(),
  slip_no text not null unique default ('PS-' || lpad(nextval('public.slip_seq')::text, 6, '0')),
  req_id uuid not null unique,
  location_id uuid not null references public.locations(id),
  job text not null,
  foreman text,
  address text,
  site_notes text,
  needed_by timestamptz not null,
  box_count integer not null check (box_count between 1 and 99),
  note text,
  status text not null default 'staged'
    check (status in ('staged','approved','loaded','rejected','cancel_requested','cancelled')),
  status_before_cancel text,
  staged_by uuid references auth.users(id) on delete set null,
  staged_by_name text not null,
  staged_at timestamptz not null default now(),
  approved_by uuid references auth.users(id) on delete set null,
  approved_by_name text,
  approved_at timestamptz,
  truck_id uuid references public.trucks(id),
  truck_name text,
  loaded_at timestamptz,
  reject_reason text,
  reject_note text,
  rejected_by_name text,
  rejected_at timestamptz,
  review_note text,
  reviewed_by_name text,
  reviewed_at timestamptz,
  cancel_reason text,
  cancel_requested_by uuid references auth.users(id) on delete set null,
  cancel_requested_by_name text,
  cancel_requested_at timestamptz,
  cancelled_by_name text,
  cancelled_at timestamptz,
  override_state text check (override_state in ('pending','approved','denied')),
  override_reason text,
  override_by uuid references auth.users(id) on delete set null,
  override_by_name text,
  override_at timestamptz,
  override_review_by_name text,
  override_review_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists pack_slips_loc_idx on public.pack_slips (location_id, status);
create index if not exists pack_slips_job_idx on public.pack_slips (job);

create table if not exists public.slip_boxes (
  slip_id uuid not null references public.pack_slips(id) on delete cascade,
  box_no integer not null check (box_no >= 1),
  scanned_at timestamptz not null default now(),
  scanned_by uuid references auth.users(id) on delete set null,
  scanned_by_name text not null,
  truck_name text,
  primary key (slip_id, box_no)
);

create table if not exists public.slip_events (
  id uuid primary key default gen_random_uuid(),
  slip_id uuid not null references public.pack_slips(id) on delete cascade,
  ts timestamptz not null default now(),
  user_id uuid references auth.users(id) on delete set null,
  user_name text not null,
  event text not null,
  detail text
);
create index if not exists slip_events_slip_idx on public.slip_events (slip_id, ts);

-- ============ row level security: read only; changes go through the functions below ============
alter table public.settings    enable row level security;
alter table public.trucks      enable row level security;
alter table public.foremen     enable row level security;
alter table public.job_sites   enable row level security;
alter table public.pack_slips  enable row level security;
alter table public.slip_boxes  enable row level security;
alter table public.slip_events enable row level security;

revoke all on public.settings, public.trucks, public.foremen, public.job_sites,
              public.pack_slips, public.slip_boxes, public.slip_events from anon;
revoke insert, update, delete on public.settings, public.trucks, public.foremen, public.job_sites,
              public.pack_slips, public.slip_boxes, public.slip_events from authenticated;
grant select on public.settings, public.trucks, public.foremen, public.job_sites,
                public.pack_slips, public.slip_boxes, public.slip_events to authenticated;

drop policy if exists settings_read    on public.settings;
drop policy if exists trucks_read      on public.trucks;
drop policy if exists foremen_read     on public.foremen;
drop policy if exists job_sites_read   on public.job_sites;
drop policy if exists pack_slips_read  on public.pack_slips;
drop policy if exists slip_boxes_read  on public.slip_boxes;
drop policy if exists slip_events_read on public.slip_events;

create policy settings_read   on public.settings   for select to authenticated using (public.my_role() is not null);
create policy trucks_read     on public.trucks     for select to authenticated using (public.my_role() is not null);
create policy foremen_read    on public.foremen    for select to authenticated using (public.my_role() is not null);
create policy job_sites_read  on public.job_sites  for select to authenticated using (public.my_role() is not null);
create policy pack_slips_read on public.pack_slips for select to authenticated using (public.can_access(location_id));
create policy slip_boxes_read on public.slip_boxes for select to authenticated using (
  exists (select 1 from public.pack_slips s where s.id = slip_id and public.can_access(s.location_id)));
create policy slip_events_read on public.slip_events for select to authenticated using (
  exists (select 1 from public.pack_slips s where s.id = slip_id and public.can_access(s.location_id)));

-- ============ small helpers ============
create or replace function public.my_name() returns text
language sql stable security definer set search_path = public as $$
  select name from public.profiles where id = auth.uid()
$$;

create or replace function public.can_see_dashboard() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    public.is_admin()
    or (public.my_role() is not null and (select p.can_dashboard from public.profiles p where p.id = auth.uid())),
    false)
$$;

-- Internal: write a line to a slip's history. Not callable from the app.
create or replace function public.slip_log(p_slip uuid, p_event text, p_detail text) returns void
language sql security definer set search_path = public as $$
  insert into public.slip_events (slip_id, user_id, user_name, event, detail)
  values (p_slip, auth.uid(), coalesce(public.my_name(), 'unknown'), p_event, nullif(trim(p_detail), ''))
$$;

-- ============ admin: people, fleet, timers ============
create or replace function public.set_dashboard_access(p_user uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  update public.profiles set can_dashboard = coalesce(p_on, false) where id = p_user;
end $$;

create or replace function public.add_truck(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare tid uuid; n text := trim(coalesce(p_name, ''));
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if n = '' then raise exception 'Enter the truck name as it appears in Samsara.'; end if;
  insert into public.trucks (name) values (n)
  on conflict (name) do update set active = true
  returning id into tid;
  return tid;
end $$;

create or replace function public.update_truck(p_id uuid, p_name text, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if nullif(trim(p_name), '') is null then raise exception 'Enter the truck name.'; end if;
  update public.trucks set name = trim(p_name), active = coalesce(p_active, true) where id = p_id;
end $$;

create or replace function public.set_timers(p_remind integer, p_escalate integer) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if p_remind is null or p_escalate is null or p_remind < 1 or p_escalate <= p_remind then
    raise exception 'The escalation time must be longer than the reminder time.';
  end if;
  update public.settings set int_value = p_remind where key = 'remind_minutes';
  update public.settings set int_value = p_escalate where key = 'escalate_minutes';
end $$;

-- ============ saved job details ============
create or replace function public.save_job_details(p_job text, p_address text, p_notes text, p_foreman text) returns void
language plpgsql security definer set search_path = public as $$
declare j text := upper(trim(coalesce(p_job, ''))); f text := nullif(trim(coalesce(p_foreman, '')), '');
begin
  if public.my_role() is null then raise exception 'Your account is not approved yet.'; end if;
  if j = '' then raise exception 'Enter a job number.'; end if;
  insert into public.job_sites (job, address, notes, foreman, updated_by)
  values (j, nullif(trim(coalesce(p_address, '')), ''), nullif(trim(coalesce(p_notes, '')), ''), f, public.my_name())
  on conflict (job) do update set
    address = excluded.address,
    notes = excluded.notes,
    foreman = coalesce(excluded.foreman, public.job_sites.foreman),
    updated_at = now(), updated_by = excluded.updated_by;
  if f is not null then insert into public.foremen (name) values (f) on conflict do nothing; end if;
end $$;

-- ============ stage a slip (this replaces the plain "issue to job") ============
create or replace function public.create_slip(
  p_location uuid, p_job text, p_lines jsonb, p_box_count integer, p_needed_by timestamptz,
  p_foreman text, p_address text, p_site_notes text, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare j text := upper(trim(coalesce(p_job, ''))); rid uuid; sid uuid; sno text;
begin
  if public.my_role() is null then raise exception 'Your account is not approved yet.'; end if;
  perform public.assert_loc(p_location);
  if j = '' then raise exception 'Enter a job number.'; end if;
  if p_needed_by is null then raise exception 'Enter the needed-by date and time.'; end if;
  if p_box_count is null or p_box_count < 1 or p_box_count > 99 then raise exception 'Enter how many boxes (1 to 99).'; end if;
  if nullif(trim(coalesce(p_foreman, '')), '') is null then raise exception 'Enter the foreman.'; end if;
  if nullif(trim(coalesce(p_address, '')), '') is null then raise exception 'Enter the site address.'; end if;
  -- Takes the material out of stock right now, one line per material, tied together by rid.
  rid := public.requisition(p_location, j, 'issue', p_lines, p_note);
  perform public.save_job_details(j, p_address, p_site_notes, p_foreman);
  insert into public.pack_slips (req_id, location_id, job, foreman, address, site_notes, needed_by, box_count, note,
                                 staged_by, staged_by_name)
  values (rid, p_location, j, trim(p_foreman), trim(p_address), nullif(trim(coalesce(p_site_notes, '')), ''),
          p_needed_by, p_box_count, nullif(trim(coalesce(p_note, '')), ''), auth.uid(), public.my_name())
  returning id, slip_no into sid, sno;
  perform public.slip_log(sid, 'staged', p_box_count || ' box(es) for job ' || j);
  return jsonb_build_object('id', sid, 'slip_no', sno);
end $$;

-- Returns still work as before, but through their own door. Issuing now ONLY happens through create_slip.
create or replace function public.return_from_job(p_location uuid, p_job text, p_lines jsonb, p_note text default null) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  return public.requisition(p_location, p_job, 'return', p_lines, p_note);
end $$;
revoke execute on function public.requisition(uuid, text, text, jsonb, text) from authenticated;

-- ============ approve / reject ============
create or replace function public.approve_slip(p_slip uuid, p_truck uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips; t public.trucks;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status <> 'staged' then raise exception 'Only a staged slip can be approved (this one is %).', s.status; end if;
  if s.staged_by = auth.uid() then raise exception 'You staged this slip, so someone else has to approve it.'; end if;
  select * into t from public.trucks where id = p_truck and active;
  if not found then raise exception 'Pick a truck from the fleet list.'; end if;
  update public.pack_slips set status = 'approved', approved_by = auth.uid(), approved_by_name = public.my_name(),
    approved_at = now(), truck_id = t.id, truck_name = t.name where id = p_slip;
  perform public.slip_log(p_slip, 'approved', 'truck ' || t.name);
end $$;

create or replace function public.reject_slip(p_slip uuid, p_reason text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  if p_reason not in ('incorrect_material','wrong_quantity','damaged','missing_job_details','other') then
    raise exception 'Pick a rejection reason.';
  end if;
  if p_reason = 'other' and nullif(trim(coalesce(p_note, '')), '') is null then
    raise exception 'Add a note explaining the rejection.';
  end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status <> 'staged' then raise exception 'Only a staged slip can be rejected (this one is %).', s.status; end if;
  -- The material stays held: nothing goes back to stock. An admin has to review it.
  update public.pack_slips set status = 'rejected', reject_reason = p_reason, reject_note = nullif(trim(coalesce(p_note, '')), ''),
    rejected_by_name = public.my_name(), rejected_at = now() where id = p_slip;
  perform public.slip_log(p_slip, 'rejected', p_reason || coalesce(' - ' || nullif(trim(p_note), ''), ''));
end $$;

-- Admin review of a rejected slip: send it back to staged once fixed, or start a cancel.
create or replace function public.resolve_rejected(p_slip uuid, p_action text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if p_action not in ('restage', 'cancel') then raise exception 'Pick restage or cancel.'; end if;
  if nullif(trim(coalesce(p_note, '')), '') is null then raise exception 'Add a note about the resolution.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  if s.status <> 'rejected' then raise exception 'Only a rejected slip can be reviewed (this one is %).', s.status; end if;
  if p_action = 'restage' then
    update public.pack_slips set status = 'staged', staged_at = now(), review_note = trim(p_note),
      reviewed_by_name = public.my_name(), reviewed_at = now() where id = p_slip;
  else
    -- Cancelling still needs a manager's sign-off before the material goes back to stock.
    update public.pack_slips set status = 'cancel_requested', status_before_cancel = 'rejected',
      cancel_reason = trim(p_note), cancel_requested_by = auth.uid(), cancel_requested_by_name = public.my_name(),
      cancel_requested_at = now(), review_note = trim(p_note), reviewed_by_name = public.my_name(), reviewed_at = now()
    where id = p_slip;
  end if;
  perform public.slip_log(p_slip, 'review_' || p_action, p_note);
end $$;

-- ============ cancel: the only road back to stock ============
create or replace function public.request_cancel(p_slip uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips;
begin
  if public.my_role() is null then raise exception 'Your account is not approved yet.'; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Enter a reason for cancelling.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status not in ('staged', 'approved') then raise exception 'A % slip can''t be cancelled this way.', s.status; end if;
  update public.pack_slips set status_before_cancel = s.status, status = 'cancel_requested', cancel_reason = trim(p_reason),
    cancel_requested_by = auth.uid(), cancel_requested_by_name = public.my_name(), cancel_requested_at = now()
  where id = p_slip;
  perform public.slip_log(p_slip, 'cancel_requested', p_reason);
end $$;

create or replace function public.decline_cancel(p_slip uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status <> 'cancel_requested' then raise exception 'No cancel is waiting on this slip.'; end if;
  if s.cancel_requested_by = auth.uid() then raise exception 'Someone else has to answer your cancel request.'; end if;
  update public.pack_slips set status = coalesce(s.status_before_cancel, 'staged'), status_before_cancel = null,
    cancel_reason = null, cancel_requested_by = null, cancel_requested_by_name = null, cancel_requested_at = null,
    -- Restart the waiting clock for a slip that goes back to a waiting state.
    staged_at = case when coalesce(s.status_before_cancel, 'staged') = 'staged' then now() else s.staged_at end,
    rejected_at = case when s.status_before_cancel = 'rejected' then now() else s.rejected_at end
  where id = p_slip;
  perform public.slip_log(p_slip, 'cancel_declined', p_note);
end $$;

create or replace function public.approve_cancel(p_slip uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips; l record; st public.stock; uname text := public.my_name(); lname text;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status <> 'cancel_requested' then raise exception 'No cancel is waiting on this slip.'; end if;
  if s.cancel_requested_by = auth.uid() then raise exception 'Someone else has to sign off your cancel request.'; end if;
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
  update public.pack_slips set status = 'cancelled', cancelled_by_name = uname, cancelled_at = now() where id = p_slip;
  perform public.slip_log(p_slip, 'cancelled', 'material returned to stock');
end $$;

-- ============ printing (logged; labels and the slip only exist once approved) ============
create or replace function public.log_print(p_slip uuid, p_kind text) returns integer
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips; prior integer;
begin
  if not public.is_manager() then raise exception 'Managers print the labels and slip.'; end if;
  if p_kind not in ('labels', 'slip') then raise exception 'Bad print type.'; end if;
  select * into s from public.pack_slips where id = p_slip;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status not in ('approved', 'loaded') then raise exception 'Labels and the pack slip print after approval.'; end if;
  select count(*) into prior from public.slip_events where slip_id = p_slip and event = 'printed_' || p_kind;
  perform public.slip_log(p_slip, 'printed_' || p_kind, case when prior > 0 then 'reprint' else 'first print' end);
  return prior;
end $$;

-- ============ loading: scan every box ============
-- Box labels carry a barcode like PS-000123-2 (slip number, then box number).
create or replace function public.scan_box(p_code text, p_truck uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m text[]; s public.pack_slips; bn integer; cnt integer; t public.trucks; fresh boolean;
begin
  if public.my_role() is null then raise exception 'Your account is not approved yet.'; end if;
  m := regexp_match(upper(trim(coalesce(p_code, ''))), '^(PS-[0-9]+)-([0-9]+)$');
  if m is null then raise exception 'That is not a box label.'; end if;
  bn := m[2]::integer;
  select * into s from public.pack_slips where slip_no = m[1] for update;
  if not found then raise exception 'No slip % found.', m[1]; end if;
  perform public.assert_loc(s.location_id);
  if bn < 1 or bn > s.box_count then raise exception 'Box % is not on slip % (it has % boxes).', bn, s.slip_no, s.box_count; end if;
  if s.status = 'staged' then raise exception 'Slip % has not been approved yet.', s.slip_no; end if;
  if s.status = 'loaded' then raise exception 'Slip % is already loaded.', s.slip_no; end if;
  if s.status <> 'approved' then raise exception 'Slip % is % and can''t be loaded.', s.slip_no, s.status; end if;
  if p_truck is not null and s.truck_id is distinct from p_truck then
    select * into t from public.trucks where id = p_truck;
    raise exception 'Slip % belongs on truck %, not %.', s.slip_no, s.truck_name, coalesce(t.name, 'that truck');
  end if;
  insert into public.slip_boxes (slip_id, box_no, scanned_by, scanned_by_name, truck_name)
  values (s.id, bn, auth.uid(), public.my_name(), s.truck_name) on conflict do nothing;
  get diagnostics cnt = row_count;
  fresh := cnt > 0;
  select count(*) into cnt from public.slip_boxes where slip_id = s.id;
  if cnt >= s.box_count then
    update public.pack_slips set status = 'loaded', loaded_at = now() where id = s.id;
    perform public.slip_log(s.id, 'loaded', 'all ' || s.box_count || ' boxes scanned');
  end if;
  return jsonb_build_object('slip_no', s.slip_no, 'job', s.job, 'box', bn, 'scanned', cnt, 'total', s.box_count,
                            'complete', cnt >= s.box_count, 'already', not fresh, 'truck', s.truck_name);
end $$;

-- Manager: mark an incomplete load as loaded with a written reason. Admin has to approve it.
create or replace function public.override_load(p_slip uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips; cnt integer;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Enter the reason this load is going out incomplete.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status <> 'approved' then raise exception 'Only an approved slip can go out as an override (this one is %).', s.status; end if;
  select count(*) into cnt from public.slip_boxes where slip_id = p_slip;
  if cnt >= s.box_count then raise exception 'Every box is already scanned.'; end if;
  update public.pack_slips set status = 'loaded', loaded_at = now(), override_state = 'pending', override_reason = trim(p_reason),
    override_by = auth.uid(), override_by_name = public.my_name(), override_at = now() where id = p_slip;
  perform public.slip_log(p_slip, 'override_requested', cnt || ' of ' || s.box_count || ' boxes: ' || p_reason);
end $$;

create or replace function public.review_override(p_slip uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  if s.status <> 'loaded' or s.override_state is distinct from 'pending' then raise exception 'No override is waiting on this slip.'; end if;
  if s.override_by = auth.uid() then raise exception 'Someone else has to review your override.'; end if;
  if p_approve then
    update public.pack_slips set override_state = 'approved', override_review_by_name = public.my_name(), override_review_at = now()
    where id = p_slip;
  else
    update public.pack_slips set status = 'approved', loaded_at = null, override_state = 'denied',
      override_review_by_name = public.my_name(), override_review_at = now() where id = p_slip;
  end if;
  perform public.slip_log(p_slip, case when p_approve then 'override_approved' else 'override_denied' end, p_note);
end $$;

-- ============ scans on a slip can no longer be undone one by one ============
create or replace function public.undo_scan(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.scans; r public.scans; cur integer; sno text;
begin
  select * into s from public.scans where id = p_id for update;
  if not found then raise exception 'Scan not found.'; end if;
  if s.req_id is not null then
    select slip_no into sno from public.pack_slips where req_id = s.req_id;
    if sno is not null then raise exception 'That scan is on pack slip %. Reject or cancel the slip instead.', sno; end if;
  end if;
  if not (public.is_manager()
          or (public.my_role() is not null and s.user_id = auth.uid() and s.ts > now() - interval '15 minutes')) then
    raise exception 'Only a manager can undo that scan.';
  end if;
  if not public.can_access(s.location_id) then raise exception 'You don''t have access to that location.'; end if;
  if s.type = 'transfer' and s.transfer_id is not null then
    for r in select * from public.scans where transfer_id = s.transfer_id order by location_id for update loop
      select qty into cur from public.stock where material_code = r.code and location_id = r.location_id for update;
      if r.delta > 0 and coalesce(cur, 0) < r.delta then
        raise exception 'Can''t undo: that stock has already moved on from %.', r.location_name;
      end if;
    end loop;
    for r in select * from public.scans where transfer_id = s.transfer_id loop
      update public.stock set qty = qty - r.delta, updated_at = now() where material_code = r.code and location_id = r.location_id;
    end loop;
    delete from public.scans where transfer_id = s.transfer_id;
  else
    update public.stock set qty = greatest(0, qty - s.delta), updated_at = now()
    where material_code = s.code and location_id = s.location_id;
    delete from public.scans where id = p_id;
  end if;
end $$;

-- ============ reminders and the dashboard ============
-- Internal: everything that is waiting on someone, with how long and how urgent. Not callable from the app.
create or replace function public._slip_waiting()
returns table (slip_id uuid, slip_no text, job text, location_id uuid, action text, handler text,
               waiting_since timestamptz, waiting_minutes integer, level integer, staged_by uuid, cancel_requested_by uuid)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare r integer; e integer;
begin
  select int_value into r from public.settings where key = 'remind_minutes';
  select int_value into e from public.settings where key = 'escalate_minutes';
  return query
  with w as (
    select s.id as sid, s.slip_no as sno, s.job as sjob, s.location_id as sloc,
      case s.status when 'staged' then 'Approve' when 'cancel_requested' then 'Sign off cancel'
                    when 'rejected' then 'Review rejection' else 'Approve override' end as act,
      case when s.status in ('staged', 'cancel_requested') then 'manager' else 'admin' end as hdl,
      case s.status when 'staged' then s.staged_at when 'cancel_requested' then s.cancel_requested_at
                    when 'rejected' then s.rejected_at else s.override_at end as since,
      s.staged_by as sb, s.cancel_requested_by as cb
    from public.pack_slips s
    where (s.status in ('staged', 'cancel_requested', 'rejected') or (s.status = 'loaded' and s.override_state = 'pending'))
      and public.can_access(s.location_id)
  ), x as (
    select w.*, floor(extract(epoch from (now() - w.since)) / 60)::integer as mins from w
  )
  select x.sid, x.sno, x.sjob, x.sloc, x.act, x.hdl, x.since, x.mins,
         case when x.mins >= e then 2 when x.mins >= r then 1 else 0 end, x.sb, x.cb
  from x order by x.since;
end $$;

-- Managers and admins: the "Waiting on you" list. Level 1 = reminder, level 2 = escalated.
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
    and not (w.action = 'Approve' and w.staged_by = auth.uid())
    and not (w.action = 'Sign off cancel' and w.cancel_requested_by = auth.uid())
  order by w.waiting_since;
end $$;

-- Dashboard numbers for people Admin has given access to. One location, or all the caller can reach.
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
    'loaded_today', count(*) filter (where status = 'loaded' and loaded_at >= date_trunc('day', now())),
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

-- ============ who may call what ============
revoke all on function
  public.my_name(), public.can_see_dashboard(), public.slip_log(uuid, text, text),
  public.set_dashboard_access(uuid, boolean), public.add_truck(text), public.update_truck(uuid, text, boolean),
  public.set_timers(integer, integer), public.save_job_details(text, text, text, text),
  public.create_slip(uuid, text, jsonb, integer, timestamptz, text, text, text, text),
  public.return_from_job(uuid, text, jsonb, text),
  public.approve_slip(uuid, uuid), public.reject_slip(uuid, text, text), public.resolve_rejected(uuid, text, text),
  public.request_cancel(uuid, text), public.decline_cancel(uuid, text), public.approve_cancel(uuid),
  public.log_print(uuid, text), public.scan_box(text, uuid), public.override_load(uuid, text),
  public.review_override(uuid, boolean, text), public.undo_scan(uuid),
  public._slip_waiting(), public.waiting_items(), public.dashboard_summary(uuid)
from public, anon, authenticated;

grant execute on function
  public.my_name(), public.can_see_dashboard(),
  public.set_dashboard_access(uuid, boolean), public.add_truck(text), public.update_truck(uuid, text, boolean),
  public.set_timers(integer, integer), public.save_job_details(text, text, text, text),
  public.create_slip(uuid, text, jsonb, integer, timestamptz, text, text, text, text),
  public.return_from_job(uuid, text, jsonb, text),
  public.approve_slip(uuid, uuid), public.reject_slip(uuid, text, text), public.resolve_rejected(uuid, text, text),
  public.request_cancel(uuid, text), public.decline_cancel(uuid, text), public.approve_cancel(uuid),
  public.log_print(uuid, text), public.scan_box(text, uuid), public.override_load(uuid, text),
  public.review_override(uuid, boolean, text), public.undo_scan(uuid),
  public.waiting_items(), public.dashboard_summary(uuid)
to authenticated;

-- Live updates for the slip screens and dashboard.
do $$ begin
  begin alter publication supabase_realtime add table public.pack_slips;  exception when others then null; end;
  begin alter publication supabase_realtime add table public.slip_boxes;  exception when others then null; end;
end $$;
