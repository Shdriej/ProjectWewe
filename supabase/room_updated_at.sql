begin;

alter table public.rooms
  add column if not exists updated_at timestamptz not null default now();

create or replace function public.set_room_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists rooms_set_updated_at on public.rooms;
create trigger rooms_set_updated_at
  before update on public.rooms
  for each row execute function public.set_room_updated_at();

commit;
