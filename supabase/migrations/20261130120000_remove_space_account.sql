-- Remove an asset or liability from a space.
-- Accounts that were never used (no transactions and no movements other than the opening
-- snapshot) are deleted together with their opening snapshot. Accounts with history are
-- archived so past transactions, movements and reports stay intact.
-- Additive: no existing rows, columns or functions are changed.

begin;

create or replace function public.remove_space_account(
  p_space_id uuid, p_account_kind text, p_account_id text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  account_found boolean;
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;
  if p_account_kind is null or p_account_kind not in ('asset', 'liability') then
    raise exception 'Account kind must be asset or liability';
  end if;

  if p_account_kind = 'asset' then
    perform 1 from public.assets
    where id = p_account_id and space_id = p_space_id
    for update;
  else
    perform 1 from public.debts
    where id = p_account_id and space_id = p_space_id
    for update;
  end if;
  account_found := found;
  if not account_found then raise exception 'Account not found'; end if;

  if exists (
    select 1 from public.account_movements as movement
    where movement.space_id = p_space_id
      and movement.account_kind = p_account_kind
      and movement.account_id = p_account_id
      and movement.movement_type <> 'opening'
  ) or (p_account_kind = 'asset' and exists (
    select 1 from public.transactions as tx
    where tx.space_id = p_space_id
      and p_account_id in (tx.linked_asset_id, tx.linked_asset_id_2, tx.target_asset_id)
  )) or (p_account_kind = 'liability' and exists (
    select 1 from public.transactions as tx
    where tx.space_id = p_space_id
      and p_account_id in (tx.linked_debt_id, tx.linked_debt_id_2, tx.target_debt_id)
  )) then
    if p_account_kind = 'asset' then
      update public.assets set is_archived = true
      where id = p_account_id and space_id = p_space_id;
    else
      update public.debts set is_archived = true
      where id = p_account_id and space_id = p_space_id;
    end if;
    return 'archived';
  end if;

  delete from public.account_movements
  where space_id = p_space_id and account_kind = p_account_kind
    and account_id = p_account_id and movement_type = 'opening';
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

commit;
