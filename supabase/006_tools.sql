-- Carr & Duff Material Scanner: TOOLS (migration 006). Run AFTER schema.sql and 005_pack_slips.sql.
-- Safe to run twice. Run it in the TEST project first.
--
-- Two kinds of tool:
--   serial = one tool with its own ID and barcode (a drill, a meter). Only one person can have it at a time.
--   bulk   = a count of the same thing (ladders, extension cords). Several can be out at once.
-- A tool can be checked out to a JOB, a TRUCK or a PERSON. Staff scan it out and back in on the phone;
-- managers add and edit tools and see usage on the website. Like slips, the tables are read-only to the app:
-- every change goes through a function below that checks who you are first.

create sequence if not exists public.tool_seq;

create table if not exists public.tools (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,                       -- barcode, e.g. T-0001
  name text not null,
  category text,
  kind text not null default 'serial' check (kind in ('serial','bulk')),
  serial_no text,
  qty_total integer not null default 1 check (qty_total >= 1),
  home_location uuid not null references public.locations(id),
  status text not null default 'active' check (status in ('active','repair','retired')),
  cost numeric(10,2),
  bought_on date,
  service_every_days integer check (service_every_days is null or service_every_days > 0),
  next_service date,
  note text,
  created_at timestamptz not null default now(),
  created_by_name text
);
create index if not exists tools_home_idx on public.tools (home_location);

create table if not exists public.tool_checkouts (
  id uuid primary key default gen_random_uuid(),
  tool_id uuid not null references public.tools(id) on delete cascade,
  qty integer not null default 1 check (qty >= 1),
  to_type text not null check (to_type in ('job','truck','person')),
  to_ref text not null,                            -- job number, truck name or person name
  job text,
  foreman text,
  out_at timestamptz not null default now(),
  out_by uuid references auth.users(id) on delete set null,
  out_by_name text not null,
  due_at timestamptz,
  note text,
  returned_at timestamptz,
  returned_by uuid references auth.users(id) on delete set null,
  returned_by_name text,
  condition_in text check (condition_in in ('ok','needs_repair','lost')),
  return_note text,
  slip_id uuid references public.pack_slips(id) on delete set null   -- used later when tools ride on a pack slip
);
create index if not exists tool_co_tool_idx on public.tool_checkouts (tool_id, out_at desc);
create index if not exists tool_co_open_idx on public.tool_checkouts (tool_id) where returned_at is null;
create index if not exists tool_co_job_idx on public.tool_checkouts (job);

create table if not exists public.tool_events (
  id uuid primary key default gen_random_uuid(),
  tool_id uuid not null references public.tools(id) on delete cascade,
  ts timestamptz not null default now(),
  user_id uuid references auth.users(id) on delete set null,
  user_name text not null,
  event text not null,
  detail text
);
create index if not exists tool_ev_idx on public.tool_events (tool_id, ts desc);

-- ============ row level security: read only ============
alter table public.tools          enable row level security;
alter table public.tool_checkouts enable row level security;
alter table public.tool_events    enable row level security;
revoke all on public.tools, public.tool_checkouts, public.tool_events from anon;
revoke insert, update, delete on public.tools, public.tool_checkouts, public.tool_events from authenticated;
grant select on public.tools, public.tool_checkouts, public.tool_events to authenticated;
drop policy if exists tools_read    on public.tools;
drop policy if exists tool_co_read  on public.tool_checkouts;
drop policy if exists tool_ev_read  on public.tool_events;
create policy tools_read   on public.tools for select to authenticated using (public.can_access(home_location));
create policy tool_co_read on public.tool_checkouts for select to authenticated using (
  exists (select 1 from public.tools t where t.id = tool_id and public.can_access(t.home_location)));
create policy tool_ev_read on public.tool_events for select to authenticated using (
  exists (select 1 from public.tools t where t.id = tool_id and public.can_access(t.home_location)));

-- ============ helpers ============
create or replace function public._tool_ev(p_tool uuid, p_event text, p_detail text) returns void
language sql security definer set search_path = public as $$
  insert into public.tool_events (tool_id, user_id, user_name, event, detail)
  values (p_tool, auth.uid(), coalesce(public.my_name(), 'Unknown'), p_event, p_detail)
$$;

create or replace function public._tool_out_qty(p_tool uuid) returns integer
language sql stable security definer set search_path = public as $$
  select coalesce(sum(qty), 0)::int from public.tool_checkouts where tool_id = p_tool and returned_at is null
$$;

-- ============ managers: add / edit / status / service ============
create or replace function public.add_tool(
  p_name text, p_category text, p_kind text, p_serial text, p_qty integer, p_location uuid,
  p_cost numeric, p_bought date, p_service_days integer, p_next_service date, p_note text, p_code text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c text := upper(trim(coalesce(p_code, ''))); tid uuid; k text := coalesce(nullif(p_kind, ''), 'serial');
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  perform public.assert_loc(p_location);
  if nullif(trim(coalesce(p_name, '')), '') is null then raise exception 'Enter a tool name.'; end if;
  if k not in ('serial','bulk') then raise exception 'Bad tool type.'; end if;
  if c = '' then c := 'T-' || lpad(nextval('public.tool_seq')::text, 4, '0'); end if;
  if exists (select 1 from public.tools where code = c) then raise exception 'That tool ID is already used.'; end if;
  insert into public.tools (code, name, category, kind, serial_no, qty_total, home_location, cost, bought_on,
                            service_every_days, next_service, note, created_by_name)
  values (c, trim(p_name), nullif(trim(coalesce(p_category, '')), ''), k, nullif(trim(coalesce(p_serial, '')), ''),
          case when k = 'serial' then 1 else greatest(1, coalesce(p_qty, 1)) end, p_location, p_cost, p_bought,
          p_service_days,
          coalesce(p_next_service, case when p_service_days is not null then current_date + p_service_days end),
          nullif(trim(coalesce(p_note, '')), ''), public.my_name())
  returning id into tid;
  perform public._tool_ev(tid, 'added', c || ' ' || trim(p_name));
  return jsonb_build_object('id', tid, 'code', c);
end $$;

create or replace function public.update_tool(
  p_id uuid, p_name text, p_category text, p_serial text, p_qty integer,
  p_cost numeric, p_bought date, p_service_days integer, p_next_service date, p_note text
) returns void
language plpgsql security definer set search_path = public as $$
declare t public.tools%rowtype;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  select * into t from public.tools where id = p_id;
  if not found then raise exception 'Tool not found.'; end if;
  perform public.assert_loc(t.home_location);
  if nullif(trim(coalesce(p_name, '')), '') is null then raise exception 'Enter a tool name.'; end if;
  if t.kind = 'bulk' and coalesce(p_qty, 0) < public._tool_out_qty(p_id) then
    raise exception 'Total can''t be lower than the % currently checked out.', public._tool_out_qty(p_id);
  end if;
  update public.tools set name = trim(p_name), category = nullif(trim(coalesce(p_category, '')), ''),
    serial_no = nullif(trim(coalesce(p_serial, '')), ''),
    qty_total = case when t.kind = 'bulk' then greatest(1, coalesce(p_qty, t.qty_total)) else 1 end,
    cost = p_cost, bought_on = p_bought, service_every_days = p_service_days, next_service = p_next_service,
    note = nullif(trim(coalesce(p_note, '')), '')
  where id = p_id;
  perform public._tool_ev(p_id, 'edited', null);
end $$;

create or replace function public.set_tool_status(p_id uuid, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare t public.tools%rowtype;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  if p_status not in ('active','repair','retired') then raise exception 'Bad status.'; end if;
  select * into t from public.tools where id = p_id;
  if not found then raise exception 'Tool not found.'; end if;
  perform public.assert_loc(t.home_location);
  if p_status <> 'active' and public._tool_out_qty(p_id) > 0 and t.kind = 'serial' then
    raise exception 'That tool is checked out. Return it first.';
  end if;
  update public.tools set status = p_status where id = p_id;
  perform public._tool_ev(p_id, 'status ' || p_status, p_note);
end $$;

create or replace function public.log_service(p_id uuid, p_note text, p_next date default null) returns void
language plpgsql security definer set search_path = public as $$
declare t public.tools%rowtype;
begin
  if not public.is_manager() then raise exception 'Managers only.'; end if;
  select * into t from public.tools where id = p_id;
  if not found then raise exception 'Tool not found.'; end if;
  perform public.assert_loc(t.home_location);
  update public.tools set next_service = coalesce(p_next, case when t.service_every_days is not null then current_date + t.service_every_days end),
                         status = case when status = 'repair' then 'active' else status end
  where id = p_id;
  perform public._tool_ev(p_id, 'serviced', p_note);
end $$;

-- ============ staff: scan out and back in ============
create or replace function public.checkout_tool(
  p_code text, p_qty integer, p_to_type text, p_to_ref text, p_job text, p_foreman text, p_due timestamptz, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.tools%rowtype; q integer := greatest(1, coalesce(p_qty, 1)); j text := upper(trim(coalesce(p_job, '')));
        ref text := trim(coalesce(p_to_ref, '')); cid uuid; who text;
begin
  if public.my_role() is null then raise exception 'Your account is not approved yet.'; end if;
  select * into t from public.tools where code = upper(trim(coalesce(p_code, '')));
  if not found then raise exception 'No tool with that ID.'; end if;
  perform public.assert_loc(t.home_location);
  if t.status = 'repair' then raise exception 'That tool is in repair. It can''t be checked out.'; end if;
  if t.status = 'retired' then raise exception 'That tool is retired.'; end if;
  if p_to_type not in ('job','truck','person') then raise exception 'Choose job, truck or person.'; end if;
  if p_to_type = 'job' then
    if j = '' then raise exception 'Enter the job number.'; end if;
    ref := j;
  elsif ref = '' then raise exception 'Choose who or what it is going to.';
  end if;
  if t.kind = 'serial' then
    q := 1;
    select to_ref into who from public.tool_checkouts where tool_id = t.id and returned_at is null limit 1;
    if found then raise exception 'Already checked out to %. Scan it back in first.', who; end if;
  elsif q > t.qty_total - public._tool_out_qty(t.id) then
    raise exception 'Only % available.', t.qty_total - public._tool_out_qty(t.id);
  end if;
  insert into public.tool_checkouts (tool_id, qty, to_type, to_ref, job, foreman, out_by, out_by_name, due_at, note)
  values (t.id, q, p_to_type, ref, case when p_to_type = 'job' then j else nullif(j, '') end,
          nullif(trim(coalesce(p_foreman, '')), ''), auth.uid(), coalesce(public.my_name(), 'Unknown'), p_due,
          nullif(trim(coalesce(p_note, '')), ''))
  returning id into cid;
  return jsonb_build_object('id', cid, 'code', t.code, 'name', t.name, 'qty', q, 'to', ref);
end $$;

-- Return by tool ID (serial: the one open checkout; bulk: p_qty, oldest checkouts first).
create or replace function public.return_tool(p_code text, p_qty integer, p_condition text default 'ok', p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.tools%rowtype; left_q integer; r record; take integer; done integer := 0; cond text := coalesce(nullif(p_condition, ''), 'ok');
begin
  if public.my_role() is null then raise exception 'Your account is not approved yet.'; end if;
  if cond not in ('ok','needs_repair','lost') then raise exception 'Bad condition.'; end if;
  select * into t from public.tools where code = upper(trim(coalesce(p_code, '')));
  if not found then raise exception 'No tool with that ID.'; end if;
  perform public.assert_loc(t.home_location);
  if public._tool_out_qty(t.id) = 0 then raise exception 'That tool isn''t checked out.'; end if;
  left_q := case when t.kind = 'serial' then 1 else least(greatest(1, coalesce(p_qty, public._tool_out_qty(t.id))), public._tool_out_qty(t.id)) end;
  for r in select * from public.tool_checkouts where tool_id = t.id and returned_at is null order by out_at, id loop
    exit when left_q <= 0;
    take := least(r.qty, left_q);
    if take = r.qty then
      update public.tool_checkouts set returned_at = now(), returned_by = auth.uid(), returned_by_name = coalesce(public.my_name(), 'Unknown'),
        condition_in = cond, return_note = nullif(trim(coalesce(p_note, '')), '') where id = r.id;
    else
      update public.tool_checkouts set qty = qty - take where id = r.id;
      insert into public.tool_checkouts (tool_id, qty, to_type, to_ref, job, foreman, out_at, out_by, out_by_name, due_at, note,
                                         returned_at, returned_by, returned_by_name, condition_in, return_note)
      values (r.tool_id, take, r.to_type, r.to_ref, r.job, r.foreman, r.out_at, r.out_by, r.out_by_name, r.due_at, r.note,
              now(), auth.uid(), coalesce(public.my_name(), 'Unknown'), cond, nullif(trim(coalesce(p_note, '')), ''));
    end if;
    left_q := left_q - take; done := done + take;
  end loop;
  if cond = 'needs_repair' then
    if t.kind = 'serial' then update public.tools set status = 'repair' where id = t.id; end if;
    perform public._tool_ev(t.id, 'needs repair', p_note);
  elsif cond = 'lost' then
    if t.kind = 'serial' then update public.tools set status = 'retired' where id = t.id; end if;
    perform public._tool_ev(t.id, 'reported lost', p_note);
  end if;
  return jsonb_build_object('code', t.code, 'name', t.name, 'qty', done, 'condition', cond);
end $$;

-- ============ permissions ============
revoke all on function
  public._tool_ev(uuid, text, text), public._tool_out_qty(uuid),
  public.add_tool(text, text, text, text, integer, uuid, numeric, date, integer, date, text, text),
  public.update_tool(uuid, text, text, text, integer, numeric, date, integer, date, text),
  public.set_tool_status(uuid, text, text), public.log_service(uuid, text, date),
  public.checkout_tool(text, integer, text, text, text, text, timestamptz, text),
  public.return_tool(text, integer, text, text)
from public, anon, authenticated;
grant execute on function
  public.add_tool(text, text, text, text, integer, uuid, numeric, date, integer, date, text, text),
  public.update_tool(uuid, text, text, text, integer, numeric, date, integer, date, text),
  public.set_tool_status(uuid, text, text), public.log_service(uuid, text, date),
  public.checkout_tool(text, integer, text, text, text, text, timestamptz, text),
  public.return_tool(text, integer, text, text)
to authenticated;

do $$ begin
  begin alter publication supabase_realtime add table public.tools;          exception when others then null; end;
  begin alter publication supabase_realtime add table public.tool_checkouts; exception when others then null; end;
end $$;
