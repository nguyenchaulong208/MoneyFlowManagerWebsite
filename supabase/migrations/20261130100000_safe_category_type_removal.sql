begin;

create or replace function public.remove_transaction_category(p_space_id uuid, p_category_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  category_row record;
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;

  select category.type, category.label, category.is_archived
  into category_row
  from public.transaction_categories as category
  where category.id = p_category_id and category.space_id = p_space_id
  for update;
  if not found then raise exception 'Category not found'; end if;

  if exists (
    select 1
    from public.transactions as tx
    where tx.space_id = p_space_id
      and tx.type = category_row.type
      and lower(trim(tx.category)) = lower(trim(category_row.label))
  ) then
    update public.transaction_categories
    set is_archived = true
    where id = p_category_id and space_id = p_space_id;
    return 'archived';
  end if;

  delete from public.transaction_categories
  where id = p_category_id and space_id = p_space_id;
  return 'deleted';
end;
$$;

create or replace function public.remove_space_finance_type(p_space_id uuid, p_type_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  type_row record;
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then
    raise exception 'Space membership required';
  end if;

  select finance_type.id, finance_type.is_archived
  into type_row
  from public.space_finance_types as finance_type
  where finance_type.id = p_type_id and finance_type.space_id = p_space_id
  for update;
  if not found then raise exception 'Account type not found'; end if;

  if exists (
    select 1 from public.assets as item
    where item.space_id = p_space_id and item.account_type_id = p_type_id
  ) or exists (
    select 1 from public.debts as item
    where item.space_id = p_space_id and item.account_type_id = p_type_id
  ) then
    update public.space_finance_types
    set is_archived = true
    where id = p_type_id and space_id = p_space_id;
    return 'archived';
  end if;

  delete from public.space_finance_types
  where id = p_type_id and space_id = p_space_id;
  return 'deleted';
end;
$$;

revoke all on function public.remove_transaction_category(uuid, uuid) from public, anon;
revoke all on function public.remove_space_finance_type(uuid, uuid) from public, anon;
grant execute on function public.remove_transaction_category(uuid, uuid) to authenticated;
grant execute on function public.remove_space_finance_type(uuid, uuid) to authenticated;

commit;
