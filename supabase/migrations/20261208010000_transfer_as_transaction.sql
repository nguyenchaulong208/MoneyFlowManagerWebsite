-- Chuyển khoản trở thành một giao dịch thật (type = 'transfer') có hai chân tài khoản:
-- chân 1 trừ tài khoản nguồn, chân 2 cộng tài khoản nhận. Sửa / xóa dùng chung cơ chế với
-- mọi giao dịch khác (số dư tự hoàn lại qua sổ biến động). Chuyển khoản không tính vào thu/chi.
begin;

drop function if exists public.delete_account_transfer(uuid, uuid);
drop function if exists public.update_account_transfer(uuid, uuid, text, text, bigint, text, timestamptz);

alter table public.transactions drop constraint if exists transactions_type_check;
alter table public.transactions
  add constraint transactions_type_check check (type in ('income', 'expense', 'transfer'));

-- Chuyển khoản phải đi giữa hai tài sản khác nhau, cùng loại biến động 'transfer'.
alter table public.transactions drop constraint if exists transactions_transfer_shape_check;
alter table public.transactions
  add constraint transactions_transfer_shape_check check (
    type <> 'transfer' or (
      linked_asset_id is not null and linked_asset_id_2 is not null
      and linked_asset_id <> linked_asset_id_2
      and balance_effect = 'decrease' and balance_effect_2 = 'increase'
      and balance_movement_type = 'transfer' and balance_movement_type_2 = 'transfer'
    )
  );

-- Chuyển các cặp biến động transfer cũ thành giao dịch; giữ nguyên các dòng biến động (số dư không đổi).
do $$
declare
  pair record;
  new_id text;
begin
  perform set_config('app.skip_transaction_movement', 'on', true);
  perform set_config('app.allow_family_write', 'on', true);
  for pair in
    select
      movement.transfer_id, movement.space_id,
      min(movement.occurred_at) as occurred_at, max(movement.note) as note,
      max(-movement.amount) filter (where movement.amount < 0) as amount,
      max(movement.account_id) filter (where movement.amount < 0) as source_id,
      max(movement.account_id) filter (where movement.amount > 0) as destination_id
    from public.account_movements as movement
    where movement.movement_type = 'transfer' and movement.transfer_id is not null
    group by movement.transfer_id, movement.space_id
    having count(*) = 2
      and count(*) filter (where movement.amount < 0 and movement.account_kind = 'asset') = 1
      and count(*) filter (where movement.amount > 0 and movement.account_kind = 'asset') = 1
      and sum(movement.amount) = 0
  loop
    new_id := 'tr-' || pair.transfer_id::text;
    insert into public.transactions (
      id, user_id, space_id, type, amount, category, note, date, expense_target,
      linked_asset_id, balance_effect, balance_movement_type,
      linked_asset_id_2, balance_effect_2, balance_movement_type_2
    )
    select new_id, space.owner_id, pair.space_id, 'transfer', pair.amount, 'Chuyển khoản',
      coalesce(pair.note, ''), pair.occurred_at, 'none',
      pair.source_id, 'decrease', 'transfer', pair.destination_id, 'increase', 'transfer'
    from public.spaces as space where space.id = pair.space_id
    on conflict (id) do nothing;

    update public.account_movements
    set source_transaction_id = new_id, transaction_leg = case when amount < 0 then 1 else 2 end, transfer_id = null
    where transfer_id = pair.transfer_id and movement_type = 'transfer';
  end loop;
  perform set_config('app.skip_transaction_movement', 'off', true);
  perform set_config('app.allow_family_write', 'off', true);
end;
$$;

-- Lịch sử giao dịch: chuyển khoản nằm chung trong bảng giao dịch.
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
  select tx.id, tx.type, tx.amount, tx.category, tx.note, tx.date, tx.payment_method,
    tx.expense_target, tx.target_debt_id, tx.target_asset_id,
    tx.linked_asset_id, tx.linked_debt_id, tx.balance_effect,
    tx.linked_asset_id_2, tx.linked_debt_id_2, tx.balance_effect_2,
    tx.balance_movement_type, tx.balance_movement_type_2,
    linked_asset.name, linked_debt.name, linked_asset_2.name, linked_debt_2.name,
    tx.space_id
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
  where (p_type is null or tx.type = p_type)
    and (p_before_date is null or (tx.date, tx.id) < (p_before_date, p_before_id))
  order by tx.date desc, tx.id desc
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
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;
  return query
  select count(*)::bigint,
    count(*) filter (where tx.type = 'income')::bigint,
    count(*) filter (where tx.type = 'expense')::bigint,
    count(*) filter (where tx.type = 'transfer')::bigint,
    coalesce(sum(tx.amount) filter (where tx.type = 'income'), 0)::bigint,
    coalesce(sum(tx.amount) filter (where tx.type = 'expense'), 0)::bigint,
    coalesce(sum(tx.amount) filter (where tx.type = 'transfer'), 0)::bigint
  from public.transactions as tx
  join public.visible_transaction_ids(p_space_id) as visible on visible.id = tx.id;
end;
$$;

drop function if exists public.visible_transfer_rows(uuid);

revoke all on function public.list_visible_space_transactions(uuid, timestamptz, text, integer, text) from public, anon;
grant execute on function public.list_visible_space_transactions(uuid, timestamptz, text, integer, text) to authenticated;
revoke all on function public.get_visible_transaction_summary(uuid) from public, anon;
grant execute on function public.get_visible_transaction_summary(uuid) to authenticated;

commit;
