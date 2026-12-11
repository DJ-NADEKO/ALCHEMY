begin;

create table public.lab_sim_orders (
  user_id uuid not null references auth.users,
  id uuid not null,
  asset text not null check (asset ~ '^[A-Z][A-Z0-9]{1,11}$' and asset <> 'JPY'),
  side text not null check (side in ('buy','sell')),
  price numeric not null check (price > 0),
  quantity numeric not null check (quantity > 0),
  fee_rate numeric not null check (fee_rate >= 0 and fee_rate < 1),
  snapshot_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  status text not null check (status in ('prepared','unknown','open','partial','filled','cancel_pending','cancelled')),
  primary key (user_id,id)
);
create unique index on public.lab_sim_orders(user_id)
  where status in ('prepared','unknown','open','partial','cancel_pending');

-- A receipt represents the durable state of the simulator after delivery.
create table public.lab_sim_receipts (
  user_id uuid not null,
  order_id uuid not null,
  primary key(user_id,order_id),
  foreign key(user_id,order_id) references public.lab_sim_orders
);
create table public.lab_sim_fills (
  user_id uuid not null,
  id uuid not null,
  order_id uuid not null,
  quantity numeric not null check(quantity > 0),
  primary key(user_id,id),
  foreign key(user_id,order_id) references public.lab_sim_orders
);
create index on public.lab_sim_fills(user_id,order_id);
create table public.lab_sim_controls (
  user_id uuid primary key references auth.users,
  stopped boolean not null,
  policy jsonb
);

do $$ declare t text; begin
  foreach t in array array['lab_sim_orders','lab_sim_receipts','lab_sim_fills','lab_sim_controls'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
  end loop;
end $$;

create function public.lab_sim(p_user uuid,p_op text,p_body jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  o public.lab_sim_orders%rowtype;
  f public.lab_sim_fills%rowtype;
  order_id uuid := (p_body->>'id')::uuid;
  fill_id uuid;
  coin text := p_body->>'asset';
  direction text := p_body->>'side';
  price numeric;
  quantity numeric;
  fee_rate constant numeric := 0.001;
  locked_asset text;
  required numeric;
  simulated_spent numeric;
  filled numeric;
  snapshot public.equity_snapshots%rowtype;
  limits record;
  stopped boolean;
  state text;
begin
  if not exists(select 1 from alchemy_private.admin where user_id=p_user) then
    raise exception 'FORBIDDEN';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select c.stopped into stopped from public.lab_sim_controls c where c.user_id=p_user;

  if p_op='state' then
    return jsonb_build_object('stopped',coalesce(stopped,false),
      'policy',(select c.policy from public.lab_sim_controls c where c.user_id=p_user),
      'orders',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',q.id,'asset',q.asset,'side',q.side,'price',q.price::text,'quantity',q.quantity::text,
        'status',q.status,'filled',q.filled::text,'snapshotAt',q.snapshot_at,
        'reserved',(case when q.status in ('filled','cancelled') then 0
          when q.side='buy' then (q.quantity-q.filled)*q.price*(1+q.fee_rate)
          else q.quantity-q.filled end)::text
      ) order by q.created_at desc,q.id)
      from (
        select ord.*,coalesce((select sum(x.quantity) from public.lab_sim_fills x
          where x.user_id=p_user and x.order_id=ord.id),0) as filled
        from public.lab_sim_orders ord where ord.user_id=p_user
        order by ord.created_at desc,ord.id limit 50
      ) q
    ),'[]'::jsonb));
  elsif p_op in ('stop','resume') then
    insert into public.lab_sim_controls(user_id,stopped) values(p_user,p_op='stop')
    on conflict(user_id) do update set stopped=excluded.stopped;
    return 'true';
  elsif p_op='policy' then
    insert into public.lab_sim_controls(user_id,stopped,policy)
      values(p_user,false,p_body)
    on conflict(user_id) do update set policy=excluded.policy;
    return 'true';
  end if;

  select * into o from public.lab_sim_orders x where x.user_id=p_user and x.id=order_id;
  if p_op in ('preview','prepare') then
    if coin is null or coin !~ '^[A-Z][A-Z0-9]{1,11}$' or coin='JPY'
      or direction is null or direction not in ('buy','sell')
      or coalesce(p_body->>'price','') !~ '^[0-9]{1,32}(\.[0-9]{1,24})?$'
      or coalesce(p_body->>'quantity','') !~ '^[0-9]{1,32}(\.[0-9]{1,24})?$' then raise exception 'INPUT'; end if;
    price := (p_body->>'price')::numeric;
    quantity := (p_body->>'quantity')::numeric;
    if price<=0 or quantity<=0 then raise exception 'INPUT'; end if;
    if o.id is not null then
      if p_op='prepare' and (o.asset,o.side,o.price,o.quantity,o.snapshot_at) is not distinct from
        (coin,direction,price,quantity,(p_body->>'snapshotAt')::timestamptz) then return 'true'; end if;
      raise exception 'CONFLICT';
    end if;
  end if;

  if p_op in ('preview','prepare','dispatch','dispatch_lost','dispatch_dropped') then
    if p_op like 'dispatch%' then
      if o.status is distinct from 'prepared' then raise exception 'CONFLICT'; end if;
      coin := o.asset; direction := o.side; price := o.price; quantity := o.quantity;
    end if;
    if stopped then raise exception 'LAB_STOPPED'; end if;
    if exists(select 1 from public.portfolio_sync_runs s where s.user_id=p_user
      and s.status='running' and s.expires_at>clock_timestamp()) then raise exception 'BUSY'; end if;
    if exists(select 1 from public.lab_sim_orders x where x.user_id=p_user
      and x.id is distinct from order_id and x.status in ('prepared','unknown','open','partial','cancel_pending'))
      then raise exception 'LAB_OPEN_ORDER'; end if;
    select * into snapshot from public.equity_snapshots s where s.user_id=p_user
      order by s.captured_at desc limit 1;
    if snapshot.captured_at is null or snapshot.captured_at>clock_timestamp()
      or snapshot.captured_at<=clock_timestamp()-interval '5 minutes' then raise exception 'STALE_BALANCE'; end if;
    if p_op='prepare' and snapshot.captured_at is distinct from (p_body->>'snapshotAt')::timestamptz
      then raise exception 'CONFLICT'; end if;

    locked_asset := case when direction='buy' then 'JPY' else coin end;
    required := case when direction='buy' then price*quantity*(1+fee_rate) else quantity end;
    select a.core,a.lab,(d->>'total')::numeric as total,(d->>'available')::numeric as available into limits
      from jsonb_array_elements(snapshot.valuation->'details') d
      cross join lateral (select l.core,l.lab from public.ledger_entries l
        where l.user_id=p_user and l.asset=locked_asset order by l.id desc limit 1) a
      where d->>'asset'=locked_asset;
    if limits.total is null or limits.available is null or limits.core+limits.lab>limits.total
      then raise exception 'LAB_ALLOCATION'; end if;
    -- Count gross simulated debits so simulation never creates spendable funds from proceeds.
    select coalesce(sum(case when x.side='buy' then fill.quantity*x.price*(1+x.fee_rate) else fill.quantity end),0)
      into simulated_spent from public.lab_sim_orders x join public.lab_sim_fills fill
        on fill.user_id=x.user_id and fill.order_id=x.id
      where x.user_id=p_user and
        (case when x.side='buy' then 'JPY' else x.asset end)=locked_asset;
    if required+simulated_spent>least(limits.lab,limits.available-limits.core)
      then raise exception 'LAB_FUNDS'; end if;
    if p_op='preview' then
      return jsonb_build_object('notional',(price*quantity)::text,'fee',(price*quantity*fee_rate)::text,
        'reserved',required::text,'reservedAsset',locked_asset,'snapshotAt',snapshot.captured_at);
    elsif p_op='prepare' then
      insert into public.lab_sim_orders(user_id,id,asset,side,price,quantity,fee_rate,snapshot_at,status)
        values(p_user,order_id,coin,direction,price,quantity,fee_rate,snapshot.captured_at,'prepared');
      return 'true';
    end if;

    if p_op<>'dispatch_dropped' then
      insert into public.lab_sim_receipts values(p_user,order_id);
    end if;
    state := case when p_op='dispatch' then 'open' else 'unknown' end;
  elsif o.id is null then
    raise exception 'CONFLICT';
  elsif p_op='reconcile' and o.status='unknown' then
    state := case when exists(select 1 from public.lab_sim_receipts r
      where r.user_id=p_user and r.order_id=o.id) then 'open' else 'cancelled' end;
  elsif p_op='cancel' and o.status in ('prepared','open','partial') then
    state := case when o.status='prepared' then 'cancelled' else 'cancel_pending' end;
  elsif p_op='confirm_cancel' and o.status='cancel_pending' then
    state := 'cancelled';
  elsif p_op='fill' then
    fill_id := (p_body->>'fillId')::uuid;
    if coalesce(p_body->>'quantity','') !~ '^[0-9]{1,32}(\.[0-9]{1,24})?$' then raise exception 'INPUT'; end if;
    quantity := (p_body->>'quantity')::numeric;
    select * into f from public.lab_sim_fills x where x.user_id=p_user and x.id=fill_id;
    if found then
      if (f.order_id,f.quantity)=(o.id,quantity) then return 'true'; end if;
      raise exception 'CONFLICT';
    end if;
    if o.status not in ('open','partial','cancel_pending') or quantity<=0 then raise exception 'CONFLICT'; end if;
    select coalesce(sum(x.quantity),0) into filled from public.lab_sim_fills x
      where x.user_id=p_user and x.order_id=o.id;
    filled := filled+quantity;
    if filled>o.quantity then raise exception 'CONFLICT'; end if;
    insert into public.lab_sim_fills values(p_user,fill_id,o.id,quantity);
    state := case when filled=o.quantity then 'filled'
      when o.status='cancel_pending' then 'cancel_pending' else 'partial' end;
  else
    raise exception 'CONFLICT';
  end if;
  update public.lab_sim_orders x set status=state where x.user_id=p_user and x.id=order_id;
  return 'true';
end $$;
revoke all on function public.lab_sim(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.lab_sim(uuid,text,jsonb) to service_role;
commit;
