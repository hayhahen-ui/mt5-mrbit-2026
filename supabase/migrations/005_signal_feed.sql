-- Browser observations only. The API can read and invoke one atomic writer.
begin;
create table public.signals_current (
  symbol text primary key check (symbol in ('XAUUSD','XAGUSD')),
  signal_id text not null,
  revision bigint not null check (revision > 0),
  payload jsonb not null,
  check (payload->>'symbol' = symbol and payload->>'signalId' = signal_id
         and (payload->>'revision')::bigint = revision)
);
create table public.signal_events (
  id bigint generated always as identity primary key,
  symbol text not null check (symbol in ('XAUUSD','XAGUSD')),
  signal_id text not null,
  revision bigint not null,
  payload jsonb not null,
  received_at bigint not null,
  unique (signal_id, revision)
);
create index signal_events_symbol_id on public.signal_events(symbol, id);
create table public.feed_heartbeat (
  symbol text primary key references public.signals_current(symbol),
  received_at bigint not null,
  expires_at bigint not null
);
alter table public.signals_current enable row level security;
alter table public.signal_events enable row level security;
alter table public.feed_heartbeat enable row level security;
revoke all on public.signals_current, public.signal_events, public.feed_heartbeat
  from public, anon, authenticated, service_role;
revoke all on sequence public.signal_events_id_seq from public, anon, authenticated, service_role;
grant select on public.signals_current, public.signal_events, public.feed_heartbeat to service_role;

create function public.publish_signal_v1(p jsonb) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  sym text := p->>'symbol';
  sid text := p->>'signalId';
  rev bigint := (p->>'revision')::bigint;
  prev jsonb;
  seen jsonb;
  received bigint;
  changed boolean;
  -- Keep in sync with materialKey(). A heartbeat refreshes volatile measurements
  -- but never appends a second event just because the quote timestamp changed.
  volatile_fields text[] := array['revision','generatedAt','expiresAt','quoteAt',
    'price','ema20','roc10','rrLive','rrNet'];
begin
  -- Serialize both symbols so an event cursor cannot skip a later commit with a lower id.
  perform pg_advisory_xact_lock(5050350);
  received := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
  select payload into prev from public.signals_current where symbol = sym;
  select payload into seen from public.signal_events where signal_id = sid and revision = rev;
  if seen is null and prev->>'signalId' = sid and (prev->>'revision')::bigint = rev then
    seen := prev;
  end if;
  if seen is not null then
    if seen = p then return 'duplicate'; end if;
    return 'conflict';
  end if;
  if prev is not null and (rev <= (prev->>'revision')::bigint
      or (p->>'generatedAt')::bigint < (prev->>'generatedAt')::bigint
      or (p->>'quoteAt')::bigint < (prev->>'quoteAt')::bigint) then
    return 'stale';
  end if;
  changed := prev is null or (prev - volatile_fields) is distinct from (p - volatile_fields);
  insert into public.signals_current values (sym, sid, rev, p)
  on conflict (symbol) do update set signal_id = excluded.signal_id,
    revision = excluded.revision, payload = excluded.payload;
  insert into public.feed_heartbeat values (sym, received, (p->>'expiresAt')::bigint)
  on conflict (symbol) do update set received_at = excluded.received_at, expires_at = excluded.expires_at;
  if changed then
    insert into public.signal_events (symbol, signal_id, revision, payload, received_at)
      values (sym, sid, rev, p, received);
    return 'event';
  end if;
  return 'heartbeat';
end;
$$;
revoke all on function public.publish_signal_v1(jsonb) from public, anon, authenticated;
grant execute on function public.publish_signal_v1(jsonb) to service_role;
commit;
