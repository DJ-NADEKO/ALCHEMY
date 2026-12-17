begin;
create table alchemy_private.runtime_health (
 id text primary key, received timestamptz not null, first_seen timestamptz not null,
 observed_seconds double precision not null default 0, payload jsonb not null
);
create table alchemy_private.runtime_limit (bucket text primary key, minute timestamptz, hits int);

alter table alchemy_private.runtime_health enable row level security;
alter table alchemy_private.runtime_limit enable row level security;
revoke all on alchemy_private.runtime_health, alchemy_private.runtime_limit from public,anon,authenticated,service_role;

create function public.runtime_control(op text, rid text, sid uuid, payload_in jsonb,
 nonce_in text, stamp bigint) returns jsonb language plpgsql security definer set search_path='' as $$
declare

 t timestamptz;
 n int;
begin
 if op not in ('heartbeat','read') or op is null then raise exception 'invalid operation'; end if;
 t:=clock_timestamp();
 insert into alchemy_private.runtime_limit as q values(op,date_trunc('minute',t),1)
 on conflict(bucket) do update set hits=case when q.minute=excluded.minute then least(61,q.hits+1) else 1 end,
 minute=excluded.minute returning hits into n;
 if n>60 then return '{"error":429}'; end if;
 if op='read' then
   return coalesce((select jsonb_agg(jsonb_build_object('id',id,'received',received,'firstSeen',first_seen,
     'observed',observed_seconds,'sample',payload) order by id) from alchemy_private.runtime_health),'[]'::jsonb);
 end if;

 t:=clock_timestamp();
 if stamp is null or abs(extract(epoch from t)::bigint-stamp)>300 or sid is null or rid is null or nonce_in is null then return '{"error":401}'; end if;
 delete from alchemy_private.worker_market_nonce where expires_at<=t;
 insert into alchemy_private.worker_market_nonce values(rid,nonce_in,to_timestamp(stamp+301)) on conflict do nothing;
 if not found then return '{"error":409}'; end if;
 if op='heartbeat' then
   insert into alchemy_private.runtime_health as h(id,received,first_seen,payload) values(rid,t,t,payload_in)
   on conflict(id) do update set received=t,payload=payload_in,
    observed_seconds=h.observed_seconds+case when h.payload->>'state'='stopped' then 0 else
     least(extract(epoch from (t-h.received)),(h.payload->>'interval')::int) end
   where (payload_in->>'started')::bigint >= (h.payload->>'started')::bigint
     and (payload_in->>'sent')::bigint > (h.payload->>'sent')::bigint;
   return '{"ok":true}';
 end if;
end $$;
revoke all on function public.runtime_control(text,text,uuid,jsonb,text,bigint) from public,anon,authenticated;
grant execute on function public.runtime_control(text,text,uuid,jsonb,text,bigint) to service_role;
commit;
