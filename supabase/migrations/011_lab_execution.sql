-- Requires 001, 002, 003 only. No live permission is created by this migration.
begin;
create table alchemy_private.lab_execution (
 user_id uuid primary key references auth.users,
 revision uuid not null default gen_random_uuid(),
 stopped boolean not null default true,
 terms jsonb, stopped_at timestamptz,
 check (stopped = (terms is null))
);
create table alchemy_private.lab_dispatch (
 user_id uuid not null references auth.users, id text not null,
 revision uuid not null, cut bigint not null, deadline bigint not null,
 snapshot_at timestamptz not null, dispatched_at timestamptz, settled_at timestamptz,
 primary key(user_id,id), unique(user_id,revision), unique(user_id,cut)
);
create unique index lab_one_unresolved on alchemy_private.lab_dispatch(user_id) where settled_at is null;
create table alchemy_private.lab_executor_nonce(
 nonce text primary key, seen timestamptz not null default clock_timestamp()
);
alter table alchemy_private.lab_execution enable row level security;
alter table alchemy_private.lab_dispatch enable row level security;
alter table alchemy_private.lab_executor_nonce enable row level security;
revoke all on alchemy_private.lab_execution,alchemy_private.lab_dispatch,alchemy_private.lab_executor_nonce
 from public,anon,authenticated,service_role;

create function alchemy_private.lab_invalidate() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update alchemy_private.lab_execution set stopped=true,terms=null,revision=gen_random_uuid(),
 stopped_at=clock_timestamp() where user_id=new.user_id;
 return new;
end $$;
revoke all on function alchemy_private.lab_invalidate() from public,anon,authenticated,service_role;
create trigger invalidate_execution_policy after insert or update of policy,stopped on public.lab_sim_controls
 for each row execute function alchemy_private.lab_invalidate();
create trigger invalidate_execution_split after insert on public.ledger_entries
 for each row execute function alchemy_private.lab_invalidate();

create function public.lab_execution_gate(p_user uuid,p_op text,p_body jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 g alchemy_private.lab_execution; c public.lab_sim_controls;
 j public.ledger_entries; a public.ledger_entries; snap public.equity_snapshots;
 t bigint; h bigint; s jsonb; b jsonb; f jsonb;
begin
 if not exists(select 1 from alchemy_private.admin where user_id=p_user) then raise exception 'FORBIDDEN'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 t:=floor(extract(epoch from clock_timestamp())*1000);
 if p_op='nonce' then
   if (p_body->>'nonce' ~ '^[0-9a-f]{32}$' and abs(t-(p_body->>'stamp')::bigint*1000)<=15000) is not true then raise exception 'STALE'; end if;
   delete from alchemy_private.lab_executor_nonce where seen<clock_timestamp()-interval '1 minute';
   if (select count(*) from alchemy_private.lab_executor_nonce)>=120 then raise exception 'QUOTA'; end if;
   insert into alchemy_private.lab_executor_nonce(nonce) values(p_body->>'nonce');
   return 'true'::jsonb;
 end if;
 if p_op='stop' then
   insert into alchemy_private.lab_execution(user_id,stopped_at) values(p_user,clock_timestamp())
   on conflict(user_id) do update set stopped=true,terms=null,stopped_at=clock_timestamp(),revision=gen_random_uuid();
 end if;
 select * into g from alchemy_private.lab_execution where user_id=p_user for update;
 if p_op in ('status','stop') then
   return jsonb_build_object('stopped',coalesce(g.stopped,true),'stoppedAt',g.stopped_at,
     'unresolved',exists(select 1 from alchemy_private.lab_dispatch where user_id=p_user and settled_at is null));
 end if;
 if p_op='settle' then
   update alchemy_private.lab_dispatch set settled_at=coalesce(settled_at,clock_timestamp())
   where user_id=p_user and id=p_body->>'id' and cut=(p_body->>'cut')::bigint and dispatched_at is not null;
   if not found then raise exception 'CONFLICT'; end if;
   return jsonb_build_object('settled',p_body->>'id');
 end if;
 if p_op is null or p_op not in ('state','prepare','claim','dispatch') then raise exception 'INPUT'; end if;
 if g.user_id is null then raise exception 'DISABLED'; end if;
 select * into strict c from public.lab_sim_controls where user_id=p_user;
 select * into j from public.ledger_entries where user_id=p_user and asset='JPY' order by id desc limit 1;
 select * into a from public.ledger_entries where user_id=p_user and asset=c.policy->>'symbol' order by id desc limit 1;
 s:=jsonb_build_object('revision',g.revision,'at',t,'stopped',g.stopped or c.stopped,
 'terms',g.terms,'policy',c.policy,'jpy',jsonb_build_object('core',j.core::text,'lab',j.lab::text),
 'coin',jsonb_build_object('core',a.core::text,'lab',a.lab::text));
 if p_op='state' then return s; end if;
 h:=t-t%3600000;
 if (not g.stopped and not c.stopped and c.policy->>'symbol' in ('BTC','ETH')
   and c.policy->>'onStop'='cancel' and g.terms->>'strategy'='knn-1h-shadow-v2'
   and g.terms->'maxSpreadBps'=c.policy->'maxSpreadBps' and g.terms->'ttlSeconds'=c.policy->'ttlSeconds'
   and (g.terms->>'validFrom')::bigint<=h
   and ((c.policy->>'runtime'='continuous' and not (c.policy ? 'hours') and g.terms->'expires'='null'::jsonb)
     or (not (c.policy ? 'runtime') and (c.policy->>'hours')::int between 1 and 24
       and (g.terms->>'expires')::bigint>t
       and (g.terms->>'expires')::bigint-(g.terms->>'validFrom')::bigint=(c.policy->>'hours')::bigint*3600000))
   and t-h<300000 and j.id is not null and a.id is not null) is not true then raise exception 'DISABLED';end if;
 select * into snap from public.equity_snapshots where user_id=p_user order by captured_at desc limit 1;
 if snap.captured_at is null or snap.captured_at not between clock_timestamp()-interval '5 minutes' and clock_timestamp()
 or exists(select 1 from public.portfolio_sync_runs where user_id=p_user and status='running')
 or (select status from public.portfolio_sync_runs where user_id=p_user and request->>'unit'='balances' order by started_at desc limit 1) is distinct from 'success'
 then raise exception 'STALE_BALANCE'; end if;
 select value into strict b from jsonb_array_elements(snap.valuation->'details') where value->>'asset'='JPY';
 select value into strict f from jsonb_array_elements(snap.valuation->'details') where value->>'asset'=c.policy->>'symbol';
 if ((b->>'total')::numeric=j.lab+j.core and (f->>'total')::numeric=a.lab+a.core
 and (b->>'available')::numeric=j.lab+j.core and (f->>'available')::numeric=a.lab+a.core) is not true then raise exception 'BALANCE';end if;
 s:=s||jsonb_build_object('snapshot',jsonb_build_object('at',snap.captured_at,
   'jpy',jsonb_build_object('asset',b->>'asset','total',b->>'total','available',b->>'available'),
   'coin',jsonb_build_object('asset',f->>'asset','total',f->>'total','available',f->>'available')));
 if p_op='prepare' then return s; end if;
 if (p_body->>'revision'=g.revision::text and (p_body->>'cut')::bigint=h
 and p_body->'snapshot'=s->'snapshot' and p_body->>'id' ~ '^[a-f0-9]{32}$'
 and (p_body->>'until')::bigint between t+1 and least(t+10000,(g.terms->>'expires')::bigint)) is not true then raise exception 'CONFLICT';end if;
 if p_op='claim' then
   insert into alchemy_private.lab_dispatch(user_id,id,revision,cut,deadline,snapshot_at)
   values(p_user,p_body->>'id',g.revision,h,(p_body->>'until')::bigint,snap.captured_at);
   return s||jsonb_build_object('claimed',p_body->>'id');
 end if;
 update alchemy_private.lab_dispatch set dispatched_at=clock_timestamp()
 where user_id=p_user and revision=g.revision and cut=h and id=p_body->>'id' and snapshot_at=snap.captured_at
 and deadline=(p_body->>'until')::bigint and dispatched_at is null and settled_at is null;
 if not found then raise exception 'CONFLICT';end if;
 return s||jsonb_build_object('dispatched',p_body->>'id');
end $$;
revoke all on function public.lab_execution_gate(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.lab_execution_gate(uuid,text,jsonb) to service_role;
commit;
