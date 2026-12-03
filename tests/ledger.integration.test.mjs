import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationDir = path.join(root, 'supabase', 'migrations');
const movementSql = fs.readFileSync(path.join(migrationDir, '20261127010000_account_movement_ledger.sql'), 'utf8');
const balanceHistorySql = fs.readFileSync(path.join(migrationDir, '20261203000000_account_balance_history.sql'), 'utf8');
const hardDeleteSql = fs.readFileSync(path.join(migrationDir, '20261204000000_hard_delete_and_adjustment_audit.sql'), 'utf8');
const sharedHistorySql = fs.readFileSync(path.join(migrationDir, '20261205000000_shared_transaction_history.sql'), 'utf8');
const transferHistorySql = fs.readFileSync(path.join(migrationDir, '20261206000000_transfer_transaction_history.sql'), 'utf8');
const reportingSql = fs.readFileSync(path.join(migrationDir, '20261127000000_financial_ledger_reporting.sql'), 'utf8');
const dashboardSql = fs.readFileSync(path.join(migrationDir, '20261127120000_finance_dashboard_and_labels.sql'), 'utf8');
const movementFixSql = fs.readFileSync(path.join(migrationDir, '20261127130000_account_movement_leg_cast_fix.sql'), 'utf8');
const comparisonFixSql = fs.readFileSync(path.join(migrationDir, '20261127140000_fix_comparison_search_path.sql'), 'utf8');
const removalSql = fs.readFileSync(path.join(migrationDir, '20261130100000_safe_category_type_removal.sql'), 'utf8');
const rpcDiagnosticsSql = fs.readFileSync(
  path.join(root, 'supabase', 'verification', 'rpc-diagnostics.sql'),
  'utf8',
);

const SPACE_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000002';
const FAMILY_SPACE_ID = '00000000-0000-4000-8000-000000000003';
const PRIVATE_SPACE_ID = '00000000-0000-4000-8000-000000000004';
const CASH_TYPE_ID = '00000000-0000-4000-8000-000000000011';
const INVESTMENT_TYPE_ID = '00000000-0000-4000-8000-000000000012';
const LOAN_TYPE_ID = '00000000-0000-4000-8000-000000000013';

function extractFunction(source, name) {
  const definition = source.match(new RegExp(
    `create(?:\\s+or\\s+replace)?\\s+function\\s+public\\.${name}\\s*\\([\\s\\S]*?\\n\\$\\$;`,
    'i',
  ));
  assert.ok(definition, `could not find public.${name} in its migration`);
  return definition[0];
}

function extractTable(source, name) {
  const definition = source.match(new RegExp(
    `create\\s+table\\s+if\\s+not\\s+exists\\s+public\\.${name}\\s*\\([\\s\\S]*?\\n\\);`,
    'i',
  ));
  assert.ok(definition, `could not find public.${name} in its migration`);
  return definition[0];
}

async function createLedgerDatabase({ applyHardening = true } = {}) {
  const db = new PGlite();
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key);
    create role anon;
    create role authenticated;
    create function auth.uid() returns uuid language sql stable
      as $$ select '${USER_ID}'::uuid $$;
    create table public.spaces (
      id uuid primary key,
      kind text not null default 'personal'
    );
    create table public.space_members (
      space_id uuid not null,
      user_id uuid not null,
      primary key (space_id, user_id)
    );
    insert into public.spaces (id) values ('${SPACE_ID}');
    insert into auth.users (id) values ('${USER_ID}');
    create function public.is_space_member(p_space_id uuid) returns boolean
      language sql stable as $$ select p_space_id is not null $$;
  `);
  await db.exec(extractTable(movementSql, 'space_finance_types'));
  await db.exec(extractTable(movementSql, 'account_movements'));
  await db.exec(`
    create table public.assets (
      id text primary key,
      space_id uuid not null,
      name text not null,
      kind text not null,
      value bigint not null,
      account_type_id uuid not null,
      is_archived boolean not null default false,
      created_at timestamptz not null default now()
    );
    create table public.debts (
      id text primary key,
      space_id uuid not null,
      name text not null,
      kind text not null,
      amount bigint not null,
      account_type_id uuid not null,
      is_archived boolean not null default false,
      created_at timestamptz not null default now()
    );
    create table public.transactions (
      id text primary key,
      space_id uuid not null,
      type text not null,
      amount bigint not null,
      category text not null default '',
      note text not null default '',
      date timestamptz not null,
      linked_asset_id text,
      linked_debt_id text,
      balance_effect text,
      linked_asset_id_2 text,
      linked_debt_id_2 text,
      balance_effect_2 text,
      balance_movement_type text,
      balance_movement_type_2 text
    );
    alter table public.transactions
      add column payment_method text not null default 'cash',
      add column expense_target text not null default 'none',
      add column target_debt_id text,
      add column target_asset_id text;
    create table public.transaction_categories (
      id uuid primary key,
      space_id uuid not null,
      type text not null,
      label text not null,
      is_archived boolean not null default false
    );
    insert into public.space_finance_types (id, space_id, account_kind, code, label, is_liquid)
    values
      ('${CASH_TYPE_ID}', '${SPACE_ID}', 'asset', 'cash', 'Cash', true),
      ('${INVESTMENT_TYPE_ID}', '${SPACE_ID}', 'asset', 'investment', 'Investments', false),
      ('${LOAN_TYPE_ID}', '${SPACE_ID}', 'liability', 'loan', 'Loans', false);
  `);

  for (const [source, name] of [
    [movementSql, 'apply_account_movement'],
    [movementSql, 'capture_asset_opening_movement'],
    [movementSql, 'capture_liability_opening_movement'],
    [movementSql, 'append_transaction_account_movement'],
    [movementSql, 'apply_transaction_balance_effect'],
    [movementSql, 'prevent_direct_account_balance_update'],
    [movementSql, 'record_account_transfer'],
    [movementSql, 'record_account_movement'],
    [movementSql, 'list_space_balance_movements'],
    [reportingSql, 'list_space_transactions'],
    [sharedHistorySql, 'list_visible_space_transactions'],
    [sharedHistorySql, 'get_visible_transaction_summary'],
    [movementSql, 'get_space_financial_summary'],
    [dashboardSql, 'get_space_financial_summary_v2'],
    [removalSql, 'remove_transaction_category'],
    [removalSql, 'remove_space_finance_type'],
  ]) {
    await db.exec(extractFunction(source, name));
  }
  await db.query(`drop function public.get_visible_transaction_summary(uuid)`);
  await db.exec(extractFunction(transferHistorySql, 'list_visible_space_transactions'));
  await db.exec(extractFunction(transferHistorySql, 'get_visible_transaction_summary'));

  await db.exec(movementFixSql);
  await db.exec(`
    create trigger apply_account_movement after insert on public.account_movements
      for each row execute function public.apply_account_movement();
    create trigger capture_asset_opening_movement after insert on public.assets
      for each row execute function public.capture_asset_opening_movement();
    create trigger capture_liability_opening_movement after insert on public.debts
      for each row execute function public.capture_liability_opening_movement();
    create trigger apply_transaction_balance_effect after insert or update or delete on public.transactions
      for each row execute function public.apply_transaction_balance_effect();
    create trigger prevent_asset_balance_update before update of value on public.assets
      for each row execute function public.prevent_direct_account_balance_update();
    create trigger prevent_debt_balance_update before update of amount on public.debts
      for each row execute function public.prevent_direct_account_balance_update();
  `);
  if (applyHardening) await db.exec(hardDeleteSql);
  return db;
}

async function insertAsset(db, id, name, value, typeId = CASH_TYPE_ID) {
  await db.query(
    `insert into public.assets (id, space_id, name, kind, value, account_type_id)
     values ($1, $2, $3, 'cash', $4, $5)`,
    [id, SPACE_ID, name, value, typeId],
  );
}

async function insertDebt(db, id, name, amount) {
  await db.query(
    `insert into public.debts (id, space_id, name, kind, amount, account_type_id)
     values ($1, $2, $3, 'loan', $4, $5)`,
    [id, SPACE_ID, name, amount, LOAN_TYPE_ID],
  );
}

async function insertTransaction(db, {
  id, amount, type = 'expense', linkedAssetId = null, balanceEffect = null,
  linkedAssetId2 = null, balanceEffect2 = null, linkedDebtId = null,
  linkedDebtId2 = null, movementType = null, movementType2 = null,
}) {
  await db.query(
    `insert into public.transactions (
       id, space_id, type, amount, category, note, date,
       linked_asset_id, linked_debt_id, balance_effect,
       linked_asset_id_2, linked_debt_id_2, balance_effect_2,
       balance_movement_type, balance_movement_type_2
     ) values ($1, $2, $3, $4, 'Test', '', now(), $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id, SPACE_ID, type, amount, linkedAssetId, linkedDebtId, balanceEffect,
      linkedAssetId2, linkedDebtId2, balanceEffect2, movementType, movementType2,
    ],
  );
}

async function accountBalance(db, table, column, id) {
  const { rows } = await db.query(`select ${column} from public.${table} where id = $1`, [id]);
  return Number(rows[0][column]);
}

async function financialSummary(db) {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const { rows } = await db.query(
    `select public.get_space_financial_summary_v2($1, $2, $3) as summary`,
    [SPACE_ID, start.toISOString(), end.toISOString()],
  );
  return rows[0].summary;
}

test('real ledger triggers reverse edits and purge deleted transaction movements; unlinked rows do nothing', async () => {
  const db = await createLedgerDatabase();
  try {
    await insertAsset(db, 'cash-1', 'Cash', 1000);
    const { rows: permissions } = await db.query(
      `select has_function_privilege(
         'authenticated',
         'public.append_transaction_account_movement(uuid,text,text,bigint,text,text,integer,text,timestamptz)',
         'execute'
       ) as can_execute`,
    );
    assert.equal(permissions[0].can_execute, false);
    await insertTransaction(db, { id: 'unlinked', amount: 40 });
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 1000);
    let { rows } = await db.query(
      `select count(*)::int as count from public.account_movements where source_transaction_id = 'unlinked'`,
    );
    assert.equal(rows[0].count, 0);

    await db.query(
      `insert into public.transactions (
         id, space_id, type, amount, category, date, linked_asset_id, balance_effect
       ) values ('linked', $1, 'expense', 100, 'Test', now(), 'cash-1', 'decrease')`,
      [SPACE_ID],
    );
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 900);

    await db.query(`update public.transactions set amount = 150 where id = 'linked'`);
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 850);
    await db.query(`delete from public.transactions where id = 'linked'`);
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 1000);

    ({ rows } = await db.query(
      `select coalesce(sum(amount), 0)::bigint as balance
       from public.account_movements where account_kind = 'asset' and account_id = 'cash-1'`,
    ));
    assert.equal(Number(rows[0].balance), 1000);
    ({ rows } = await db.query(
      `select count(*)::int as count from public.account_movements where source_transaction_id = 'linked'`,
    ));
    assert.equal(rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test('manual balance edits are audited outside the movement ledger', async () => {
  const db = await createLedgerDatabase();
  try {
    await insertAsset(db, 'cash-1', 'Cash', 1000);
    await db.query(`update public.assets set value = 1250 where id = 'cash-1'`);

    const { rows: auditRows } = await db.query(
      `select balance_delta, old_balance, new_balance
       from public.account_balance_adjustment_logs
       where account_id = 'cash-1'`,
    );
    assert.deepEqual(
      auditRows.map(({ balance_delta, old_balance, new_balance }) => [
        Number(balance_delta), Number(old_balance), Number(new_balance),
      ]),
      [[250, 1000, 1250]],
    );
    const { rows: movementRows } = await db.query(
      `select count(*)::int as count from public.account_movements
       where account_id = 'cash-1' and movement_type = 'adjustment'`,
    );
    assert.equal(movementRows[0].count, 0);

    const { rows: permissions } = await db.query(
      `select has_function_privilege(
         'authenticated',
         'public.record_account_movement(uuid,text,text,bigint,text,text,timestamptz)',
         'execute'
       ) as can_execute`,
    );
    assert.equal(permissions[0].can_execute, false);
    await assert.rejects(
      db.query(
        `insert into public.account_movements
         (space_id, account_kind, account_id, account_name, amount, movement_type)
         values ($1, 'asset', 'cash-1', 'Cash', 250, 'adjustment')`,
        [SPACE_ID],
      ),
      /Balance adjustments must be written to account_balance_adjustment_logs/,
    );
  } finally {
    await db.close();
  }
});

test('hardening migration archives old adjustments and removes deleted transaction rows', async () => {
  const db = await createLedgerDatabase({ applyHardening: false });
  try {
    await insertAsset(db, 'cash-1', 'Cash', 1000);
    await db.query(
      `update public.account_movements
       set occurred_at = '2026-01-01T00:00:00Z', created_at = '2026-01-01T00:00:00Z'
       where account_id = 'cash-1' and movement_type = 'opening'`,
    );
    await db.query(`update public.assets set value = 1250 where id = 'cash-1'`);
    await db.query(
      `insert into public.transactions (
        id, space_id, type, amount, category, note, date, linked_asset_id, balance_effect
      ) values ('deleted-before-migration', $1, 'expense', 100, 'Test', '', '2099-01-02', 'cash-1', 'decrease')`,
      [SPACE_ID],
    );
    await db.query(`delete from public.transactions where id = 'deleted-before-migration'`);
    await db.exec(hardDeleteSql);

    const { rows: auditRows } = await db.query(
      `select balance_delta, old_balance, new_balance
       from public.account_balance_adjustment_logs where account_id = 'cash-1'`,
    );
    assert.deepEqual(
      auditRows.map(({ balance_delta, old_balance, new_balance }) => [
        Number(balance_delta), Number(old_balance), Number(new_balance),
      ]),
      [[250, 1000, 1250]],
    );
    const { rows: movementRows } = await db.query(
      `select count(*)::int as count from public.account_movements
       where movement_type = 'adjustment' or source_transaction_id = 'deleted-before-migration'`,
    );
    assert.equal(movementRows[0].count, 0);
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 1250);
  } finally {
    await db.close();
  }
});

test('account deletion removes its history and rolls back direct transfer counterpart', async () => {
  const db = await createLedgerDatabase();
  try {
    await insertAsset(db, 'cash-1', 'Cash', 1000);
    await insertAsset(db, 'fund-1', 'Fund', 500, INVESTMENT_TYPE_ID);
    await db.query(
      `select public.record_account_transfer($1, 'transfer', 'asset', 'cash-1',
       'asset', 'fund-1', 200, 'Test transfer', now())`,
      [SPACE_ID],
    );
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 800);
    assert.equal(await accountBalance(db, 'assets', 'value', 'fund-1'), 700);
    await insertTransaction(db, {
      id: 'keep-cashflow', amount: 25, linkedAssetId: 'cash-1', balanceEffect: 'decrease',
    });

    const { rows } = await db.query(
      `select public.remove_space_account($1, 'asset', 'cash-1') as result`,
      [SPACE_ID],
    );
    assert.equal(rows[0].result, 'deleted');

    const { rows: accountRows } = await db.query(
      `select count(*)::int as count from public.assets where id = 'cash-1'`,
    );
    assert.equal(accountRows[0].count, 0);
    const { rows: historyRows } = await db.query(
      `select count(*)::int as count from public.account_movements where account_id = 'cash-1'`,
    );
    assert.equal(historyRows[0].count, 0);
    const { rows: transactionRows } = await db.query(
      `select linked_asset_id from public.transactions where id = 'keep-cashflow'`,
    );
    assert.equal(transactionRows[0].linked_asset_id, null);
    assert.equal(await accountBalance(db, 'assets', 'value', 'fund-1'), 500);
    const { rows: transferRows } = await db.query(
      `select count(*)::int as count from public.account_movements
       where transfer_id is not null`,
    );
    assert.equal(transferRows[0].count, 0);
  } finally {
    await db.close();
  }
});

test('income and expense links apply the correct asset movement and reverse edits', async () => {
  const db = await createLedgerDatabase();
  try {
    await insertAsset(db, 'cash-1', 'Cash', 1000);
    await insertTransaction(db, {
      id: 'income-linked', type: 'income', amount: 250,
      linkedAssetId: 'cash-1', balanceEffect: 'increase',
    });
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 1250);

    await db.query(
      `update public.transactions
       set type = 'expense', amount = 80, balance_effect = 'decrease'
       where id = 'income-linked'`,
    );
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 920);
    await db.query(`delete from public.transactions where id = 'income-linked'`);
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 1000);
  } finally {
    await db.close();
  }
});

test('financial summary groups current balances by configured labels and reconciles totals', async () => {
  const db = await createLedgerDatabase();
  try {
    await insertAsset(db, 'cash-1', 'Cash wallet', 500, CASH_TYPE_ID);
    await insertAsset(db, 'investment-1', 'Managed fund', 1200, INVESTMENT_TYPE_ID);
    await insertDebt(db, 'loan-1', 'Personal loan', 300);
    const summary = await financialSummary(db);

    assert.equal(Number(summary.assets_value), 1700);
    assert.equal(Number(summary.debts_value), 300);
    assert.deepEqual(
      summary.assets_by_type.map(({ type, amount }) => [type, Number(amount)]),
      [['Investments', 1200], ['Cash', 500]],
    );
    assert.deepEqual(
      summary.liabilities_by_type.map(({ type, amount }) => [type, Number(amount)]),
      [['Loans', 300]],
    );
  } finally {
    await db.close();
  }
});

test('category and finance type removal deletes unused rows and archives referenced rows', async () => {
  const db = await createLedgerDatabase();
  try {
    await insertAsset(db, 'cash-1', 'Cash', 1000);
    const categoryUsedId = '00000000-0000-4000-8000-000000000021';
    const categoryUnusedId = '00000000-0000-4000-8000-000000000022';
    const unusedTypeId = '00000000-0000-4000-8000-000000000023';
    await db.query(
      `insert into public.transaction_categories (id, space_id, type, label)
       values ($1, $2, 'expense', 'Food'), ($3, $2, 'income', 'Gift')`,
      [categoryUsedId, SPACE_ID, categoryUnusedId],
    );
    await assert.rejects(
      db.query(
        `select public.remove_transaction_category($1, $2)`,
        ['00000000-0000-4000-8000-000000000099', categoryUsedId],
      ),
      /Category not found/,
    );
    await db.query(
      `insert into public.transactions (id, space_id, type, amount, category, date)
       values ('food-1', $1, 'expense', 20, ' food ', now())`,
      [SPACE_ID],
    );

    let { rows } = await db.query(
      `select public.remove_transaction_category($1, $2) as result`,
      [SPACE_ID, categoryUsedId],
    );
    assert.equal(rows[0].result, 'archived');
    ({ rows } = await db.query(
      `select is_archived from public.transaction_categories where id = $1`,
      [categoryUsedId],
    ));
    assert.equal(rows[0].is_archived, true);
    ({ rows } = await db.query(
      `select public.remove_transaction_category($1, $2) as result`,
      [SPACE_ID, categoryUnusedId],
    ));
    assert.equal(rows[0].result, 'deleted');

    await db.query(
      `insert into public.space_finance_types (id, space_id, account_kind, code, label)
       values ($1, $2, 'asset', 'unused-test', 'Unused')`,
      [unusedTypeId, SPACE_ID],
    );
    await insertDebt(db, 'loan-1', 'Loan', 500);
    ({ rows } = await db.query(
      `select public.remove_space_finance_type($1, $2) as result`,
      [SPACE_ID, CASH_TYPE_ID],
    ));
    assert.equal(rows[0].result, 'archived');
    ({ rows } = await db.query(
      `select is_archived from public.space_finance_types where id = $1`,
      [CASH_TYPE_ID],
    ));
    assert.equal(rows[0].is_archived, true);
    ({ rows } = await db.query(
      `select public.remove_space_finance_type($1, $2) as result`,
      [SPACE_ID, unusedTypeId],
    ));
    assert.equal(rows[0].result, 'deleted');
    await assert.rejects(
      db.query(
        `select public.remove_space_finance_type($1, $2)`,
        ['00000000-0000-4000-8000-000000000099', LOAN_TYPE_ID],
      ),
      /Account type not found/,
    );
    ({ rows } = await db.query(
      `select public.remove_space_finance_type($1, $2) as result`,
      [SPACE_ID, LOAN_TYPE_ID],
    ));
    assert.equal(rows[0].result, 'archived');
  } finally {
    await db.close();
  }
});

test('paired purchase and transfer legs preserve total assets and count purchases once', async () => {
  const db = await createLedgerDatabase();
  try {
    await insertAsset(db, 'cash-1', 'Cash', 1000);
    await insertAsset(db, 'fund-1', 'Fund', 500, INVESTMENT_TYPE_ID);
    await insertTransaction(db, {
      id: 'purchase-1',
      amount: 100,
      linkedAssetId: 'cash-1',
      balanceEffect: 'decrease',
      linkedAssetId2: 'fund-1',
      balanceEffect2: 'increase',
      movementType: 'purchase',
      movementType2: 'purchase',
    });

    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 900);
    assert.equal(await accountBalance(db, 'assets', 'value', 'fund-1'), 600);
    let summary = await financialSummary(db);
    assert.equal(Number(summary.assets_value), 1500);
    assert.equal(Number(summary.monthly_asset_purchases), 100);
    let { rows } = await db.query(
      `select count(*)::int as count from public.account_movements
       where source_transaction_id = 'purchase-1' and movement_type = 'purchase'`,
    );
    assert.equal(rows[0].count, 2);

    await db.query(`update public.transactions set amount = 125 where id = 'purchase-1'`);
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 875);
    assert.equal(await accountBalance(db, 'assets', 'value', 'fund-1'), 625);
    summary = await financialSummary(db);
    assert.equal(Number(summary.assets_value), 1500);
    assert.equal(Number(summary.monthly_asset_purchases), 125);

    await db.query(`delete from public.transactions where id = 'purchase-1'`);
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 1000);
    assert.equal(await accountBalance(db, 'assets', 'value', 'fund-1'), 500);
    summary = await financialSummary(db);
    assert.equal(Number(summary.assets_value), 1500);
    assert.equal(Number(summary.monthly_asset_purchases), 0);

    await db.query(
      `select public.record_account_transfer($1, 'transfer', 'asset', 'cash-1',
       'asset', 'fund-1', 200, 'Rebalance', now())`,
      [SPACE_ID],
    );
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 800);
    assert.equal(await accountBalance(db, 'assets', 'value', 'fund-1'), 700);
    summary = await financialSummary(db);
    assert.equal(Number(summary.assets_value), 1500);
    assert.equal(Number(summary.monthly_asset_purchases), 0);
  } finally {
    await db.close();
  }
});

test('repayment and borrowing update both sides once, including linked transaction summaries', async () => {
  const db = await createLedgerDatabase();
  try {
    await insertAsset(db, 'cash-1', 'Cash', 1000);
    await insertDebt(db, 'loan-1', 'Loan', 500);

    await db.query(
      `select public.record_account_transfer($1, 'repayment', 'asset', 'cash-1',
       'liability', 'loan-1', 100, 'Repayment', now())`,
      [SPACE_ID],
    );
    await db.query(
      `select public.record_account_transfer($1, 'borrowing', 'liability', 'loan-1',
       'asset', 'cash-1', 50, 'Borrowing', now())`,
      [SPACE_ID],
    );
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 950);
    assert.equal(await accountBalance(db, 'debts', 'amount', 'loan-1'), 450);

    await insertTransaction(db, {
      id: 'repayment-transaction',
      amount: 80,
      linkedAssetId: 'cash-1',
      balanceEffect: 'decrease',
      linkedDebtId2: 'loan-1',
      balanceEffect2: 'decrease',
      movementType: 'repayment',
      movementType2: 'repayment',
    });
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 870);
    assert.equal(await accountBalance(db, 'debts', 'amount', 'loan-1'), 370);
    let summary = await financialSummary(db);
    assert.equal(Number(summary.monthly_debt_repayments), 180);
    assert.equal(Number(summary.monthly_borrowing), 50);
    assert.equal(Number(summary.net_worth), 500);

    await db.query(`delete from public.transactions where id = 'repayment-transaction'`);
    assert.equal(await accountBalance(db, 'assets', 'value', 'cash-1'), 950);
    assert.equal(await accountBalance(db, 'debts', 'amount', 'loan-1'), 450);
    summary = await financialSummary(db);
    assert.equal(Number(summary.monthly_debt_repayments), 100);
  } finally {
    await db.close();
  }
});

test('keyset transaction pages neither skip nor repeat rows sharing the same timestamp', async () => {
  const db = await createLedgerDatabase();
  try {
    const timestamp = '2026-06-15T12:00:00.000Z';
    const ids = Array.from({ length: 137 }, (_, index) => `tx-${String(index).padStart(4, '0')}`);
    for (const id of ids) {
      await db.query(
        `insert into public.transactions (id, space_id, type, amount, category, date)
         values ($1, $2, 'expense', 1, 'Test', $3)`,
        [id, SPACE_ID, timestamp],
      );
    }

    const collected = [];
    let beforeDate = null;
    let beforeId = null;
    while (true) {
      const { rows } = await db.query(
        `select * from public.list_space_transactions($1, $2, $3, 17, null)`,
        [SPACE_ID, beforeDate, beforeId],
      );
      collected.push(...rows.map((row) => row.id));
      if (rows.length < 17) break;
      beforeDate = rows[rows.length - 1].date;
      beforeId = rows[rows.length - 1].id;
    }

    assert.equal(collected.length, ids.length);
    assert.equal(new Set(collected).size, ids.length);
    assert.deepEqual(collected, [...ids].sort().reverse());
  } finally {
    await db.close();
  }
});

test('visible transaction history includes every member space and excludes inaccessible spaces', async () => {
  const db = await createLedgerDatabase();
  try {
    await db.exec(`
      insert into public.spaces (id, kind)
      values ('${FAMILY_SPACE_ID}', 'family'), ('${PRIVATE_SPACE_ID}', 'family');
      insert into public.space_members (space_id, user_id)
      values ('${FAMILY_SPACE_ID}', '${USER_ID}');
      insert into public.space_members (space_id, user_id)
      values ('${SPACE_ID}', '${USER_ID}');
      create or replace function public.is_space_member(p_space_id uuid) returns boolean
        language sql stable as $$
          select exists (
            select 1 from public.space_members
            where space_id = p_space_id and user_id = auth.uid()
          )
        $$;
      insert into public.transactions (id, space_id, type, amount, category, date)
      values
        ('family-tx', '${FAMILY_SPACE_ID}', 'expense', 20, 'Family', '2026-06-15T12:00:00Z'),
        ('private-tx', '${PRIVATE_SPACE_ID}', 'expense', 100, 'Private', '2026-06-15T12:00:00Z');
    `);
    await insertTransaction(db, { id: 'personal-tx', amount: 10 });
    await db.query(
      `update public.transactions set date = '2026-06-15T11:00:00Z' where id = 'personal-tx'`,
    );
    await insertAsset(db, 'cash-transfer-source', 'Ví tiền mặt', 1000);
    await insertAsset(db, 'cash-transfer-destination', 'Tài khoản ngân hàng', 500);
    const { rows: transferIds } = await db.query(
      `select public.record_account_transfer(
        $1, 'transfer', 'asset', 'cash-transfer-source',
        'asset', 'cash-transfer-destination', 200, 'Chuyển tiền tiết kiệm',
        '2026-06-15T13:00:00Z'
      ) as id`,
      [SPACE_ID],
    );
    const transferId = `transfer-${transferIds[0].id}`;

    const collected = [];
    let beforeDate = null;
    let beforeId = null;
    while (true) {
      const { rows } = await db.query(
        `select * from public.list_visible_space_transactions($1, $2, $3, 1, null)`,
        [SPACE_ID, beforeDate, beforeId],
      );
      collected.push(...rows);
      if (!rows.length) break;
      beforeDate = rows[rows.length - 1].date;
      beforeId = rows[rows.length - 1].id;
    }

    assert.deepEqual(collected.map((row) => row.id), [transferId, 'family-tx', 'personal-tx']);
    assert.deepEqual(collected.map((row) => row.source_space_id), [SPACE_ID, FAMILY_SPACE_ID, SPACE_ID]);
    assert.equal(collected[0].type, 'transfer');
    assert.equal(Number(collected[0].amount), 200);
    assert.equal(collected[0].category, 'Chuyển khoản');
    assert.equal(collected[0].linked_asset_name, 'Ví tiền mặt');
    assert.equal(collected[0].linked_asset_name_2, 'Tài khoản ngân hàng');
    const { rows: transferRows } = await db.query(
      `select * from public.list_visible_space_transactions($1, null, null, 10, 'transfer')`,
      [SPACE_ID],
    );
    assert.deepEqual(transferRows.map(({ id }) => id), [transferId]);
    const { rows: summaries } = await db.query(
      `select * from public.get_visible_transaction_summary($1)`,
      [SPACE_ID],
    );
    assert.equal(Number(summaries[0].transaction_count), 3);
    assert.equal(Number(summaries[0].expense_count), 2);
    assert.equal(Number(summaries[0].total_expense), 30);
    assert.equal(Number(summaries[0].transfer_count), 1);
    assert.equal(Number(summaries[0].total_transfers), 200);
    await assert.rejects(
      db.query(`select * from public.list_visible_space_transactions($1, null, null, 10, null)`, [PRIVATE_SPACE_ID]),
      /Space membership required/,
    );
  } finally {
    await db.close();
  }
});

test('summary handles an empty period and income-only data without client-side history', async () => {
  const db = await createLedgerDatabase();
  try {
    let summary = await financialSummary(db);
    assert.equal(Number(summary.transaction_count), 0);
    assert.equal(Number(summary.month_income), 0);
    assert.equal(Number(summary.month_expense), 0);
    assert.deepEqual(summary.month_categories, []);

    await insertTransaction(db, { id: 'income-only', type: 'income', amount: 250 });
    summary = await financialSummary(db);
    assert.equal(Number(summary.transaction_count), 1);
    assert.equal(Number(summary.month_income), 250);
    assert.equal(Number(summary.month_expense), 0);
    assert.equal(Number(summary.month_net_cash_flow), 250);
    assert.equal(Number(summary.income_expense_ratio), 0);
  } finally {
    await db.close();
  }
});

test('per-account balance history returns chronological running balances across keyset pages', async () => {
  const db = await createLedgerDatabase();
  try {
    await db.exec(extractFunction(hardDeleteSql, 'list_account_balance_history'));
    await db.exec(`
      alter table public.account_movements disable trigger apply_account_movement;
      alter table public.assets disable trigger capture_asset_opening_movement;
      insert into public.assets (id, space_id, name, kind, value, account_type_id)
      values ('cash-1', '${SPACE_ID}', 'Cash', 'cash', 850, '${CASH_TYPE_ID}');
    `);
    await db.query(`
      insert into public.account_movements
        (id, space_id, account_kind, account_id, account_name, amount, movement_type, occurred_at, created_at)
      values
        ('00000000-0000-4000-8000-000000000101', '${SPACE_ID}', 'asset', 'cash-1', 'Cash', 1000, 'opening', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
        ('00000000-0000-4000-8000-000000000102', '${SPACE_ID}', 'asset', 'cash-1', 'Cash', -200, 'transaction', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z');
    `);
    await db.query(
      `insert into public.account_balance_adjustment_logs (
        id, space_id, account_kind, account_id, account_name, balance_delta,
        old_balance, new_balance, occurred_at, created_at
      ) values (
        '00000000-0000-4000-8000-000000000103', $1, 'asset', 'cash-1', 'Cash', 50,
        800, 850, '2026-01-01T12:00:00Z', '2026-01-01T12:00:00Z'
      )`,
      [SPACE_ID],
    );
    await db.exec(`
      alter table public.account_movements enable trigger apply_account_movement;
      alter table public.assets enable trigger capture_asset_opening_movement;
    `);

    const firstPage = await db.query(
      `select * from public.list_account_balance_history($1, $2, $3, null, null, null, 1)`,
      [SPACE_ID, 'asset', 'cash-1'],
    );
    assert.deepEqual(
      firstPage.rows.map(({ amount, running_balance }) => [Number(amount), Number(running_balance)]),
      [[-200, 850]],
    );
    const last = firstPage.rows[firstPage.rows.length - 1];
    const nextPage = await db.query(
      `select * from public.list_account_balance_history($1, $2, $3, $4, $5, $6, 1)`,
      [SPACE_ID, 'asset', 'cash-1', last.occurred_at, last.created_at, last.id],
    );
    assert.deepEqual(
      nextPage.rows.map(({ amount, running_balance }) => [Number(amount), Number(running_balance)]),
      [[1000, 1000]],
    );
  } finally {
    await db.close();
  }
});

test('RPC diagnostic query recognizes an exact installed signature', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create function public.list_space_liquid_assets(uuid, timestamptz, text, integer)
      returns integer language sql immutable as $$ select 1 $$;
    `);
    const { rows } = await db.query(rpcDiagnosticsSql);
    assert.equal(rows.length, 10);
    assert.deepEqual(
      rows.map(({ rpc_name, installed }) => [rpc_name, installed]),
      [
        ['list_space_assets', false],
        ['list_space_balance_movements', false],
        ['list_space_liabilities', false],
        ['list_space_transactions', false],
        ['get_space_financial_summary_v2', false],
        ['list_space_liquid_assets', true],
        ['list_account_balance_history', false],
        ['remove_space_account', false],
        ['get_visible_transaction_summary', false],
        ['list_visible_space_transactions', false],
      ],
    );
  } finally {
    await db.close();
  }
});

test('reporting migration replaces an older transaction RPC return type safely', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql stable
        as $$ select '${USER_ID}'::uuid $$;
      create function public.is_space_member(p_space_id uuid) returns boolean
        language sql stable as $$ select p_space_id is not null $$;
      create table public.transactions (
        id text, space_id uuid, type text, amount bigint, category text, note text,
        date timestamptz, linked_asset_id text, linked_debt_id text, balance_effect text
      );
      create function public.list_space_transactions(
        uuid, timestamptz, text, integer, text
      ) returns table (id text, amount bigint)
      language sql stable as $$ select null::text, null::bigint where false $$;
    `);

    const dropStatement = reportingSql.match(
      /drop\s+function\s+if\s+exists\s+public\.list_space_transactions\s*\(\s*uuid\s*,\s*timestamptz\s*,\s*text\s*,\s*integer\s*,\s*text\s*\)\s*;/i,
    );
    assert.ok(dropStatement, 'migration must drop only the exact old RPC identity signature');
    assert.match(reportingSql, /^-- Add account[\s\S]*?\nbegin;\s/i);
    const grantStatement = reportingSql.match(
      /grant\s+execute\s+on\s+function\s+public\.list_space_transactions\s*\(\s*uuid\s*,\s*timestamptz\s*,\s*text\s*,\s*integer\s*,\s*text\s*\)\s+to\s+authenticated\s*;/i,
    );
    assert.ok(grantStatement, 'migration must restore authenticated RPC execution');
    assert.match(reportingSql, /\ncommit;\s*$/i);

    const replacement = `begin;
      ${dropStatement[0]}
      ${extractFunction(reportingSql, 'list_space_transactions')}
      ${grantStatement[0]}
      commit;`;
    await db.exec(replacement);
    await db.exec(replacement);

    const { rows: functionRows } = await db.query(
      `select pg_get_function_result(
         'public.list_space_transactions(uuid,timestamptz,text,integer,text)'::regprocedure
       ) as result`,
    );
    assert.match(functionRows[0].result, /linked_asset_id text/);
    assert.match(functionRows[0].result, /balance_effect text/);
    const { rows: privilegeRows } = await db.query(
      `select has_function_privilege(
         'authenticated',
         'public.list_space_transactions(uuid,timestamptz,text,integer,text)',
         'execute'
       ) as can_execute`,
    );
    assert.equal(privilegeRows[0].can_execute, true);
  } finally {
    await db.close();
  }
});

test('monthly comparison RPC reproduces and fixes formatter lookup under an empty search_path', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create schema auth;
      create role anon;
      create role authenticated;
      create function auth.uid() returns uuid language sql stable
        as $$ select '${USER_ID}'::uuid $$;
      create function public.is_space_member(p_space_id uuid) returns boolean
        language sql stable as $$ select p_space_id is not null $$;
      create function public.get_space_financial_summary(
        p_space_id uuid, p_month_start timestamptz, p_month_end timestamptz
      ) returns jsonb language sql stable as $$
        select jsonb_build_object('month_income', 100, 'month_expense', 40)
      $$;
    `);
    const previousFunction = extractFunction(dashboardSql, 'get_space_financial_summary_comparison')
      .replaceAll('public.format_change_text(', 'format_change_text(');
    await db.exec(previousFunction);
    await db.exec(extractFunction(dashboardSql, 'format_change_text'));

    await assert.rejects(
      db.query(
        `select public.get_space_financial_summary_comparison($1, $2, $3) as result`,
        [SPACE_ID, '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z'],
      ),
      (error) => error.code === '42883',
      'unqualified formatter call under an empty search_path should reproduce SQLSTATE 42883',
    );

    await db.exec(comparisonFixSql);
    const { rows } = await db.query(
      `select public.get_space_financial_summary_comparison($1, $2, $3) as result`,
      [SPACE_ID, '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z'],
    );
    assert.equal(rows[0].result.income_change_text, 'Không thay đổi');
    assert.equal(rows[0].result.expense_change_text, 'Không thay đổi');
    const { rows: privileges } = await db.query(
      `select has_function_privilege(
         'authenticated',
         'public.get_space_financial_summary_comparison(uuid,timestamptz,timestamptz)',
         'execute'
       ) as can_execute`,
    );
    assert.equal(privileges[0].can_execute, true);
  } finally {
    await db.close();
  }
});
