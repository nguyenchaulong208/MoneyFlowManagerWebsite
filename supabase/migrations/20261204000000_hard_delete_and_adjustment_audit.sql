-- Remove deleted transactions/accounts from the movement ledger and keep manual
-- balance edits in a separate audit log.
begin;

create table if not exists public.account_balance_adjustment_logs (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  account_kind text not null check (account_kind in ('asset', 'liability')),
  account_id text not null,
  account_name text not null,
  balance_delta bigint not null check (balance_delta <> 0),
  old_balance bigint not null,
  new_balance bigint not null,
  note text not null default '',
  user_id uuid references auth.users (id) on delete set null,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (new_balance - old_balance = balance_delta)
);

create index if not exists account_balance_adjustment_logs_account_date_idx
  on public.account_balance_adjustment_logs (space_id, account_kind, account_id, occurred_at, created_at, id);

alter table public.account_balance_adjustment_logs enable row level security;
drop policy if exists "Members can view balance adjustment logs" on public.account_balance_adjustment_logs;
create policy "Members can view balance adjustment logs" on public.account_balance_adjustment_logs
  for select to authenticated using (public.is_space_member(space_id));
grant select on public.account_balance_adjustment_logs to authenticated;
revoke insert, update, delete on public.account_balance_adjustment_logs from public, anon, authenticated;

-- Preserve the existing manual edits as audit events, then remove them from the ledger.
with balances as (
  select item.*,
    sum(item.amount) over (
      partition by item.space_id, item.account_kind, item.account_id
      order by item.occurred_at, item.created_at, item.id
      rows between unbounded preceding and current row
    )::bigint as balance_after
  from public.account_movements as item
  where item.source_transaction_id is null
    or exists (
      select 1 from public.transactions as tx
      where tx.id = item.source_transaction_id
    )
)
insert into public.account_balance_adjustment_logs (
  id, space_id, account_kind, account_id, account_name, balance_delta,
  old_balance, new_balance, note, occurred_at, created_at
)
select id, space_id, account_kind, account_id, account_name, amount,
  balance_after - amount, balance_after, note, occurred_at, created_at
from balances
where movement_type = 'adjustment'
on conflict (id) do nothing;

delete from public.account_movements where movement_type = 'adjustment';

-- Earlier DELETE triggers wrote a reversal but left the original transaction movements.
-- Their net effect is zero, so remove complete orphan transaction histories without
-- changing account balances.
delete from public.account_movements as movement
where movement.source_transaction_id is not null
  and not exists (
    select 1 from public.transactions as tx
    where tx.id = movement.source_transaction_id
  );

create or replace function public.reject_account_adjustment_movement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.movement_type = 'adjustment' then
    raise exception 'Balance adjustments must be written to account_balance_adjustment_logs';
  end if;
  return new;
end;
$$;

drop trigger if exists reject_account_adjustment_movement on public.account_movements;
create trigger reject_account_adjustment_movement before insert on public.account_movements
for each row execute function public.reject_account_adjustment_movement();

create or replace function public.prevent_direct_account_balance_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  balance_delta bigint;
  old_balance bigint;
  new_balance bigint;
begin
  if coalesce(current_setting('app.apply_account_movement', true), '') = 'on'
    or coalesce(current_setting('app.import_movement_history', true), '') = 'on' then
    return new;
  end if;

  if tg_table_name = 'assets' then
    old_balance := old.value;
    new_balance := new.value;
  else
    old_balance := old.amount;
    new_balance := new.amount;
  end if;
  balance_delta := new_balance - old_balance;

  if balance_delta <> 0 then
    insert into public.account_balance_adjustment_logs (
      space_id, account_kind, account_id, account_name, balance_delta,
      old_balance, new_balance, user_id
    ) values (
      new.space_id,
      case when tg_table_name = 'assets' then 'asset' else 'liability' end,
      new.id, new.name, balance_delta, old_balance, new_balance, auth.uid()
    );
  end if;
  return new;
end;
$$;

create or replace function public.purge_deleted_transaction_movements()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  movement record;
begin
  for movement in
    select account_kind, account_id, sum(amount)::bigint as amount
    from public.account_movements
    where source_transaction_id = old.id
    group by account_kind, account_id
  loop
    perform set_config('app.apply_account_movement', 'on', true);
    if movement.account_kind = 'asset' then
      update public.assets
      set value = value - movement.amount
      where id = movement.account_id;
    else
      update public.debts
      set amount = amount - movement.amount
      where id = movement.account_id;
    end if;
  end loop;
  perform set_config('app.apply_account_movement', 'off', true);

  delete from public.account_movements where source_transaction_id = old.id;
  return old;
end;
$$;

drop trigger if exists apply_transaction_balance_effect on public.transactions;
create trigger apply_transaction_balance_effect after insert or update on public.transactions
for each row execute function public.apply_transaction_balance_effect();

drop trigger if exists purge_deleted_transaction_movements on public.transactions;
create trigger purge_deleted_transaction_movements before delete on public.transactions
for each row execute function public.purge_deleted_transaction_movements();

create or replace function public.remove_space_account(
  p_space_id uuid, p_account_kind text, p_account_id text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  account_name text;
  transfer_key uuid;
  counterpart record;
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;
  if p_account_kind not in ('asset', 'liability') or p_account_kind is null then
    raise exception 'Account kind must be asset or liability';
  end if;
  if p_account_id is null or length(p_account_id) = 0 then
    raise exception 'Account id is required';
  end if;

  if p_account_kind = 'asset' then
    select item.name into account_name
    from public.assets as item
    where item.id = p_account_id and item.space_id = p_space_id
    for update;
  else
    select item.name into account_name
    from public.debts as item
    where item.id = p_account_id and item.space_id = p_space_id
    for update;
  end if;
  if account_name is null then raise exception 'Account not found'; end if;

  -- Keep cashflow transactions while removing their link to the deleted account.
  if p_account_kind = 'asset' then
    update public.transactions
    set linked_asset_id = null, balance_effect = null, balance_movement_type = null
    where linked_asset_id = p_account_id;
    update public.transactions
    set linked_asset_id_2 = null, balance_effect_2 = null, balance_movement_type_2 = null
    where linked_asset_id_2 = p_account_id;
  else
    update public.transactions
    set linked_debt_id = null, balance_effect = null, balance_movement_type = null
    where linked_debt_id = p_account_id;
    update public.transactions
    set linked_debt_id_2 = null, balance_effect_2 = null, balance_movement_type_2 = null
    where linked_debt_id_2 = p_account_id;
  end if;

  -- Deleting either side of a transfer also rolls back and removes its counterpart.
  for transfer_key in
    select distinct movement.transfer_id
    from public.account_movements as movement
    where movement.account_kind = p_account_kind
      and movement.account_id = p_account_id
      and movement.transfer_id is not null
  loop
    for counterpart in
      select movement.account_kind, movement.account_id, sum(movement.amount)::bigint as amount
      from public.account_movements as movement
      where movement.transfer_id = transfer_key
        and not (movement.account_kind = p_account_kind and movement.account_id = p_account_id)
      group by movement.account_kind, movement.account_id
    loop
      perform set_config('app.apply_account_movement', 'on', true);
      if counterpart.account_kind = 'asset' then
        update public.assets set value = value - counterpart.amount where id = counterpart.account_id;
      else
        update public.debts set amount = amount - counterpart.amount where id = counterpart.account_id;
      end if;
    end loop;
    perform set_config('app.apply_account_movement', 'off', true);
    delete from public.account_movements where transfer_id = transfer_key;
  end loop;

  delete from public.account_movements
  where account_kind = p_account_kind and account_id = p_account_id;
  delete from public.account_balance_adjustment_logs
  where account_kind = p_account_kind and account_id = p_account_id;

  if p_account_kind = 'asset' then
    delete from public.assets where id = p_account_id and space_id = p_space_id;
  else
    delete from public.debts where id = p_account_id and space_id = p_space_id;
  end if;
  return 'deleted';
end;
$$;

drop function if exists public.list_space_balance_movements(uuid, timestamptz, uuid, integer);
create function public.list_space_balance_movements(
  p_space_id uuid, p_before_created_at timestamptz default null, p_before_id uuid default null,
  p_limit integer default 50
)
returns table (
  id uuid, account_kind text, account_id text, account_name text, amount bigint, movement_type text,
  source_transaction_id text, transaction_leg smallint, transfer_id uuid, note text,
  occurred_at timestamptz, created_at timestamptz, idempotency_key text
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;
  if p_limit not between 1 and 101 then raise exception 'Page size must be between 1 and 101'; end if;
  if (p_before_created_at is null) <> (p_before_id is null) then
    raise exception 'Both cursor values are required';
  end if;
  return query
  select item.id, item.account_kind, item.account_id, item.account_name, item.amount, item.movement_type,
    item.source_transaction_id, item.transaction_leg, item.transfer_id, item.note, item.occurred_at,
    item.created_at, item.idempotency_key
  from public.account_movements as item
  where item.space_id = p_space_id
    and item.movement_type <> 'adjustment'
    and (p_before_created_at is null or (item.created_at, item.id) < (p_before_created_at, p_before_id))
  order by item.created_at desc, item.id desc
  limit p_limit;
end;
$$;

create or replace function public.list_account_balance_history(
  p_space_id uuid,
  p_account_kind text,
  p_account_id text,
  p_before_occurred_at timestamptz default null,
  p_before_created_at timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 50
)
returns table (
  id uuid,
  amount bigint,
  movement_type text,
  note text,
  occurred_at timestamptz,
  created_at timestamptz,
  running_balance bigint
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;
  if p_account_kind not in ('asset', 'liability') or p_account_kind is null then
    raise exception 'Account kind must be asset or liability';
  end if;
  if p_account_id is null or length(p_account_id) = 0 then
    raise exception 'Account id is required';
  end if;
  if p_limit not between 1 and 101 then raise exception 'Page size must be between 1 and 101'; end if;
  if num_nonnulls(p_before_occurred_at, p_before_created_at, p_before_id) not in (0, 3) then
    raise exception 'All cursor values are required';
  end if;

  return query
  with account_events as (
    select item.id, item.amount, item.movement_type, item.note, item.occurred_at, item.created_at,
      false as is_adjustment
    from public.account_movements as item
    where item.space_id = p_space_id
      and item.account_kind = p_account_kind
      and item.account_id = p_account_id
      and item.movement_type <> 'adjustment'
    union all
    select log.id, log.balance_delta, 'adjustment'::text, log.note, log.occurred_at, log.created_at,
      true as is_adjustment
    from public.account_balance_adjustment_logs as log
    where log.space_id = p_space_id
      and log.account_kind = p_account_kind
      and log.account_id = p_account_id
  ), balances as (
    select event.*,
      sum(event.amount) over (
        order by event.occurred_at, event.created_at, event.id
        rows between unbounded preceding and current row
      )::bigint as running_balance
    from account_events as event
  )
  select history.id, history.amount, history.movement_type, history.note,
    history.occurred_at, history.created_at, history.running_balance
  from balances as history
  where not history.is_adjustment
    and (p_before_occurred_at is null
      or (history.occurred_at, history.created_at, history.id)
        < (p_before_occurred_at, p_before_created_at, p_before_id))
  order by history.occurred_at desc, history.created_at desc, history.id desc
  limit p_limit;
end;
$$;

revoke all on function public.purge_deleted_transaction_movements() from public, anon, authenticated;
revoke all on function public.remove_space_account(uuid, text, text) from public, anon;
revoke all on function public.list_space_balance_movements(uuid, timestamptz, uuid, integer) from public, anon;
revoke all on function public.list_account_balance_history(uuid, text, text, timestamptz, timestamptz, uuid, integer)
  from public, anon;
grant execute on function public.remove_space_account(uuid, text, text) to authenticated;
grant execute on function public.list_space_balance_movements(uuid, timestamptz, uuid, integer) to authenticated;
grant execute on function public.list_account_balance_history(uuid, text, text, timestamptz, timestamptz, uuid, integer)
  to authenticated;
revoke all on function public.record_account_movement(uuid, text, text, bigint, text, text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.reject_account_adjustment_movement() from public, anon, authenticated;

commit;
