begin;

create table public.archive_ai_quota (
  id integer primary key check (id = 1),
  window_start timestamptz not null,
  request_count integer not null check (request_count > 0)
);

alter table public.archive_ai_quota enable row level security;
revoke all on table public.archive_ai_quota from public, anon, authenticated;

create function public.consume_archive_ai_quota(request_limit integer)
returns boolean
language sql
security definer
set search_path = ''
as $$
  with allowed as (
    insert into public.archive_ai_quota as quota (id, window_start, request_count)
    values (1, date_trunc('minute', statement_timestamp()), 1)
    on conflict (id) do update
    set window_start = excluded.window_start,
        request_count = case
          when quota.window_start < excluded.window_start then 1
          else quota.request_count + 1
        end
    where quota.window_start < excluded.window_start
       or quota.request_count < request_limit
    returning 1
  )
  select exists (select 1 from allowed);
$$;

revoke all on function public.consume_archive_ai_quota(integer) from public, anon, authenticated;
grant execute on function public.consume_archive_ai_quota(integer) to service_role;

commit;
