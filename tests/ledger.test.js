const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const migration = read('supabase/migrations/20261127000000_financial_ledger_reporting.sql');
const movementMigration = read('supabase/migrations/20261127010000_account_movement_ledger.sql');
const balanceHistoryMigration = read('supabase/migrations/20261203000000_account_balance_history.sql');
const hardDeleteMigration = read('supabase/migrations/20261204000000_hard_delete_and_adjustment_audit.sql');
const sharedHistoryMigration = read('supabase/migrations/20261205000000_shared_transaction_history.sql');
const transferHistoryMigration = read('supabase/migrations/20261206000000_transfer_transaction_history.sql');
const completionMigration = read('supabase/migrations/20261127120000_finance_dashboard_and_labels.sql');
const removalMigration = read('supabase/migrations/20261130100000_safe_category_type_removal.sql');
const parityCheck = read('supabase/verification/ledger-parity.sql');
const app = read('app.js');
const html = read('index.html');
const styles = read('styles.css');
const readme = read('README.md');
const comparisonChart = require('../comparison-chart.js');

function splitTopLevelSqlList(sql) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    if (quote) {
      if (character === quote && sql[index + 1] === quote) index += 1;
      else if (character === quote) quote = null;
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (character === '(') {
      depth += 1;
    } else if (character === ')') {
      depth -= 1;
    } else if (character === ',' && depth === 0) {
      parts.push(sql.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(sql.slice(start).trim());
  return parts;
}

function assertOpeningBackfillShape(table, accountKind) {
  const statement = movementMigration.match(new RegExp(
    `insert\\s+into\\s+public\\.account_movements\\s*\\(([^)]*)\\)\\s*select\\s+([^;]*?)\\s+from\\s+public\\.${table}\\s+as\\s+item\\s+on\\s+conflict\\s*\\(idempotency_key\\)\\s+do\\s+nothing`,
    'i'
  ));
  assert.ok(statement, `missing ${table} opening movement backfill`);
  const columns = splitTopLevelSqlList(statement[1]);
  const expressions = splitTopLevelSqlList(statement[2]);
  assert.equal(expressions.length, columns.length, `${table} backfill select/target column count`);
  assert.deepEqual(columns, [
    'space_id', 'account_kind', 'account_id', 'account_name',
    'amount', 'movement_type', 'occurred_at', 'idempotency_key'
  ]);
  assert.equal(expressions[1], `'${accountKind}'`);
  assert.equal(expressions[5], "'opening'");
  assert.equal(expressions[6], 'item.created_at');
}

test('ledger migration is additive and preserves legacy transaction identity and labels', () => {
  assert.match(migration, /add column if not exists linked_asset_id text/i);
  assert.match(migration, /add column if not exists linked_debt_id text/i);
  assert.match(migration, /add column if not exists balance_effect text/i);
  assert.match(migration, /create index if not exists transactions_space_date_id_idx/i);
  assert.match(migration, /create table if not exists public\.transaction_categories/i);
  assert.doesNotMatch(migration, /drop table|alter column id|update public\.transactions\s+set\s+category/i);
});

test('linked balance changes are space-scoped and reversed only when the effect changes or is deleted', () => {
  assert.match(migration, /foreign key \(linked_asset_id\)[\s\S]*?on delete set null/i);
  assert.match(migration, /foreign key \(linked_debt_id\)[\s\S]*?on delete set null/i);
  assert.match(migration, /effect_changed :=[\s\S]*?is distinct from/i);
  assert.match(migration, /after insert or update or delete on public\.transactions/i);
  assert.match(migration, /where id = new\.linked_asset_id and space_id = new\.space_id/i);
  assert.match(migration, /where id = new\.linked_debt_id and space_id = new\.space_id/i);
  assert.match(migration, /set value = value \+ new\.amount \* new_sign/i);
  assert.match(migration, /set value = value - old\.amount \* old_sign/i);
});

test('transaction RPC uses a space-scoped composite keyset cursor and server-side aggregates', () => {
  assert.match(migration, /public\.is_space_member\(p_space_id\)/);
  assert.match(migration, /\(tx\.date, tx\.id\) < \(p_before_date, p_before_id\)/i);
  assert.match(migration, /order by tx\.date desc, tx\.id desc/i);
  assert.match(migration, /create index if not exists transactions_space_type_date_id_idx/i);
  assert.match(migration, /public\.get_space_financial_summary/i);
  assert.match(migration, /month_categories/i);
  assert.match(app, /rpcWithName\(rpcName/);
  assert.match(app, /rpcWithName\('get_space_financial_summary_v2'/);
  assert.match(app, /data\.transactions\.push\(\.\.\.page\.transactions\)/);
  assert.match(html, /id="loadMoreTransactions"/);
});

test('shared transaction history is membership-scoped, paginated, and labeled by source space', () => {
  assert.match(sharedHistoryMigration, /create or replace function public\.list_visible_space_transactions/i);
  assert.match(sharedHistoryMigration, /security invoker/i);
  assert.match(sharedHistoryMigration, /not public\.is_space_member\(p_space_id\)/i);
  assert.match(sharedHistoryMigration, /join public\.space_members as member on member\.space_id = tx\.space_id and member\.user_id = auth\.uid\(\)/i);
  assert.match(sharedHistoryMigration, /source_space_id uuid/i);
  assert.match(sharedHistoryMigration, /\(tx\.date, tx\.id\) < \(p_before_date, p_before_id\)/i);
  assert.match(sharedHistoryMigration, /order by tx\.date desc, tx\.id desc/i);
  assert.match(sharedHistoryMigration, /create or replace function public\.get_visible_transaction_summary/i);
  assert.match(sharedHistoryMigration, /grant execute on function public\.list_visible_space_transactions[\s\S]*?to authenticated/i);
  assert.match(app, /fetchVisibleTransactionPage\(activeSpace\.id, data\.transactionCursor, filter\)/);
  assert.match(app, /sourceSpaceId: item\.source_space_id \|\| item\.space_id/);
  assert.match(app, /sourceLabel \? ` · \$\{escapeHtml\(sourceLabel\)\}`/);
  assert.match(app, /deletable && isCurrentSpace/);
});

test('transfer records appear once in history without entering income or expense totals', () => {
  assert.match(transferHistoryMigration, /item\.movement_type = 'transfer'[\s\S]*?item\.transfer_id is not null/i);
  assert.match(transferHistoryMigration, /having count\(\*\) = 2[\s\S]*?sum\(item\.amount\) = 0/i);
  assert.match(transferHistoryMigration, /'transfer-' \|\| transfer\.transfer_id::text/i);
  assert.match(transferHistoryMigration, /'income', 'expense', 'transfer'/i);
  assert.match(transferHistoryMigration, /drop function public\.get_visible_transaction_summary\(uuid\)/i);
  assert.match(transferHistoryMigration, /total_transfers bigint/i);
  assert.match(app, /filter === 'transfer' \? summary\.transfer_count/);
  assert.match(app, /filter === 'transfer' \? summary\.total_transfers/);
  assert.match(app, /!isTransfer && deletable && isCurrentSpace/);
  assert.match(html, /data-filter="transfer">Chuyển khoản/);
});

test('categories and account types are removed only when unused and otherwise archived', () => {
  assert.match(migration, /is_archived boolean not null default false/i);
  assert.match(migration, /revoke delete on public\.transaction_categories from public, anon, authenticated/i);
  assert.match(removalMigration, /create or replace function public\.remove_transaction_category/i);
  assert.match(removalMigration, /tx\.space_id = p_space_id[\s\S]*?tx\.type = category_row\.type[\s\S]*?lower\(trim\(tx\.category\)\)/i);
  assert.match(removalMigration, /set is_archived = true[\s\S]*?return 'archived'[\s\S]*?delete from public\.transaction_categories[\s\S]*?return 'deleted'/i);
  assert.match(removalMigration, /item\.account_type_id = p_type_id[\s\S]*?set is_archived = true[\s\S]*?delete from public\.space_finance_types/i);
  assert.match(app, /rpc\('remove_transaction_category'/);
  assert.match(app, /rpc\('remove_space_finance_type'/);
  assert.match(app, /Xóa danh mục này\? Nếu đã được dùng/);
  assert.match(app, /category:item\.category/);
  assert.match(html, /Danh mục chưa dùng sẽ được xóa/);
});

test('restore subtracts linked effects before replaying them', () => {
  assert.match(migration, /value'\)::bigint - coalesce\([\s\S]*?linked_asset_id/i);
  assert.match(migration, /amount'\)::bigint - coalesce\([\s\S]*?linked_debt_id/i);
  assert.match(migration, /linked_asset_id, linked_debt_id, balance_effect/i);
  assert.match(app, /transactions:await fetchAllTransactions\(activeSpace\.id\)/);
});

test('durable movements are space-scoped and preserve transaction edit reversals', () => {
  assert.match(movementMigration, /create table if not exists public\.account_movements/i);
  assert.match(movementMigration, /enable row level security/i);
  assert.match(movementMigration, /Members can view account movements/i);
  assert.match(movementMigration, /revoke insert, update, delete on public\.space_finance_types, public\.account_movements/i);
  assert.match(movementMigration, /movement_type in \([\s\S]*?'opening'[\s\S]*?'transaction_reversal'/i);
  assert.match(movementMigration, /transaction_reversal', old\.id, 1/i);
  assert.match(movementMigration, /transaction_reversal', old\.id, 2/i);
  assert.match(movementMigration, /apply_account_movement/i);
});

test('deleted transactions and accounts purge their balance history while manual edits use a separate audit log', () => {
  assert.match(hardDeleteMigration, /create or replace function public\.purge_deleted_transaction_movements/i);
  assert.match(hardDeleteMigration, /before delete on public\.transactions/i);
  assert.match(hardDeleteMigration, /delete from public\.account_movements where source_transaction_id = old\.id/i);
  assert.match(hardDeleteMigration, /create table if not exists public\.account_balance_adjustment_logs/i);
  assert.match(hardDeleteMigration, /insert into public\.account_balance_adjustment_logs/i);
  assert.match(hardDeleteMigration, /create or replace function public\.remove_space_account/i);
  assert.match(hardDeleteMigration, /drop function if exists public\.list_space_balance_movements\(uuid, timestamptz, uuid, integer\)/i);
  assert.match(hardDeleteMigration, /delete from public\.account_movements\s+where account_kind = p_account_kind and account_id = p_account_id/i);
  assert.match(hardDeleteMigration, /reject_account_adjustment_movement/i);
  assert.match(hardDeleteMigration, /revoke all on function public\.record_account_movement/i);
  assert.match(app, /movements: \(parsed\.movements \|\| \[\]\)\.filter\(\(movement\) => movement\.movement_type !== 'adjustment'\)/);
  assert.match(app, /Xóa vĩnh viễn giao dịch này và các biến động số dư liên quan/);
  assert.match(app, /Xóa vĩnh viễn \$\{label\}/);
});

test('opening movement backfills provide every target column in order', () => {
  assertOpeningBackfillShape('assets', 'asset');
  assertOpeningBackfillShape('debts', 'liability');
  assert.ok(/^begin;\s*$/im.test(movementMigration));
  assert.ok(/^commit;\s*$/im.test(movementMigration));
});

test('two-leg transfers, purchases, repayments, and borrowing preserve balance semantics', () => {
  assert.match(movementMigration, /source_delta := -p_amount;\s+destination_delta := p_amount/i);
  assert.match(movementMigration, /source_delta := -p_amount;\s+destination_delta := -p_amount/i);
  assert.match(movementMigration, /source_delta := p_amount;\s+destination_delta := p_amount/i);
  assert.match(movementMigration, /balance_movement_type in \('purchase', 'transfer'\)[\s\S]*?balance_effect = 'increase'[\s\S]*?balance_effect_2 = 'decrease'/i);
  assert.match(movementMigration, /monthly_debt_repayments/i);
  assert.match(movementMigration, /source_transaction_id is null/i);
  assert.match(movementMigration, /linked_debt_id_2 is not null[\s\S]*?balance_movement_type_2 = 'repayment'/i);
});

test('finance types and liquid assets drive server-side balances and reports', () => {
  assert.match(movementMigration, /create table if not exists public\.space_finance_types/i);
  assert.match(movementMigration, /is_liquid boolean not null default false/i);
  assert.match(movementMigration, /create or replace function public\.create_space_finance_type/i);
  assert.match(movementMigration, /set_space_finance_type_liquidity/i);
  assert.match(movementMigration, /'liquid_assets_value'/i);
  assert.match(movementMigration, /'assets_by_type'/i);
  assert.match(movementMigration, /'liabilities_by_type'/i);
  assert.match(movementMigration, /'income_expense_ratio'/i);
  assert.match(movementMigration, /'savings_rate'/i);
  assert.match(app, /rpc\('create_space_finance_type'/);
  assert.match(app, /rpc\('set_space_finance_type_liquidity'/);
  assert.match(html, /id="financeTypeManager"/);
});

test('account and movement history reads are bounded and keyset-paginated', () => {
  assert.match(movementMigration, /public\.list_space_assets/i);
  assert.match(movementMigration, /public\.list_space_liabilities/i);
  assert.match(movementMigration, /public\.list_space_balance_movements/i);
  assert.match(movementMigration, /\(item\.created_at, item\.id\) < \(p_before_created_at, p_before_id\)/i);
  assert.match(movementMigration, /limit p_limit/i);
  assert.match(balanceHistoryMigration, /public\.list_account_balance_history/i);
  assert.match(balanceHistoryMigration, /public\.is_space_member\(p_space_id\)/i);
  assert.match(balanceHistoryMigration, /sum\(item\.amount\) over[\s\S]*order by item\.occurred_at, item\.created_at, item\.id/i);
  assert.match(balanceHistoryMigration, /\(history\.occurred_at, history\.created_at, history\.id\)\s*<\s*\(/i);
  assert.match(movementMigration, /search requires at least two characters/i);
  assert.match(movementMigration, /p_limit not between 1 and 25/i);
  assert.doesNotMatch(app, /from\('assets'\)\.select/);
  assert.doesNotMatch(app, /from\('debts'\)\.select/);
  assert.match(app, /fetchAllAccounts\(activeSpace\.id, 'asset', true\)/);
  assert.match(app, /fetchAllMovements\(activeSpace\.id\)/);
  assert.match(html, /id="accountListDialog"/);
  assert.match(html, /id="loadMoreAccountList"/);
  assert.doesNotMatch(html, /id="loadMoreMovements"/);
  assert.match(html, /id="accountHistoryAccount"/);
  assert.match(html, /id="loadMoreAccountHistory"/);
  assert.doesNotMatch(app.slice(app.indexOf('async function loadSpaceData'), app.indexOf('function transactionPayload')), /fetchMovementPage/);
});

test('restore preserves archived accounts and imported movement history without replaying it', () => {
  assert.match(movementMigration, /p_movements jsonb/i);
  assert.match(movementMigration, /app\.import_movement_history/i);
  assert.match(movementMigration, /app\.skip_transaction_movement/i);
  assert.match(movementMigration, /on conflict do nothing/i);
  assert.match(movementMigration, /p_include_archived boolean default false/i);
  assert.match(app, /p_movements: replacement\.movements \|\| \[\]/);
  assert.match(app, /dong-tien-backup-v2/);
  assert.match(readme, /bản sao lưu v2 bao gồm/i);
});

test('overview keeps one net-worth focus and one current balance breakdown', () => {
  assert.match(html, /class="stat-card cashflow-card"/);
  assert.match(html, /class="overview-wealth-grid">[\s\S]*<article class="assets-kpi-card">[\s\S]*<article class="liabilities-kpi-card">[\s\S]*<\/div>/);
  assert.match(styles, /\.primary-button, \.secondary-button\s*\{/);
  assert.match(styles, /\.overview-wealth-grid\s*\{/);
  assert.match(html, /id="netWorth"/);
  assert.doesNotMatch(html, /class="balance-footer"/);
  assert.match(html, /id="assetTypeBreakdown"/);
  assert.match(html, /id="liabilityTypeBreakdown"/);
  assert.doesNotMatch(html, /id="assetNetValue"|id="assetTotal"|id="debtTotal"/);
  const analysis = html.slice(html.indexOf('id="analysisPage"'), html.indexOf('id="appBottomNav"'));
  assert.doesNotMatch(analysis, /assetsByType|liabilitiesByType|categoryDonut|analysisInsight/);
  assert.match(app, /data\.summary\.assets_by_type/);
  assert.match(app, /data\.summary\.liabilities_by_type/);
  assert.match(app, /escapeHtml\(item\.type\)/);
  assert.doesNotMatch(app, /sumTypes\(assetRows|sumTypes\(liabilityRows/);
  assert.match(app, /rpcWithName\('list_space_liquid_assets'/);
  assert.match(app, /fetchVisibleTransactionPage\(spaceId, null, 'all', 4\)/);
  assert.match(app, /data\.summary\.liquid_assets_value/);
  assert.match(completionMigration, /public\.is_space_member\(p_space_id\)/);
  assert.match(completionMigration, /finance_type\.is_liquid/);
  assert.match(completionMigration, /\(item\.created_at, item\.id\) < \(p_before_created_at, p_before_id\)/i);
  assert.match(completionMigration, /where item\.space_id = p_space_id/i);
});

test('income and expense forms link selected assets through the existing balance ledger', () => {
  assert.match(html, /id="transactionAccountSelect"/);
  assert.match(html, /id="purposeInput"/);
  assert.match(app, /function buildBalanceLinks/);
  assert.match(app, /function pendingTransactionLinks/);
  assert.match(app, /linkedAssetId2: assetOf\(legs\[1\]\)/);
  assert.match(app, /linkedDebtId2: debtOf\(legs\[1\]\)/);
  assert.match(app, /movementType = 'purchase'/);
  assert.match(app, /isExpense \? 'repayment' : 'borrowing'/);
  assert.match(app, /linked_asset_id:item\.linkedAssetId/);
  assert.match(app, /balance_effect:item\.balanceEffect/);
});

test('mobile layout keeps wealth breakdowns and account actions within narrow screens', () => {
  assert.match(styles, /@media \(max-width: 680px\)[\s\S]*?\.overview-wealth-grid \{ grid-template-columns: 1fr/);
  assert.match(styles, /grid-template-columns: minmax\(0, 1fr\);[\s\S]*?\.asset-breakdown > div span/);
  assert.match(styles, /#assetList \.item-row, #debtList \.item-row \{ display: grid/);
  assert.match(styles, /@media \(max-width: 370px\)/);
  assert.match(styles, /\.comparison-chart \{ display: block; width: 100%;/);
  assert.match(styles, /@media \(max-width: 560px\)[\s\S]*?\.comparison-chart \{ max-height: 240px/);
  assert.match(styles, /@media \(max-width: 680px\)[\s\S]*?\.balance-mix-grid \{ grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(styles, /@media \(max-width: 380px\)[\s\S]*?\.health-signal-grid \{ grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(styles, /\.analysis-health-main > strong \{[^}]*font-variant-numeric: tabular-nums/);
  assert.match(styles, /\.account-history-table td::before \{[^}]*content: attr\(data-label\)/);
  assert.match(styles, /\.account-list-dialog-body \{[^}]*overflow-y: auto/);
});

test('analysis keeps period comparison, cash-flow detail, and non-duplicated metrics', () => {
  assert.match(html, /id="analysisPeriodInput" type="month"/);
  assert.match(app, /input\.value = `\$\{now\.getFullYear\(\)\}-\$\{String\(now\.getMonth\(\) \+ 1\)\.padStart\(2, '0'\)\}`/);
  assert.match(app, /#analysisPeriodInput'\)\.addEventListener\('change'/);
  assert.doesNotMatch(html, /id="analysisPeriodDescription"/);
  assert.match(html, /id="comparisonChart"/);
  assert.match(html, /id="comparisonHeading">Thu, chi và dòng tiền/);
  assert.doesNotMatch(html, /id="analysisIncome"|id="analysisExpense"|id="analysisNet"|id="incomeBar"|id="expenseBar"/);
  assert.doesNotMatch(html, /<h2>Thu và chi<\/h2>/);
  assert.match(html, /id="analysisNetWorth"/);
  assert.match(html, /id="analysisReserveMonths"/);
  assert.match(html, /id="analysisDebtRatio"/);
  assert.match(html, /id="analysisAssetMix"/);
  assert.match(html, /id="analysisDebtMix"/);
  assert.match(html, /Chi tiêu theo danh mục/);
  assert.match(html, /<script src="comparison-chart\.js"><\/script>/);
  const analysisRenderer = app.slice(app.indexOf('function renderAnalysis'), app.indexOf('function renderCategoryManager'));
  assert.doesNotMatch(analysisRenderer, /TỔNG TÀI SẢN|TÀI SẢN THANH KHOẢN|TỔNG NỢ|TÀI SẢN RÒNG|THU NHẬP TRONG KỲ|CHI TIÊU TRONG KỲ|DÒNG TIỀN RÒNG/);
  assert.match(analysisRenderer, /summary\.assets_by_type/);
  assert.match(analysisRenderer, /summary\.liabilities_by_type/);
  assert.doesNotMatch(analysisRenderer, /categoryDonut/);
  assert.match(analysisRenderer, /FinanceComparisonChart\.render/);
  assert.match(analysisRenderer, /current: comparison\.current \|\|/);
  assert.doesNotMatch(analysisRenderer, /comparisonCard|comparisonActions/);
  assert.match(html, /id="monthNet"/);
  assert.match(app, /monthNet'\)\.textContent/);
  assert.match(completionMigration, /'month_net_cash_flow', period_income - period_expense/);
  assert.match(html, />CHI \/ THU</);
  assert.match(html, />DÒNG TIỀN THÁNG</);
  assert.match(completionMigration, /period_expense \/ nullif\(period_income, 0\)/);
  assert.match(completionMigration, /\(period_income - period_expense\) \/ nullif\(period_income, 0\)/);
});

test('analysis month picker has a styled, responsive control', () => {
  assert.match(styles, /\.analysis-period-picker \{ display: grid; flex: 0 0 196px;/);
  assert.match(styles, /\.analysis-period-picker input\[type="month"\] \{[^}]*min-height: 46px;[^}]*border-radius: 11px/);
  assert.match(styles, /@media \(max-width: 680px\) \{[\s\S]*?\.analysis-period-picker \{ flex-basis: 196px; margin-left: auto;/);
  assert.match(styles, /@media \(max-width: 380px\) \{[\s\S]*?\.analysis-page-heading \{ align-items: stretch; flex-direction: column;/);
});

test('account balance history stays inside a bounded scroll area', () => {
  assert.match(styles, /\.account-history-table-wrap \{[^}]*max-height: min\(62vh, 560px\);[^}]*overflow: auto/);
  assert.match(styles, /@media \(min-width: 681px\) \{\s*\.account-history-table thead th \{ position: sticky;/);
  assert.match(styles, /\.account-history-table-wrap \{ max-height: min\(58dvh, 520px\); \}/);
  assert.match(html, /id="loadMoreAccountHistory"/);
});

test('desktop account list rows wrap actions without collapsing account labels', () => {
  assert.match(styles, /\.account-row \{ gap: 12px; flex-wrap: wrap; \}/);
  assert.match(styles, /\.account-row \.row-actions \{ flex: 0 0 100%;/);
  assert.match(styles, /\.account-list-dialog-body \{[^}]*min-width: 0;[^}]*overflow-x: hidden;[^}]*overflow-y: auto/);
});

test('comparison chart plots real paired month aggregates and handles signed net cash flow', () => {
  const chart = comparisonChart.render({
    current: { income: 12000000, expense: 14500000, net: -2500000 },
    previous: { income: 9000000, expense: 8000000, net: 1000000 },
    currentLabel: 'tháng 12 năm 2026',
    previousLabel: 'tháng 11 năm 2026',
    available: true,
    formatMoney: (amount) => `${amount.toLocaleString('vi-VN')} ₫`,
  });

  assert.match(chart, /role="img" aria-labelledby="comparisonChartTitle comparisonChartDescription"/);
  assert.match(chart, /Thu nhập, chi tiêu và dòng tiền ròng theo tháng/);
  assert.match(chart, /tháng 11 năm 2026/);
  assert.match(chart, /tháng 12 năm 2026/);
  assert.match(chart, /Dòng tiền ròng: tháng 11 năm 2026 \+1\.000\.000 ₫, tháng 12 năm 2026 −2\.500\.000 ₫/);
  assert.doesNotMatch(chart, /comparison-summary/);
  assert.equal((chart.match(/class="comparison-bar /g) || []).length, 6);
  assert.match(chart, /class="comparison-bar comparison-current"/);
  assert.match(chart, /class="comparison-bar comparison-previous"/);
});

test('comparison chart keeps current-period data visible when prior-month history is unavailable', () => {
  const formatMoney = (amount) => `${amount} ₫`;
  const unavailable = comparisonChart.render({
    available: false,
    current: { income: 1200, expense: 800, net: 400 },
    previous: null,
    currentLabel: 'tháng này',
    previousLabel: 'tháng trước',
    formatMoney,
  });
  assert.match(unavailable, /Chưa có dữ liệu tháng trước để so sánh/);
  assert.equal((unavailable.match(/class="comparison-bar comparison-current"/g) || []).length, 3);
  assert.doesNotMatch(unavailable, /comparison-bar comparison-previous/);
  assert.match(unavailable, /Thu nhập: tháng này \+1200 ₫/);

  const missing = comparisonChart.render({
    available: false, current: null, previous: null, currentLabel: 'tháng này', previousLabel: 'tháng trước', formatMoney,
  });
  assert.match(missing, /Chưa có dữ liệu thu chi cho kỳ này/);
  assert.doesNotMatch(missing, /<svg/);

  const empty = comparisonChart.render({
    current: { income: 0, expense: 0, net: 0 },
    previous: { income: 0, expense: 0, net: 0 },
    currentLabel: 'tháng 12',
    previousLabel: 'tháng 11',
    available: true,
    formatMoney,
  });
  assert.match(empty, /Chưa có thu hoặc chi trong hai tháng/);
  assert.match(empty, /comparison-zero-line/);
  assert.equal((empty.match(/comparison-zero-point/g) || []).length, 6);
});

test('category and finance type labels can be renamed without rewriting transaction history', () => {
  assert.match(completionMigration, /create or replace function public\.rename_transaction_category/i);
  assert.match(completionMigration, /set type = p_type, label = normalized_label/i);
  assert.match(completionMigration, /create or replace function public\.rename_space_finance_type/i);
  assert.match(app, /rpc\('rename_transaction_category'/);
  assert.match(app, /rpc\('rename_space_finance_type'/);
  assert.match(app, /p_type: type, p_label: label/);
  assert.match(app, /category:item\.category/);
  assert.match(app, /data-save-category/);
  assert.match(app, /data-save-finance-type/);
  const categorySubmit = app.slice(app.indexOf("$('#categoryForm').addEventListener"), app.indexOf("$('#financeTypeForm').addEventListener"));
  assert.doesNotMatch(categorySubmit, /financeTypeForm/);
  assert.equal((app.match(/\$\('#financeTypeForm'\)\.addEventListener\('submit'/g) || []).length, 1);
});

test('migration parity check detects balance drift and missing linked transaction legs', () => {
  assert.match(parityCheck, /sum\(amount\) as ledger_balance/i);
  assert.match(parityCheck, /account_balance_adjustment_logs/i);
  assert.match(parityCheck, /stored_balance is distinct from/i);
  assert.match(parityCheck, /transaction_leg = linked_legs\.transaction_leg/i);
  assert.match(completionMigration, /get_space_financial_summary_v2/i);
  assert.match(readme, /ledger-parity\.sql/i);
});

test('list_space_transactions SELECT matches its declared return type', () => {
  const migrations = [
    'supabase/migrations/20261127010000_account_movement_ledger.sql',
    'supabase/migrations/20261129160000_fix_list_space_transactions_columns.sql',
  ];
  for (const file of migrations) {
    const sql = read(file);
    const fn = sql.match(/create function public\.list_space_transactions\([\s\S]*?\nend;\s*\$\$;/);
    assert.ok(fn, `${file} must define list_space_transactions`);
    const returns = fn[0].match(/returns table \(([\s\S]*?)\)\s*language/i);
    assert.ok(returns, `${file} must declare returns table`);
    const declared = splitTopLevelSqlList(returns[1]);
    const query = fn[0].match(/return query\s+select ([\s\S]*?)\s+from /i);
    assert.ok(query, `${file} must contain a return query select`);
    const selected = splitTopLevelSqlList(query[1]);
    assert.equal(
      selected.length,
      declared.length,
      `${file}: SELECT returns ${selected.length} columns but RETURNS TABLE declares ${declared.length}`,
    );
  }
});

test('finance UI uses the responsive data-first design system and accessible navigation', () => {
  assert.match(html, /fonts\.googleapis\.com\/css2\?family=IBM\+Plex\+Sans/);
  assert.match(html, /class="skip-link" href="#mainContent"/);
  assert.match(html, /id="mainContent" tabindex="-1"/);
  assert.ok(html.indexOf('class="balance-card"') < html.indexOf('class="month-at-a-glance"'));
  assert.match(html, /data-nav="overview" aria-current="page"/);
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="formTitle"/);
  assert.match(html, /role="tabpanel" aria-labelledby="categoriesTab"/);
  assert.match(app, /history\.pushState\(\{ financePage: target \}/);
  assert.match(app, /addEventListener\?\.\('popstate'/);
  assert.match(app, /event\.key === 'ArrowRight'/);
  assert.match(app, /function visibleDialog\(\)/);
  assert.match(app, /if \(event\.key === 'Escape'\)/);
  assert.match(styles, /--bg: #f8fafc/);
  assert.match(styles, /--primary: #1e3a8a/);
  assert.match(styles, /--muted: #475569/);
  assert.match(styles, /--danger: #dc2626/);
  assert.match(styles, /--gold: #a16207/);
  assert.match(styles, /@media \(max-width: 900px\)/);
  assert.match(styles, /@media \(max-width: 560px\)/);
  assert.match(styles, /@media \(orientation: landscape\) and \(max-height: 520px\)/);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(styles, /min-height: 44px/);
});
