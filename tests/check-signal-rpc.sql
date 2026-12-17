-- Run on a disposable database after 005. Requires the three Supabase roles.
begin;
do $$
declare
  t text;
  r text;
begin
  foreach t in array array['signals_current','signal_events','feed_heartbeat'] loop
    assert (select relrowsecurity from pg_class where oid = ('public.'||t)::regclass);
    foreach r in array array['anon','authenticated'] loop
      assert not has_table_privilege(r, 'public.'||t, 'SELECT,INSERT,UPDATE,DELETE');
      assert not has_function_privilege(r, 'public.publish_signal_v1(jsonb)', 'EXECUTE');
    end loop;
  end loop;
end $$;
set local role service_role;
do $$
declare
  a jsonb := '{"symbol":"XAUUSD","signalId":"sig-XAUUSD-100","revision":100,"generatedAt":100,
     "quoteAt":99,"expiresAt":60099,"status":"ACTIVE","price":5000}'::jsonb;
  b jsonb := a || '{"revision":101,"generatedAt":101,"quoteAt":101,"price":5001,"expiresAt":60101}'::jsonb;
  f jsonb := '{"symbol":"XAUUSD","signalId":"state-XAUUSD","revision":102,"generatedAt":102,
     "quoteAt":102,"expiresAt":60102,"status":"FLAT"}'::jsonb;
  n bigint;
begin
  assert public.publish_signal_v1(a) = 'event';
  select received_at into n from public.feed_heartbeat where symbol='XAUUSD';
  assert public.publish_signal_v1(a) = 'duplicate';
  assert public.publish_signal_v1(a || '{"price":1000}'::jsonb) = 'conflict';
  assert (select received_at from public.feed_heartbeat where symbol='XAUUSD') = n;
  assert public.publish_signal_v1(b) = 'heartbeat';
  assert public.publish_signal_v1(b) = 'duplicate';
  assert (select payload from public.signals_current where symbol='XAUUSD') = b;
  assert public.publish_signal_v1(f) = 'event';
  assert public.publish_signal_v1(a) = 'duplicate';
  assert public.publish_signal_v1(b) = 'stale';
  assert public.publish_signal_v1(a || '{"revision":103}'::jsonb) = 'stale';
  assert (select payload from public.signals_current where symbol='XAUUSD') = f;
  assert (select count(*) from public.signal_events where symbol='XAUUSD') = 2;
  assert public.publish_signal_v1(f || '{"symbol":"XAGUSD","signalId":"state-XAGUSD"}'::jsonb) = 'event';
  assert (select count(*) from public.feed_heartbeat) = 2;
end $$;
rollback;
