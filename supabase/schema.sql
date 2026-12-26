-- TuniSmart — Supabase schema for live household sharing (Free plan is enough).
-- Run once in the Supabase dashboard: SQL Editor → New query → paste → Run.
-- Security model: every row belongs to a household; only signed-in members of that household can read it.
-- All writes go through the functions below (security definer), which check membership themselves.
-- The phone only ever holds the public anon/publishable key — never the service_role key.

create extension if not exists pgcrypto with schema extensions;

-- ------------------------------------------------------------------ tables
create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Our home',
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.household_members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null default 'Member' check (length(display_name) <= 60),
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);

-- Invite codes are stored only as SHA-256 hashes; single use; expire after 7 days.
create table if not exists public.household_invites (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  code_hash text not null unique,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_by uuid references auth.users(id) on delete set null,
  used_at timestamptz
);

-- One row per synced document (list item, product, price, stock entry, trip, photo record…).
create table if not exists public.records (
  household_id uuid not null references public.households(id) on delete cascade,
  collection text not null check (collection in ('household', 'products', 'sellers', 'prices', 'lists', 'listItems', 'inventory', 'purchases', 'events', 'recipes', 'images')),
  id text not null check (length(id) between 1 and 120),
  data jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid references auth.users(id) on delete set null,
  primary key (household_id, collection, id)
);
create index if not exists records_household_updated on public.records (household_id, updated_at);

-- ------------------------------------------------------------------ membership helper
create or replace function public.is_member(p_household uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.household_members m where m.household_id = p_household and m.user_id = auth.uid());
$$;

-- ------------------------------------------------------------------ row level security
alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.household_invites enable row level security;
alter table public.records enable row level security;

drop policy if exists households_read on public.households;
create policy households_read on public.households for select to authenticated using (public.is_member(id));

drop policy if exists members_read on public.household_members;
create policy members_read on public.household_members for select to authenticated using (user_id = auth.uid() or public.is_member(household_id));
drop policy if exists members_leave on public.household_members;
create policy members_leave on public.household_members for delete to authenticated using (user_id = auth.uid());

-- household_invites: no policies → not readable or writable directly (functions only).

drop policy if exists records_read on public.records;
create policy records_read on public.records for select to authenticated using (public.is_member(household_id));
-- No insert/update/delete policies on records: writes only through push_records().

-- ------------------------------------------------------------------ functions
create or replace function public.create_household(p_name text, p_display_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  insert into public.households (name, created_by) values (coalesce(nullif(trim(p_name), ''), 'Our home'), auth.uid()) returning id into hid;
  insert into public.household_members (household_id, user_id, display_name, role)
    values (hid, auth.uid(), left(coalesce(nullif(trim(p_display_name), ''), 'Member'), 60), 'owner');
  return hid;
end $$;

create or replace function public.create_invite(p_household uuid) returns json
language plpgsql security definer set search_path = public, extensions as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- 32 symbols, no 0/O/1/I
  b bytea := extensions.gen_random_bytes(8);
  code text := '';
  i int;
begin
  if not public.is_member(p_household) then raise exception 'Not a member of this household'; end if;
  if (select count(*) from public.household_invites where household_id = p_household and used_at is null and expires_at > now()) >= 10 then
    raise exception 'Too many open invites — use one of the existing codes';
  end if;
  for i in 0..7 loop code := code || substr(alphabet, (get_byte(b, i) % 32) + 1, 1); end loop;
  code := substr(code, 1, 4) || '-' || substr(code, 5, 4);
  insert into public.household_invites (household_id, code_hash, created_by) values (p_household, encode(extensions.digest(code, 'sha256'), 'hex'), auth.uid());
  return json_build_object('code', code, 'expires_at', now() + interval '7 days');
end $$;

create or replace function public.accept_invite(p_code text, p_display_name text) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare inv public.household_invites%rowtype; norm text;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  norm := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  if length(norm) <> 8 then raise exception 'This invite code is not valid'; end if;
  norm := substr(norm, 1, 4) || '-' || substr(norm, 5, 4);
  select * into inv from public.household_invites where code_hash = encode(extensions.digest(norm, 'sha256'), 'hex') for update;
  if not found or inv.used_at is not null or inv.expires_at < now() then raise exception 'This invite code is not valid or has expired'; end if;
  update public.household_invites set used_by = auth.uid(), used_at = now() where id = inv.id;
  insert into public.household_members (household_id, user_id, display_name)
    values (inv.household_id, auth.uid(), left(coalesce(nullif(trim(p_display_name), ''), 'Member'), 60))
    on conflict (household_id, user_id) do update set display_name = excluded.display_name;
  return inv.household_id;
end $$;

-- Push local changes. Each record: { collection, id, base, patch, data, deleted }.
--   base = the server version (updated_at) the phone last saw.
--   If nobody changed the row since `base`, the phone's full document is stored.
--   If the other phone changed it in the meantime, only the fields this phone changed (`patch`) are applied on top
--   of the server copy — so two people editing different fields of the same item both keep their change.
create or replace function public.push_records(p_household uuid, p_records jsonb) returns setof public.records
language plpgsql security definer set search_path = public as $$
declare
  r jsonb;
  cur public.records%rowtype;
  res public.records%rowtype;
  v_base timestamptz;
  v_deleted boolean;
begin
  if not public.is_member(p_household) then raise exception 'Not a member of this household'; end if;
  if jsonb_typeof(p_records) <> 'array' or jsonb_array_length(p_records) > 500 then raise exception 'Send between 1 and 500 records'; end if;
  for r in select * from jsonb_array_elements(p_records) loop
    if pg_column_size(r) > 262144 then raise exception 'Record too large'; end if;
    v_base := nullif(r->>'base', '')::timestamptz;
    v_deleted := coalesce((r->>'deleted')::boolean, false);
    select * into cur from public.records where household_id = p_household and collection = r->>'collection' and id = r->>'id' for update;
    if not found then
      insert into public.records (household_id, collection, id, data, deleted, updated_at, updated_by)
        values (p_household, r->>'collection', r->>'id', coalesce(r->'data', '{}'::jsonb), v_deleted, clock_timestamp(), auth.uid())
        returning * into res;
    elsif v_base is not null and v_base >= cur.updated_at then
      update public.records set data = coalesce(r->'data', cur.data), deleted = v_deleted, updated_at = clock_timestamp(), updated_by = auth.uid()
        where household_id = p_household and collection = cur.collection and id = cur.id returning * into res;
    else
      update public.records set data = cur.data || coalesce(r->'patch', '{}'::jsonb),
          deleted = coalesce((r->'patch'->>'deleted')::boolean, cur.deleted), updated_at = clock_timestamp(), updated_by = auth.uid()
        where household_id = p_household and collection = cur.collection and id = cur.id returning * into res;
    end if;
    return next res;
  end loop;
end $$;

revoke all on function public.is_member(uuid) from public, anon;
revoke all on function public.create_household(text, text) from public, anon;
revoke all on function public.create_invite(uuid) from public, anon;
revoke all on function public.accept_invite(text, text) from public, anon;
revoke all on function public.push_records(uuid, jsonb) from public, anon;
grant execute on function public.is_member(uuid) to authenticated;
grant execute on function public.create_household(text, text) to authenticated;
grant execute on function public.create_invite(uuid) to authenticated;
grant execute on function public.accept_invite(text, text) to authenticated;
grant execute on function public.push_records(uuid, jsonb) to authenticated;

-- ------------------------------------------------------------------ realtime (changes pushed to the other phone)
do $$ begin
  alter publication supabase_realtime add table public.records;
exception when duplicate_object then null; end $$;

-- ------------------------------------------------------------------ product photos (private bucket, per household folder)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- Object names are "<household uuid>/<image id>.jpg"; the first folder decides who may access it.
create or replace function public.storage_household(p_name text) returns uuid
language sql immutable as $$
  select case when split_part(p_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then split_part(p_name, '/', 1)::uuid end;
$$;

drop policy if exists "tunismart photos read" on storage.objects;
create policy "tunismart photos read" on storage.objects for select to authenticated
  using (bucket_id = 'product-images' and public.is_member(public.storage_household(name)));
drop policy if exists "tunismart photos insert" on storage.objects;
create policy "tunismart photos insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_member(public.storage_household(name)));
drop policy if exists "tunismart photos update" on storage.objects;
create policy "tunismart photos update" on storage.objects for update to authenticated
  using (bucket_id = 'product-images' and public.is_member(public.storage_household(name)));
drop policy if exists "tunismart photos delete" on storage.objects;
create policy "tunismart photos delete" on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and public.is_member(public.storage_household(name)));
