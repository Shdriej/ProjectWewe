begin;

create table if not exists public.booking_payment_groups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete set null,
  studio_id uuid not null references public.studios(id) on delete restrict,
  total_amount numeric(14, 2) not null check (total_amount > 0),
  deposit_amount numeric(14, 2) not null check (deposit_amount > 0 and deposit_amount <= total_amount),
  status text not null default 'pending_payment'
    check (status in ('pending_payment', 'pending_review', 'confirmed', 'rejected', 'cancelled')),
  reference text check (reference is null or char_length(btrim(reference)) between 3 and 100),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null
);

alter table public.booking_payment_groups
  alter column total_amount type numeric(14, 2),
  alter column deposit_amount type numeric(14, 2);

alter table public.bookings
  add column if not exists payment_group_id uuid
  references public.booking_payment_groups(id) on delete set null;

alter table public.bookings drop constraint if exists bookings_status_check;
alter table public.bookings
  add constraint bookings_status_check
  check (status in ('pending_payment', 'pending_review', 'confirmed', 'cancelled'));

create index if not exists bookings_payment_group_idx on public.bookings (payment_group_id);
create index if not exists booking_payment_groups_review_idx
  on public.booking_payment_groups (status, submitted_at)
  where status = 'pending_review';

alter table public.booking_payment_groups enable row level security;
drop policy if exists "Customers and managers can view relevant payment groups" on public.booking_payment_groups;
create policy "Customers and managers can view relevant payment groups"
  on public.booking_payment_groups for select to authenticated
  using (
    user_id = (select auth.uid())
    or (select public.user_manages_studio(studio_id))
  );

revoke all on public.booking_payment_groups from anon, authenticated;
grant select on public.booking_payment_groups to authenticated;

create or replace function public.booking_holds_slot(p_status text, p_payment_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_status = 'confirmed' then true
    when p_status not in ('pending_payment', 'pending_review') then false
    else exists (
      select 1
      from public.booking_payment_groups payment
      where payment.id = p_payment_group_id
        and payment.status = p_status
        and (p_status <> 'pending_payment' or payment.expires_at > now())
    )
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
      when b.status = 'pending_payment' and (
        b.user_id = (select auth.uid()) or public.user_manages_studio(b.studio_id)
      ) then 'Deposit pending'
      when b.status = 'pending_review' and (
        b.user_id = (select auth.uid()) or public.user_manages_studio(b.studio_id)
      ) then 'Payment under review'
      when public.user_manages_studio(b.studio_id) and b.client_name is not null then b.client_name
      when b.user_id = (select auth.uid()) then 'You'
      else 'Booked'
    end::text,
    null::text, null::text, null::numeric,
    b.user_id = (select auth.uid()),
    (b.user_id = (select auth.uid()) or public.user_manages_studio(b.studio_id))
      and (b.booking_date > v_now::date or (b.booking_date = v_now::date and b.start_hour > extract(hour from v_now)))
  from public.bookings b
  where b.studio_id = p_studio_id and b.booking_date = p_date
    and public.booking_holds_slot(b.status, b.payment_group_id)
  union all
  select
    'gig'::text, g.id, g.room_id, g.start_hour, g.end_hour, g.title, g.act, g.genre, g.price,
    false, false
  from public.gigs g
  where g.studio_id = p_studio_id and g.event_date = p_date;
end;
$$;

create or replace function public.create_booking(
  p_room_id uuid,
  p_date date,
  p_start_hour smallint,
  p_end_hour smallint,
  p_notes text default ''
)
returns public.bookings
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_booking public.bookings%rowtype;
begin
  select * into v_booking
  from public.create_bookings(p_room_id, array[p_date], p_start_hour, p_end_hour, p_notes, null::text)
  limit 1;
  return v_booking;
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
  v_payment_group_id uuid;
  v_total_amount numeric(14, 2);
  v_deposit_amount numeric(14, 2);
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
      where b.room_id = p_room_id and b.booking_date = selected.booking_date
        and public.booking_holds_slot(b.status, b.payment_group_id)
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

  v_total_amount := round(v_room.hourly_rate * (p_end_hour - p_start_hour) * v_date_count, 2);
  v_deposit_amount := round(v_total_amount * 0.5, 2);

  insert into public.booking_payment_groups (user_id, studio_id, total_amount, deposit_amount)
  values (v_user_id, v_room.studio_id, v_total_amount, v_deposit_amount)
  returning id into v_payment_group_id;

  for v_date in
    select booking_date from unnest(p_dates) as selected(booking_date) order by booking_date
  loop
    insert into public.bookings (
      studio_id, room_id, user_id, booking_date, start_hour, end_hour, hourly_rate,
      notes, client_name, payment_group_id, status
    )
    values (
      v_room.studio_id, v_room.id, v_user_id, v_date, p_start_hour, p_end_hour,
      v_room.hourly_rate, coalesce(p_notes, ''), v_client_name, v_payment_group_id, 'pending_payment'
    )
    returning * into v_booking;
    return next v_booking;
  end loop;
end;
$$;

create or replace function public.cancel_booking(p_booking_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_booking public.bookings%rowtype;
  v_payment public.booking_payment_groups%rowtype;
  v_now timestamp := now() at time zone 'Asia/Manila';
begin
  if auth.uid() is null then raise exception 'Log in to continue.'; end if;
  select * into v_booking from public.bookings where id = p_booking_id;
  if not found then raise exception 'Booking not found.'; end if;
  if v_booking.user_id is distinct from auth.uid() and not public.user_manages_studio(v_booking.studio_id) then
    raise exception 'You cannot cancel this booking.';
  end if;
  if v_booking.booking_date < v_now::date
    or (v_booking.booking_date = v_now::date and v_booking.start_hour <= extract(hour from v_now)) then
    raise exception 'Bookings that have already started cannot be cancelled.';
  end if;

  if v_booking.payment_group_id is not null then
    select * into v_payment
    from public.booking_payment_groups
    where id = v_booking.payment_group_id
    for update;

    if v_payment.status in ('pending_payment', 'pending_review') then
      update public.booking_payment_groups set status = 'cancelled'
      where id = v_payment.id;
      update public.bookings
      set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid()
      where payment_group_id = v_payment.id
        and status in ('pending_payment', 'pending_review');
      return;
    end if;
  end if;

  select * into v_booking from public.bookings where id = p_booking_id for update;
  if v_booking.status <> 'confirmed' then raise exception 'That booking is already cancelled.'; end if;
  update public.bookings
  set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid()
  where id = p_booking_id;
end;
$$;

create or replace function public.submit_booking_payment(p_payment_group_id uuid, p_reference text)
returns public.booking_payment_groups
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.booking_payment_groups%rowtype;
  v_reference text := btrim(coalesce(p_reference, ''));
begin
  if auth.uid() is null then raise exception 'Log in to continue.'; end if;
  if char_length(v_reference) < 3 or char_length(v_reference) > 100 then
    raise exception 'Enter a valid GCash reference number.';
  end if;

  select * into v_payment
  from public.booking_payment_groups
  where id = p_payment_group_id
  for update;
  if not found then raise exception 'Payment request not found.'; end if;
  if v_payment.user_id is distinct from auth.uid() then raise exception 'You cannot submit payment for this request.'; end if;
  if v_payment.status <> 'pending_payment' then raise exception 'This payment request is no longer awaiting payment.'; end if;
  if v_payment.expires_at <= now() then raise exception 'The 24-hour payment hold has expired. Please create a new booking request.'; end if;

  update public.booking_payment_groups
  set status = 'pending_review', reference = v_reference, submitted_at = now()
  where id = v_payment.id
  returning * into v_payment;
  update public.bookings
  set status = 'pending_review'
  where payment_group_id = v_payment.id and status = 'pending_payment';
  return v_payment;
end;
$$;

create or replace function public.review_booking_payment(p_payment_group_id uuid, p_approve boolean)
returns public.booking_payment_groups
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_payment public.booking_payment_groups%rowtype;
begin
  if auth.uid() is null then raise exception 'Log in to continue.'; end if;
  if p_approve is null then raise exception 'Choose whether to approve or reject the payment.'; end if;

  select * into v_payment
  from public.booking_payment_groups
  where id = p_payment_group_id
  for update;
  if not found then raise exception 'Payment request not found.'; end if;
  if not public.user_manages_studio(v_payment.studio_id) then
    raise exception 'You do not manage this studio.';
  end if;
  if v_payment.status <> 'pending_review' then raise exception 'This payment is no longer awaiting review.'; end if;

  update public.booking_payment_groups
  set status = case when p_approve then 'confirmed' else 'rejected' end,
      reviewed_at = now(),
      reviewed_by = auth.uid()
  where id = v_payment.id
  returning * into v_payment;

  update public.bookings
  set status = case when p_approve then 'confirmed' else 'cancelled' end,
      cancelled_at = case when p_approve then null else now() end,
      cancelled_by = case when p_approve then null else auth.uid() end
  where payment_group_id = v_payment.id and status = 'pending_review';

  return v_payment;
end;
$$;

create or replace function public.create_gig(
  p_room_id uuid,
  p_title text,
  p_act text,
  p_genre text,
  p_price numeric,
  p_date date,
  p_start_hour smallint,
  p_end_hour smallint
)
returns public.gigs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_room public.rooms%rowtype;
  v_gig public.gigs%rowtype;
  v_studio public.studios%rowtype;
  v_now timestamp := now() at time zone 'Asia/Manila';
begin
  if auth.uid() is null then raise exception 'Log in to continue.'; end if;
  select * into v_room from public.rooms where id = p_room_id and is_active for update;
  if not found then raise exception 'Room not found or unavailable.'; end if;
  if not public.user_manages_studio(v_room.studio_id) then raise exception 'You do not manage this studio.'; end if;
  select * into v_studio from public.studios where id = v_room.studio_id and singleton;
  if not found then raise exception 'Studio not found.'; end if;
  if p_date < v_now::date then raise exception 'That date has already passed.'; end if;
  if p_start_hour < 9 or p_end_hour > 23 or p_end_hour <= p_start_hour then
    raise exception 'Choose a valid time between 09:00 and 23:00.';
  end if;
  if p_price < 0 then raise exception 'Ticket price cannot be negative.'; end if;
  if char_length(p_title) > 100 or char_length(p_act) > 150 or char_length(p_genre) > 40 then
    raise exception 'One or more event fields are too long.';
  end if;

  if exists (
    select 1 from public.bookings b
    where b.room_id = p_room_id and b.booking_date = p_date
      and public.booking_holds_slot(b.status, b.payment_group_id)
      and p_start_hour < b.end_hour and b.start_hour < p_end_hour
  ) or exists (
    select 1 from public.gigs g
    where g.room_id = p_room_id and g.event_date = p_date
      and p_start_hour < g.end_hour and g.start_hour < p_end_hour
  ) then
    raise exception 'Part of that time is already taken. Pick another range.';
  end if;

  insert into public.gigs (studio_id, room_id, title, act, genre, price, event_date, start_hour, end_hour, created_by)
  values (v_studio.id, v_room.id, trim(p_title), trim(p_act), trim(p_genre), p_price, p_date, p_start_hour, p_end_hour, auth.uid())
  returning * into v_gig;
  return v_gig;
end;
$$;

create or replace function public.deactivate_room(p_room_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_room public.rooms%rowtype;
  v_today date := (now() at time zone 'Asia/Manila')::date;
begin
  select * into v_room from public.rooms where id = p_room_id for update;
  if not found then raise exception 'Room not found.'; end if;
  if not public.user_manages_studio(v_room.studio_id) then raise exception 'You do not manage this studio.'; end if;
  if exists (
    select 1 from public.bookings b
    where b.room_id = p_room_id and b.booking_date >= v_today
      and public.booking_holds_slot(b.status, b.payment_group_id)
  ) or exists (select 1 from public.gigs where room_id = p_room_id and event_date >= v_today) then
    raise exception 'This room has upcoming bookings or events. Cancel them first.';
  end if;
  update public.rooms set is_active = false where id = p_room_id;
end;
$$;

revoke all on function public.booking_holds_slot(text, uuid) from public, anon, authenticated;
revoke all on function public.create_booking(uuid, date, smallint, smallint, text) from public, anon;
revoke all on function public.create_bookings(uuid, date[], smallint, smallint, text, text) from public, anon;
revoke all on function public.cancel_booking(uuid) from public, anon;
revoke all on function public.submit_booking_payment(uuid, text) from public, anon;
revoke all on function public.review_booking_payment(uuid, boolean) from public, anon;
grant execute on function public.create_booking(uuid, date, smallint, smallint, text) to authenticated;
grant execute on function public.create_bookings(uuid, date[], smallint, smallint, text, text) to authenticated;
grant execute on function public.cancel_booking(uuid) to authenticated;
grant execute on function public.submit_booking_payment(uuid, text) to authenticated;
grant execute on function public.review_booking_payment(uuid, boolean) to authenticated;

commit;
