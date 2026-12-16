-- Carr & Duff Material Scanner: per-person TAB access and DASHBOARD view (migration 007).
-- Run AFTER schema.sql and 005_pack_slips.sql. Safe to run twice. Run it in the TEST project first.
--
-- profiles.tabs      : the tabs this person sees. NULL means "the role's default" (everything except Dashboard).
-- profiles.dash_view : which Dashboard view they get: full, slips, stock or crib. NULL means full.
-- This HIDES things in the app. It does not change what the database lets an approved person read.
-- Team and Help are not listed here: Team stays Admin-only and Help is always visible.

alter table public.profiles add column if not exists tabs text[];
alter table public.profiles add column if not exists dash_view text;
alter table public.invites  add column if not exists tabs text[];
alter table public.invites  add column if not exists dash_view text;
alter table public.invites  add column if not exists can_dashboard boolean not null default false;

create or replace function public._valid_access(p_tabs text[], p_view text) returns void
language plpgsql immutable as $$
begin
  if p_tabs is not null and exists (
    select 1 from unnest(p_tabs) t where t not in ('dash','scan','stock','jobs','tools','load','history','counts')) then
    raise exception 'Unknown tab in the list.';
  end if;
  if p_view is not null and p_view not in ('full','slips','stock','crib') then
    raise exception 'Unknown dashboard view.';
  end if;
end $$;

-- Admin: set what a person sees. p_tabs = NULL puts them back on the role default.
create or replace function public.set_access(p_user uuid, p_tabs text[], p_view text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  perform public._valid_access(p_tabs, p_view);
  update public.profiles set
    tabs = p_tabs,
    dash_view = nullif(p_view, 'full'),
    can_dashboard = case when p_tabs is null then can_dashboard else ('dash' = any(p_tabs)) end
  where id = p_user;
end $$;

-- Admin: same settings for someone who hasn't signed up yet (applied when they do).
create or replace function public.set_invite_access(p_email text, p_tabs text[], p_view text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  perform public._valid_access(p_tabs, p_view);
  update public.invites set tabs = p_tabs, dash_view = nullif(p_view, 'full'),
    can_dashboard = case when p_tabs is null then false else ('dash' = any(p_tabs)) end
  where email = lower(trim(p_email));
end $$;

-- New sign-ups carry their invite's access settings across.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare inv public.invites;
begin
  if lower(new.email) not like '%@carrduff.com' then
    raise exception 'Only @carrduff.com email addresses can sign up.';
  end if;
  select * into inv from public.invites where email = lower(new.email);
  insert into public.profiles (id, email, name, role, tabs, dash_view, can_dashboard)
  values (
    new.id, lower(new.email),
    coalesce(nullif(inv.name, ''), nullif(new.raw_user_meta_data->>'name', ''), split_part(new.email, '@', 1)),
    case when lower(new.email) = 'pkramm@carrduff.com' then 'admin' else coalesce(inv.role, 'pending') end,
    inv.tabs, inv.dash_view, coalesce(inv.can_dashboard, false)
  );
  if inv.email is not null then
    insert into public.user_locations (user_id, location_id)
    select new.id, l.id from public.locations l where l.id = any(inv.location_ids);
    delete from public.invites where email = inv.email;
  end if;
  return new;
end $$;

revoke all on function public._valid_access(text[], text), public.set_access(uuid, text[], text),
  public.set_invite_access(text, text[], text) from public, anon, authenticated;
grant execute on function public.set_access(uuid, text[], text), public.set_invite_access(text, text[], text) to authenticated;
