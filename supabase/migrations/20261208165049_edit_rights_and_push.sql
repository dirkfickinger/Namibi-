-- Bewerkrechten voor reisgenoten + meldingen (web push).
-- Alleen toevoegingen en vervangen toegangsregels: bestaande reizen, leden, records en foto's blijven ongewijzigd.

-- ---------- 1. Iedereen met bewerkrechten mag alle items in de reis bewerken ----------
drop policy if exists records_update on public.records;
create policy records_update on public.records for update to authenticated
  using (private.member_role(trip_id) in ('owner', 'editor'))
  with check (private.member_role(trip_id) in ('owner', 'editor') and updated_by = auth.uid());

drop policy if exists trip_photos_delete on storage.objects;
create policy trip_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'trip-photos'
         and (private.member_role(private.folder_trip(name)) in ('owner', 'editor')
              or (owner_id = auth.uid()::text and private.is_member(private.folder_trip(name)))));

-- ---------- 2. Meldingen ----------
-- Pushadressen van toestellen. Alleen bekende pushdiensten zijn toegestaan.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/[!-~]+$' and char_length(endpoint) <= 1000),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
drop policy if exists push_select on public.push_subscriptions;
create policy push_select on public.push_subscriptions for select to authenticated using (user_id = auth.uid());
drop policy if exists push_delete on public.push_subscriptions;
create policy push_delete on public.push_subscriptions for delete to authenticated using (user_id = auth.uid());

-- Tijdstip van de laatste melding per reis en afzender (misbruikrem). Alleen voor de server.
create table if not exists public.push_state (
  trip_id uuid not null references public.trips(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  last_at timestamptz not null default now(),
  primary key (trip_id, user_id)
);
alter table public.push_state enable row level security;

-- Serversleutel (VAPID) voor het versturen van meldingen. Alleen voor de server.
create table if not exists public.push_config (
  id int primary key default 1 check (id = 1),
  public_key text not null,
  private_jwk jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.push_config enable row level security;

revoke all on public.push_subscriptions, public.push_state, public.push_config from anon, authenticated, public;
grant select, delete on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions, public.push_state, public.push_config to service_role;

-- Toestel aanmelden voor meldingen (een adres hoort altijd bij precies één gebruiker; max. 10 toestellen).
create or replace function public.register_push(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Niet ingelogd'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (auth.uid(), p_endpoint, p_p256dh, p_auth);
  delete from public.push_subscriptions where id in (
    select id from public.push_subscriptions where user_id = auth.uid() order by created_at desc offset 10);
end $$;

-- Bepaalt voor de server wie een melding krijgt: uitsluitend de andere leden van DEZE reis.
-- Alleen aan te roepen door de server (service_role), na controle van de ingelogde afzender.
create or replace function public.push_prepare(p_trip uuid, p_caller uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r text; last timestamptz; since timestamptz; k jsonb; subs jsonb; nm text;
begin
  select m.role into r from public.trip_members m where m.trip_id = p_trip and m.user_id = p_caller;
  if r is null or r not in ('owner', 'editor') then return jsonb_build_object('error', 'forbidden'); end if;
  select s.last_at into last from public.push_state s where s.trip_id = p_trip and s.user_id = p_caller for update;
  if last is not null and last > now() - interval '20 seconds' then return jsonb_build_object('retry', 25); end if;
  since := greatest(coalesce(last, '-infinity'::timestamptz), now() - interval '15 minutes');
  select jsonb_object_agg(x.kind, x.n) into k from (
    select rc.kind, count(*) n from public.records rc
    where rc.trip_id = p_trip and rc.updated_by = p_caller and rc.updated_at > since and not rc.deleted
      and rc.kind in ('plan', 'entry', 'sighting')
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

revoke all on function public.register_push(text, text, text), public.push_prepare(uuid, uuid) from anon, authenticated, public;
grant execute on function public.register_push(text, text, text) to authenticated;
grant execute on function public.push_prepare(uuid, uuid) to service_role;
