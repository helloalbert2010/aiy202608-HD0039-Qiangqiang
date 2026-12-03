-- Run only after every archive client uses a protected server endpoint.
-- Existing Web and Android direct-client builds require the anon grants below.
begin;

revoke all on table public.records, public.notes, public.categories, public.archive_meta from anon, authenticated;
revoke all on sequence public.categories_id_seq from anon, authenticated;

grant select, insert, update, delete on table public.records, public.notes, public.categories, public.archive_meta to service_role;
grant usage, select on sequence public.categories_id_seq to service_role;

drop policy if exists records_shared_access on public.records;
drop policy if exists notes_shared_access on public.notes;
drop policy if exists categories_shared_access on public.categories;
drop policy if exists archive_meta_shared_access on public.archive_meta;

commit;
