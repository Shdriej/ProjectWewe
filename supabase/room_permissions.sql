create or replace function public.user_manages_studio(p_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.studios s
    join public.profiles p on p.id = (select auth.uid())
    where s.id = p_studio_id
      and (
        s.owner_id = p.id
        or p.role = 'admin'
        or (p.role = 'owner' and s.owner_id is null)
      )
      and p.role in ('owner', 'admin')
  );
$$;
