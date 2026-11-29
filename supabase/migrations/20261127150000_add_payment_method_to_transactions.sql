-- Add payment_method column to transactions table
begin;

alter table public.transactions
    add column if not exists payment_method text
    check (payment_method in ('cash','bank'))
    default 'cash';

commit;
