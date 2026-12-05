-- 1) Family spaces become view-only: all recording happens in personal spaces and reaches
--    the family through shared accounts.
-- 2) Balances follow the ledger: deleting or editing a movement row, or deleting an
--    asset/debt row, directly in SQL now recalculates the affected balances.
-- 3) Family history shows the personal-space transactions and movements of shared accounts.

begin;

-- ---------------------------------------------------------------------------
-- 1. Family spaces are read-only
-- ---------------------------------------------------------------------------
create or replace function public.reject_family_space_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_space uuid := coalesce(new.space_id, old.space_id);
begin
  if coalesce(current_setting('app.allow_family_write', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  -- A space that is already gone means this row is being removed by a cascade.
  if exists (select 1 from public.spaces where id = target_space and kind = 'family') then
    raise exception 'Family spaces are read-only. Record this in your personal space and share the account.';
  end if;
  return coalesce(new, old);
end;
$$;

revoke all on function public.reject_family_space_write() from public, anon, authenticated;

drop trigger if exists reject_family_transaction_write on public.transactions;
create trigger reject_family_transaction_write before insert or update or delete on public.transactions
for each row execute function public.reject_family_space_write();
drop trigger if exists reject_family_asset_write on public.assets;
create trigger reject_family_asset_write before insert or update or delete on public.assets
for each row execute function public.reject_family_space_write();
drop trigger if exists reject_family_debt_write on public.debts;
create trigger reject_family_debt_write before insert or update or delete on public.debts
for each row execute function public.reject_family_space_write();
drop trigger if exists reject_family_movement_insert on public.account_movements;
create trigger reject_family_movement_insert before insert on public.account_movements
for each row execute function public.reject_family_space_write();

-- ---------------------------------------------------------------------------
-- 2. Balances follow ledger changes
-- ---------------------------------------------------------------------------
create or replace function public.sync_balance_on_movement_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  delta bigint;
  target record;
begin
  if coalesce(current_setting('app.ledger_internal_change', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    delta := -old.amount; target := old;
  else
    delta := new.amount - old.amount; target := new;
  end if;
  if delta = 0 then return coalesce(new, old); end if;

  perform set_config('app.apply_account_movement', 'on', true);
  if target.account_kind = 'asset' then
    update public.assets set value = value + delta where id = target.account_id;
  else
    update public.debts set amount = amount + delta where id = target.account_id;
  end if;
  perform set_config('app.apply_account_movement', 'off', true);
  return coalesce(new, old);
end;
$$;

revoke all on function public.sync_balance_on_movement_change() from public, anon, authenticated;
drop trigger if exists sync_balance_on_movement_change on public.account_movements;
create trigger sync_balance_on_movement_change after delete or update of amount on public.account_movements
for each row execute function public.sync_balance_on_movement_change();

-- A deleted asset/debt (from the app or directly in SQL) cleans up after itself:
-- transaction links are removed, transfers with other accounts are rolled back and the
-- account's own history is deleted. Balances of the other accounts are recalculated.
create or replace function public.cleanup_deleted_account()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  tx public.transactions%rowtype;
  is_asset boolean := tg_table_name = 'assets';
  account_kind_value text := case when tg_table_name = 'assets' then 'asset' else 'liability' end;
  leg_1 boolean;
  leg_2 boolean;
  transfer_key uuid;
  counterpart record;
  previous_skip text := coalesce(current_setting('app.skip_transaction_movement', true), 'off');
  previous_internal text := coalesce(current_setting('app.ledger_internal_change', true), 'off');
  previous_family text := coalesce(current_setting('app.allow_family_write', true), 'off');
begin
  perform set_config('app.skip_transaction_movement', 'on', true);
  perform set_config('app.ledger_internal_change', 'on', true);
  perform set_config('app.allow_family_write', 'on', true);

  for tx in
    select * from public.transactions
    where case when is_asset then old.id in (linked_asset_id, linked_asset_id_2, target_asset_id)
               else old.id in (linked_debt_id, linked_debt_id_2, target_debt_id) end
    for update
  loop
    leg_1 := old.id = (case when is_asset then tx.linked_asset_id else tx.linked_debt_id end);
    leg_2 := old.id = (case when is_asset then tx.linked_asset_id_2 else tx.linked_debt_id_2 end);
    if coalesce(leg_1, false) then
      tx.linked_asset_id := null; tx.linked_debt_id := null; tx.balance_effect := null; tx.balance_movement_type := null;
    end if;
    if coalesce(leg_2, false) then
      tx.linked_asset_id_2 := null; tx.linked_debt_id_2 := null; tx.balance_effect_2 := null; tx.balance_movement_type_2 := null;
    end if;
    if coalesce(leg_1, false) or coalesce(leg_2, false) then
      tx.balance_movement_type := case when num_nonnulls(tx.linked_asset_id, tx.linked_debt_id) = 1 then 'transaction' end;
      tx.balance_movement_type_2 := case when num_nonnulls(tx.linked_asset_id_2, tx.linked_debt_id_2) = 1 then 'transaction' end;
    end if;
    if is_asset and tx.target_asset_id = old.id then
      tx.target_asset_id := null;
      if tx.expense_target = 'asset' then tx.expense_target := 'none'; end if;
    elsif not is_asset and tx.target_debt_id = old.id then
      tx.target_debt_id := null;
      if tx.expense_target = 'debt' then tx.expense_target := 'none'; end if;
    end if;
    update public.transactions set
      linked_asset_id = tx.linked_asset_id, linked_debt_id = tx.linked_debt_id,
      balance_effect = tx.balance_effect, balance_movement_type = tx.balance_movement_type,
      linked_asset_id_2 = tx.linked_asset_id_2, linked_debt_id_2 = tx.linked_debt_id_2,
      balance_effect_2 = tx.balance_effect_2, balance_movement_type_2 = tx.balance_movement_type_2,
      target_asset_id = tx.target_asset_id, target_debt_id = tx.target_debt_id,
      expense_target = tx.expense_target
    where id = tx.id;
  end loop;

  for transfer_key in
    select distinct movement.transfer_id from public.account_movements as movement
    where movement.account_kind = account_kind_value and movement.account_id = old.id
      and movement.transfer_id is not null
  loop
    for counterpart in
      select movement.account_kind, movement.account_id, sum(movement.amount)::bigint as amount
      from public.account_movements as movement
      where movement.transfer_id = transfer_key
        and not (movement.account_kind = account_kind_value and movement.account_id = old.id)
      group by movement.account_kind, movement.account_id
    loop
      perform set_config('app.apply_account_movement', 'on', true);
      if counterpart.account_kind = 'asset' then
        update public.assets set value = value - counterpart.amount where id = counterpart.account_id;
      else
        update public.debts set amount = amount - counterpart.amount where id = counterpart.account_id;
      end if;
      perform set_config('app.apply_account_movement', 'off', true);
    end loop;
    delete from public.account_movements where transfer_id = transfer_key;
  end loop;

  delete from public.account_movements where account_kind = account_kind_value and account_id = old.id;
  delete from public.account_balance_adjustment_logs where account_kind = account_kind_value and account_id = old.id;

  perform set_config('app.skip_transaction_movement', previous_skip, true);
  perform set_config('app.ledger_internal_change', previous_internal, true);
  perform set_config('app.allow_family_write', previous_family, true);
  return old;
end;
$$;

revoke all on function public.cleanup_deleted_account() from public, anon, authenticated;
drop trigger if exists detach_external_asset_links on public.assets;
drop trigger if exists detach_external_debt_links on public.debts;
drop function if exists public.detach_external_account_links();
drop trigger if exists cleanup_deleted_asset on public.assets;
create trigger cleanup_deleted_asset before delete on public.assets
for each row execute function public.cleanup_deleted_account();
drop trigger if exists cleanup_deleted_debt on public.debts;
create trigger cleanup_deleted_debt before delete on public.debts
for each row execute function public.cleanup_deleted_account();

-- Deleting a transaction still removes its own movements and reverses their effect.
create or replace function public.purge_deleted_transaction_movements()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  movement record;
  previous_internal text := coalesce(current_setting('app.ledger_internal_change', true), 'off');
begin
  perform set_config('app.ledger_internal_change', 'on', true);
  for movement in
    select account_kind, account_id, sum(amount)::bigint as amount
    from public.account_movements
    where source_transaction_id = old.id
    group by account_kind, account_id
  loop
    perform set_config('app.apply_account_movement', 'on', true);
    if movement.account_kind = 'asset' then
      update public.assets set value = value - movement.amount where id = movement.account_id;
    else
      update public.debts set amount = amount - movement.amount where id = movement.account_id;
    end if;
  end loop;
  perform set_config('app.apply_account_movement', 'off', true);
  delete from public.account_movements where source_transaction_id = old.id;
  perform set_config('app.ledger_internal_change', previous_internal, true);
  return old;
end;
$$;
revoke all on function public.purge_deleted_transaction_movements() from public, anon, authenticated;

-- Removing an account relies on the cleanup trigger above.
create or replace function public.remove_space_account(
  p_space_id uuid, p_account_kind text, p_account_id text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  found_account boolean;
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;
  if p_account_kind is null or p_account_kind not in ('asset', 'liability') then
    raise exception 'Account kind must be asset or liability';
  end if;
  if p_account_id is null or length(p_account_id) = 0 then
    raise exception 'Account id is required';
  end if;
  if p_account_kind = 'asset' then
    perform 1 from public.assets where id = p_account_id and space_id = p_space_id for update;
  else
    perform 1 from public.debts where id = p_account_id and space_id = p_space_id for update;
  end if;
  found_account := found;
  if not found_account then raise exception 'Account not found'; end if;
  if p_account_kind = 'asset' then
    delete from public.assets where id = p_account_id and space_id = p_space_id;
  else
    delete from public.debts where id = p_account_id and space_id = p_space_id;
  end if;
  return 'deleted';
end;
$$;
revoke all on function public.remove_space_account(uuid, text, text) from public, anon;
grant execute on function public.remove_space_account(uuid, text, text) to authenticated;

-- Deleting a family space keeps personal balances and history (no replay of its rows).
create or replace function public.delete_family_space(p_space_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  family_name text;
  previous_skip text := coalesce(current_setting('app.skip_transaction_movement', true), 'off');
  previous_internal text := coalesce(current_setting('app.ledger_internal_change', true), 'off');
  previous_family text := coalesce(current_setting('app.allow_family_write', true), 'off');
begin
  if not public.is_space_owner(p_space_id) then raise exception 'Only the space owner can delete a family space'; end if;
  select name into family_name from public.spaces where id = p_space_id and kind = 'family';
  if family_name is null then raise exception 'Family space not found'; end if;

  update public.account_movements as movement
  set space_id = home.space_id, origin_space_name = coalesce(movement.origin_space_name, family_name)
  from (
    select 'asset'::text as account_kind, id, space_id from public.assets
    union all
    select 'liability'::text, id, space_id from public.debts
  ) as home
  where movement.space_id = p_space_id
    and home.account_kind = movement.account_kind and home.id = movement.account_id
    and home.space_id <> p_space_id;

  perform set_config('app.skip_transaction_movement', 'on', true);
  perform set_config('app.ledger_internal_change', 'on', true);
  perform set_config('app.allow_family_write', 'on', true);
  delete from public.spaces where id = p_space_id and kind = 'family';
  perform set_config('app.skip_transaction_movement', previous_skip, true);
  perform set_config('app.ledger_internal_change', previous_internal, true);
  perform set_config('app.allow_family_write', previous_family, true);
end;
$$;
revoke all on function public.delete_family_space(uuid) from public, anon;
grant execute on function public.delete_family_space(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. History of shared accounts is visible in the family space
-- ---------------------------------------------------------------------------
create or replace function public.visible_transaction_ids(p_space_id uuid)
returns table (id text)
language sql
stable
security definer
set search_path = ''
as $$
  select tx.id from public.transactions as tx
  where tx.space_id = p_space_id
     or (tx.linked_asset_id is not null and public.is_account_accessible(p_space_id, 'asset', tx.linked_asset_id))
     or (tx.linked_debt_id is not null and public.is_account_accessible(p_space_id, 'liability', tx.linked_debt_id))
     or (tx.linked_asset_id_2 is not null and public.is_account_accessible(p_space_id, 'asset', tx.linked_asset_id_2))
     or (tx.linked_debt_id_2 is not null and public.is_account_accessible(p_space_id, 'liability', tx.linked_debt_id_2));
$$;

create or replace function public.visible_transfer_rows(p_space_id uuid)
returns table (
  transfer_id uuid, space_id uuid, occurred_at timestamptz, note text, amount bigint,
  source_kind text, source_id text, source_name text,
  destination_kind text, destination_id text, destination_name text
)
language sql
stable
security definer
set search_path = ''
as $$
  with legs as (
    select item.*, public.is_account_accessible(p_space_id, item.account_kind, item.account_id) as usable
    from public.account_movements as item
    where item.movement_type = 'transfer' and item.transfer_id is not null
  )
  select leg.transfer_id, leg.space_id, min(leg.occurred_at), max(leg.note),
    max(-leg.amount) filter (where leg.amount < 0)::bigint,
    max(leg.account_kind) filter (where leg.amount < 0 and leg.usable),
    max(leg.account_id) filter (where leg.amount < 0 and leg.usable),
    max(leg.account_name) filter (where leg.amount < 0 and leg.usable),
    max(leg.account_kind) filter (where leg.amount > 0 and leg.usable),
    max(leg.account_id) filter (where leg.amount > 0 and leg.usable),
    max(leg.account_name) filter (where leg.amount > 0 and leg.usable)
  from legs as leg
  group by leg.transfer_id, leg.space_id
  having count(*) = 2
    and count(*) filter (where leg.amount < 0) = 1
    and count(*) filter (where leg.amount > 0) = 1
    and sum(leg.amount) = 0
    and bool_or(leg.usable);
$$;

revoke all on function public.visible_transaction_ids(uuid) from public, anon, authenticated;
revoke all on function public.visible_transfer_rows(uuid) from public, anon, authenticated;

drop function if exists public.list_visible_space_transactions(uuid, timestamptz, text, integer, text);
create function public.list_visible_space_transactions(
  p_space_id uuid, p_before_date timestamptz default null, p_before_id text default null,
  p_limit integer default 50, p_type text default null
)
returns table (
  id text, type text, amount bigint, category text, note text, date timestamptz,
  payment_method text,
  expense_target text, target_debt_id text, target_asset_id text,
  linked_asset_id text, linked_debt_id text, balance_effect text,
  linked_asset_id_2 text, linked_debt_id_2 text, balance_effect_2 text,
  balance_movement_type text, balance_movement_type_2 text,
  linked_asset_name text, linked_debt_name text, linked_asset_name_2 text, linked_debt_name_2 text,
  source_space_id uuid
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;
  if p_limit not between 1 and 101 then raise exception 'Page size must be between 1 and 101'; end if;
  if (p_before_date is null) <> (p_before_id is null) then raise exception 'Both cursor values are required'; end if;
  if p_type is not null and p_type not in ('income', 'expense', 'transfer') then
    raise exception 'Type must be income, expense, or transfer';
  end if;

  return query
  with visible_rows as (
    select tx.id, tx.type, tx.amount, tx.category, tx.note, tx.date, tx.payment_method,
      tx.expense_target, tx.target_debt_id, tx.target_asset_id,
      tx.linked_asset_id, tx.linked_debt_id, tx.balance_effect,
      tx.linked_asset_id_2, tx.linked_debt_id_2, tx.balance_effect_2,
      tx.balance_movement_type, tx.balance_movement_type_2,
      linked_asset.name as linked_asset_name, linked_debt.name as linked_debt_name,
      linked_asset_2.name as linked_asset_name_2, linked_debt_2.name as linked_debt_name_2,
      tx.space_id as source_space_id
    from public.transactions as tx
    join public.visible_transaction_ids(p_space_id) as visible on visible.id = tx.id
    left join public.assets as linked_asset
      on linked_asset.id = tx.linked_asset_id and public.is_account_accessible(p_space_id, 'asset', linked_asset.id)
    left join public.debts as linked_debt
      on linked_debt.id = tx.linked_debt_id and public.is_account_accessible(p_space_id, 'liability', linked_debt.id)
    left join public.assets as linked_asset_2
      on linked_asset_2.id = tx.linked_asset_id_2 and public.is_account_accessible(p_space_id, 'asset', linked_asset_2.id)
    left join public.debts as linked_debt_2
      on linked_debt_2.id = tx.linked_debt_id_2 and public.is_account_accessible(p_space_id, 'liability', linked_debt_2.id)
    union all
    select 'transfer-' || transfer.transfer_id::text, 'transfer'::text, transfer.amount, 'Chuyển khoản'::text,
      transfer.note, transfer.occurred_at, null::text, 'none'::text, null::text, null::text,
      case when transfer.source_kind = 'asset' then transfer.source_id end,
      case when transfer.source_kind = 'liability' then transfer.source_id end,
      'decrease'::text,
      case when transfer.destination_kind = 'asset' then transfer.destination_id end,
      case when transfer.destination_kind = 'liability' then transfer.destination_id end,
      'increase'::text, 'transfer'::text, 'transfer'::text,
      case when transfer.source_kind = 'asset' then transfer.source_name end,
      case when transfer.source_kind = 'liability' then transfer.source_name end,
      case when transfer.destination_kind = 'asset' then transfer.destination_name end,
      case when transfer.destination_kind = 'liability' then transfer.destination_name end,
      transfer.space_id
    from public.visible_transfer_rows(p_space_id) as transfer
  )
  select visible_rows.*
  from visible_rows
  where (p_type is null or visible_rows.type = p_type)
    and (p_before_date is null or (visible_rows.date, visible_rows.id) < (p_before_date, p_before_id))
  order by visible_rows.date desc, visible_rows.id desc
  limit p_limit;
end;
$$;

drop function if exists public.get_visible_transaction_summary(uuid);
create function public.get_visible_transaction_summary(p_space_id uuid)
returns table (
  transaction_count bigint, income_count bigint, expense_count bigint, transfer_count bigint,
  total_income bigint, total_expense bigint, total_transfers bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  transfer_total bigint;
  transfer_count_value bigint;
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;
  select count(*)::bigint, coalesce(sum(transfer.amount), 0)::bigint
  into transfer_count_value, transfer_total
  from public.visible_transfer_rows(p_space_id) as transfer;

  return query
  select (count(*) + transfer_count_value)::bigint,
    count(*) filter (where tx.type = 'income')::bigint,
    count(*) filter (where tx.type = 'expense')::bigint,
    transfer_count_value,
    coalesce(sum(tx.amount) filter (where tx.type = 'income'), 0)::bigint,
    coalesce(sum(tx.amount) filter (where tx.type = 'expense'), 0)::bigint,
    transfer_total
  from public.transactions as tx
  join public.visible_transaction_ids(p_space_id) as visible on visible.id = tx.id;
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
  occurred_at timestamptz, created_at timestamptz, idempotency_key text, source_space_name text
)
language plpgsql
stable
security definer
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
    item.created_at, item.idempotency_key,
    coalesce(item.origin_space_name, case when item.space_id <> p_space_id then (
      select recorded.name from public.spaces as recorded where recorded.id = item.space_id) end)
  from public.account_movements as item
  where item.movement_type <> 'adjustment'
    and public.is_account_accessible(p_space_id, item.account_kind, item.account_id)
    and (p_before_created_at is null or (item.created_at, item.id) < (p_before_created_at, p_before_id))
  order by item.created_at desc, item.id desc
  limit p_limit;
end;
$$;

create or replace function public.list_account_balance_history(
  p_space_id uuid, p_account_kind text, p_account_id text,
  p_before_occurred_at timestamptz default null, p_before_created_at timestamptz default null,
  p_before_id uuid default null, p_limit integer default 50
)
returns table (
  id uuid, amount bigint, movement_type text, note text,
  occurred_at timestamptz, created_at timestamptz, running_balance bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;
  if p_account_kind not in ('asset', 'liability') or p_account_kind is null then
    raise exception 'Account kind must be asset or liability';
  end if;
  if p_account_id is null or length(p_account_id) = 0 then raise exception 'Account id is required'; end if;
  if p_limit not between 1 and 101 then raise exception 'Page size must be between 1 and 101'; end if;
  if num_nonnulls(p_before_occurred_at, p_before_created_at, p_before_id) not in (0, 3) then
    raise exception 'All cursor values are required';
  end if;
  if not public.is_account_accessible(p_space_id, p_account_kind, p_account_id) then
    raise exception 'Account not found';
  end if;

  return query
  with account_events as (
    select item.id, item.amount, item.movement_type, item.note, item.occurred_at, item.created_at, false as is_adjustment
    from public.account_movements as item
    where item.account_kind = p_account_kind and item.account_id = p_account_id
      and item.movement_type <> 'adjustment'
    union all
    select log.id, log.balance_delta, 'adjustment'::text, log.note, log.occurred_at, log.created_at, true
    from public.account_balance_adjustment_logs as log
    where log.account_kind = p_account_kind and log.account_id = p_account_id
  ), balances as (
    select event.*, sum(event.amount) over (
      order by event.occurred_at, event.created_at, event.id
      rows between unbounded preceding and current row)::bigint as running_balance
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

revoke all on function public.list_visible_space_transactions(uuid, timestamptz, text, integer, text) from public, anon;
grant execute on function public.list_visible_space_transactions(uuid, timestamptz, text, integer, text) to authenticated;
revoke all on function public.get_visible_transaction_summary(uuid) from public, anon;
grant execute on function public.get_visible_transaction_summary(uuid) to authenticated;
revoke all on function public.list_space_balance_movements(uuid, timestamptz, uuid, integer) from public, anon;
grant execute on function public.list_space_balance_movements(uuid, timestamptz, uuid, integer) to authenticated;
revoke all on function public.list_account_balance_history(uuid, text, text, timestamptz, timestamptz, uuid, integer) from public, anon;
grant execute on function public.list_account_balance_history(uuid, text, text, timestamptz, timestamptz, uuid, integer) to authenticated;

commit;
