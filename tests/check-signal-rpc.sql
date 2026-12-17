-- Run on a disposable database after 005 and 006. Requires the three Supabase roles.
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
      assert not has_function_privilege(r, 'public.publish_signal_v2(jsonb)', 'EXECUTE');
    end loop;
  end loop;
end $$;
set local role service_role;
do $$
declare
  ms bigint := floor(extract(epoch from clock_timestamp())*1000)::bigint;
  bar bigint := ms/900000*900000;
  a jsonb := jsonb_build_object('schemaVersion',2,'symbol','XAUUSD','signalId','sig-XAUUSD-'||bar,
    'timeframe','M15','basis','tick-poll','cadenceSec',20,'barTime',bar,'revision',ms,
    'generatedAt',ms,'quoteAt',ms,'expiresAt',ms+60000,'quoteSource','Gold-API',
    'status','ACTIVE','direction','BUY','baseScore',65,'finalScore',65,'macroAdj',0,
    'price',4000,'ema20',3999,'roc10',0.1,'engine','SMC','entry',4000,'sl',3995,
    'tp1',4008,'tp2',4010,'tp3',4015,'atrProxy',3,'rrPlanned',1.6,'rrLive',1.6,
    'feeBasis','EXNESS_RT_USD_OZ','feeUsdPerOz',null,'rrNet',null,
    'marketClosed',false,'newsHigh',false,'fomo',false,'blockedReasons','[]'::jsonb);
  b jsonb := a || jsonb_build_object('revision',ms+1,'price',3999,'rrLive',2.25);
  wait_row jsonb := a || jsonb_build_object('revision',ms+2,'status','BLOCKED',
    'newsHigh',true,'blockedReasons','["NEWS_HIGH"]'::jsonb);
  offline jsonb := a || jsonb_build_object('revision',ms+3,'status','NO_DATA','direction','FLAT',
    'blockedReasons','["NO_DATA"]'::jsonb,'quoteAt',null,'price',null,'quoteSource',null,
    'ema20',null,'roc10',null,'entry',null,'sl',null,'tp1',null,'tp2',null,'tp3',null,
    'engine',null,'atrProxy',null,'rrPlanned',null,'rrLive',null,'baseScore',null,'macroAdj',null,'finalScore',null);
  silver jsonb := a || jsonb_build_object('signalId','sig-XAGUSD-'||bar,'symbol','XAGUSD',
    'price',40,'ema20',41,'direction','SELL','entry',40,'sl',45,'tp1',32,'tp2',30,'tp3',25);
  flat_row jsonb := a || jsonb_build_object('revision',ms-1,'status','FLAT','direction','FLAT',
    'blockedReasons','["FLAT"]'::jsonb,'entry',null,'sl',null,'tp1',null,'tp2',null,'tp3',null,
    'atrProxy',null,'rrPlanned',null,'rrLive',null);
  n bigint;
begin
  assert not has_function_privilege(current_user, 'public.publish_signal_v1(jsonb)', 'EXECUTE');
  assert public.publish_signal_v2(a || '{"barTime":1}'::jsonb) = 'invalid';
  assert public.publish_signal_v2(a || '{"price":40}'::jsonb) = 'invalid';
  assert public.publish_signal_v2(silver || '{"sl":4000}'::jsonb) = 'invalid';
  assert public.publish_signal_v2(a || '{"newsHigh":true}'::jsonb) = 'invalid';
  assert public.publish_signal_v2(a || '{"baseScore":64,"finalScore":64}'::jsonb) = 'invalid';
  assert public.publish_signal_v2(a || '{"price":4003,"rrLive":0.625}'::jsonb) = 'invalid';
  assert public.publish_signal_v2(a || '{"price":4001,"rrLive":1.1666666666666667}'::jsonb) = 'invalid';
  assert public.publish_signal_v2(flat_row) = 'event';
  assert public.publish_signal_v2(a) = 'event';
  assert public.publish_signal_v2(flat_row) = 'duplicate';
  assert public.publish_signal_v2(flat_row || jsonb_build_object('revision',ms+1)) = 'conflict';
  assert public.publish_signal_v2(silver) = 'event';
  select received_at into n from public.feed_heartbeat where symbol='XAUUSD';
  assert public.publish_signal_v2(a) = 'duplicate';
  assert public.publish_signal_v2(a || '{"price":3999,"rrLive":2.25}'::jsonb) = 'conflict';
  assert (select received_at from public.feed_heartbeat where symbol='XAUUSD') = n;
  assert public.publish_signal_v2(b) = 'heartbeat';
  assert public.publish_signal_v2(b) = 'duplicate';
  assert public.publish_signal_v2(wait_row) = 'event';
  assert public.publish_signal_v2(b) = 'stale';
  assert public.publish_signal_v2(offline) = 'event';
  assert public.publish_signal_v2(a || jsonb_build_object('revision',ms+4,'baseScore',70,'finalScore',70)) = 'conflict';
  assert public.publish_signal_v2(a || jsonb_build_object('revision',ms+5,'tp3',4017)) = 'conflict';
  assert (select payload from public.signals_current where symbol='XAUUSD') = offline;
  assert public.publish_signal_v2(a || jsonb_build_object('revision',ms+6)) = 'event';
  assert public.publish_signal_v2(a) = 'duplicate';
  assert (select count(*) from public.signal_events where symbol='XAUUSD') = 5;
  assert (select payload from public.signals_current where symbol='XAGUSD') = silver;
  assert (select count(*) from public.feed_heartbeat) = 2;
  assert (select max(expires_at) from public.feed_heartbeat) <= bar+900000;
end $$;
rollback;
