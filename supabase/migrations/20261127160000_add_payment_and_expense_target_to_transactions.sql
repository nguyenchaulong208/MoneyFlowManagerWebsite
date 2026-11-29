-- Add payment_method, expense_target, target_debt_id, target_asset_id columns to transactions table
begin;

alter table public.transactions
    add column if not exists payment_method text not null default 'cash' check (payment_method in ('cash','bank')),
    add column if not exists expense_target text not null default 'none' check (expense_target in ('none','debt','asset')),
    add column if not exists target_debt_id text references public.debts(id) on delete set null,
    add column if not exists target_asset_id text references public.assets(id) on delete set null;

commit;
