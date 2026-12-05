-- Sửa / xóa một lần chuyển khoản giữa hai tài khoản (hai dòng biến động chung transfer_id).
-- Số dư được tính lại nhờ trigger sync_balance_on_movement_change.
begin;

create or replace function public.delete_account_transfer(p_space_id uuid, p_transfer_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  if auth.uid() is null or not public.is_space_member(p_space_id) then raise exception 'Space membership required'; end if;
  if exists (select 1 from public.spaces where id = p_space_id and kind = 'family') then
    raise exception 'Family spaces are read-only. Record this in your personal space and share the account.';
  end if;
  delete from public.account_movements
  where space_id = p_space_id and transfer_id = p_transfer_id and movement_type = 'transfer';
  get diagnostics removed = row_count;
  if removed = 0 then raise exception 'Transfer not found'; end if;
  return 'deleted';
end;
$$;

create or replace function public.update_account_transfer(
  p_space_id uuid, p_transfer_id uuid,
  p_source_id text, p_destination_id text,
  p_amount bigint, p_note text default '', p_occurred_at timestamptz default now()
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.delete_account_transfer(p_space_id, p_transfer_id);
  return public.record_account_transfer(
    p_space_id, 'transfer', 'asset', p_source_id, 'asset', p_destination_id,
    p_amount, p_note, p_occurred_at
  );
end;
$$;

revoke all on function public.delete_account_transfer(uuid, uuid) from public, anon;
revoke all on function public.update_account_transfer(uuid, uuid, text, text, bigint, text, timestamptz) from public, anon;
grant execute on function public.delete_account_transfer(uuid, uuid) to authenticated;
grant execute on function public.update_account_transfer(uuid, uuid, text, text, bigint, text, timestamptz) to authenticated;

commit;
