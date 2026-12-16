-- 009: a type for each truck (Pickup Truck, Bucket Truck, Reel Trailer...). Run after 005. Safe to run twice.
alter table public.trucks add column if not exists kind text;

drop function if exists public.add_truck(text);
create or replace function public.add_truck(p_name text, p_kind text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare tid uuid; n text := trim(coalesce(p_name, ''));
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if n = '' then raise exception 'Enter the truck name as it appears in Samsara.'; end if;
  insert into public.trucks (name, kind) values (n, nullif(trim(coalesce(p_kind, '')), ''))
  on conflict (name) do update set active = true, kind = coalesce(nullif(trim(coalesce(p_kind, '')), ''), public.trucks.kind)
  returning id into tid;
  return tid;
end $$;

drop function if exists public.update_truck(uuid, text, boolean);
create or replace function public.update_truck(p_id uuid, p_name text, p_active boolean, p_kind text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if nullif(trim(p_name), '') is null then raise exception 'Enter the truck name.'; end if;
  update public.trucks set name = trim(p_name), active = coalesce(p_active, true), kind = nullif(trim(coalesce(p_kind, '')), '') where id = p_id;
end $$;

revoke all on function public.add_truck(text, text), public.update_truck(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.add_truck(text, text), public.update_truck(uuid, text, boolean, text) to authenticated;
