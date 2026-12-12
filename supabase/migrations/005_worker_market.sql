begin;

create table alchemy_private.worker_market_quota (
  singleton boolean primary key check (singleton),
  window_start timestamptz not null,
  requests integer not null
);

create function public.worker_save_candles(p_symbol text, p_rows jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  current_minute timestamptz;
  request_count integer;
  saved_rows jsonb;
begin
  if p_symbol is null or p_symbol not in ('BTC', 'ETH')
     or p_rows is null or jsonb_typeof(p_rows) <> 'array'
     or jsonb_array_length(p_rows) not between 1 and 300 then
    raise exception 'invalid worker batch';
  end if;

  -- The quota row serializes worker requests across server instances and key rotation.
  insert into alchemy_private.worker_market_quota values (true, clock_timestamp(), 0)
  on conflict do nothing;
  perform 1 from alchemy_private.worker_market_quota where singleton for update;
  current_minute := date_trunc('minute', clock_timestamp());
  update alchemy_private.worker_market_quota
    set requests = case when window_start = current_minute then least(requests + 1, 61) else 1 end,
        window_start = current_minute
    where singleton
    returning requests into request_count;
  if request_count > 60 then return -1; end if;

  -- Exclude concurrent writes through the existing market RPC during the check and save.
  -- Lock in the same order as save_candles.
  lock table public.market_symbols in share row exclusive mode;
  lock table public.candles in share row exclusive mode;
  select coalesce(jsonb_agg(row_data), '[]'::jsonb) into saved_rows
    from jsonb_array_elements(p_rows) as rows(row_data)
    where not exists (
      select 1 from public.candles c
      where c.exchange = 'gmo' and c.symbol = p_symbol and c.interval = '1min'
        and c.open_time = (row_data->>'open_time')::timestamptz and c.is_closed
    );
  if jsonb_array_length(saved_rows) > 0 then
    perform public.save_candles(p_symbol, '1min', clock_timestamp(), saved_rows);
  end if;
  return jsonb_array_length(saved_rows);
end;
$$;

revoke all on function public.worker_save_candles(text,jsonb) from public,anon,authenticated;
grant execute on function public.worker_save_candles(text,jsonb) to service_role;

commit;
