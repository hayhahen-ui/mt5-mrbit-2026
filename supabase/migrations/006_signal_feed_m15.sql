-- Run after 005. Keep the existing history, unique keys and RLS intact.
begin;

-- The v1 writer is now an internal implementation detail, not a bypass.
revoke execute on function public.publish_signal_v1(jsonb) from public, anon, authenticated, service_role;

create function public.publish_signal_v2(p jsonb) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  sym text := p->>'symbol';
  sid text := p->>'signalId';
  state_name text := p->>'status';
  bar_ms bigint;
  generated bigint;
  expiry bigint;
  received bigint;
  locked jsonb;
  result text;
  field text;
  value double precision;
  side integer;
  px double precision;
  entry_px double precision;
  stop_px double precision;
  target double precision;
  risk double precision;
  reward double precision;
  eps double precision;
  rr double precision;
  score integer;
  reasons jsonb := '[]';
  mutable_fields text[] := array['revision','generatedAt','expiresAt','quoteAt','price',
    'rrLive','rrNet','fomo','newsHigh','status','blockedReasons'];
begin
  if jsonb_typeof(p) is distinct from 'object' or p->'schemaVersion' is distinct from '2'::jsonb
     or sym is null or sym not in ('XAUUSD','XAGUSD') or state_name is null
     or state_name not in ('ACTIVE','BLOCKED','FLAT','NO_DATA','CLOSED')
     or p->>'timeframe' is distinct from 'M15' or p->>'basis' is distinct from 'tick-poll'
     or p->'cadenceSec' is distinct from '20'::jsonb
     or p->'marketClosed' is distinct from to_jsonb(state_name='CLOSED')
     or jsonb_typeof(p->'newsHigh') is distinct from 'boolean'
     or jsonb_typeof(p->'fomo') is distinct from 'boolean' then return 'invalid'; end if;
  foreach field in array array['barTime','generatedAt','expiresAt','revision'] loop
    if jsonb_typeof(p->field) is distinct from 'number' or p->>field !~ '^[0-9]{1,16}$' then
      return 'invalid';
    end if;
  end loop;
  bar_ms := (p->>'barTime')::bigint;
  generated := (p->>'generatedAt')::bigint;
  expiry := (p->>'expiresAt')::bigint;
  if bar_ms <> generated/900000*900000 or sid is distinct from 'sig-'||sym||'-'||bar_ms
     or (p->>'revision')::bigint not between 1 and generated+5000 then return 'invalid'; end if;

  -- Same transaction lock as 005. Even a different Render process must see the first plan.
  perform pg_advisory_xact_lock(5050350);
  received := floor(extract(epoch from clock_timestamp())*1000)::bigint;
  if bar_ms <> received/900000*900000 or generated > received+5000
     or expiry <= received or expiry <= generated then return 'stale'; end if;

  if state_name in ('CLOSED','NO_DATA') then
    if expiry <> generated+60000 or p->'quoteAt' is distinct from 'null'::jsonb then return 'invalid'; end if;
  else
    if jsonb_typeof(p->'quoteAt') is distinct from 'number' or p->>'quoteAt' !~ '^[0-9]{1,16}$'
       or (p->>'quoteAt')::bigint not between bar_ms and generated
       or expiry <> (p->>'quoteAt')::bigint+60000
       or p->>'quoteSource' is distinct from 'Gold-API' then return 'invalid'; end if;
  end if;

  foreach field in array array['price','ema20','entry','sl','tp1','tp2','tp3'] loop
    if state_name in ('CLOSED','NO_DATA') or (state_name='FLAT' and field not in ('price','ema20')) then
      if p->field is distinct from 'null'::jsonb then return 'invalid'; end if;
    else
      if jsonb_typeof(p->field) is distinct from 'number' then return 'invalid'; end if;
      value := (p->>field)::double precision;
      if (sym='XAUUSD' and value not between 500 and 20000)
        or (sym='XAGUSD' and value not between 5 and 300) then return 'invalid'; end if;
    end if;
  end loop;

  if state_name in ('ACTIVE','BLOCKED') then
    foreach field in array array['finalScore','baseScore','macroAdj','atrProxy','rrPlanned'] loop
      if jsonb_typeof(p->field) is distinct from 'number' then return 'invalid'; end if;
    end loop;
    score := (p->>'finalScore')::int;
    if (p->>'baseScore')::int not between 0 and 100 or (p->>'macroAdj')::int not between -12 and 8
       or score <> greatest(0, least(100, (p->>'baseScore')::int+(p->>'macroAdj')::int))
       or (p->>'atrProxy')::double precision <= 0 then return 'invalid'; end if;
    side := case p->>'direction' when 'BUY' then 1 when 'SELL' then -1 else 0 end;
    px := (p->>'price')::double precision;
    entry_px := (p->>'entry')::double precision;
    stop_px := (p->>'sl')::double precision;
    target := (p->>'tp1')::double precision;
    if side*(entry_px-stop_px)<=0 or side*(target-entry_px)<=0
       or side*((p->>'tp2')::double precision-target)<=0
       or side*((p->>'tp3')::double precision-(p->>'tp2')::double precision)<=0
       or abs((p->>'rrPlanned')::double precision-(target-entry_px)/(entry_px-stop_px))>1e-8
       then return 'invalid'; end if;
    eps := 8.881784197001252e-16::double precision * greatest(px,stop_px,target);
    if (p->>'fomo')::boolean <> (side*(px-entry_px) > (p->>'atrProxy')::double precision*0.5+eps)
       then return 'invalid'; end if;
    if score<65 then reasons := reasons || '["SCORE_LOW"]'; end if;
    if (p->>'newsHigh')::boolean then reasons := reasons || '["NEWS_HIGH"]'; end if;
    if (p->>'fomo')::boolean then reasons := reasons || '["FOMO"]'; end if;
    risk := side*(px-stop_px);
    reward := side*(target-px);
    if risk<=0 or reward<=0 then
      if p->'rrLive' is distinct from 'null'::jsonb then return 'invalid'; end if;
      reasons := reasons || '["INVALID_PLAN"]';
    else
      rr := reward/risk;
      if jsonb_typeof(p->'rrLive') is distinct from 'number'
         or abs(rr-(p->>'rrLive')::double precision)>1e-8*greatest(1,rr) then return 'invalid'; end if;
      if rr<1.6 or (p->>'rrLive')::double precision<1.6 or reward+eps<1.6*risk
         or side*(target-entry_px)+eps<1.6*side*(entry_px-stop_px) then
        reasons := reasons || '["RR_LOW"]';
      end if;
    end if;
    if p->'blockedReasons' is distinct from reasons or (state_name='ACTIVE')<>(reasons='[]'::jsonb)
       then return 'invalid'; end if;
  else
    if p->>'direction' is distinct from 'FLAT' or (p->>'fomo')::boolean or (p->>'newsHigh')::boolean
       or p->'blockedReasons' is distinct from jsonb_build_array(
          case when state_name='CLOSED' then 'MARKET_CLOSED' else state_name end)
       then return 'invalid'; end if;
  end if;

  -- A retry of an accepted pre-plan FLAT remains idempotent after a plan exists.
  if state_name='FLAT' and exists (
      select 1 from public.signal_events where signal_id=sid and revision=(p->>'revision')::bigint
        and payload=p) then return 'duplicate'; end if;

  -- The first directional event survives a temporary NO_DATA and is indexed by
  -- (signal_id,revision). Never replace it with a later plan, even after a reload.
  select payload into locked from public.signal_events
    where signal_id=sid and symbol=sym and payload->>'schemaVersion'='2'
      and payload->>'status' in ('ACTIVE','BLOCKED') order by revision limit 1;
  if locked is not null and state_name not in ('NO_DATA','CLOSED')
     and (locked - mutable_fields) is distinct from (p - mutable_fields) then return 'conflict'; end if;
  result := public.publish_signal_v1(p);
  if result in ('heartbeat','event') then
    update public.feed_heartbeat set expires_at=least(expiry,bar_ms+900000) where symbol=sym;
  end if;
  return result;
exception when invalid_text_representation or numeric_value_out_of_range then return 'invalid';
end;
$$;
revoke all on function public.publish_signal_v2(jsonb) from public, anon, authenticated;
grant execute on function public.publish_signal_v2(jsonb) to service_role;
commit;
