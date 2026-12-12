begin;
create table alchemy_private.worker_market_nonce (
  key_id text not null,
  nonce text not null,
  expires_at timestamptz not null,
  primary key (key_id, nonce)
);
create index on alchemy_private.worker_market_nonce(expires_at);
alter table alchemy_private.worker_market_nonce enable row level security;
revoke all on alchemy_private.worker_market_nonce from public, anon, authenticated, service_role;

create function public.worker_save_signed_candles(
  p_key_id text, p_nonce text, p_timestamp bigint, p_symbol text, p_rows jsonb
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  current_second bigint;
  used integer;
begin
  if p_key_id is null or p_key_id !~ '^[A-Za-z0-9_-]{1,64}$'
     or p_nonce is null or p_nonce !~ '^[a-f0-9]{32}$' then return -3; end if;

  insert into alchemy_private.worker_market_quota values (true, clock_timestamp(), 0) on conflict do nothing;
  perform 1 from alchemy_private.worker_market_quota where singleton for update;
  current_second := floor(extract(epoch from clock_timestamp()));
  if p_timestamp is null or p_timestamp not between current_second - 300 and current_second + 300
  then return -3; end if;

  delete from alchemy_private.worker_market_nonce where expires_at <= to_timestamp(current_second);
  if exists (select 1 from alchemy_private.worker_market_nonce where key_id = p_key_id and nonce = p_nonce)
  then return -2; end if;
  select requests into used from alchemy_private.worker_market_quota
    where singleton and window_start = date_trunc('minute', clock_timestamp());
  if used >= 60 then return -1; end if;

  insert into alchemy_private.worker_market_nonce values (p_key_id, p_nonce, to_timestamp(p_timestamp + 301));
  return public.worker_save_candles(p_symbol, p_rows);
end;
$$;
revoke all on function public.worker_save_signed_candles(text,text,bigint,text,jsonb) from public, anon, authenticated;
grant execute on function public.worker_save_signed_candles(text,text,bigint,text,jsonb) to service_role;
revoke execute on function public.worker_save_candles(text,jsonb) from service_role;
commit;
