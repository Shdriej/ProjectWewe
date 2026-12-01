begin;

do $$
declare
  v_owner_id uuid;
begin
  select id
  into strict v_owner_id
  from public.profiles
  where lower(email) = lower('chidreyolaco@gmail.com');

  update public.profiles
  set role = 'owner'
  where id = v_owner_id;

  update public.studios
  set owner_id = v_owner_id
  where singleton = true;

  if not found then
    raise exception 'No singleton studio found.';
  end if;
end;
$$;

commit;
