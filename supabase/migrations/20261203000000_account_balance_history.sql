-- Paginated per-account history with a chronological running balance.
begin;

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
  if p_limit not between 1 and 101 then
    raise exception 'Page size must be between 1 and 101';
  end if;
  if num_nonnulls(p_before_occurred_at, p_before_created_at, p_before_id) not in (0, 3) then
    raise exception 'All cursor values are required';
  end if;

  return query
  select history.id, history.amount, history.movement_type, history.note,
    history.occurred_at, history.created_at, history.running_balance
  from (
    select item.id, item.amount, item.movement_type, item.note, item.occurred_at, item.created_at,
      sum(item.amount) over (
        order by item.occurred_at, item.created_at, item.id
        rows between unbounded preceding and current row
      )::bigint as running_balance
    from public.account_movements as item
    where item.space_id = p_space_id
      and item.account_kind = p_account_kind
      and item.account_id = p_account_id
  ) as history
  where p_before_occurred_at is null
    or (history.occurred_at, history.created_at, history.id)
      < (p_before_occurred_at, p_before_created_at, p_before_id)
  order by history.occurred_at desc, history.created_at desc, history.id desc
  limit p_limit;
end;
$$;

revoke all on function public.list_account_balance_history(uuid, text, text, timestamptz, timestamptz, uuid, integer)
  from public, anon;
grant execute on function public.list_account_balance_history(uuid, text, text, timestamptz, timestamptz, uuid, integer)
  to authenticated;

commit;
