-- Let members see transactions from all spaces they can access in history,
-- while keeping each space's financial summaries and exports isolated.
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
  if p_type is not null and p_type not in ('income', 'expense') then raise exception 'Type must be income or expense'; end if;

  return query
  select tx.id, tx.type, tx.amount, tx.category, tx.note, tx.date,
    tx.payment_method,
    tx.expense_target, tx.target_debt_id, tx.target_asset_id,
    tx.linked_asset_id, tx.linked_debt_id, tx.balance_effect,
    tx.linked_asset_id_2, tx.linked_debt_id_2, tx.balance_effect_2,
    tx.balance_movement_type, tx.balance_movement_type_2,
    linked_asset.name, linked_debt.name, linked_asset_2.name, linked_debt_2.name,
    tx.space_id
  from public.transactions as tx
  join public.space_members as member on member.space_id = tx.space_id and member.user_id = auth.uid()
  left join public.assets as linked_asset on linked_asset.id = tx.linked_asset_id and linked_asset.space_id = tx.space_id
  left join public.debts as linked_debt on linked_debt.id = tx.linked_debt_id and linked_debt.space_id = tx.space_id
  left join public.assets as linked_asset_2 on linked_asset_2.id = tx.linked_asset_id_2 and linked_asset_2.space_id = tx.space_id
  left join public.debts as linked_debt_2 on linked_debt_2.id = tx.linked_debt_id_2 and linked_debt_2.space_id = tx.space_id
  where (p_type is null or tx.type = p_type)
    and (p_before_date is null or (tx.date, tx.id) < (p_before_date, p_before_id))
  order by tx.date desc, tx.id desc
  limit p_limit;
end;
$$;

create or replace function public.get_visible_transaction_summary(p_space_id uuid)
returns table (
  transaction_count bigint, income_count bigint, expense_count bigint,
  total_income bigint, total_expense bigint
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

  return query
  select
    count(*)::bigint,
    count(*) filter (where tx.type = 'income')::bigint,
    count(*) filter (where tx.type = 'expense')::bigint,
    coalesce(sum(tx.amount) filter (where tx.type = 'income'), 0)::bigint,
    coalesce(sum(tx.amount) filter (where tx.type = 'expense'), 0)::bigint
  from public.transactions as tx
  join public.space_members as member on member.space_id = tx.space_id and member.user_id = auth.uid();
end;
$$;

revoke all on function public.list_visible_space_transactions(uuid, timestamptz, text, integer, text) from public, anon;
grant execute on function public.list_visible_space_transactions(uuid, timestamptz, text, integer, text) to authenticated;
revoke all on function public.get_visible_transaction_summary(uuid) from public, anon;
grant execute on function public.get_visible_transaction_summary(uuid) to authenticated;

commit;
