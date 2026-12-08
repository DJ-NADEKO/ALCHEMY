begin;
create table public.equity_snapshots (
 user_id uuid not null references auth.users, captured_at timestamptz not null, valuation jsonb not null,
 primary key(user_id,captured_at)
);
create table public.portfolio_sync_runs (
 user_id uuid not null references auth.users, id uuid primary key default gen_random_uuid(),
 started_at timestamptz not null default now(), expires_at timestamptz not null default clock_timestamp()+interval '45 seconds',
 finished_at timestamptz, status text not null default 'running', request jsonb not null, coverage jsonb, error_code text
);
create table public.portfolio_events (
 user_id uuid not null references auth.users, source text not null check(source in ('api','csv')), kind text not null, external_id text not null,
 payload jsonb not null, primary key(user_id,source,kind,external_id)
);
create table public.ledger_entries (
 user_id uuid not null references auth.users,id bigint generated always as identity primary key,asset text not null,
 core numeric not null check(core>=0),lab numeric not null check(lab>=0),created_at timestamptz not null default now()
);
create table public.portfolio_import_audit (
 user_id uuid not null references auth.users,id bigint generated always as identity primary key,
 before_value jsonb,after_value jsonb not null,reason text not null,created_at timestamptz not null default now()
);
create index on public.ledger_entries(user_id,asset,id desc);
create index on public.portfolio_sync_runs(user_id,started_at desc);
do $$ declare t text; begin
 foreach t in array array['equity_snapshots','portfolio_sync_runs','portfolio_events','ledger_entries','portfolio_import_audit'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 execute format('create policy admin_self on public.%I for select to authenticated using(user_id=(select auth.uid()) and (select public.is_alchemy_admin()))',t);
 end loop;
end $$;
-- All mutations take the same per-user transaction lock, including imports and allocations.
create function public.portfolio_write(p_user uuid,p_op text,p_body jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare token uuid; rec jsonb; old jsonb; snap jsonb; snapshot_time timestamptz; b numeric; c numeric; l numeric; prior record;
begin
 if not exists(select 1 from alchemy_private.admin where user_id=p_user) then raise exception 'FORBIDDEN';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 if p_op='begin' then
 update public.portfolio_sync_runs set status='expired',finished_at=now(),error_code='EXPIRED' where user_id=p_user and status='running' and expires_at<=clock_timestamp();
 if exists(select 1 from public.portfolio_sync_runs where user_id=p_user and status='running') then raise exception 'BUSY';end if;
 insert into public.portfolio_sync_runs(user_id,request) values(p_user,p_body) returning id into token;
 return to_jsonb(token);
 elsif p_op in ('finish','fail') then
 token=(p_body->>'token')::uuid;
 if not exists(select 1 from public.portfolio_sync_runs where user_id=p_user and id=token and status='running' and expires_at>clock_timestamp()) then raise exception 'EXPIRED';end if;
 if p_op='finish' then
 if p_body ? 'valuation' then insert into public.equity_snapshots values(p_user,(p_body->>'at')::timestamptz,p_body->'valuation');end if;
 for rec in select value from jsonb_array_elements(p_body->'rows') loop
 insert into public.portfolio_events values(p_user,'api',rec->>'kind',rec->>'id',rec) on conflict do nothing;
 end loop;
 end if;
 update public.portfolio_sync_runs set status=case when p_op='fail' then 'failed' else 'success' end,finished_at=now(),coverage=p_body->'coverage',error_code=p_body->>'error' where id=token and expires_at>clock_timestamp();
 if not found then raise exception 'EXPIRED';end if;
 elsif p_op='allocate' then
 if exists(select 1 from public.portfolio_sync_runs where user_id=p_user and status='running' and expires_at>clock_timestamp()) then raise exception 'BUSY';end if;
 select valuation,captured_at into snap,snapshot_time from public.equity_snapshots where user_id=p_user order by captured_at desc limit 1;
 if snapshot_time is null or snapshot_time>clock_timestamp() or snapshot_time<clock_timestamp()-interval '5 minutes' then raise exception 'STALE_BALANCE';end if;
 if snapshot_time is distinct from (p_body->>'snapshotAt')::timestamptz then raise exception 'CONFLICT';end if;
 select (value->>'total')::numeric into b from jsonb_array_elements(snap->'details') where value->>'asset'=p_body->>'asset';
 c=(p_body->>'core')::numeric;l=(p_body->>'lab')::numeric;
 select core,lab into prior from public.ledger_entries where user_id=p_user and asset=p_body->>'asset' order by id desc limit 1;
 if coalesce(prior.core,0)<>(p_body->>'previousCore')::numeric or coalesce(prior.lab,0)<>(p_body->>'previousLab')::numeric then raise exception 'CONFLICT';end if;
 if snap is null or c+l>coalesce(b,0) or c<0 or l<0 then raise exception 'OVERALLOCATED';end if;
 insert into public.ledger_entries(user_id,asset,core,lab) values(p_user,p_body->>'asset',c,l);
 elsif p_op='import' then
 for rec in select value from jsonb_array_elements(p_body->'rows') loop
 select payload into old from public.portfolio_events where user_id=p_user and source='csv' and kind=rec->>'kind' and external_id=rec->>'id';
 if old=rec then continue;end if;
 if exists(select 1 from public.portfolio_events where user_id=p_user and
 (source='api' or external_id<>rec->>'id' or kind<>rec->>'kind') and kind=rec->>'kind' and
 ((external_id=rec->>'id' and source='api') or (payload->>'asset'=rec->>'asset' and payload->>'at'=rec->>'at'))) then raise exception 'DUPLICATE';end if;
 if old is not null and (p_body->'originals'->(rec->>'kind'||':'||(rec->>'id'))) is distinct from old then raise exception 'CONFLICT';end if;
 if old is null and (p_body->'originals') ? (rec->>'kind'||':'||(rec->>'id')) then raise exception 'CONFLICT';end if;
 insert into public.portfolio_events values(p_user,'csv',rec->>'kind',rec->>'id',rec)
 on conflict(user_id,source,kind,external_id) do update set payload=excluded.payload;
 insert into public.portfolio_import_audit(user_id,before_value,after_value,reason) values(p_user,old,rec,p_body->>'reason');
 end loop;
 else raise exception 'INPUT';end if;
 return 'true'::jsonb;
end $$;
revoke all on function public.portfolio_write(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.portfolio_write(uuid,text,jsonb) to service_role;
create function public.portfolio_state() returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
 'snapshots',coalesce((select jsonb_agg(to_jsonb(s) order by captured_at desc) from (select captured_at,valuation from public.equity_snapshots order by captured_at desc limit 120) s),'[]'),
 'events',coalesce((select jsonb_agg(jsonb_build_object('source',source,'payload',payload) order by payload->>'at' desc) from public.portfolio_events),'[]'),
 'allocations',coalesce((select jsonb_agg(to_jsonb(a)) from (select distinct on(asset) asset,core::text,lab::text from public.ledger_entries order by asset,id desc) a),'[]'),
 'runs',coalesce((select jsonb_agg(to_jsonb(r) order by started_at desc) from (select started_at,finished_at,case when status='running' and expires_at<now() then 'expired' else status end as status,request,coverage,error_code from public.portfolio_sync_runs order by started_at desc limit 80) r),'[]'),
 'audit',coalesce((select jsonb_agg(to_jsonb(a) order by created_at desc) from (select created_at,reason,before_value,after_value from public.portfolio_import_audit order by id desc limit 50) a),'[]')
 )
$$;
revoke all on function public.portfolio_state() from public,anon;
grant execute on function public.portfolio_state() to authenticated;
commit;




