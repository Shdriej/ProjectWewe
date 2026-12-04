begin;

alter table public.bookings
  add column if not exists client_name text
  check (client_name is null or char_length(btrim(client_name)) between 1 and 80);

-- Legacy booking migration. Apply booking_downpayments.sql after this file.

do $$
begin
  if to_regclass('public.booking_payment_groups') is not null then
    raise exception 'This legacy migration must run before booking_downpayments.sql.';
  end if;
end;
$$;

create or replace function public.get_room_schedule(p_studio_id uuid, p_date date)
returns table (
  kind text,
  id uuid,
  room_id uuid,
  start_hour smallint,
  end_hour smallint,
  title text,
  act text,
  genre text,
  price numeric,
  mine boolean,
  can_cancel boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamp := now() at time zone 'Asia/Manila';
begin
  if not exists (select 1 from public.studios where studios.id = p_studio_id and singleton) then
    raise exception 'Studio not found.';
  end if;

  return query
  select
    'booking'::text, b.id, b.room_id, b.start_hour, b.end_hour,
    case
      when public.user_manages_studio(b.studio_id) and b.client_name is not null then b.client_name
      when b.user_id = (select auth.uid()) then 'You'
      else 'Booked'
    end::text,
    null::text, null::text, null::numeric,
    b.user_id = (select auth.uid()),
    (b.user_id = (select auth.uid()) or public.user_manages_studio(b.studio_id))
      and (b.booking_date > v_now::date or (b.booking_date = v_now::date and b.start_hour > extract(hour from v_now)))
  from public.bookings b
  where b.studio_id = p_studio_id and b.booking_date = p_date and b.status = 'confirmed'
  union all
  select
    'gig'::text, g.id, g.room_id, g.start_hour, g.end_hour, g.title, g.act, g.genre, g.price,
    false, false
  from public.gigs g
  where g.studio_id = p_studio_id and g.event_date = p_date;
end;
$$;

drop function if exists public.create_bookings(uuid, date[], smallint, smallint, text);

create or replace function public.create_bookings(
  p_room_id uuid,
  p_dates date[],
  p_start_hour smallint,
  p_end_hour smallint,
  p_notes text default '',
  p_client_name text default null
)
returns setof public.bookings
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_room public.rooms%rowtype;
  v_now timestamp := now() at time zone 'Asia/Manila';
  v_date date;
  v_date_count integer;
  v_unavailable text;
  v_client_name text;
  v_booking public.bookings%rowtype;
begin
  if v_user_id is null then raise exception 'Log in to continue.'; end if;
  if p_dates is null or cardinality(p_dates) = 0 then raise exception 'Select at least one date.'; end if;
  if cardinality(p_dates) > 91 then raise exception 'Select no more than 91 dates.'; end if;
  if exists (select 1 from unnest(p_dates) as selected(booking_date) where booking_date is null) then
    raise exception 'Selected dates cannot be empty.';
  end if;

  select count(distinct booking_date)
  into v_date_count
  from unnest(p_dates) as selected(booking_date);
  if v_date_count <> cardinality(p_dates) then raise exception 'Remove duplicate dates.'; end if;

  if p_start_hour < 9 or p_end_hour > 23 or p_end_hour <= p_start_hour then
    raise exception 'Choose a valid time between 09:00 and 23:00.';
  end if;
  if p_end_hour - p_start_hour > 8 then raise exception 'Bookings are limited to 8 hours.'; end if;
  if char_length(coalesce(p_notes, '')) > 300 then raise exception 'Notes must be 300 characters or fewer.'; end if;
  if char_length(coalesce(p_client_name, '')) > 80 then raise exception 'Client name must be 80 characters or fewer.'; end if;
  v_client_name := nullif(btrim(coalesce(p_client_name, '')), '');

  foreach v_date in array p_dates loop
    if v_date < v_now::date then raise exception 'A selected date has already passed.'; end if;
    if v_date > v_now::date + 90 then raise exception 'You can book up to 90 days ahead.'; end if;
    if v_date = v_now::date and p_start_hour <= extract(hour from v_now) then
      raise exception 'That time has already started.';
    end if;
  end loop;

  select * into v_room from public.rooms
  where id = p_room_id and is_active
  for update;
  if not found then raise exception 'Room not found or unavailable.'; end if;
  if not exists (select 1 from public.studios where id = v_room.studio_id and singleton) then
    raise exception 'Studio not found.';
  end if;
  if v_client_name is not null and not public.user_manages_studio(v_room.studio_id) then
    raise exception 'Only the studio owner can book for a client.';
  end if;

  select string_agg(to_char(conflicts.booking_date, 'FMMon DD, YYYY'), ', ' order by conflicts.booking_date)
  into v_unavailable
  from (
    select distinct selected.booking_date
    from unnest(p_dates) as selected(booking_date)
    where exists (
      select 1 from public.bookings b
      where b.room_id = p_room_id and b.booking_date = selected.booking_date and b.status = 'confirmed'
        and p_start_hour < b.end_hour and b.start_hour < p_end_hour
    ) or exists (
      select 1 from public.gigs g
      where g.room_id = p_room_id and g.event_date = selected.booking_date
        and p_start_hour < g.end_hour and g.start_hour < p_end_hour
    )
  ) conflicts;
  if v_unavailable is not null then
    raise exception 'These dates are unavailable: %. No bookings were created.', v_unavailable;
  end if;

  for v_date in
    select booking_date from unnest(p_dates) as selected(booking_date) order by booking_date
  loop
    insert into public.bookings (studio_id, room_id, user_id, booking_date, start_hour, end_hour, hourly_rate, notes, client_name)
    values (v_room.studio_id, v_room.id, v_user_id, v_date, p_start_hour, p_end_hour, v_room.hourly_rate, coalesce(p_notes, ''), v_client_name)
    returning * into v_booking;
    return next v_booking;
  end loop;
end;
$$;

revoke all on function public.create_bookings(uuid, date[], smallint, smallint, text, text) from public, anon;
grant execute on function public.create_bookings(uuid, date[], smallint, smallint, text, text) to authenticated;

commit;
