-- Reacties en likes op verhalen in een gedeelde reis.
-- Alleen toevoegingen: bestaande gegevens blijven onaangetast.
--
-- Regels
-- - Elk lid van de reis (ook een kijker) mag een reactie of like plaatsen, altijd op eigen naam.
-- - Alleen de schrijver mag zijn reactie/like wijzigen of intrekken.
-- - De eigenaar van de reis mag reacties van anderen alleen verwijderen (niet aanpassen).
-- - Kijkers kunnen verder nog steeds niets wijzigen aan reisplan, verhalen, waarnemingen of foto's.
-- - De inhoud blijft end-to-end versleuteld: de server ziet niet op welk verhaal of wat er staat.

alter table public.records drop constraint if exists records_kind_check;
alter table public.records add constraint records_kind_check
  check (kind in ('trip', 'plan', 'entry', 'sighting', 'photo', 'comment', 'like'));

create or replace function public.records_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.author := auth.uid();
  else
    new.author := old.author;
    new.kind := old.kind;
    new.trip_id := old.trip_id;
    new.id := old.id;
    -- Andermans reactie of like: alleen verwijderen is toegestaan (de eigenaar modereert), nooit de tekst wijzigen.
    if old.kind in ('comment', 'like') and old.author is distinct from auth.uid() then
      if not new.deleted then
        raise exception 'not allowed: alleen de schrijver mag een reactie wijzigen' using errcode = '42501';
      end if;
      new.ciphertext := old.ciphertext;
    end if;
  end if;
  new.updated_by := auth.uid();
  new.updated_at := now();
  new.seq := nextval('public.records_seq');
  return new;
end $$;

drop policy if exists records_insert on public.records;
create policy records_insert on public.records for insert to authenticated
  with check (
    author = auth.uid() and updated_by = auth.uid() and (
      private.member_role(trip_id) in ('owner', 'editor')
      or (kind in ('comment', 'like') and private.member_role(trip_id) = 'viewer')));

drop policy if exists records_update on public.records;
create policy records_update on public.records for update to authenticated
  using (
    (kind not in ('comment', 'like') and private.member_role(trip_id) in ('owner', 'editor'))
    or (kind in ('comment', 'like') and ((author = auth.uid() and private.is_member(trip_id)) or private.member_role(trip_id) = 'owner')))
  with check (
    updated_by = auth.uid() and (
      (kind not in ('comment', 'like') and private.member_role(trip_id) in ('owner', 'editor'))
      or (kind in ('comment', 'like') and ((author = auth.uid() and private.is_member(trip_id)) or private.member_role(trip_id) = 'owner'))));

-- Meldingen: ook een reactie (van elk lid, ook een kijker) geeft de andere leden van díe reis een seintje.
create or replace function public.push_prepare(p_trip uuid, p_caller uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r text; last timestamptz; since timestamptz; k jsonb; subs jsonb; nm text;
begin
  select m.role into r from public.trip_members m where m.trip_id = p_trip and m.user_id = p_caller;
  if r is null then return jsonb_build_object('error', 'forbidden'); end if;
  select s.last_at into last from public.push_state s where s.trip_id = p_trip and s.user_id = p_caller for update;
  if last is not null and last > now() - interval '20 seconds' then return jsonb_build_object('retry', 25); end if;
  since := greatest(coalesce(last, '-infinity'::timestamptz), now() - interval '15 minutes');
  select jsonb_object_agg(x.kind, x.n) into k from (
    select rc.kind, count(*) n from public.records rc
    where rc.trip_id = p_trip and rc.updated_by = p_caller and rc.updated_at > since and not rc.deleted
      and rc.kind in ('plan', 'entry', 'sighting', 'comment')
      and (r in ('owner', 'editor') or rc.kind = 'comment')
    group by rc.kind) x;
  if k is null then return jsonb_build_object('kinds', '{}'::jsonb, 'subs', '[]'::jsonb); end if;
  insert into public.push_state (trip_id, user_id, last_at) values (p_trip, p_caller, now())
    on conflict (trip_id, user_id) do update set last_at = now();
  select p.display_name into nm from public.profiles p where p.id = p_caller;
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb) into subs
    from public.push_subscriptions s
    join public.trip_members m on m.user_id = s.user_id and m.trip_id = p_trip
    where s.user_id <> p_caller;
  return jsonb_build_object('name', coalesce(nm, 'Een reisgenoot'), 'kinds', k, 'subs', subs);
end $$;

revoke all on function public.push_prepare(uuid, uuid) from anon, authenticated, public;
grant execute on function public.push_prepare(uuid, uuid) to service_role;
