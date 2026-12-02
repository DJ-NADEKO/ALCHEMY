begin;
create schema if not exists alchemy_private;
create table alchemy_private.admin (singleton boolean primary key default true check(singleton), user_id uuid unique not null references auth.users(id));
revoke all on schema alchemy_private from public, anon, authenticated;
create function public.is_alchemy_admin() returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from alchemy_private.admin where user_id=(select auth.uid()))
$$;
revoke all on function public.is_alchemy_admin() from public, anon;
grant execute on function public.is_alchemy_admin() to authenticated;
create table public.market_symbols(exchange text not null,symbol text not null,base_asset text not null,quote_asset text not null,enabled boolean not null default true,updated_at timestamptz not null default now(),primary key(exchange,symbol));
create table public.candles(exchange text not null,symbol text not null,interval text not null,open_time timestamptz not null,open numeric not null,high numeric not null,low numeric not null,close numeric not null,volume numeric not null,fetched_at timestamptz not null,is_closed boolean not null,primary key(exchange,symbol,interval,open_time),foreign key(exchange,symbol) references public.market_symbols);
create table public.sync_runs(id bigint generated always as identity primary key,provider text not null,started_at timestamptz not null,finished_at timestamptz not null,status text not null,error_code text,row_count integer not null);
alter table public.market_symbols enable row level security;
alter table public.candles enable row level security;
alter table public.sync_runs enable row level security;
revoke all on public.market_symbols,public.candles,public.sync_runs from public,anon,authenticated;
grant select on public.market_symbols,public.candles,public.sync_runs to authenticated;
grant all on public.market_symbols,public.candles,public.sync_runs to service_role;
create policy admin_read on public.market_symbols for select to authenticated using ((select public.is_alchemy_admin()));
create policy admin_read on public.candles for select to authenticated using ((select public.is_alchemy_admin()));
create policy admin_read on public.sync_runs for select to authenticated using ((select public.is_alchemy_admin()));
create function public.save_candles(p_symbol text,p_interval text,p_time timestamptz,p_rows jsonb) returns void language plpgsql set search_path='' as $$
begin
  insert into public.market_symbols(exchange,symbol,base_asset,quote_asset) values ('gmo',p_symbol,p_symbol,'JPY') on conflict (exchange,symbol) do update set updated_at=greatest(market_symbols.updated_at,p_time);
  insert into public.candles select 'gmo',p_symbol,p_interval,r.* from jsonb_to_recordset(p_rows) as r(open_time timestamptz,open numeric,high numeric,low numeric,close numeric,volume numeric,fetched_at timestamptz,is_closed boolean)
  on conflict(exchange,symbol,interval,open_time) do update set open=excluded.open,high=excluded.high,low=excluded.low,close=excluded.close,volume=excluded.volume,fetched_at=excluded.fetched_at,is_closed=excluded.is_closed where candles.fetched_at<=excluded.fetched_at;
  insert into public.sync_runs(provider,started_at,finished_at,status,row_count) values ('gmo',p_time,clock_timestamp(),'success',jsonb_array_length(p_rows));
end $$;
revoke all on function public.save_candles(text,text,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.save_candles(text,text,timestamptz,jsonb) to service_role;
commit;
