-- Botohan: database setup for Supabase.
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- Safe to run again: it drops and recreates only Botohan's own objects (this also erases Botohan's data).

create extension if not exists pgcrypto with schema extensions;

drop schema if exists botohan_private cascade;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'bt\_%' loop
    execute 'drop function ' || f.sig;
  end loop; end $$;
drop table if exists public.bt_ballots, public.bt_codes, public.bt_results, public.bt_tallies,
  public.bt_sessions, public.bt_fails, public.bt_admin, public.bt_kv, public.bt_contestants cascade;

create schema botohan_private;

create table public.bt_kv (k text primary key, v jsonb not null);
create table public.bt_contestants (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 60),
  name_key text not null unique,
  photo text not null check (length(photo) < 400000),
  status text not null default 'active' check (status in ('active','eliminated')),
  out_round int,
  created_at timestamptz not null default clock_timestamp()
);
create table public.bt_codes (
  cid uuid primary key references public.bt_contestants(id) on delete cascade,
  code text not null unique check (code ~ '^[0-9]{3}$')
);
create table public.bt_ballots (
  id bigserial primary key,
  key text not null,
  cid uuid not null references public.bt_contestants(id) on delete cascade,
  target uuid not null references public.bt_contestants(id) on delete cascade,
  at timestamptz not null default clock_timestamp(),
  unique (key, cid)
);
create table public.bt_results (round int primary key, data jsonb not null);
create table public.bt_tallies (round int primary key, data jsonb not null);
create table public.bt_admin (id int primary key default 1 check (id = 1), pin_hash text not null);
create table public.bt_sessions (
  token uuid primary key default gen_random_uuid(),
  kind text not null, cid uuid, expires timestamptz not null
);
create table public.bt_fails (id bigserial primary key, ip text not null, kind text not null, at timestamptz not null default now());
create index on public.bt_fails (ip, kind, at);

-- Nobody reads or writes the tables directly: everything goes through the functions below.
do $$ declare t text; begin
  foreach t in array array['bt_kv','bt_contestants','bt_codes','bt_ballots','bt_results','bt_tallies','bt_admin','bt_sessions','bt_fails'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop; end $$;

insert into public.bt_kv values
 ('config', '{"title":"Botohan","maxContestants":20,"cuts":[5,3,1],"finalThreshold":5,"finalVoters":"jury","liveScores":false,"publicScores":false,"roundSeconds":120}'),
 ('state',  '{"phase":"registration","round":0,"open":false}');

-- ---------- private helpers ----------
create function botohan_private.now_ms() returns bigint language sql stable as
$$ select (extract(epoch from clock_timestamp())*1000)::bigint $$;

create function botohan_private.ip() returns text language sql stable as
$$ select coalesce(nullif(trim(split_part(coalesce(current_setting('request.headers', true)::json->>'x-forwarded-for',''), ',', 1)),''), 'unknown') $$;

create function botohan_private.check_rate(p_kind text, p_limit int, p_window interval) returns void language plpgsql as $$
begin
  if (select count(*) from public.bt_fails where ip = botohan_private.ip() and kind = p_kind and at > now() - p_window) >= p_limit then
    raise exception 'too_many';
  end if;
end $$;

create function botohan_private.add_fail(p_kind text) returns void language sql as
$$ insert into public.bt_fails(ip, kind) values (botohan_private.ip(), p_kind) $$;

create function botohan_private.cfg() returns jsonb language sql stable as $$ select v from public.bt_kv where k = 'config' $$;
create function botohan_private.st() returns jsonb language sql stable as $$ select v from public.bt_kv where k = 'state' $$;

create function botohan_private.admin_ok(p_token uuid) returns void language plpgsql as $$
begin
  if not exists (select 1 from public.bt_sessions where token = p_token and kind = 'admin' and expires > now()) then
    raise exception 'not_admin';
  end if;
end $$;

create function botohan_private.cur_key(st jsonb) returns text language sql immutable as $$
  select case when coalesce((st->>'tb')::int, 0) > 0 then st->'tbs'->((st->>'tb')::int - 1)->>'key' else st->>'mainKey' end
$$;

create function botohan_private.pool(st jsonb) returns uuid[] language sql stable as $$
  select case when coalesce((st->>'tb')::int, 0) > 0
    then (select array_agg(x::uuid) from jsonb_array_elements_text(st->'tbs'->((st->>'tb')::int - 1)->'ids') x)
    else (select array_agg(id) from public.bt_contestants where status = 'active') end
$$;

-- 'ok' or a reason code
create function botohan_private.voter_reason(p_cid uuid) returns text language plpgsql stable as $$
declare st jsonb := botohan_private.st(); cfg jsonb := botohan_private.cfg(); act int; is_act boolean; fv text;
begin
  if st->>'phase' <> 'voting' then return 'no_voting'; end if;
  if not coalesce((st->>'open')::boolean, false)
     or (st ? 'endsAt' and jsonb_typeof(st->'endsAt') = 'number' and botohan_private.now_ms() > (st->>'endsAt')::bigint + 3000) then
    return 'closed';
  end if;
  select count(*) into act from public.bt_contestants where status = 'active';
  select status = 'active' into is_act from public.bt_contestants where id = p_cid;
  if is_act is null then return 'bad_code'; end if;
  fv := coalesce(cfg->>'finalVoters', 'jury');
  if act > coalesce((cfg->>'finalThreshold')::int, 5) then
    if not is_act then return 'eliminated'; end if;
  elsif fv = 'jury' then
    if is_act then return 'finalist'; end if;
  elsif fv = 'finalists' then
    if not is_act then return 'eliminated'; end if;
  end if;
  return 'ok';
end $$;

-- ---------- public: anyone with the link ----------
create function public.bt_public() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'now', botohan_private.now_ms(),
    'config', botohan_private.cfg(),
    'state', botohan_private.st(),
    'contestants', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'status', status, 'outRound', out_round,
        'createdAt', (extract(epoch from created_at)*1000)::bigint) order by created_at) from bt_contestants), '[]'),
    'results', coalesce((select jsonb_agg(data || jsonb_build_object('round', round) order by round) from bt_results), '[]'),
    'hasPin', exists (select 1 from bt_admin)
  )
$$;

create function public.bt_photos(p_ids uuid[]) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(id, photo), '{}') from bt_contestants where id = any(p_ids[1:40])
$$;

create function public.bt_voter_login(p_code text) returns jsonb language plpgsql security definer set search_path = public as $$
declare c uuid; r text; st jsonb := botohan_private.st(); tok uuid; nm text;
begin
  perform botohan_private.check_rate('voter', 12, interval '2 minutes');
  select cid into c from bt_codes where code = regexp_replace(coalesce(p_code,''), '[^0-9]', '', 'g');
  if c is null then perform botohan_private.add_fail('voter'); raise exception 'bad_code'; end if;
  r := botohan_private.voter_reason(c);
  select name into nm from bt_contestants where id = c;
  if r <> 'ok' then return jsonb_build_object('ok', false, 'reason', r, 'cid', c, 'name', nm); end if;
  if exists (select 1 from bt_ballots where key = botohan_private.cur_key(st) and cid = c) then
    return jsonb_build_object('ok', false, 'reason', 'voted', 'cid', c, 'name', nm);
  end if;
  delete from bt_sessions where expires < now();
  insert into bt_sessions(kind, cid, expires) values ('voter', c, now() + interval '15 minutes') returning token into tok;
  return jsonb_build_object('ok', true, 'token', tok, 'cid', c, 'name', nm, 'key', botohan_private.cur_key(st),
    'targets', to_jsonb(array(select x from unnest(botohan_private.pool(st)) x where x <> c)));
end $$;

create function public.bt_cast_vote(p_token uuid, p_target uuid, p_key text) returns jsonb language plpgsql security definer set search_path = public as $$
declare c uuid; r text; st jsonb := botohan_private.st(); k text; n int;
begin
  select cid into c from bt_sessions where token = p_token and kind = 'voter' and expires > now();
  if c is null then raise exception 'session_expired'; end if;
  r := botohan_private.voter_reason(c);
  if r <> 'ok' then raise exception '%', r; end if;
  k := botohan_private.cur_key(st);
  if p_key is distinct from k then raise exception 'round_changed'; end if;
  if p_target = c or not (p_target = any(botohan_private.pool(st))) then raise exception 'bad_target'; end if;
  insert into bt_ballots(key, cid, target) values (k, c, p_target) on conflict (key, cid) do nothing;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'voted'; end if;
  delete from bt_sessions where token = p_token;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- admin ----------
create function public.bt_admin_login(p_pin text) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare h text; tok uuid;
begin
  perform botohan_private.check_rate('admin', 8, interval '5 minutes');
  if coalesce(p_pin,'') !~ '^[0-9]{4,12}$' then raise exception 'bad_pin_format'; end if;
  select pin_hash into h from bt_admin where id = 1;
  if h is null then
    insert into bt_admin(id, pin_hash) values (1, crypt(p_pin, gen_salt('bf', 8)));
  elsif crypt(p_pin, h) <> h then
    perform botohan_private.add_fail('admin'); raise exception 'bad_pin';
  end if;
  delete from bt_sessions where expires < now();
  insert into bt_sessions(kind, expires) values ('admin', now() + interval '12 hours') returning token into tok;
  return jsonb_build_object('token', tok);
end $$;

create function public.bt_admin_change_pin(p_token uuid, p_pin text) returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  perform botohan_private.admin_ok(p_token);
  if coalesce(p_pin,'') !~ '^[0-9]{4,12}$' then raise exception 'bad_pin_format'; end if;
  update bt_admin set pin_hash = crypt(p_pin, gen_salt('bf', 8)) where id = 1;
  delete from bt_sessions where kind = 'admin' and token <> p_token;
end $$;

create function public.bt_admin_data(p_token uuid) returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform botohan_private.admin_ok(p_token);
  return jsonb_build_object(
    'codes', coalesce((select jsonb_object_agg(cid, code) from bt_codes), '{}'),
    'ballots', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'cid', cid, 'target', target, 'at', (extract(epoch from at)*1000)::bigint) order by at) from bt_ballots), '[]'),
    'tallies', coalesce((select jsonb_agg(data || jsonb_build_object('round', round)) from bt_tallies), '[]'));
end $$;

create function public.bt_admin_save_config(p_token uuid, p_cfg jsonb) returns void language plpgsql security definer set search_path = public as $$
begin
  perform botohan_private.admin_ok(p_token);
  if jsonb_typeof(p_cfg) <> 'object' then raise exception 'bad_config'; end if;
  update bt_kv set v = p_cfg where k = 'config';
end $$;

-- p_seconds: null keeps p_state.endsAt as given, 0 clears it, >0 sets it to server time + seconds
create function public.bt_admin_set_state(p_token uuid, p_state jsonb, p_seconds int) returns jsonb language plpgsql security definer set search_path = public as $$
declare s jsonb := p_state;
begin
  perform botohan_private.admin_ok(p_token);
  if p_seconds is not null then
    if p_seconds > 0 then s := s || jsonb_build_object('endsAt', botohan_private.now_ms() + p_seconds * 1000::bigint);
    else s := s - 'endsAt'; end if;
  end if;
  update bt_kv set v = s where k = 'state';
  return s;
end $$;

create function botohan_private.free_code() returns text language sql volatile as $$
  select lpad(n::text, 3, '0') from generate_series(0, 999) n
  where lpad(n::text, 3, '0') not in (select code from public.bt_codes) order by random() limit 1
$$;

create function public.bt_admin_register(p_token uuid, p_name text, p_name_key text, p_photo text) returns jsonb language plpgsql security definer set search_path = public as $$
declare cfg jsonb := botohan_private.cfg(); c uuid; code text;
begin
  perform botohan_private.admin_ok(p_token);
  if botohan_private.st()->>'phase' <> 'registration' then raise exception 'reg_closed'; end if;
  if (select count(*) from bt_contestants) >= coalesce((cfg->>'maxContestants')::int, 20) then raise exception 'full'; end if;
  if exists (select 1 from bt_contestants where name_key = p_name_key) then raise exception 'duplicate'; end if;
  if p_photo !~ '^data:image/(jpeg|png|webp);base64,' then raise exception 'bad_photo'; end if;
  code := botohan_private.free_code();
  if code is null then raise exception 'no_codes'; end if;
  insert into bt_contestants(name, name_key, photo) values (p_name, p_name_key, p_photo) returning id into c;
  insert into bt_codes(cid, code) values (c, code);
  return jsonb_build_object('cid', c, 'code', code);
end $$;

create function public.bt_admin_new_code(p_token uuid, p_cid uuid) returns text language plpgsql security definer set search_path = public as $$
declare code text;
begin
  perform botohan_private.admin_ok(p_token);
  code := botohan_private.free_code();
  if code is null then raise exception 'no_codes'; end if;
  insert into bt_codes(cid, code) values (p_cid, code) on conflict (cid) do update set code = excluded.code;
  delete from bt_sessions where kind = 'voter' and cid = p_cid;
  return code;
end $$;

create function public.bt_admin_delete(p_token uuid, p_cid uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform botohan_private.admin_ok(p_token);
  if botohan_private.st()->>'phase' <> 'registration' then raise exception 'reg_closed'; end if;
  delete from bt_contestants where id = p_cid;
end $$;

create function public.bt_admin_eliminate(p_token uuid, p_round int, p_public jsonb, p_tally jsonb, p_eliminated uuid[], p_state jsonb) returns void language plpgsql security definer set search_path = public as $$
begin
  perform botohan_private.admin_ok(p_token);
  if exists (select 1 from bt_results where round = p_round) then raise exception 'already_done'; end if;
  insert into bt_results(round, data) values (p_round, p_public);
  insert into bt_tallies(round, data) values (p_round, p_tally);
  update bt_contestants set status = 'eliminated', out_round = p_round where id = any(p_eliminated);
  update bt_kv set v = p_state where k = 'state';
end $$;

create function public.bt_admin_undo(p_token uuid, p_round int, p_state jsonb) returns void language plpgsql security definer set search_path = public as $$
begin
  perform botohan_private.admin_ok(p_token);
  update bt_contestants set status = 'active', out_round = null where out_round = p_round;
  delete from bt_results where round = p_round;
  delete from bt_tallies where round = p_round;
  update bt_kv set v = p_state where k = 'state';
end $$;

create function public.bt_admin_reset(p_token uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform botohan_private.admin_ok(p_token);
  delete from bt_ballots where true; delete from bt_results where true; delete from bt_tallies where true;
  delete from bt_codes where true; delete from bt_contestants where true;
  delete from bt_sessions where kind = 'voter';
  update bt_kv set v = '{"phase":"registration","round":0,"open":false}' where k = 'state';
end $$;

create function public.bt_admin_restart(p_token uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  perform botohan_private.admin_ok(p_token);
  delete from bt_ballots where true; delete from bt_results where true; delete from bt_tallies where true;
  update bt_contestants set status = 'active', out_round = null where true;
  delete from bt_sessions where kind = 'voter';
  update bt_kv set v = '{"phase":"registration","round":0,"open":false}' where k = 'state';
end $$;

-- ---------- permissions ----------
revoke all on schema botohan_private from public, anon, authenticated;
revoke execute on all functions in schema botohan_private from public, anon, authenticated;
do $$ declare f text; begin
  foreach f in array array['bt_public()','bt_photos(uuid[])','bt_voter_login(text)','bt_cast_vote(uuid,uuid,text)',
    'bt_admin_login(text)','bt_admin_change_pin(uuid,text)','bt_admin_data(uuid)','bt_admin_save_config(uuid,jsonb)',
    'bt_admin_set_state(uuid,jsonb,integer)','bt_admin_register(uuid,text,text,text)','bt_admin_new_code(uuid,uuid)',
    'bt_admin_delete(uuid,uuid)','bt_admin_eliminate(uuid,integer,jsonb,jsonb,uuid[],jsonb)','bt_admin_undo(uuid,integer,jsonb)','bt_admin_reset(uuid)','bt_admin_restart(uuid)'] loop
    execute format('revoke execute on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop; end $$;

-- tell the API to pick up the new functions
notify pgrst, 'reload schema';
