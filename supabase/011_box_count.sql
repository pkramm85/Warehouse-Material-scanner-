-- 011: Change how many labels an approved slip has, at print time.
-- Example: the slip was staged with 1 label, but the material needed 3 labels. Set it to 3 and
-- the labels print "1 of 3", "2 of 3", "3 of 3", and the Load tab expects 3 labels.
-- Managers and Admins only, approved slips only. Can't go below a label already scanned onto the truck.
-- Safe to run more than once. Paste the CONTENTS of this file into the Supabase SQL Editor and click Run.

create or replace function public.set_box_count(p_slip uuid, p_count integer) returns void
language plpgsql security definer set search_path = public as $$
declare s public.pack_slips; top integer; cnt integer;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  if p_count is null or p_count < 1 or p_count > 99 then raise exception 'Enter how many labels (1 to 99).'; end if;
  select * into s from public.pack_slips where id = p_slip for update;
  if not found then raise exception 'Slip not found.'; end if;
  perform public.assert_loc(s.location_id);
  if s.status <> 'approved' then raise exception 'The number of labels can only change on an approved slip (this one is %).', s.status; end if;
  if p_count = s.box_count then return; end if;
  select coalesce(max(box_no), 0), count(*) into top, cnt from public.slip_boxes where slip_id = p_slip;
  if p_count < top then raise exception 'Label % is already scanned onto the truck, so the number can''t go below %.', top, top; end if;
  update public.pack_slips set box_count = p_count where id = p_slip;
  perform public.slip_log(p_slip, 'box_count_changed', 'labels from ' || s.box_count || ' to ' || p_count);
  -- If every box is now scanned, the slip is loaded.
  if cnt >= p_count then
    update public.pack_slips set status = 'loaded', loaded_at = now() where id = p_slip;
    perform public.slip_log(p_slip, 'loaded', 'all ' || p_count || ' labels scanned');
  end if;
end $$;

revoke all on function public.set_box_count(uuid, integer) from public, anon;
grant execute on function public.set_box_count(uuid, integer) to authenticated;
