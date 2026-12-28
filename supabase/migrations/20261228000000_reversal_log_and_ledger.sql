-- 1) Sửa giao dịch không còn ghi "đảo giao dịch" vào lịch sử: dòng cũ được chuyển sang log ứng dụng.
-- 2) Hàm lịch sử theo tài khoản cho trang Giao dịch.
-- 3) Hàm tổng hợp số dư đầu kỳ / phát sinh / cuối kỳ cho trang Tài sản & nợ.
begin;

create table if not exists public.transaction_movement_logs (
  id uuid primary key,
  space_id uuid not null references public.spaces (id) on delete cascade,
  account_kind text not null,
  account_id text not null,
  account_name text not null,
  amount bigint not null,
  movement_type text not null,
  source_transaction_id text,
  transaction_leg smallint,
  note text not null default '',
  occurred_at timestamptz not null,
  created_at timestamptz not null,
  logged_at timestamptz not null default now(),
  logged_by uuid
);
alter table public.transaction_movement_logs enable row level security;
revoke all on public.transaction_movement_logs from public, anon, authenticated;
drop policy if exists "Members can view movement logs" on public.transaction_movement_logs;
create policy "Members can view movement logs" on public.transaction_movement_logs
  for select to authenticated using (public.is_space_member(space_id));
grant select on public.transaction_movement_logs to authenticated;

-- Gỡ hiệu lực một chân giao dịch cũ: hoàn số dư, chuyển các dòng sổ sang log.
create or replace function public.retire_transaction_leg(
  p_transaction_id text, p_leg smallint, p_kind text, p_account_id text, p_delta bigint
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  previous_internal text := coalesce(current_setting('app.ledger_internal_change', true), 'off');
  recorded bigint;
begin
  perform set_config('app.ledger_internal_change', 'on', true);
  perform set_config('app.apply_account_movement', 'on', true);
  if p_kind = 'asset' then
    update public.assets set value = value - p_delta where id = p_account_id;
  else
    update public.debts set amount = amount - p_delta where id = p_account_id;
  end if;
  perform set_config('app.apply_account_movement', 'off', true);

  with removed as (
    delete from public.account_movements
    where source_transaction_id = p_transaction_id and account_kind = p_kind
      and account_id = p_account_id and transaction_leg = p_leg
    returning *
  ), logged as (
    insert into public.transaction_movement_logs (
      id, space_id, account_kind, account_id, account_name, amount, movement_type,
      source_transaction_id, transaction_leg, note, occurred_at, created_at, logged_by)
    select id, space_id, account_kind, account_id, account_name, amount, movement_type,
      source_transaction_id, transaction_leg, note, occurred_at, created_at, auth.uid()
    from removed
  )
  select coalesce(sum(amount), 0) into recorded from removed;

  -- Giao dịch cũ chưa có dòng sổ: phần của nó đang nằm trong số dư ban đầu.
  if recorded <> p_delta then
    update public.account_movements set amount = amount - (p_delta - recorded)
    where id = (
      select id from public.account_movements
      where account_kind = p_kind and account_id = p_account_id and movement_type = 'opening'
      order by created_at, id limit 1);
  end if;
  perform set_config('app.ledger_internal_change', previous_internal, true);
end;
$$;
revoke all on function public.retire_transaction_leg(text, smallint, text, text, bigint) from public, anon, authenticated;

create or replace function public.apply_transaction_balance_effect()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  sign_1 int;
  sign_2 int;
begin
  if current_setting('app.skip_transaction_movement', true) = 'on' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then return old; end if; -- do purge_deleted_transaction_movements xử lý
  if tg_op = 'UPDATE' then
    if (old.amount, old.space_id, old.date, old.note,
        old.linked_asset_id, old.linked_debt_id, old.balance_effect,
        old.linked_asset_id_2, old.linked_debt_id_2, old.balance_effect_2,
        old.balance_movement_type, old.balance_movement_type_2)
      is not distinct from
       (new.amount, new.space_id, new.date, new.note,
        new.linked_asset_id, new.linked_debt_id, new.balance_effect,
        new.linked_asset_id_2, new.linked_debt_id_2, new.balance_effect_2,
        new.balance_movement_type, new.balance_movement_type_2) then
      return new;
    end if;
    sign_1 := case old.balance_effect when 'increase' then 1 when 'decrease' then -1 else 0 end;
    sign_2 := case old.balance_effect_2 when 'increase' then 1 when 'decrease' then -1 else 0 end;
    if coalesce(old.linked_asset_id, old.linked_debt_id) is not null then
      perform public.retire_transaction_leg(old.id, 1::smallint,
        case when old.linked_asset_id is not null then 'asset' else 'liability' end,
        coalesce(old.linked_asset_id, old.linked_debt_id), old.amount * sign_1);
    end if;
    if coalesce(old.linked_asset_id_2, old.linked_debt_id_2) is not null then
      perform public.retire_transaction_leg(old.id, 2::smallint,
        case when old.linked_asset_id_2 is not null then 'asset' else 'liability' end,
        coalesce(old.linked_asset_id_2, old.linked_debt_id_2), old.amount * sign_2);
    end if;
  end if;

  sign_1 := case new.balance_effect when 'increase' then 1 when 'decrease' then -1 else 0 end;
  sign_2 := case new.balance_effect_2 when 'increase' then 1 when 'decrease' then -1 else 0 end;
  if coalesce(new.linked_asset_id, new.linked_debt_id) is not null then
    perform public.append_transaction_account_movement(new.space_id,
      case when new.linked_asset_id is not null then 'asset' else 'liability' end,
      coalesce(new.linked_asset_id, new.linked_debt_id), new.amount * sign_1,
      coalesce(new.balance_movement_type, 'transaction'), new.id, 1::smallint, new.note, new.date);
  end if;
  if coalesce(new.linked_asset_id_2, new.linked_debt_id_2) is not null then
    perform public.append_transaction_account_movement(new.space_id,
      case when new.linked_asset_id_2 is not null then 'asset' else 'liability' end,
      coalesce(new.linked_asset_id_2, new.linked_debt_id_2), new.amount * sign_2,
      coalesce(new.balance_movement_type_2, 'transaction'), new.id, 2::smallint, new.note, new.date);
  end if;
  return new;
end;
$$;

-- Dọn dữ liệu cũ. Số dư hiện tại không đổi: chỉ chuyển những dòng có tổng bằng 0.
do $$
declare
  previous_internal text := coalesce(current_setting('app.ledger_internal_change', true), 'off');
begin
  perform set_config('app.ledger_internal_change', 'on', true);
  perform set_config('app.allow_family_write', 'on', true);

  with grouped as (
    select source_transaction_id as tx, account_kind, account_id, transaction_leg as leg,
      sum(amount) as net,
      (array_agg(id order by created_at desc, (movement_type <> 'transaction_reversal') desc, id desc)
        filter (where movement_type <> 'transaction_reversal'))[1] as latest
    from public.account_movements
    where source_transaction_id is not null
    group by 1, 2, 3, 4
    having bool_or(movement_type = 'transaction_reversal')
  ), safe as (
    -- giữ dòng mới nhất nếu nó đúng bằng hiệu lực còn lại, hoặc bỏ hết nếu hiệu lực bằng 0
    select g.*, case when g.net = 0 then null else g.latest end as keep_id
    from grouped as g
    left join public.account_movements as m on m.id = g.latest
    where g.net = 0 or m.amount = g.net
  ), removed as (
    delete from public.account_movements as item using safe
    where item.source_transaction_id = safe.tx and item.account_kind = safe.account_kind
      and item.account_id = safe.account_id and item.transaction_leg is not distinct from safe.leg
      and item.id is distinct from safe.keep_id
    returning item.*
  )
  insert into public.transaction_movement_logs (
    id, space_id, account_kind, account_id, account_name, amount, movement_type,
    source_transaction_id, transaction_leg, note, occurred_at, created_at)
  select id, space_id, account_kind, account_id, account_name, amount, movement_type,
    source_transaction_id, transaction_leg, note, occurred_at, created_at
  from removed;

  perform set_config('app.ledger_internal_change', previous_internal, true);
  perform set_config('app.allow_family_write', 'off', true);
end;
$$;

-- Mọi sự kiện làm đổi số dư của một tài khoản (gồm cả điều chỉnh thủ công).
create or replace function public.account_balance_events(p_kind text, p_account_id text)
returns table (
  id uuid, amount bigint, movement_type text, note text, occurred_at timestamptz,
  created_at timestamptz, source_transaction_id text
)
language sql
stable
security definer
set search_path = ''
as $$
  select id, amount, movement_type, note, occurred_at, created_at, source_transaction_id
  from public.account_movements
  where account_kind = p_kind and account_id = p_account_id and movement_type <> 'adjustment'
  union all
  select id, balance_delta, 'adjustment', note, occurred_at, created_at, null
  from public.account_balance_adjustment_logs
  where account_kind = p_kind and account_id = p_account_id;
$$;
revoke all on function public.account_balance_events(text, text) from public, anon, authenticated;

create or replace function public.list_account_ledger(
  p_space_id uuid, p_account_kind text, p_account_id text,
  p_offset integer default 0, p_limit integer default 51
)
returns table (
  id uuid, amount bigint, movement_type text, note text, occurred_at timestamptz,
  running_balance bigint, adjustment_before bigint, transaction jsonb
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
  if p_limit not between 1 and 101 or p_offset < 0 then raise exception 'Invalid page'; end if;
  if not coalesce(public.is_account_accessible(p_space_id, p_account_kind, p_account_id), false) then
    raise exception 'Account not found';
  end if;

  return query
  with ordered as (
    select e.*,
      row_number() over w as position,
      (sum(e.amount) over w)::bigint as balance,
      coalesce(sum(e.amount) filter (where e.movement_type = 'adjustment') over w, 0)::bigint as adjusted
    from public.account_balance_events(p_account_kind, p_account_id) as e
    window w as (order by (e.movement_type = 'opening') desc, e.occurred_at, e.created_at, e.id)
  ), visible as (
    select o.*,
      (o.adjusted - lag(o.adjusted, 1, 0::bigint) over (order by o.position))::bigint as adjusted_here
    from ordered as o
    where o.movement_type <> 'adjustment'
  )
  select v.id, v.amount, v.movement_type, v.note, v.occurred_at, v.balance, v.adjusted_here,
    case when tx.id is null then null else to_jsonb(tx) || jsonb_build_object(
      'linked_asset_name', (select a.name from public.assets a where a.id = tx.linked_asset_id and public.is_account_accessible(p_space_id, 'asset', a.id)),
      'linked_debt_name', (select d.name from public.debts d where d.id = tx.linked_debt_id and public.is_account_accessible(p_space_id, 'liability', d.id)),
      'linked_asset_name_2', (select a.name from public.assets a where a.id = tx.linked_asset_id_2 and public.is_account_accessible(p_space_id, 'asset', a.id)),
      'linked_debt_name_2', (select d.name from public.debts d where d.id = tx.linked_debt_id_2 and public.is_account_accessible(p_space_id, 'liability', d.id)),
      'source_space_id', tx.space_id) end
  from visible as v
  left join public.transactions as tx on tx.id = v.source_transaction_id
  order by v.position desc
  offset p_offset limit p_limit;
end;
$$;

-- Số dư ban đầu của tài khoản luôn tính vào đầu kỳ (nếu đã tạo trước cuối kỳ).
create or replace function public.get_account_period_summary(
  p_space_id uuid, p_start timestamptz, p_end timestamptz
)
returns table (
  account_kind text, account_id text, account_name text,
  opening bigint, increase bigint, decrease bigint, closing bigint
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
  with accounts as (
    select 'asset'::text as kind, a.id, a.name from public.assets a
    where public.is_account_accessible(p_space_id, 'asset', a.id)
    union all
    select 'liability'::text, d.id, d.name from public.debts d
    where public.is_account_accessible(p_space_id, 'liability', d.id)
  ), totals as (
    select c.kind, c.id, c.name,
      coalesce(sum(e.amount) filter (where e.occurred_at < p_start or (e.movement_type = 'opening' and e.occurred_at < p_end)), 0)::bigint as opening,
      coalesce(sum(e.amount) filter (where e.amount > 0 and e.movement_type <> 'opening' and e.occurred_at >= p_start and e.occurred_at < p_end), 0)::bigint as increase,
      coalesce(-sum(e.amount) filter (where e.amount < 0 and e.movement_type <> 'opening' and e.occurred_at >= p_start and e.occurred_at < p_end), 0)::bigint as decrease
    from accounts c
    left join lateral public.account_balance_events(c.kind, c.id) as e on true
    group by c.kind, c.id, c.name
  )
  select t.kind, t.id, t.name, t.opening, t.increase, t.decrease, t.opening + t.increase - t.decrease
  from totals t
  order by t.kind, t.opening + t.increase - t.decrease desc, t.name;
end;
$$;

revoke all on function public.list_account_ledger(uuid, text, text, integer, integer) from public, anon;
grant execute on function public.list_account_ledger(uuid, text, text, integer, integer) to authenticated;
revoke all on function public.get_account_period_summary(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.get_account_period_summary(uuid, timestamptz, timestamptz) to authenticated;

commit;
