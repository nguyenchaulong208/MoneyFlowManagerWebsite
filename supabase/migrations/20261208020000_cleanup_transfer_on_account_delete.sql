-- Xóa một tài sản đã tham gia chuyển khoản: chuyển khoản đó bị xóa, tài khoản đối ứng được hoàn số dư.
begin;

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
    -- A transfer cannot exist with one leg: roll back the other account and remove the transaction.
    if tx.type = 'transfer' then
      leg_1 := old.id = tx.linked_asset_id;
      perform set_config('app.apply_account_movement', 'on', true);
      update public.assets
      set value = value + tx.amount * case when leg_1 then -1 else 1 end
      where id = case when leg_1 then tx.linked_asset_id_2 else tx.linked_asset_id end;
      perform set_config('app.apply_account_movement', 'off', true);
      delete from public.account_movements where source_transaction_id = tx.id;
      delete from public.transactions where id = tx.id;
      continue;
    end if;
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


commit;
