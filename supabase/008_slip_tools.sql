-- 008: tools on a pack slip. Run AFTER 005 and 006.
-- A tool added to a slip is checked out to the job the moment the slip is staged (held for the job).
-- If the slip is cancelled (a second manager signs off), the tools come back automatically.
-- Everything happens in one step: if a tool is unavailable, the whole slip fails and nothing is taken.

create or replace function public.create_slip_with_tools(
  p_location uuid, p_job text, p_lines jsonb, p_box_count integer, p_needed_by timestamptz,
  p_foreman text, p_address text, p_site_notes text, p_note text, p_tools jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; sid uuid; t jsonb; co jsonb; n integer := 0;
begin
  if p_tools is not null and jsonb_typeof(p_tools) <> 'array' then raise exception 'Tools must be a list.'; end if;
  -- A slip needs at least material or a tool.
  if coalesce(jsonb_array_length(p_lines), 0) = 0 and coalesce(jsonb_array_length(p_tools), 0) = 0 then
    raise exception 'Add material or a tool to the slip.';
  end if;
  if coalesce(jsonb_array_length(p_lines), 0) = 0 then
    -- tools-only slip: no stock moves, so skip the material step
    perform public.assert_loc(p_location);
    if public.my_role() is null then raise exception 'Your account is not approved yet.'; end if;
    if nullif(trim(coalesce(p_job, '')), '') is null then raise exception 'Enter a job number.'; end if;
    if p_needed_by is null then raise exception 'Enter the needed-by date and time.'; end if;
    if p_box_count is null or p_box_count < 1 or p_box_count > 99 then raise exception 'Enter how many boxes (1 to 99).'; end if;
    if nullif(trim(coalesce(p_foreman, '')), '') is null then raise exception 'Enter the foreman.'; end if;
    if nullif(trim(coalesce(p_address, '')), '') is null then raise exception 'Enter the site address.'; end if;
    perform public.save_job_details(p_job, p_address, p_site_notes, p_foreman);
    insert into public.pack_slips (req_id, location_id, job, foreman, address, site_notes, needed_by, box_count, note, staged_by, staged_by_name)
    values (gen_random_uuid(), p_location, upper(trim(p_job)), trim(p_foreman), trim(p_address), nullif(trim(coalesce(p_site_notes, '')), ''),
            p_needed_by, p_box_count, nullif(trim(coalesce(p_note, '')), ''), auth.uid(), public.my_name())
    returning id into sid;
    perform public.slip_log(sid, 'staged', p_box_count || ' box(es) for job ' || upper(trim(p_job)));
    select jsonb_build_object('id', id, 'slip_no', slip_no) into r from public.pack_slips where id = sid;
  else
    r := public.create_slip(p_location, p_job, p_lines, p_box_count, p_needed_by, p_foreman, p_address, p_site_notes, p_note);
    sid := (r ->> 'id')::uuid;
  end if;
  for t in select * from jsonb_array_elements(coalesce(p_tools, '[]'::jsonb)) loop
    co := public.checkout_tool(t ->> 'code', coalesce((t ->> 'qty')::integer, 1), 'job', upper(trim(p_job)), upper(trim(p_job)),
                               p_foreman, p_needed_by, 'On slip ' || (r ->> 'slip_no'));
    update public.tool_checkouts set slip_id = sid where id = (co ->> 'id')::uuid;
    n := n + 1;
  end loop;
  if n > 0 then perform public.slip_log(sid, 'tools_added', n || ' tool(s) checked out to the job'); end if;
  return r;
end $$;

-- Cancel sign-off now also brings the slip's tools back (everything else is as in 005).
create or replace function public.approve_cancel(p_slip uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips; l record; st public.stock; uname text := public.my_name(); lname text; c record; k integer := 0;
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
  for c in select * from public.tool_checkouts where slip_id = p_slip and returned_at is null loop
    update public.tool_checkouts set returned_at = now(), returned_by = auth.uid(), returned_by_name = coalesce(uname, 'Unknown'),
      condition_in = 'ok', return_note = 'Slip ' || s.slip_no || ' cancelled' where id = c.id;
    k := k + 1;
  end loop;
  update public.pack_slips set status = 'cancelled', cancelled_by_name = uname, cancelled_at = now() where id = p_slip;
  perform public.slip_log(p_slip, 'cancelled', 'material returned to stock' || case when k > 0 then ' and ' || k || ' tool(s) returned' else '' end);
end $$;

revoke all on function public.create_slip_with_tools(uuid, text, jsonb, integer, timestamptz, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.create_slip_with_tools(uuid, text, jsonb, integer, timestamptz, text, text, text, text, jsonb) to authenticated;
