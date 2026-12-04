-- Include each paired account transfer as one item in the transaction history.
begin;

create or replace function public.list_visible_space_transactions(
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
security invoker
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
  with transfer_rows as (
    select
      item.transfer_id,
      item.space_id,
      min(item.occurred_at) as occurred_at,
      max(item.note) as note,
      max(-item.amount) filter (where item.amount < 0) as amount,
      max(item.account_kind) filter (where item.amount < 0) as source_kind,
      max(item.account_id) filter (where item.amount < 0) as source_id,
      max(item.account_name) filter (where item.amount < 0) as source_name,
      max(item.account_kind) filter (where item.amount > 0) as destination_kind,
      max(item.account_id) filter (where item.amount > 0) as destination_id,
      max(item.account_name) filter (where item.amount > 0) as destination_name
    from public.account_movements as item
    join public.space_members as member
      on member.space_id = item.space_id and member.user_id = auth.uid()
    where item.movement_type = 'transfer'
      and item.transfer_id is not null
    group by item.transfer_id, item.space_id
    having count(*) = 2
      and count(*) filter (where item.amount < 0) = 1
      and count(*) filter (where item.amount > 0) = 1
      and sum(item.amount) = 0
  ),
  visible_rows as (
    select
      tx.id,
      tx.type,
      tx.amount,
      tx.category,
      tx.note,
      tx.date,
      tx.payment_method,
      tx.expense_target,
      tx.target_debt_id,
      tx.target_asset_id,
      tx.linked_asset_id,
      tx.linked_debt_id,
      tx.balance_effect,
      tx.linked_asset_id_2,
      tx.linked_debt_id_2,
      tx.balance_effect_2,
      tx.balance_movement_type,
      tx.balance_movement_type_2,
      linked_asset.name as linked_asset_name,
      linked_debt.name as linked_debt_name,
      linked_asset_2.name as linked_asset_name_2,
      linked_debt_2.name as linked_debt_name_2,
      tx.space_id as source_space_id
    from public.transactions as tx
    join public.space_members as member
      on member.space_id = tx.space_id and member.user_id = auth.uid()
    left join public.assets as linked_asset
      on linked_asset.id = tx.linked_asset_id and linked_asset.space_id = tx.space_id
    left join public.debts as linked_debt
      on linked_debt.id = tx.linked_debt_id and linked_debt.space_id = tx.space_id
    left join public.assets as linked_asset_2
      on linked_asset_2.id = tx.linked_asset_id_2 and linked_asset_2.space_id = tx.space_id
    left join public.debts as linked_debt_2
      on linked_debt_2.id = tx.linked_debt_id_2 and linked_debt_2.space_id = tx.space_id
    union all
    select
      'transfer-' || transfer.transfer_id::text,
      'transfer'::text,
      transfer.amount,
      'Chuyển khoản'::text,
      transfer.note,
      transfer.occurred_at,
      null::text,
      'none'::text,
      null::text,
      null::text,
      case when transfer.source_kind = 'asset' then transfer.source_id end,
      case when transfer.source_kind = 'liability' then transfer.source_id end,
      'decrease'::text,
      case when transfer.destination_kind = 'asset' then transfer.destination_id end,
      case when transfer.destination_kind = 'liability' then transfer.destination_id end,
      'increase'::text,
      'transfer'::text,
      'transfer'::text,
      case when transfer.source_kind = 'asset' then transfer.source_name end,
      case when transfer.source_kind = 'liability' then transfer.source_name end,
      case when transfer.destination_kind = 'asset' then transfer.destination_name end,
      case when transfer.destination_kind = 'liability' then transfer.destination_name end,
      transfer.space_id
    from transfer_rows as transfer
  )
  select visible_rows.*
  from visible_rows
  where (p_type is null or visible_rows.type = p_type)
    and (p_before_date is null or (visible_rows.date, visible_rows.id) < (p_before_date, p_before_id))
  order by visible_rows.date desc, visible_rows.id desc
  limit p_limit;
end;
$$;

drop function public.get_visible_transaction_summary(uuid);
create function public.get_visible_transaction_summary(p_space_id uuid)
returns table (
  transaction_count bigint,
  income_count bigint,
  expense_count bigint,
  transfer_count bigint,
  total_income bigint,
  total_expense bigint,
  total_transfers bigint
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  transfer_total bigint;
  transfer_count_value bigint;
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;

  select
    count(*)::bigint,
    coalesce(sum(transfers.amount), 0)::bigint
  into transfer_count_value, transfer_total
  from (
    select
      item.transfer_id,
      max(-item.amount) filter (where item.amount < 0) as amount
    from public.account_movements as item
    join public.space_members as member
      on member.space_id = item.space_id and member.user_id = auth.uid()
    where item.movement_type = 'transfer' and item.transfer_id is not null
    group by item.transfer_id, item.space_id
    having count(*) = 2
      and count(*) filter (where item.amount < 0) = 1
      and count(*) filter (where item.amount > 0) = 1
      and sum(item.amount) = 0
  ) as transfers;

  return query
  select
    (count(*) + transfer_count_value)::bigint,
    count(*) filter (where tx.type = 'income')::bigint,
    count(*) filter (where tx.type = 'expense')::bigint,
    transfer_count_value,
    coalesce(sum(tx.amount) filter (where tx.type = 'income'), 0)::bigint,
    coalesce(sum(tx.amount) filter (where tx.type = 'expense'), 0)::bigint,
    transfer_total
  from public.transactions as tx
  join public.space_members as member
    on member.space_id = tx.space_id and member.user_id = auth.uid();
end;
$$;

revoke all on function public.list_visible_space_transactions(uuid, timestamptz, text, integer, text) from public, anon;
grant execute on function public.list_visible_space_transactions(uuid, timestamptz, text, integer, text) to authenticated;
revoke all on function public.get_visible_transaction_summary(uuid) from public, anon;
grant execute on function public.get_visible_transaction_summary(uuid) to authenticated;

commit;
