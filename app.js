(() => {
  const STORAGE_KEY = 'dong-tien-finance-v1';
  const emptySummary = () => ({
    transaction_count: 0, income_count: 0, expense_count: 0,
    total_income: 0, total_expense: 0, month_income: 0, month_expense: 0, month_net_cash_flow: 0,
    assets_value: 0, cash_value: 0, liquid_assets_value: 0, debts_value: 0, liabilities_value: 0,
    net_worth: 0, income_expense_ratio: null, savings_rate: null,
    monthly_debt_repayments: 0, monthly_borrowing: 0, monthly_asset_purchases: 0,
    assets_by_type: [], liabilities_by_type: [], month_categories: [],
  });
  const emptyData = () => ({
    transactions: [], recentTransactions: [], assets: [], debts: [], liquidAssets: [], categories: [], financeTypes: [],
    summary: emptySummary(),
    visibleTransactionSummary: { transaction_count: 0, income_count: 0, expense_count: 0, total_income: 0, total_expense: 0 },
    hasMoreTransactions: false, transactionCursor: null,
    hasMoreAssets: false, assetCursor: null, hasMoreDebts: false, debtCursor: null,
    hasMoreLiquidAssets: false, liquidAssetCursor: null,
  });
  const STARTUP_TIMEOUT_MS = 15000;
  let data = emptyData();
  let accountHistoryRequestId = 0;
  let ledger = emptyLedger();
  let periodRows = [];
  let periodError = '';
  let periodRequestId = 0;
  function emptyLedger() { return { key: '', spaceId: null, rows: [], hasMore: false, loading: false, error: '' }; }
  let accountListKind = 'asset';
  let filter = 'all';
  let formMode = 'transaction';
  let transactionType = 'expense';
  let activeUser = null;
  let activeSpace = null;
  let spaces = [];
  let editingItem = null;
  let modalTrigger = null;
  let authLoading = true;
  let loadingUserId = null;
  let authGeneration = 0;
  let spaceSwitchGeneration = 0;
  let switchingSpace = false;
  let authStateRevision = 0;
  let sessionCheckGeneration = 0;
  let supabaseClient = null;
  let authGateError = '';
  let pendingInviteToken = new URLSearchParams(window.location.hash.slice(1)).get('invite');
  if (pendingInviteToken) sessionStorage.setItem('dong-tien-pending-invite', pendingInviteToken);
  else pendingInviteToken = sessionStorage.getItem('dong-tien-pending-invite');

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const hasLegacyLocalData = () => {
    try { return Boolean(localStorage.getItem(STORAGE_KEY)); }
    catch { return false; }
  };
  function financialNumber(value, field) {
    const parsed = typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    if (!Number.isFinite(parsed)) {
      const error = new Error(`Dữ liệu tài chính không hợp lệ tại trường ${field}.`);
      error.name = 'InvalidFinancialDataError';
      error.code = 'INVALID_FINANCIAL_DATA';
      throw error;
    }
    return parsed;
  }
  function financialArray(value, field) {
    if (value == null) return [];
    if (!Array.isArray(value)) {
      const error = new Error(`Dữ liệu tài chính không hợp lệ tại trường ${field}.`);
      error.name = 'InvalidFinancialDataError';
      error.code = 'INVALID_FINANCIAL_DATA';
      throw error;
    }
    return value;
  }
  function financialObject(value, field) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      const error = new Error(`Dữ liệu tài chính không hợp lệ tại trường ${field}.`);
      error.name = 'InvalidFinancialDataError';
      error.code = 'INVALID_FINANCIAL_DATA';
      throw error;
    }
    return value;
  }
  function mergeLabeledAmounts(items, labelField) {
    const groups = new Map();
    for (const item of items) {
      const label = String(item[labelField] ?? '').trim();
      const key = label.toLocaleLowerCase('vi-VN');
      const existing = groups.get(key);
      if (existing) existing.amount += item.amount;
      else groups.set(key, { ...item, [labelField]: label });
    }
    return [...groups.values()].sort((left, right) =>
      right.amount - left.amount || left[labelField].localeCompare(right[labelField], 'vi-VN'));
  }
  const optionalFinancialNumber = (value, field, fallback = null) =>
    value == null || value === '' ? fallback : financialNumber(value, field);
  const formatMoney = (value) => new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 })
    .format(financialNumber(value, 'số tiền')) + ' ₫';
  function parseMoneyInput(value) {
    const normalized = String(value ?? '').trim().replace(/[.\s\u00a0]/g, '');
    if (!/^[+-]?(?:\d+(?:,\d*)?|,\d*)$/.test(normalized)) return NaN;
    return Number(normalized.replace(',', '.'));
  }
  function localDateInputValue(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    const pad = (part) => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  function transactionDateTimestamp(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return null;
    const [, yearText, monthText, dayText] = match;
    const date = new Date(0);
    date.setFullYear(Number(yearText), Number(monthText) - 1, Number(dayText));
    date.setHours(0, 0, 0, 0);
    if (date.getFullYear() !== Number(yearText)
      || date.getMonth() + 1 !== Number(monthText)
      || date.getDate() !== Number(dayText)) return null;
    return date.toISOString();
  }
  function formatMoneyInput(input) {
    const original = input.value;
    const selectionStart = input.selectionStart == null ? original.length : input.selectionStart;
    const selectionEnd = input.selectionEnd == null ? selectionStart : input.selectionEnd;
    const accepted = original.replace(/[^\d,+-]/g, '');
    const sign = /^[+-]/.test(accepted) ? accepted[0] : '';
    const sanitized = accepted.slice(sign.length);
    if (/[+-]/.test(sanitized)) {
      input.value = accepted;
      input.setSelectionRange(selectionStart, selectionEnd);
      return;
    }
    const decimalIndex = sanitized.indexOf(',');
    const integerDigits = decimalIndex < 0 ? sanitized : sanitized.slice(0, decimalIndex);
    const fraction = decimalIndex < 0 ? '' : sanitized.slice(decimalIndex + 1);
    const groupedInteger = integerDigits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const formatted = sign + (decimalIndex < 0 ? groupedInteger : `${groupedInteger},${fraction}`);
    const mapPosition = (position) => {
      const before = original.slice(0, position).replace(/[^\d,+-]/g, '');
      const hasSignBefore = Boolean(sign && before.startsWith(sign));
      const bodyBefore = before.slice(hasSignBefore ? 1 : 0);
      const separator = bodyBefore.indexOf(',');
      if (separator >= 0) return sign.length + groupedInteger.length + 1 + bodyBefore.slice(separator + 1).length;
      const digitsBefore = (bodyBefore.match(/\d/g) || []).length;
      if (!digitsBefore) return hasSignBefore ? sign.length : 0;
      let digitsSeen = 0;
      for (let index = 0; index < groupedInteger.length; index += 1) {
        if (/\d/.test(groupedInteger[index])) digitsSeen += 1;
        if (digitsSeen === digitsBefore) return sign.length + index + 1;
      }
      return sign.length + groupedInteger.length;
    };
    input.value = formatted;
    input.setSelectionRange(mapPosition(selectionStart), mapPosition(selectionEnd));
  }
  const compactMoney = (value) => {
    const amount = financialNumber(value, 'số tiền');
    return Math.abs(amount) >= 1_000_000
      ? new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(amount / 1_000_000) + ' tr'
      : formatMoney(amount);
  };
  const formatRatio = (value) => value == null
    ? 'Chưa đủ dữ liệu'
    : `${(financialNumber(value, 'tỷ lệ') * 100).toFixed(1)}%`;
  const makeId = () => Date.now() + '-' + Math.random().toString(36).slice(2, 9);
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#039;' }[char]));
  const hasCloudSession = () => Boolean(supabaseClient && activeUser && activeSpace);

  // #region balance-links — pure helpers, exercised directly by tests/ledger.test.js
  // A transaction touches at most two ledger legs:
  //   source  — the account money leaves (expense) or enters (income): an asset, or a liability such as a credit card.
  //   purpose — the counterpart: an asset bought/sold, or a liability repaid/borrowed.
  // Expense: source asset ↓ / source liability ↑; bought asset ↑; repaid liability ↓.
  // Income:  source asset ↑ / source liability ↓; sold asset ↓;   borrowed liability ↑.
  function buildBalanceLinks({ type, source = null, purpose = 'none', purposeId = null }) {
    const isExpense = type === 'expense';
    const counterpart = purpose === 'asset' ? { kind: 'asset', id: purposeId }
      : purpose === 'debt' ? { kind: 'liability', id: purposeId } : null;
    if (counterpart && !counterpart.id) {
      throw new Error(purpose === 'asset' ? 'Chọn tài sản liên quan.' : 'Chọn khoản phải trả liên quan.');
    }
    if (source && counterpart && source.kind === counterpart.kind && source.id === counterpart.id) {
      throw new Error('Tài khoản tiền và tài khoản đối ứng phải khác nhau.');
    }
    const effectFor = (kind, flowsOut) => ((kind === 'asset') === flowsOut ? 'decrease' : 'increase');
    const legs = [
      source && { ...source, effect: effectFor(source.kind, isExpense) },
      counterpart && { ...counterpart, effect: effectFor(counterpart.kind, !isExpense) },
    ].filter(Boolean);
    let movementType = 'transaction';
    if (isExpense && purpose === 'asset' && source?.kind === 'asset') movementType = 'purchase';
    else if (purpose === 'debt' && (!source || source.kind === 'asset')) movementType = isExpense ? 'repayment' : 'borrowing';
    const assetOf = (leg) => (leg?.kind === 'asset' ? leg.id : null);
    const debtOf = (leg) => (leg?.kind === 'liability' ? leg.id : null);
    return {
      linkedAssetId: assetOf(legs[0]), linkedDebtId: debtOf(legs[0]), balanceEffect: legs[0]?.effect || null,
      linkedAssetId2: assetOf(legs[1]), linkedDebtId2: debtOf(legs[1]), balanceEffect2: legs[1]?.effect || null,
      balanceMovementType: legs[0] ? movementType : null,
      balanceMovementType2: legs[1] ? movementType : null,
      expenseTarget: counterpart ? purpose : 'none',
      targetAssetId: purpose === 'asset' ? purposeId : null,
      targetDebtId: purpose === 'debt' ? purposeId : null,
    };
  }

  async function fetchVisibleTransactionPage(spaceId, cursor, transactionTypeFilter, limit = 50) {
    return fetchTransactionPage(spaceId, cursor, transactionTypeFilter, limit, 'list_visible_space_transactions');
  }

  // Lịch sử biến động của một tài khoản, hiển thị ngay trên trang Giao dịch.
  async function loadLedger(key, { append = false } = {}) {
    if (!activeSpace) return;
    const requestId = ++accountHistoryRequestId;
    const spaceId = activeSpace.id;
    if (!key) {
      ledger = emptyLedger();
      renderTransactions();
      return;
    }
    const rows = append ? ledger.rows : [];
    ledger = { key, spaceId, rows, hasMore: false, loading: true, error: '' };
    renderTransactions();
    const separator = key.indexOf(':');
    try {
      const { data: result, error } = await rpcWithName('list_account_ledger', {
        p_space_id: spaceId,
        p_account_kind: key.slice(0, separator),
        p_account_id: key.slice(separator + 1),
        p_offset: rows.length,
        p_limit: 51,
      });
      if (requestId !== accountHistoryRequestId) return;
      if (error) throw error;
      const page = result.slice(0, 50).map((item) => ({
        ...item,
        amount: financialNumber(item.amount, 'biến động.amount'),
        running_balance: financialNumber(item.running_balance, 'biến động.running_balance'),
        adjustment_before: financialNumber(item.adjustment_before, 'biến động.adjustment_before'),
        transaction: item.transaction ? normalizeTransaction(item.transaction) : null,
      }));
      ledger = { key, spaceId, rows: [...rows, ...page], hasMore: result.length > 50, loading: false, error: '' };
    } catch (error) {
      if (requestId !== accountHistoryRequestId) return;
      ledger = { ...ledger, loading: false, error: friendlyError(error) };
    }
    renderTransactions();
  }

  const signedMoney = (value) => `${value >= 0 ? '+' : '−'}${formatMoney(Math.abs(value))}`;

  function ledgerRow(row) {
    const note = row.adjustment_before
      ? `<details class="ledger-adjustment"><summary>Có điều chỉnh số dư</summary>Số dư được chỉnh tay ${signedMoney(row.adjustment_before)} ngay trước hoặc tại dòng này.</details>`
      : '';
    const balance = `<div class="ledger-balance">Số dư: <b>${formatMoney(row.running_balance)}</b></div>`;
    if (row.transaction) return `<div class="ledger-entry">${transactionRow(row.transaction)}${balance}${note}</div>`;
    const labels = { opening: 'Số dư ban đầu', purchase: 'Mua tài sản', transfer: 'Chuyển khoản', borrowing: 'Vay mới', repayment: 'Trả nợ', restore_adjustment: 'Điều chỉnh khôi phục' };
    const date = new Date(row.occurred_at).toLocaleDateString('vi-VN', { day: 'numeric', month: 'short', year: 'numeric' });
    return `<div class="ledger-entry"><div class="transaction-row"><span class="transaction-main"><b>${escapeHtml(row.note || labels[row.movement_type] || row.movement_type)}</b><small>${escapeHtml(labels[row.movement_type] || 'Biến động')} · ${escapeHtml(date)}</small></span><span class="transaction-amount">${signedMoney(row.amount)}</span></div>${balance}${note}</div>`;
  }

  function renderLedger() {
    const select = $('#ledgerAccount');
    select.innerHTML = '<option value="">Tất cả tài khoản</option>' + [
      ...data.assets.map((account) => ({ account, kind: 'asset' })),
      ...data.debts.map((account) => ({ account, kind: 'liability' })),
    ].map(({ account, kind }) => `<option value="${kind}:${escapeHtml(account.id)}">${kind === 'asset' ? 'Tài sản' : 'Khoản phải trả'} · ${escapeHtml(account.name)}</option>`).join('');
    select.value = ledger.key;
    $('#transactionFilters').hidden = Boolean(ledger.key);
    $('#transactionSummaryCard').hidden = Boolean(ledger.key);
    if (!ledger.key) return false;
    const status = ledger.error
      ? `<p class="account-history-status form-error" role="alert">Không thể tải lịch sử: ${escapeHtml(ledger.error)}</p>`
      : ledger.loading ? '<p class="account-history-status" role="status">Đang tải…</p>'
        : ledger.rows.length ? '' : empty('Chưa có biến động số dư');
    $('#transactionList').innerHTML = ledger.rows.map(ledgerRow).join('') + status;
    $('#loadMoreTransactions').hidden = ledger.loading || !ledger.hasMore;
    return true;
  }

  // Tổng hợp số dư theo tháng cho trang Tài sản & nợ.
  function summaryMonth() {
    const input = $('#assetPeriodInput');
    const now = new Date();
    if (!input.value) input.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const [year, month] = input.value.split('-').map(Number);
    return { start: new Date(year, month - 1, 1).toISOString(), end: new Date(year, month, 1).toISOString() };
  }

  async function loadPeriodSummary() {
    if (!activeSpace) return;
    const requestId = ++periodRequestId;
    const period = summaryMonth();
    try {
      const { data: result, error } = await rpcWithName('get_account_period_summary', {
        p_space_id: activeSpace.id, p_start: period.start, p_end: period.end,
      });
      if (requestId !== periodRequestId) return;
      if (error) throw error;
      periodRows = result.map((row) => ({
        ...row,
        opening: financialNumber(row.opening, 'đầu kỳ'),
        increase: financialNumber(row.increase, 'tăng'),
        decrease: financialNumber(row.decrease, 'giảm'),
        closing: financialNumber(row.closing, 'cuối kỳ'),
      }));
      periodError = '';
    } catch (error) {
      if (requestId !== periodRequestId) return;
      periodRows = [];
      periodError = friendlyError(error);
    }
    renderPeriodSummary();
  }

  function renderPeriodSummary() {
    const box = $('#periodSummary');
    if (periodError) {
      box.innerHTML = `<p class="account-history-status form-error" role="alert">Không thể tải tổng hợp: ${escapeHtml(periodError)}</p>`;
      return;
    }
    const group = (kind, title) => {
      const rows = periodRows.filter((row) => row.account_kind === kind);
      if (!rows.length) return '';
      const total = rows.reduce((sum, row) => {
        ['opening', 'increase', 'decrease', 'closing'].forEach((field) => { sum[field] += row[field]; });
        return sum;
      }, { opening: 0, increase: 0, decrease: 0, closing: 0 });
      const cells = (row) => `<td data-label="Đầu kỳ">${formatMoney(row.opening)}</td><td data-label="Tăng" class="positive">${formatMoney(row.increase)}</td><td data-label="Giảm" class="negative">${formatMoney(row.decrease)}</td><td data-label="Cuối kỳ"><b>${formatMoney(row.closing)}</b></td>`;
      return `<tbody><tr class="period-group"><th scope="rowgroup">${title}</th>${cells(total)}</tr>${rows.map((row) => `<tr><th scope="row"><button type="button" class="text-button" data-account-history-kind="${kind}" data-account-history-id="${escapeHtml(row.account_id)}">${escapeHtml(row.account_name)}</button></th>${cells(row)}</tr>`).join('')}</tbody>`;
    };
    const body = group('asset', 'Tài sản') + group('liability', 'Khoản phải trả');
    box.innerHTML = body
      ? `<table class="period-table"><thead><tr><th scope="col">Tài khoản</th><th scope="col">Số dư đầu kỳ</th><th scope="col">Phát sinh tăng</th><th scope="col">Phát sinh giảm</th><th scope="col">Số dư cuối kỳ</th></tr></thead>${body}</table>`
      : '<p class="account-history-status">Chưa có tài khoản.</p>';
  }

  function transactionLegs(item) {
    return [
      [item.linkedAssetId, item.linkedDebtId, item.balanceEffect, item.linkedAssetName, item.linkedDebtName],
      [item.linkedAssetId2, item.linkedDebtId2, item.balanceEffect2, item.linkedAssetName2, item.linkedDebtName2],
    ].filter(([assetId, debtId]) => assetId || debtId)
      .map(([assetId, debtId, effect, assetName, debtName]) => (assetId
        ? { kind: 'asset', id: assetId, effect, name: assetName }
        : { kind: 'liability', id: debtId, effect, name: debtName }));
  }

  // Reads a stored transaction back into form values (also handles rows saved by older versions).
  function transactionFormState(item) {
    const legs = transactionLegs(item);
    let purpose = ['asset', 'debt'].includes(item.expenseTarget) ? item.expenseTarget : 'none';
    let purposeId = purpose === 'asset' ? item.targetAssetId : purpose === 'debt' ? item.targetDebtId : null;
    if (purpose === 'none' && legs.length === 2) {
      purpose = legs[1].kind === 'asset' ? 'asset' : 'debt';
      purposeId = legs[1].id;
    } else if (purpose === 'none' && legs.length === 1 && legs[0].kind === 'liability'
      && ['repayment', 'borrowing'].includes(item.balanceMovementType)) {
      purpose = 'debt';
      purposeId = legs[0].id;
    }
    const purposeKind = purpose === 'asset' ? 'asset' : 'liability';
    const sourceLeg = legs.find((leg) => !(purposeId && leg.id === purposeId && leg.kind === purposeKind)) || null;
    return { purpose, purposeId, source: sourceLeg ? { kind: sourceLeg.kind, id: sourceLeg.id } : null };
  }
  // #endregion balance-links

  function isServiceRoleKey(key) {
    if (key.startsWith('sb_secret_')) return true;
    const payload = key.split('.')[1];
    if (!payload) return false;
    try {
      const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
      return claims.role === 'service_role';
    } catch {
      return false;
    }
  }

  function validateData(value) {
    if (!value || typeof value !== 'object' || !Array.isArray(value.transactions) || !Array.isArray(value.assets) || !Array.isArray(value.debts)) throw new Error('Dữ liệu sao lưu không đúng định dạng.');
    if (value.movements !== undefined && !Array.isArray(value.movements)) throw new Error('Lịch sử biến động trong tệp sao lưu không hợp lệ.');
    value.transactions.forEach((item) => {
      if (!item.id || !['income','expense'].includes(item.type) || typeof item.amount !== 'number' || !Number.isFinite(item.amount) || item.amount <= 0 || !item.category || !Number.isFinite(Date.parse(item.date))) throw new Error('Giao dịch trong tệp sao lưu không hợp lệ.');
      const paymentMethod = item.paymentMethod || item.payment_method || 'cash';
      const expenseTarget = item.expenseTarget || item.expense_target || 'none';
      if (!['cash','bank'].includes(paymentMethod) || !['none','debt','asset'].includes(expenseTarget)) throw new Error('Hình thức hoặc phân loại chi không hợp lệ.');
      const linkedAssetId = item.linkedAssetId || item.linked_asset_id;
      const linkedDebtId = item.linkedDebtId || item.linked_debt_id;
      const balanceEffect = item.balanceEffect || item.balance_effect;
      const linkedAssetId2 = item.linkedAssetId2 || item.linked_asset_id_2;
      const linkedDebtId2 = item.linkedDebtId2 || item.linked_debt_id_2;
      const balanceEffect2 = item.balanceEffect2 || item.balance_effect_2;
      if ((linkedAssetId && linkedDebtId) || (linkedAssetId2 && linkedDebtId2)
        || ((linkedAssetId || linkedDebtId) && !['increase', 'decrease'].includes(balanceEffect))
        || ((linkedAssetId2 || linkedDebtId2) && !['increase', 'decrease'].includes(balanceEffect2))
        || (linkedAssetId && linkedAssetId === linkedAssetId2)
        || (linkedDebtId && linkedDebtId === linkedDebtId2)) {
        throw new Error('Liên kết số dư trong tệp sao lưu không hợp lệ.');
      }
    });
    value.assets.forEach((item) => {
      if (!item.id || typeof item.name !== 'string' || typeof item.value !== 'number' || !Number.isFinite(item.value) || item.value < 0) throw new Error('Tài sản trong tệp sao lưu không hợp lệ.');
    });
    value.debts.forEach((item) => {
      if (!item.id || typeof item.name !== 'string' || typeof item.amount !== 'number' || !Number.isFinite(item.amount) || item.amount < 0) throw new Error('Khoản nợ trong tệp sao lưu không hợp lệ.');
    });
    (value.movements || []).forEach((item) => {
      if (!item.id || !['asset', 'liability'].includes(item.account_kind) || !item.account_id
        || !Number.isSafeInteger(Number(item.amount))
        || !['opening', 'adjustment', 'purchase', 'transfer', 'borrowing', 'repayment', 'transaction', 'transaction_reversal', 'restore_adjustment'].includes(item.movement_type)
        || !Number.isFinite(Date.parse(item.occurred_at)) || !Number.isFinite(Date.parse(item.created_at))) {
        throw new Error('Biến động số dư trong tệp sao lưu không hợp lệ.');
      }
    });
  }

  function totals() {
    const summary = data.summary;
    return {
      assetsValue: summary.assets_value,
      cashValue: summary.cash_value,
      debtsValue: summary.debts_value,
      available: summary.cash_value,
      netWorth: summary.assets_value - summary.debts_value,
    };
  }

  function transactionRow(item, { deletable = true } = {}) {
    const isTransfer = item.type === 'transfer';
    const positive = item.type === 'income';
    const date = new Date(item.date).toLocaleDateString('vi-VN', { day: 'numeric', month: 'short' });
    const isCurrentSpace = !item.sourceSpaceId || item.sourceSpaceId === activeSpace?.id;
    const sourceSpace = item.sourceSpaceId && !isCurrentSpace ? spaces.find((space) => space.id === item.sourceSpaceId) : null;
    const sourceLabel = sourceSpace
      ? `${sourceSpace.kind === 'family' ? 'Gia đình' : 'Cá nhân'} · ${sourceSpace.name}`
      : '';
    const accountName = (leg) => leg.name
      || (leg.kind === 'asset' ? data.assets : data.debts).find((account) => account.id === leg.id)?.name
      || 'Tài khoản đã xóa';
    // Show money flow: the leg money leaves (asset ↓ or liability ↑) first.
    const flowsOut = (leg) => (leg.kind === 'asset') === (leg.effect === 'decrease');
    const flow = transactionLegs(item).sort((a, b) => Number(flowsOut(b)) - Number(flowsOut(a))).map(accountName);
    const description = isTransfer ? 'Chuyển khoản' : item.category;
    return `<div class="transaction-row ${positive ? 'income' : ''} ${isTransfer ? 'transfer' : ''}">
      <span class="icon" aria-hidden="true">${isTransfer
        ? '<svg viewBox="0 0 24 24"><path d="M4 8h15m0 0-3-3m3 3-3 3M20 16H5m0 0 3 3m-3-3 3-3"/></svg>'
        : positive ? '<svg viewBox="0 0 24 24"><path d="M5 17 17 5m-9 0h9v9"/></svg>' : '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M8.5 12h7"/></svg>'}</span><span class="transaction-main"><b>${escapeHtml(item.note || description)}</b><small>${escapeHtml(description)} · ${escapeHtml(date)}${sourceLabel ? ` · ${escapeHtml(sourceLabel)}` : ''}${flow.length ? ` · <span class="flow">${flow.map(escapeHtml).join(' → ')}</span>` : ''}</small></span>
      <span class="transaction-amount ${positive ? 'income' : ''}">${isTransfer ? '' : positive ? '+' : '−'}${formatMoney(item.amount)}</span>
      ${deletable && isCurrentSpace ? `<span class="row-actions"><button type="button" data-edit-kind="transaction" data-edit-id="${escapeHtml(item.id)}" aria-label="Sửa giao dịch">Sửa</button><button type="button" data-delete-transaction="${escapeHtml(item.id)}" aria-label="Xóa giao dịch">×</button></span>` : ''}</div>`;
  }

  function empty(title) {
    return `<div class="empty"><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7.5 12 3l8 4.5v9L12 21l-8-4.5z"/><path d="m4.5 7.8 7.5 4.3 7.5-4.3M12 12v8.5"/></svg></span><b>${escapeHtml(title)}</b></div>`;
  }

  function renderOverview() {
    const t = totals();
    const now = new Date();
    const renderBalanceBreakdown = (items, totalLabel, total) => {
      const rows = (Array.isArray(items) ? items : []).map((item) => `<div><span>${escapeHtml(item.type)}</span><strong>${formatMoney(item.amount)}</strong></div>`);
      return [
      ...rows.slice(0, 3),
      ...(rows.length > 3 ? [`<details class="breakdown-more"><summary>Xem thêm ${rows.length - 3} loại</summary>${rows.slice(3).join('')}</details>`] : []),
      `<div class="breakdown-total"><span>${escapeHtml(totalLabel)}</span><strong>${formatMoney(total)}</strong></div>`,
      ].join('');
    };
    $('#netWorth').textContent = formatMoney(t.netWorth);
    $('#overviewAssetTotal').textContent = formatMoney(t.assetsValue);
    $('#assetTypeBreakdown').innerHTML = renderBalanceBreakdown(data.summary.assets_by_type, 'Tổng tài sản', t.assetsValue);
    $('#totalDebt').textContent = formatMoney(t.debtsValue);
    $('#liabilityTypeBreakdown').innerHTML = renderBalanceBreakdown(data.summary.liabilities_by_type, 'Tổng nợ', t.debtsValue);
    $('#todayLabel').textContent = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
    $('#monthIncome').textContent = compactMoney(data.summary.month_income);
    $('#monthExpense').textContent = compactMoney(data.summary.month_expense);
    $('#monthNet').textContent = (data.summary.month_net_cash_flow >= 0 ? '+' : '−') + formatMoney(Math.abs(data.summary.month_net_cash_flow));
    $('#savingsRate').textContent = formatRatio(data.summary.savings_rate);
    const savings = data.summary.savings_rate ?? 0;
    $('#savingsBar').style.width = savings > 0 ? Math.max(savings * 100, savings ? 4 : 0) + '%' : '0';
    $('#recentTransactions').innerHTML = data.recentTransactions.length ? data.recentTransactions.slice(0, 4).map((item) => transactionRow(item, { deletable: false })).join('') : empty('Chưa có giao dịch');
  }

  function renderTransactions() {
    const summary = data.visibleTransactionSummary || data.summary;
    const count = filter === 'income' ? summary.income_count
      : filter === 'expense' ? summary.expense_count
        : filter === 'transfer' ? summary.transfer_count || 0 : summary.transaction_count;
    const sum = filter === 'income' ? summary.total_income
      : filter === 'expense' ? -summary.total_expense
        : filter === 'transfer' ? summary.total_transfers || 0
          : summary.total_income - summary.total_expense;
    $('#filteredCount').textContent = String(count);
    $('#filteredSumLabel').textContent = filter === 'transfer' ? 'TỔNG CHUYỂN KHOẢN' : 'DÒNG TIỀN RÒNG';
    $('#filteredSum').textContent = (sum >= 0 ? '+' : '−') + formatMoney(Math.abs(sum));
    $('#filteredSum').style.color = sum >= 0 ? 'var(--primary)' : 'var(--danger)';
    if (renderLedger()) return;
    $('#transactionList').innerHTML = data.transactions.length
      ? data.transactions.map((item) => transactionRow(item)).join('')
      : empty(filter === 'all' ? 'Chưa có giao dịch' : `Chưa có ${filter === 'income' ? 'thu nhập' : 'chi tiêu'}`);
    $('#loadMoreTransactions').hidden = !data.hasMoreTransactions;
  }

  function shareNote(account) {
    if (account.is_shared_in) return ` · Chia sẻ bởi ${escapeHtml(account.shared_owner_email || 'thành viên khác')}`;
    if (account.shared_with) return ` · Đang chia sẻ với ${escapeHtml(account.shared_with)}`;
    return '';
  }

  const CATEGORY_COLORS = ['#1e3a8a', '#2563eb', '#475569', '#a16207', '#0f766e', '#64748b'];

  function renderAccountRow(account, kind, actions = false) {
    const isAsset = kind === 'asset';
    const amount = isAsset ? account.value : account.amount;
    const label = account.account_type_label || account.kind;
    const extra = isAsset && account.is_liquid ? ' · Thanh khoản'
      : !isAsset && account.dueDate ? ` · Hạn ${escapeHtml(account.dueDate)}` : '';
    const removeButton = isAsset
      ? `<button type="button" data-delete-asset="${escapeHtml(account.id)}" aria-label="Xóa tài sản">Xóa</button>`
      : `<button type="button" data-delete-debt="${escapeHtml(account.id)}" aria-label="Xóa khoản phải trả">Xóa</button>`;
    return `<div class="item-row account-row ${isAsset ? '' : 'debt'}">
      <span class="item-main"><b>${escapeHtml(account.name)}</b><small>${escapeHtml(label)}${extra}${shareNote(account)}</small></span>
      <span class="item-amount">${formatMoney(amount)}</span>
      ${actions && !account.is_shared_in ? `<span class="row-actions">
        <button type="button" data-account-history-kind="${kind}" data-account-history-id="${escapeHtml(account.id)}">Lịch sử</button>
        <button type="button" data-edit-kind="${isAsset ? 'asset' : 'debt'}" data-edit-id="${escapeHtml(account.id)}">Sửa</button>
        ${removeButton}
      </span>` : ''}
    </div>`;
  }

  function renderAssets() {
    $('#assetList').innerHTML = data.assets.length ? data.assets.slice(0, 3).map((asset) => `<div class="item-row"><span class="item-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 20V5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5V20M3 20h18M8 8h3m-3 4h3m-3 4h3m3-8h2m-2 4h2"/></svg></span><span class="item-main"><b>${escapeHtml(asset.name)}</b><small>${escapeHtml(asset.account_type_label || asset.kind)}${asset.is_liquid ? ' · Thanh khoản' : ''}${shareNote(asset)}</small></span><span class="item-amount">${formatMoney(asset.value)}</span>${asset.is_shared_in ? '' : `<span class="row-actions"><button type="button" data-edit-kind="asset" data-edit-id="${escapeHtml(asset.id)}">Sửa</button><button type="button" data-delete-asset="${escapeHtml(asset.id)}" aria-label="Xóa tài sản">Xóa</button></span>`}</div>`).join('') : empty('Chưa có tài sản', 'Thêm tiền mặt, khoản tiết kiệm, khoản đầu tư hoặc tài sản khác.');
    $('#debtList').innerHTML = data.debts.length ? data.debts.slice(0, 3).map((debt) => `<div class="item-row debt"><span class="item-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7h16v12H4zM4 10h16M8 15h3"/><path d="M7 4h13"/></svg></span><span class="item-main"><b>${escapeHtml(debt.name)}</b><small>${escapeHtml(debt.account_type_label || debt.kind)}${debt.dueDate ? ' · Hạn ' + escapeHtml(debt.dueDate) : ''}${shareNote(debt)}</small></span><span class="item-amount">${formatMoney(debt.amount)}</span>${debt.is_shared_in ? '' : `<span class="row-actions"><button type="button" data-edit-kind="debt" data-edit-id="${escapeHtml(debt.id)}">Sửa</button><button type="button" data-delete-debt="${escapeHtml(debt.id)}" aria-label="Xóa khoản phải trả">Xóa</button></span>`}</div>`).join('') : empty('Chưa có khoản nợ', 'Theo dõi dư nợ thẻ tín dụng, vay hoặc trả góp tại đây.');
    $('#assetsPageTotal').textContent = formatMoney(data.summary.assets_value);
    $('#debtsPageTotal').textContent = formatMoney(data.summary.debts_value);
    $('#openAssetList').textContent = `Xem danh sách · ${data.assets.length}${data.hasMoreAssets ? '+' : ''}`;
    $('#openDebtList').textContent = `Xem danh sách · ${data.debts.length}${data.hasMoreDebts ? '+' : ''}`;
    $('#openAssetList').hidden = !data.assets.length && !data.hasMoreAssets;
    $('#openDebtList').hidden = !data.debts.length && !data.hasMoreDebts;
    if ($('#accountListDialog').open) renderAccountList();
    renderPeriodSummary();
  }

  function renderAccountList() {
    const isAsset = accountListKind === 'asset';
    const accounts = isAsset ? data.assets : data.debts;
    $('#accountListTitle').textContent = isAsset ? 'Tài sản' : 'Khoản phải trả';
    $('#accountListBody').innerHTML = accounts.length
      ? accounts.map((account) => renderAccountRow(account, accountListKind, true)).join('')
      : empty(isAsset ? 'Chưa có tài sản' : 'Chưa có khoản phải trả');
    $('#loadMoreAccountList').hidden = !(isAsset ? data.hasMoreAssets : data.hasMoreDebts);
  }

  function renderAnalysis() {
    const period = reportPeriod();
    const categories = data.summary.month_categories.map((item) => [item.category, item.amount]);
    const periodStart = new Date(period.start);
    const month = new Intl.DateTimeFormat('vi-VN', { month:'long', year:'numeric' }).format(periodStart);
    const previousDate = new Date(periodStart.getFullYear(), periodStart.getMonth() - 1, 1);
    const previousMonth = new Intl.DateTimeFormat('vi-VN', { month:'long', year:'numeric' }).format(previousDate);
    const comparison = data.comparison || {};
    $('#comparisonPeriodLabel').textContent = comparison.available ? `${previousMonth} – ${month}` : month;
    $('#comparisonChart').innerHTML = window.FinanceComparisonChart.render({
      current: comparison.current || {
        income: data.summary.month_income,
        expense: data.summary.month_expense,
        net: data.summary.month_net_cash_flow,
      },
      previous: comparison.previous,
      currentLabel: month,
      previousLabel: previousMonth,
      available: comparison.available,
      formatMoney,
    });

    const summary = data.summary;
    const assetsValue = summary.assets_value;
    const debtsValue = summary.debts_value;
    const monthExpense = summary.month_expense;
    $('#analysisNetWorth').textContent = formatMoney(summary.net_worth);
    $('#analysisNetWorth').style.color = summary.net_worth >= 0 ? 'var(--primary)' : 'var(--danger)';
    $('#analysisExpenseRatio').textContent = formatRatio(summary.income_expense_ratio);
    $('#analysisSavingsRate').textContent = formatRatio(summary.savings_rate);
    $('#analysisReserveMonths').textContent = monthExpense > 0
      ? `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(summary.liquid_assets_value / monthExpense)} tháng`
      : 'Chưa có chi tiêu';
    $('#analysisDebtRatio').textContent = assetsValue > 0 ? formatRatio(debtsValue / assetsValue) : 'Chưa đủ dữ liệu';
    $('#analysisHealthEmpty').hidden = assetsValue !== 0 || debtsValue !== 0;
    $('#analysisHealthEmpty').textContent = 'Chưa có số dư tài sản hoặc khoản nợ được ghi nhận.';

    const renderBalanceMix = (items, total, kind) => {
      if (!items.length || total <= 0) {
        return `<p class="balance-mix-empty" role="status">Chưa có ${kind} được ghi nhận.</p>`;
      }
      const renderRow = ({ type, amount }) => {
        const share = Math.max(0, Math.min(amount / total, 1));
        return `<div class="balance-mix-row">
          <div class="balance-mix-label"><b>${escapeHtml(type)}</b><span>${formatMoney(amount)} <small>${(share * 100).toFixed(1)}%</small></span></div>
          <div class="balance-mix-track" aria-hidden="true"><i style="width:${share * 100}%"></i></div>
        </div>`;
      };
      return [
        ...items.slice(0, 4).map(renderRow),
        ...(items.length > 4 ? [`<details class="balance-mix-more"><summary>Xem thêm ${items.length - 4} loại</summary>${items.slice(4).map(renderRow).join('')}</details>`] : []),
      ].join('');
    };
    $('#analysisAssetsTotal').textContent = formatMoney(assetsValue);
    $('#analysisDebtsTotal').textContent = formatMoney(debtsValue);
    $('#analysisAssetMix').innerHTML = renderBalanceMix(summary.assets_by_type, assetsValue, 'tài sản');
    $('#analysisDebtMix').innerHTML = renderBalanceMix(summary.liabilities_by_type, debtsValue, 'khoản nợ');

    const metrics = [
      ['TRẢ NỢ', formatMoney(summary.monthly_debt_repayments)],
      ['VAY MỚI', formatMoney(summary.monthly_borrowing)],
      ['MUA TÀI SẢN', formatMoney(summary.monthly_asset_purchases)],
    ];
    $('#reportMetrics').innerHTML = metrics.map(([label, value]) => `<div class="activity-stat"><small>${label}</small><b>${value}</b></div>`).join('');
    const totalExpense = categories.reduce((sum, [,amount]) => sum + amount, 0);
    const renderCategory = ([name, amount], index) => {
      const share = totalExpense ? amount / totalExpense : 0;
      const percentage = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(share * 100);
      return `<article class="category-row">
        <div class="category-head"><b>${escapeHtml(name)}</b><b>${formatMoney(amount)}</b></div>
        <div class="category-bottom">
          <div class="track" aria-hidden="true"><i style="width:${share * 100}%;background:${CATEGORY_COLORS[index % CATEGORY_COLORS.length]}"></i></div>
          <small>${percentage}%</small>
        </div>
      </article>`;
    };
    $('#categoryList').innerHTML = categories.length
      ? [
        categories.slice(0, 5).map(renderCategory).join(''),
        ...(categories.length > 5 ? [`<details class="category-more"><summary>Xem tất cả ${categories.length} danh mục</summary>${categories.slice(5).map((item, index) => renderCategory(item, index + 5)).join('')}</details>`] : []),
      ].join('')
      : empty('Chưa có dữ liệu phân tích');
  }

  function renderCategoryManager() {
    const groups = [['expense', 'Chi tiêu'], ['income', 'Thu nhập']];
    $('#categoryManager').innerHTML = data.categories.length ? groups.map(([type, title]) => {
      const items = data.categories.filter((category) => category.type === type);
      if (!items.length) return '';
      return `<p class="list-group">${title} · ${items.length}</p>` + items.map((category) => `<details class="member-row manage-item">
        <summary><span class="manage-name">${escapeHtml(category.label)}</span>${category.is_archived ? '<small class="chip">Đã lưu trữ</small>' : ''}<i aria-hidden="true">›</i></summary>
        <div class="manage-edit">
          <input class="manager-label" data-category-label="${escapeHtml(category.id)}" value="${escapeHtml(category.label)}" maxlength="60" aria-label="Tên danh mục" ${category.is_archived ? 'disabled' : ''} />
          <select class="manager-type" data-category-type="${escapeHtml(category.id)}" aria-label="Loại danh mục" ${category.is_archived ? 'disabled' : ''}>
            <option value="expense" ${category.type === 'expense' ? 'selected' : ''}>Chi tiêu</option>
            <option value="income" ${category.type === 'income' ? 'selected' : ''}>Thu nhập</option>
          </select>
          <div class="manage-actions">
            ${category.is_archived ? '' : `<button type="button" data-save-category="${escapeHtml(category.id)}" class="row-save">Lưu</button>`}
            <button type="button" data-remove-category="${escapeHtml(category.id)}">Xóa</button>
          </div>
        </div>
      </details>`).join('');
    }).join('') : '<p class="hint">Chưa có danh mục.</p>';
  }

  function renderFinanceTypeManager() {
    const groups = [['asset', 'Tài sản'], ['liability', 'Khoản phải trả']];
    $('#financeTypeManager').innerHTML = data.financeTypes.length ? groups.map(([kind, title]) => {
      const items = data.financeTypes.filter((type) => type.account_kind === kind);
      if (!items.length) return '';
      return `<p class="list-group">${title} · ${items.length}</p>` + items.map((type) => `<details class="member-row manage-item">
        <summary><span class="manage-name">${escapeHtml(type.label)}</span>${type.is_liquid ? '<small class="chip">Thanh khoản</small>' : ''}${type.is_archived ? '<small class="chip">Đã lưu trữ</small>' : ''}<i aria-hidden="true">›</i></summary>
        <div class="manage-edit">
          <input class="manager-label" data-finance-type-label="${escapeHtml(type.id)}" value="${escapeHtml(type.label)}" maxlength="60" aria-label="Tên loại tài khoản" ${type.is_archived ? 'disabled' : ''} />
          ${type.account_kind === 'asset' && !type.is_archived ? `<label class="liquid-toggle"><input type="checkbox" data-finance-type-liquid="${escapeHtml(type.id)}" ${type.is_liquid ? 'checked' : ''} /> Tính vào tài sản khả dụng</label>` : ''}
          <div class="manage-actions">
            ${type.is_archived ? '' : `<button type="button" data-save-finance-type="${escapeHtml(type.id)}" class="row-save">Lưu</button>`}
            <button type="button" data-remove-finance-type="${escapeHtml(type.id)}">Xóa</button>
          </div>
        </div>
      </details>`).join('');
    }).join('') : '<p class="hint">Chưa có loại tài khoản.</p>';
  }

  function validateFinanceTypeLabel(kind, label, exceptId = null) {
    const normalized = label.trim();
    if (!normalized || normalized.length > 60) throw new Error('Tên loại phải có từ 1 đến 60 ký tự.');
    const duplicate = data.financeTypes.some((type) => type.id !== exceptId
      && type.account_kind === kind
      && !type.is_archived
      && type.label.trim().toLocaleLowerCase('vi') === normalized.toLocaleLowerCase('vi'));
    if (duplicate) throw new Error('Tên loại này đã được dùng trong cùng nhóm tài sản hoặc khoản phải trả.');
    return normalized;
  }

  function isReadOnlySpace() { return activeSpace?.kind === 'family'; }

  function applySpaceMode() {
    const readOnly = isReadOnlySpace();
    $('#mainContent').classList.toggle('space-readonly', readOnly);
    $('#readonlyNotice').hidden = !readOnly;
  }

  // Dữ liệu vừa tải lại thì tải lại cả lịch sử đang lọc và bảng tổng hợp kỳ.
  function refreshDerived() {
    if (!data.needsDerived) return;
    data.needsDerived = false;
    void loadPeriodSummary();
    if (ledger.key) void loadLedger(ledger.key);
  }

  function renderAll() { refreshDerived(); applySpaceMode(); renderOverview(); renderTransactions(); renderAssets(); renderAnalysis(); renderCategoryManager(); renderFinanceTypeManager(); }

  function setCloudStatus(message, isError = false) {
    const notice = $('#cloudStatus');
    notice.textContent = message;
    notice.classList.toggle('error', isError);
    notice.hidden = !message;
  }

  function renderConnection() {
    const configured = Boolean(supabaseClient);
    const configPresent = Boolean(window.SUPABASE_CONFIG?.url && window.SUPABASE_CONFIG?.anonKey);
    const signedIn = Boolean(activeUser);
    $('#authForm').hidden = !configured || signedIn;
    $('#signedInControls').hidden = !activeUser;
    $('#googleSignIn').hidden = !configured || signedIn;
    $('#uploadLocalData').hidden = !activeUser || !activeSpace || activeSpace.kind !== 'personal' || !hasLegacyLocalData();
    $('#importBackup').hidden = !activeSpace || activeSpace.kind !== 'personal';
    $('#clearData').hidden = !activeSpace || activeSpace.kind !== 'personal';
    $('#familyControls').hidden = !activeUser;
    $('#cloudSetupHint').hidden = configured;
    $('#connectionSummary').textContent = activeUser ? `Đã kết nối · ${activeSpace?.name || 'đang tải không gian'}` : configured ? 'Đăng nhập để mở dữ liệu tài chính riêng tư' : 'Cần cấu hình Supabase để sử dụng';
    $('#sidebarAccountStatus').textContent = activeUser ? activeUser.email : configured ? 'Cần đăng nhập' : 'Chưa cấu hình';
    if (activeUser) $('#signedInEmail').textContent = activeUser.email;
    $('#authGate').hidden = Boolean(activeUser && activeSpace && !authLoading);
    $('#appContent').hidden = !activeUser || !activeSpace || authLoading;
    $('#appBottomNav').hidden = !activeUser || !activeSpace || authLoading;
    $('#authGateSettings').hidden = !configPresent || authLoading;
    $('#authGateRetry').hidden = !supabaseClient || !authGateError || authLoading;
    $('#authGateRetry').disabled = authLoading;
    $('#authGateSettings').textContent = signedIn ? 'Mở cài đặt tài khoản' : 'Đăng nhập hoặc tạo tài khoản';
    if (authGateError) {
      $('#authGateTitle').textContent = 'Không thể mở dữ liệu tài chính';
      $('#authGateMessage').textContent = authGateError;
    } else if (!configured) {
      $('#authGateTitle').textContent = 'Cần kết nối Supabase';
      $('#authGateMessage').textContent = 'Thiết lập URL và public key của Supabase để đăng nhập. Dữ liệu tài chính không được mở ở chế độ chưa xác thực.';
    } else if (switchingSpace) {
      $('#authGateTitle').textContent = 'Đang chuyển không gian tài chính…';
      $('#authGateMessage').textContent = 'Đang tải dữ liệu cho không gian đã chọn. Không gian hiện tại sẽ được giữ nếu không thể hoàn tất.';
    } else if (authLoading) {
      $('#authGateTitle').textContent = 'Đang kiểm tra phiên đăng nhập…';
      $('#authGateMessage').textContent = 'Dữ liệu tài chính chỉ hiển thị sau khi phiên đăng nhập được xác nhận.';
    } else if (!signedIn) {
      $('#authGateTitle').textContent = 'Đăng nhập để mở tài chính';
      $('#authGateMessage').textContent = 'Tạo tài khoản bằng email và mật khẩu hoặc tiếp tục với Google. Dữ liệu cá nhân của bạn không được chia sẻ.';
    } else {
      $('#authGateTitle').textContent = 'Đang tải không gian tài chính…';
      $('#authGateMessage').textContent = 'Đang tải dữ liệu được phép truy cập cho tài khoản này.';
    }
  }

  function initializeSupabase() {
    const config = window.SUPABASE_CONFIG;
    if (!config || typeof config.url !== 'string' || typeof config.anonKey !== 'string' || !config.url || !config.anonKey) {
      authLoading = false;
      renderConnection();
      return;
    }
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      authLoading = false;
      authGateError = 'Không tải được thư viện Supabase. Kiểm tra kết nối mạng hoặc chặn nội dung CDN.';
      $('#cloudSetupHint').textContent = 'Không tải được thư viện Supabase. Kiểm tra kết nối mạng hoặc chặn nội dung CDN; đăng nhập và dữ liệu tài chính đang tạm thời không khả dụng.';
      renderConnection();
      return;
    }
    try {
      const endpoint = new URL(config.url);
      if (endpoint.protocol !== 'https:' || /your-|placeholder|example/i.test(config.url + config.anonKey)) throw new Error('Cấu hình Supabase chưa hợp lệ. Hãy thay URL và anon key mẫu trong supabase-config.js.');
      if (isServiceRoleKey(config.anonKey)) throw new Error('Không dùng service-role/secret key trong website. Hãy dùng anon/public (publishable) key.');
      supabaseClient = window.supabase.createClient(config.url, config.anonKey);
      supabaseClient.auth.onAuthStateChange((_event, session) => {
        authStateRevision += 1;
        void handleSession(session);
      });
      void checkAuthSession();
    } catch (error) {
      authLoading = false;
      const knownConfigErrors = [
        'Cấu hình Supabase chưa hợp lệ. Hãy thay URL và anon key mẫu trong supabase-config.js.',
        'Không dùng service-role/secret key trong website. Hãy dùng anon/public (publishable) key.',
      ];
      authGateError = knownConfigErrors.includes(error.message)
        ? error.message
        : 'Không thể khởi tạo kết nối Supabase. Kiểm tra URL và public key trong tệp cấu hình.';
      $('#cloudSetupHint').textContent = authGateError;
      renderConnection();
    }
  }

  function withStartupTimeout(request, operation) {
    let timerId;
    const timeout = new Promise((_, reject) => {
      timerId = window.setTimeout(() => {
        const error = new Error('Startup request timed out');
        error.name = 'StartupTimeoutError';
        error.operation = operation;
        reject(error);
      }, STARTUP_TIMEOUT_MS);
    });
    return Promise.race([Promise.resolve(request), timeout]).finally(() => window.clearTimeout(timerId));
  }

  function startupErrorCode(error) {
    return typeof error?.code === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(error.code)
      ? error.code : '';
  }

  function rpcWithName(name, args) {
    return Promise.resolve(supabaseClient.rpc(name, args)).then((result) => {
      return {
        ...result,
        error: result.error ? { ...result.error, rpcName: name } : null,
      };
    }).catch((error) => {
      return {
        data: null,
        error: {
          message: error.message || 'RPC failure',
          code: error.code || 'RPC_ERROR',
          rpcName: name,
        },
      };
    });
  }

  function startupErrorMessage(operation, error) {
    const messages = {
      session: 'Không thể xác nhận phiên đăng nhập.',
      invite: 'Không thể xác nhận lời mời tham gia.',
      spaces: 'Không thể tải danh sách không gian tài chính.',
      data: 'Không thể tải dữ liệu tài chính.',
      family: 'Không thể tải thông tin không gian gia đình.',
    };
    const reason = error?.name === 'StartupTimeoutError'
      ? ' Máy chủ phản hồi quá lâu.'
      : ' Kiểm tra kết nối, cấu hình Supabase và các migration.';
    const code = startupErrorCode(error);
    if (error?.name === 'InvalidFinancialDataError') {
      return `${messages[operation] || 'Không thể khởi động ứng dụng.'} ${error.message} Vui lòng tải lại; dữ liệu gốc chưa bị thay đổi.`;
    }
    const rpcName = error?.rpcName;
    const knownRpc = typeof rpcName === 'string' && /^[a-z][a-z0-9_]{0,62}$/.test(rpcName);
    if (error?.code === 'PGRST202' && knownRpc) {
      const requiredMigration = {
        list_space_transactions: '20261127010000',
        list_visible_space_transactions: '20261206000000',
        get_visible_transaction_summary: '20261206000000',
        list_space_assets: '20261127010000',
        list_space_liabilities: '20261127010000',
        list_space_balance_movements: '20261127010000',
        list_account_ledger: '20261228000000',
        get_account_period_summary: '20261228000000',
        list_space_liquid_assets: '20261127120000',
        get_space_financial_summary_v2: '20261127120000',
        list_shareable_accounts: '20261201000000',
        set_account_share: '20261201000000',
      }[rpcName];
      const migrationHint = requiredMigration
        ? ` Kiểm tra migration ${requiredMigration} (cùng các migration trước đó) đã chạy thành công.`
        : '';
      return `${messages[operation] || 'Không thể khởi động ứng dụng.'} Không tìm thấy RPC ${rpcName} trong schema API (PGRST202).${migrationHint} Nếu hàm đã tồn tại trong database, hãy nạp lại schema cache của PostgREST. Hãy thử lại; dữ liệu đã lưu không bị xóa. (mã ${code})`;
    }
    if (knownRpc && code) {
      if (code === '42883' && rpcName === 'get_space_financial_summary_comparison') {
        return `${messages[operation] || 'Không thể khởi động ứng dụng.'} RPC ${rpcName} gặp lỗi PostgreSQL 42883. Cập nhật schema bằng migration 20261127140000 rồi thử lại; dữ liệu đã lưu không bị xóa.`;
      }
      return `${messages[operation] || 'Không thể khởi động ứng dụng.'} RPC ${rpcName} thất bại (mã ${code}). Kiểm tra migration và cấu hình database; dữ liệu đã lưu không bị xóa.`;
    }
    return `${messages[operation] || 'Không thể khởi động ứng dụng.'}${reason} Hãy thử lại; dữ liệu đã lưu không bị xóa.${code ? ` (mã ${code})` : ''}`;
  }

  function failAuthStartup(operation, error, generation = null) {
    if (generation !== null && generation !== authGeneration) return;
    authGeneration += 1;
    loadingUserId = null;
    activeSpace = null;
    spaces = [];
    data = emptyData();
    authLoading = false;
    authGateError = startupErrorMessage(operation, error);
    const code = startupErrorCode(error);
    console.warn('Finance startup request failed', {
      operation,
      timedOut: error?.name === 'StartupTimeoutError',
      code: code || undefined,
      rpcName: typeof error?.rpcName === 'string' ? error.rpcName : undefined,
    });
    renderConnection();
    renderAll();
    setCloudStatus(authGateError, true);
  }

  async function checkAuthSession() {
    if (!supabaseClient) return;
    const checkGeneration = ++sessionCheckGeneration;
    const stateRevision = authStateRevision;
    authLoading = true;
    authGateError = '';
    setCloudStatus('');
    renderConnection();
    try {
      const { data: result, error } = await withStartupTimeout(supabaseClient.auth.getSession(), 'session');
      if (checkGeneration !== sessionCheckGeneration || stateRevision !== authStateRevision) return;
      if (error) throw error;
      await handleSession(result.session);
    } catch (error) {
      if (checkGeneration !== sessionCheckGeneration || stateRevision !== authStateRevision) return;
      failAuthStartup('session', error);
    }
  }

  async function handleSession(session) {
    const previousUserId = activeUser?.id || null;
    activeUser = session?.user || null;
    if (!activeUser) {
      spaceSwitchGeneration += 1;
      switchingSpace = false;
      authGeneration += 1;
      loadingUserId = null;
      authGateError = '';
      authLoading = false;
      activeSpace = null;
      spaces = [];
      data = emptyData();
      renderConnection();
      renderAll();
      return;
    }
    if (previousUserId && previousUserId !== activeUser.id) {
      spaceSwitchGeneration += 1;
      switchingSpace = false;
    }
    if (previousUserId === activeUser.id && activeSpace) return;
    if (loadingUserId === activeUser.id) return;
    const generation = ++authGeneration;
    loadingUserId = activeUser.id;
    authLoading = true;
    authGateError = '';
    activeSpace = null;
    spaces = [];
    data = emptyData();
    renderConnection();
    renderAll();
    let operation = 'invite';
    try {
      if (pendingInviteToken) {
        let inviteMessage = 'Đã tham gia không gian gia đình.';
        let inviteFailed = false;
        try {
          const { error } = await withStartupTimeout(
            supabaseClient.rpc('accept_space_invite', { p_token: pendingInviteToken }),
            operation,
          );
          if (error) throw error;
        } catch (inviteError) {
          // A bad invite must never lock the person out of their own spaces.
          inviteFailed = true;
          inviteMessage = `Không thể tham gia không gian: ${inviteErrorText(inviteError)}`;
        }
        pendingInviteToken = null;
        sessionStorage.removeItem('dong-tien-pending-invite');
        window.history.replaceState(null, '', window.location.pathname);
        operation = 'spaces';
        if (!await withStartupTimeout(loadSpaces(generation), operation)) return;
        setCloudStatus(inviteMessage, inviteFailed);
      }
      operation = 'spaces';
      if (!await withStartupTimeout(loadSpaces(generation), operation)) return;
      const savedSpaceId = sessionStorage.getItem('dong-tien-active-space');
      const savedSpace = spaces.find((space) => space.id === savedSpaceId);
      activeSpace = savedSpace
        || spaces.find((space) => space.kind === 'personal')
        || spaces.find((space) => space.owner_id === activeUser.id)
        || spaces[0]
        || null;
      if (!activeSpace) throw new Error('Tài khoản chưa có không gian tài chính. Hãy chạy lại supabase/schema.sql.');
      $('#activeSpaceSelect').value = activeSpace.id;
      sessionStorage.setItem('dong-tien-active-space', activeSpace.id);
      operation = 'data';
      const loadedData = await withStartupTimeout(loadSpaceData(activeSpace.id, filter), operation);
      if (generation !== authGeneration) return;
      data = loadedData;
      setCloudStatus('');
      authLoading = false;
      loadingUserId = null;
      $('#settingsModal').hidden = true;
      navigate('overview', { history: false, scroll: false });
      renderConnection();
      renderAll();
      operation = 'family';
      await withStartupTimeout(renderFamilyManagement(), operation);
    } catch (error) {
      if (generation !== authGeneration) return;
      failAuthStartup(operation, error, generation);
    }
  }

  async function loadSpaces(generation) {
    let { data: result, error } = await supabaseClient.from('spaces').select('id,name,kind,owner_id').order('created_at');
    if (error) throw error;
    if (generation !== undefined && generation !== authGeneration) return false;
    if (activeUser && !(result ?? []).some((space) => space.kind === 'personal' && space.owner_id === activeUser.id)) {
      // Self-heal a missing personal space; ignore failure so older databases keep working.
      const healed = await Promise.resolve(supabaseClient.rpc('ensure_personal_space')).catch(() => ({ error: true }));
      if (!healed?.error) {
        const retry = await supabaseClient.from('spaces').select('id,name,kind,owner_id').order('created_at');
        if (!retry.error) result = retry.data;
      }
      if (generation !== undefined && generation !== authGeneration) return false;
    }
    spaces = result ?? [];
    $('#activeSpaceSelect').innerHTML = spaces.map((space) =>
      `<option value="${escapeHtml(space.id)}">${escapeHtml(space.kind === 'family' ? 'Gia đình · ' : 'Cá nhân · ')}${escapeHtml(space.name)}</option>`
    ).join('');
    $('#spacePickerWrap').hidden = spaces.length < 2;
    return true;
  }

  function reportPeriod() {
    const now = new Date();
    const input = $('#analysisPeriodInput');
    if (!input.value) input.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const [year, month] = input.value.split('-').map(Number);
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month, 0);
    const dateFormatter = new Intl.DateTimeFormat('vi-VN', { day: 'numeric', month: 'long', year: 'numeric' });
    return {
      start: startDate.toISOString(),
      end: new Date(year, month, 1).toISOString(),
      label: `${dateFormatter.format(startDate)} – ${dateFormatter.format(endDate)}`,
    };
  }

  function normalizeTransaction(item) {
    return {
      ...item,
      amount: financialNumber(item.amount, 'giao dịch.amount'),
      note: item.note || '',
      paymentMethod: item.payment_method || 'cash',
      expenseTarget: item.expense_target || 'none',
      targetDebtId: item.target_debt_id || null,
      targetAssetId: item.target_asset_id || null,
      linkedAssetId: item.linked_asset_id || null,
      linkedDebtId: item.linked_debt_id || null,
      balanceEffect: item.balance_effect || null,
      linkedAssetId2: item.linked_asset_id_2 || null,
      linkedDebtId2: item.linked_debt_id_2 || null,
      balanceEffect2: item.balance_effect_2 || null,
      balanceMovementType: item.balance_movement_type || 'transaction',
      balanceMovementType2: item.balance_movement_type_2 || 'transaction',
      linkedAssetName: item.linked_asset_name || null,
      linkedDebtName: item.linked_debt_name || null,
      linkedAssetName2: item.linked_asset_name_2 || null,
      linkedDebtName2: item.linked_debt_name_2 || null,
      sourceSpaceId: item.source_space_id || item.space_id || null,
    };
  }

  async function fetchTransactionPage(spaceId, cursor, transactionTypeFilter, limit = 50, rpcName = 'list_space_transactions') {
    const { data: result, error } = await rpcWithName(rpcName, {
      p_space_id: spaceId,
      p_before_date: cursor?.date || null,
      p_before_id: cursor?.id || null,
      p_limit: limit + 1,
      p_type: transactionTypeFilter === 'all' ? null : transactionTypeFilter,
    });
    if (error) throw error;
    const hasMore = result.length > limit;
    const transactions = result.slice(0, limit).map(normalizeTransaction);
    const last = transactions[transactions.length - 1];
    return {
      transactions,
      hasMore,
      cursor: hasMore && last ? { date: last.date, id: last.id } : null,
    };
  }

  async function fetchAllTransactions(spaceId) {
    const transactions = [];
    let cursor = null;
    let hasMore = true;
    let attempts = 0;
    const maxAttempts = 100;
    while (hasMore && attempts < maxAttempts) {
      try {
        const page = await fetchTransactionPage(spaceId, cursor, 'all', 100);
        transactions.push(...page.transactions);
        hasMore = page.hasMore;
        cursor = page.cursor;
        attempts++;
      } catch (error) {
        attempts++;
        if (attempts >= maxAttempts) throw error;
      }
    }
    return transactions;
  }

  async function fetchAccountPage(spaceId, kind, cursor, limit = 50, includeArchived = false) {
    const isAsset = kind === 'asset';
    const { data: result, error } = await rpcWithName(isAsset ? 'list_space_assets' : 'list_space_liabilities', {
      p_space_id: spaceId,
      p_before_created_at: cursor?.createdAt || null,
      p_before_id: cursor?.id || null,
      p_limit: limit + 1,
      p_include_archived: includeArchived,
    });
    if (error) throw error;
    const hasMore = result.length > limit;
    const items = result.slice(0, limit).map((item) => isAsset
      ? { ...item, value: financialNumber(item.value, 'tài sản.value'), accountTypeId: item.account_type_id, account_type_label: item.account_type_label, is_liquid: item.is_liquid }
      : { ...item, amount: financialNumber(item.amount, 'khoản nợ.amount'), dueDate: item.due_date || null, accountTypeId: item.account_type_id, account_type_label: item.account_type_label });
    const last = items[items.length - 1];
    return { items, hasMore, cursor: hasMore && last ? { createdAt: last.created_at, id: last.id } : null };
  }

  async function fetchLiquidAssetPage(spaceId, cursor, limit = 4) {
    const { data: result, error } = await rpcWithName('list_space_liquid_assets', {
      p_space_id: spaceId,
      p_before_created_at: cursor?.createdAt || null,
      p_before_id: cursor?.id || null,
      p_limit: limit + 1,
    });
    if (error) throw error;
    const hasMore = result.length > limit;
    const items = result.slice(0, limit).map((item) => ({ ...item, value: financialNumber(item.value, 'tài sản thanh khoản.value') }));
    const last = items[items.length - 1];
    return { items, hasMore, cursor: hasMore && last ? { createdAt: last.created_at, id: last.id } : null };
  }

  async function fetchAllAccounts(spaceId, kind, includeArchived = false) {
    const items = [];
    let cursor = null;
    let hasMore = true;
    while (hasMore) {
      const page = await fetchAccountPage(spaceId, kind, cursor, 100, includeArchived);
      items.push(...page.items);
      hasMore = page.hasMore;
      cursor = page.cursor;
    }
    return items;
  }

  async function fetchAllMovements(spaceId) {
    const movements = [];
    let cursor = null;
    let hasMore = true;
    while (hasMore) {
      const page = await fetchMovementPage(spaceId, cursor, 100);
      movements.push(...page.movements);
      hasMore = page.hasMore;
      cursor = page.cursor;
    }
    return movements;
  }

  async function fetchMovementPage(spaceId, cursor, limit = 50) {
    const { data: result, error } = await rpcWithName('list_space_balance_movements', {
      p_space_id: spaceId,
      p_before_created_at: cursor?.createdAt || null,
      p_before_id: cursor?.id || null,
      p_limit: limit + 1,
    });
    if (error) throw error;
    const hasMore = result.length > limit;
    const movements = result.slice(0, limit).map((item) => ({ ...item, amount: financialNumber(item.amount, 'biến động.amount') }));
    const last = movements[movements.length - 1];
    return { movements, hasMore, cursor: hasMore && last ? { createdAt: last.created_at, id: last.id } : null };
  }

  async function reloadTransactions(transactionTypeFilter = filter) {
    const page = await fetchVisibleTransactionPage(activeSpace.id, null, transactionTypeFilter);
    data.transactions = page.transactions;
    data.hasMoreTransactions = page.hasMore;
    data.transactionCursor = page.cursor;
    renderTransactions();
  }

  async function loadSpaceData(spaceId, transactionTypeFilter = 'all') {
    accountHistoryRequestId += 1;
    // Giữ tài khoản đang lọc khi tải lại cùng không gian (sau khi thêm, sửa, xóa).
    const ledgerKey = ledger.spaceId === spaceId ? ledger.key : '';
    ledger = emptyLedger();
    periodRows = [];
    periodError = '';
    if (ledgerKey) ledger = { ...emptyLedger(), key: ledgerKey, spaceId, loading: true };
    const period = reportPeriod();
    const [transactionPage, recentPage, visibleTransactionSummaryResult, assets, debts, liquidAssets, categories, financeTypes, summaryV2, comparison] = await Promise.all([
        fetchVisibleTransactionPage(spaceId, null, transactionTypeFilter),
        fetchVisibleTransactionPage(spaceId, null, 'all', 4),
        rpcWithName('get_visible_transaction_summary', { p_space_id: spaceId }),
        fetchAccountPage(spaceId, 'asset', null),
        fetchAccountPage(spaceId, 'liability', null),
        fetchLiquidAssetPage(spaceId, null),
        supabaseClient.from('transaction_categories').select('id,type,label,is_archived').eq('space_id', spaceId).order('type').order('label'),
        supabaseClient.from('space_finance_types').select('id,account_kind,code,label,is_liquid,is_archived').eq('space_id', spaceId).order('account_kind').order('label'),
        rpcWithName('get_space_financial_summary_v2', {
          p_space_id: spaceId,
          p_month_start: period.start,
          p_month_end: period.end,
        }),
        rpcWithName('get_space_financial_summary_comparison', {
          p_space_id: spaceId,
          p_month_start: period.start,
          p_month_end: period.end,
        }),
      ]);
    const results = [transactionPage, recentPage, visibleTransactionSummaryResult, assets, debts, liquidAssets, categories, financeTypes, summaryV2, comparison];
    for (const result of results) {
      if (result?.error) throw result.error;
    }
    const totals = financialObject(summaryV2.data, 'summary');
    const cmp = comparison.data == null ? {} : financialObject(comparison.data, 'comparison');
    const visibleTransactionTotals = financialObject(
      financialArray(visibleTransactionSummaryResult.data, 'visible_transaction_summary')[0],
      'visible_transaction_summary[0]',
    );
    const monthIncome = financialNumber(totals.month_income, 'month_income');
    const monthExpense = financialNumber(totals.month_expense, 'month_expense');
    const assetsValue = financialNumber(totals.assets_value, 'assets_value');
    const debtsValue = financialNumber(totals.debts_value ?? totals.liabilities_value, 'debts_value');
    const cashValue = optionalFinancialNumber(totals.cash_value ?? totals.liquid_assets_value, 'cash_value', 0);
    const assetsByType = mergeLabeledAmounts(financialArray(totals.assets_by_type, 'assets_by_type').map((item, index) => {
      const value = financialObject(item, `assets_by_type[${index}]`);
      return { ...value, amount: financialNumber(value.amount, `assets_by_type[${index}].amount`) };
    }), 'type');
    const liabilitiesByType = mergeLabeledAmounts(financialArray(totals.liabilities_by_type, 'liabilities_by_type').map((item, index) => {
      const value = financialObject(item, `liabilities_by_type[${index}]`);
      return { ...value, amount: financialNumber(value.amount, `liabilities_by_type[${index}].amount`) };
    }), 'type');
    const monthCategories = mergeLabeledAmounts(financialArray(totals.month_categories, 'month_categories').map((item, index) => {
      const value = financialObject(item, `month_categories[${index}]`);
      return { ...value, amount: financialNumber(value.amount, `month_categories[${index}].amount`) };
    }), 'category');
    const optionalText = (value, field) => {
      if (value == null || value === '') return '';
      if (typeof value !== 'string') {
        const error = new Error(`Dữ liệu tài chính không hợp lệ tại trường ${field}.`);
        error.name = 'InvalidFinancialDataError';
        error.code = 'INVALID_FINANCIAL_DATA';
        throw error;
      }
      return value;
    };
    const monthNetCashFlow = optionalFinancialNumber(
      totals.month_net_cash_flow,
      'month_net_cash_flow',
      monthIncome - monthExpense,
    );
    const netWorth = optionalFinancialNumber(totals.net_worth, 'net_worth', assetsValue - debtsValue);
    const liquidAssetsValue = optionalFinancialNumber(totals.liquid_assets_value, 'liquid_assets_value', cashValue);
    const currentComparison = cmp.current == null ? null : financialObject(cmp.current, 'comparison.current');
    const previousComparison = cmp.previous == null ? null : financialObject(cmp.previous, 'comparison.previous');
    const comparisonAvailable = Boolean(currentComparison && previousComparison)
      || ['income_variance', 'expense_variance', 'net_variance'].every((key) => cmp[key] != null);
    const comparisonCurrentIncome = currentComparison
      ? financialNumber(currentComparison.month_income, 'comparison.current.month_income')
      : monthIncome;
    const comparisonCurrentExpense = currentComparison
      ? financialNumber(currentComparison.month_expense, 'comparison.current.month_expense')
      : monthExpense;
    const comparisonCurrentNet = currentComparison
      ? optionalFinancialNumber(currentComparison.month_net_cash_flow, 'comparison.current.month_net_cash_flow', comparisonCurrentIncome - comparisonCurrentExpense)
      : monthNetCashFlow;
    const comparisonPreviousIncome = previousComparison
      ? financialNumber(previousComparison.month_income, 'comparison.previous.month_income')
      : comparisonAvailable ? comparisonCurrentIncome - financialNumber(cmp.income_variance, 'comparison.income_variance') : 0;
    const comparisonPreviousExpense = previousComparison
      ? financialNumber(previousComparison.month_expense, 'comparison.previous.month_expense')
      : comparisonAvailable ? comparisonCurrentExpense - financialNumber(cmp.expense_variance, 'comparison.expense_variance') : 0;
    const comparisonPreviousNet = previousComparison
      ? optionalFinancialNumber(
        previousComparison.month_net_cash_flow,
        'comparison.previous.month_net_cash_flow',
        comparisonPreviousIncome - comparisonPreviousExpense,
      )
      : comparisonAvailable
        ? comparisonCurrentNet - financialNumber(cmp.net_variance, 'comparison.net_variance')
        : 0;
    return {
      needsDerived: true,
      transactions: transactionPage.transactions,
      recentTransactions: recentPage.transactions,
      visibleTransactionSummary: {
        transaction_count: financialNumber(visibleTransactionTotals.transaction_count, 'visible_transaction_summary.transaction_count'),
        income_count: financialNumber(visibleTransactionTotals.income_count, 'visible_transaction_summary.income_count'),
        expense_count: financialNumber(visibleTransactionTotals.expense_count, 'visible_transaction_summary.expense_count'),
        transfer_count: optionalFinancialNumber(visibleTransactionTotals.transfer_count, 'visible_transaction_summary.transfer_count', 0),
        total_income: financialNumber(visibleTransactionTotals.total_income, 'visible_transaction_summary.total_income'),
        total_expense: financialNumber(visibleTransactionTotals.total_expense, 'visible_transaction_summary.total_expense'),
        total_transfers: optionalFinancialNumber(visibleTransactionTotals.total_transfers, 'visible_transaction_summary.total_transfers', 0),
      },
      assets: assets.items,
      debts: debts.items,
      liquidAssets: liquidAssets.items,
      categories: categories.data || [],
      financeTypes: financeTypes.data || [],
      summary: {
        transaction_count: financialNumber(totals.transaction_count, 'transaction_count'),
        income_count: financialNumber(totals.income_count, 'income_count'),
        expense_count: financialNumber(totals.expense_count, 'expense_count'),
        total_income: financialNumber(totals.total_income, 'total_income'),
        total_expense: financialNumber(totals.total_expense, 'total_expense'),
        month_income: monthIncome,
        month_expense: monthExpense,
        month_net_cash_flow: monthNetCashFlow,
        assets_value: assetsValue,
        cash_value: cashValue,
        liquid_assets_value: liquidAssetsValue,
        debts_value: debtsValue,
        liabilities_value: optionalFinancialNumber(totals.liabilities_value, 'liabilities_value', debtsValue),
        net_worth: netWorth,
        income_expense_ratio: optionalFinancialNumber(totals.income_expense_ratio, 'income_expense_ratio'),
        savings_rate: optionalFinancialNumber(totals.savings_rate, 'savings_rate'),
        monthly_debt_repayments: optionalFinancialNumber(
          totals.monthly_debt_repayments ?? totals.month_debt_repayments,
          'monthly_debt_repayments',
          0,
        ),
        monthly_borrowing: optionalFinancialNumber(totals.monthly_borrowing, 'monthly_borrowing', 0),
        monthly_asset_purchases: optionalFinancialNumber(totals.monthly_asset_purchases, 'monthly_asset_purchases', 0),
        assets_by_type: assetsByType,
        liabilities_by_type: liabilitiesByType,
        month_categories: monthCategories,
      },
      comparison: {
        available: comparisonAvailable,
        current: {
          income: comparisonCurrentIncome,
          expense: comparisonCurrentExpense,
          net: comparisonCurrentNet,
        },
        previous: {
          income: comparisonPreviousIncome,
          expense: comparisonPreviousExpense,
          net: comparisonPreviousNet,
        },
        income_change_pct: optionalFinancialNumber(cmp.income_change_pct, 'comparison.income_change_pct'),
        expense_change_pct: optionalFinancialNumber(cmp.expense_change_pct, 'comparison.expense_change_pct'),
        income_change_text: optionalText(cmp.income_change_text, 'comparison.income_change_text'),
        expense_change_text: optionalText(cmp.expense_change_text, 'comparison.expense_change_text'),
        savings_rate: optionalFinancialNumber(cmp.savings_rate, 'comparison.savings_rate'),
        expense_ratio: optionalFinancialNumber(cmp.expense_ratio, 'comparison.expense_ratio'),
      },
      hasMoreTransactions: transactionPage.hasMore,
      transactionCursor: transactionPage.cursor,
      hasMoreAssets: assets.hasMore,
      assetCursor: assets.cursor,
      hasMoreDebts: debts.hasMore,
      debtCursor: debts.cursor,
      hasMoreLiquidAssets: liquidAssets.hasMore,
      liquidAssetCursor: liquidAssets.cursor,
    };
  }

  function transactionPayload(item) {
    return {
      id:item.id, user_id:activeUser.id, space_id:activeSpace.id,
      type:item.type, amount:item.amount, category:item.category, note:item.note || '', date:item.date,
      payment_method:item.paymentMethod || 'cash',
      expense_target:item.expenseTarget || 'none',
      target_debt_id:item.targetDebtId || null,
      target_asset_id:item.targetAssetId || null,
      linked_asset_id:item.linkedAssetId || null, linked_debt_id:item.linkedDebtId || null,
      balance_effect:item.balanceEffect || null,
      linked_asset_id_2:item.linkedAssetId2 || null, linked_debt_id_2:item.linkedDebtId2 || null,
      balance_effect_2:item.balanceEffect2 || null,
      balance_movement_type:item.balanceMovementType || null,
      balance_movement_type_2:item.balanceMovementType2 || null,
    };
  }
  function getAccountTypeId(kind, accountTypeId, code) {
    const rawCode = String(code || '');
    const debtCode = kind === 'liability' ? ({
      'vay':'loan', 'thẻ tín dụng':'credit-card', 'trả góp':'installment', 'khác':'other',
    }[rawCode.toLocaleLowerCase('vi')] || rawCode) : rawCode;
    const type = data.financeTypes.find((item) => item.id === accountTypeId && item.account_kind === kind)
      || data.financeTypes.find((item) => item.code === debtCode && item.account_kind === kind)
      || data.financeTypes.find((item) => item.account_kind === kind && item.label.toLocaleLowerCase('vi') === rawCode.toLocaleLowerCase('vi'))
      || data.financeTypes.find((item) => item.account_kind === kind && item.code === 'other');
    if (!type) throw new Error('Không tìm thấy loại tài khoản phù hợp trong không gian này.');
    return type.id;
  }
  function assetPayload(item) {
    const typeId = getAccountTypeId('asset', item.accountTypeId || item.account_type_id, item.kind);
    return { id:item.id, user_id:activeUser.id, space_id:activeSpace.id, name:item.name, kind:item.kind, value:item.value, account_type_id:typeId, is_archived:Boolean(item.is_archived) };
  }
  function debtPayload(item) {
    const typeId = getAccountTypeId('liability', item.accountTypeId || item.account_type_id, item.kind);
    return { id:item.id, user_id:activeUser.id, space_id:activeSpace.id, name:item.name, kind:item.kind, amount:item.amount, due_date:item.dueDate || null, account_type_id:typeId, is_archived:Boolean(item.is_archived) };
  }

  async function replaceCloudData(replacement) {
    if (!activeSpace || activeSpace.kind !== 'personal') throw new Error('Sao lưu, khôi phục và xóa toàn bộ chỉ áp dụng cho không gian cá nhân.');
    const { error } = await supabaseClient.rpc('replace_financial_data', {
      p_space_id: activeSpace.id,
      p_transactions: replacement.transactions.map(transactionPayload),
      p_assets: replacement.assets.map(assetPayload),
      p_debts: replacement.debts.map(debtPayload),
      p_movements: replacement.movements || [],
    });
    if (error) throw error;
  }

  async function renderShareableAccounts(space) {
    $('#shareError').hidden = true;
    const { data: accounts, error } = await rpcWithName('list_shareable_accounts', { p_space_id: space.id });
    if (activeSpace?.id !== space.id) return;
    if (error) {
      $('#shareAccountList').innerHTML = '';
      $('#shareError').textContent = friendlyError(error);
      $('#shareError').hidden = false;
      return;
    }
    const groups = [['asset', 'Tài sản'], ['liability', 'Khoản phải trả']];
    $('#shareAccountList').innerHTML = accounts.length ? groups.map(([kind, title]) => {
      const items = accounts.filter((account) => account.account_kind === kind);
      if (!items.length) return '';
      const shared = items.filter((account) => account.is_shared).length;
      return `<p class="list-group">${title} · đã chia sẻ ${shared}/${items.length}</p>` + items.map((account) => `<label class="member-row share-row"><input type="checkbox" data-share-account="${escapeHtml(account.id)}" data-share-kind="${escapeHtml(account.account_kind)}" ${account.is_shared ? 'checked' : ''} /><span>${escapeHtml(account.name)}</span><small>${account.account_type_label ? escapeHtml(account.account_type_label) + ' · ' : ''}${formatMoney(financialNumber(account.balance, 'tài khoản chia sẻ.balance'))}</small></label>`).join('');
    }).join('')
      : '<p class="hint">Không gian cá nhân của bạn chưa có tài sản hoặc khoản phải trả nào.</p>';
  }

  async function renderFamilyManagement() {
    const space = activeSpace;
    $('#familyControls').hidden = !activeUser;
    $('#spaceManagement').hidden = !space || space.kind !== 'family';
    $('#familyError').hidden = true;
    $('#inviteError').hidden = true;
    if (!space || space.kind !== 'family') return;

    $('#familySpaceTitle').textContent = space.name;
    const [{ data: members, error: membersError }, { data: ownMembership, error: ownError }] = await Promise.all([
      supabaseClient.from('space_members').select('user_id,member_email,role').eq('space_id', space.id).order('created_at'),
      supabaseClient.from('space_members').select('role').eq('space_id', space.id).eq('user_id', activeUser.id).single(),
    ]);
    if (membersError) throw membersError;
    if (ownError) throw ownError;
    if (activeSpace?.id !== space.id) return;
    $('#deleteFamilySpace').hidden = space.owner_id !== activeUser.id;
    const canManage = ['owner', 'admin'].includes(ownMembership.role);
    const isOwner = space.owner_id === activeUser.id;
    $('#inviteActions').hidden = !canManage;
    $('#memberList').innerHTML = members.length ? members.map((member) => {
      const label = member.member_email || member.user_id;
      const roleLabel = member.role === 'owner' ? 'Chủ sở hữu' : member.role === 'admin' ? 'Quản trị viên' : 'Thành viên';
      const roleAction = isOwner && member.role !== 'owner'
        ? `<button type="button" data-member-role="${escapeHtml(member.user_id)}" data-role-next="${member.role === 'admin' ? 'member' : 'admin'}">${member.role === 'admin' ? 'Gỡ quản trị' : 'Đặt quản trị'}</button>`
        : '';
      const removeAction = canManage && member.role === 'member'
        ? `<button type="button" data-remove-member="${escapeHtml(member.user_id)}">Gỡ thành viên</button>`
        : '';
      return `<div class="member-row"><span>${escapeHtml(label)}</span><small>${roleLabel}</small>${roleAction}${removeAction}</div>`;
    }).join('') : empty('Chưa có thành viên', 'Chủ sở hữu sẽ xuất hiện tại đây.');

    await renderShareableAccounts(space);
    if (activeSpace?.id !== space.id) return;

    $('#invitesHeading').hidden = !canManage;
    $('#inviteList').innerHTML = '';
    if (canManage) {
      const { data: invites, error } = await supabaseClient.from('space_invites')
        .select('id,invited_email,created_at,expires_at,accepted_at,revoked_at')
        .eq('space_id', space.id).order('created_at', { ascending: false });
      if (error) throw error;
      if (activeSpace?.id !== space.id) return;
      $('#inviteList').innerHTML = invites.length ? invites.map((invite) => {
        const status = invite.accepted_at ? 'Đã tham gia' : invite.revoked_at ? 'Đã thu hồi' : Date.parse(invite.expires_at) <= Date.now() ? 'Đã hết hạn' : 'Đang chờ';
        const revoke = status === 'Đang chờ' ? `<button type="button" data-revoke-invite="${escapeHtml(invite.id)}">Thu hồi</button>` : '';
        return `<div class="member-row"><span>${escapeHtml(invite.invited_email || 'Liên kết chia sẻ')}</span><small>${status}</small>${revoke}</div>`;
      }).join('') : '<p class="hint">Chưa có lời mời.</p>';
    }
  }

  async function switchSpace(spaceId) {
    const generation = ++spaceSwitchGeneration;
    const nextSpace = spaces.find((space) => space.id === spaceId);
    if (!nextSpace) {
      if (switchingSpace) {
        switchingSpace = false;
        authLoading = false;
        renderConnection();
      }
      $('#activeSpaceSelect').value = activeSpace?.id || '';
      return;
    }
    if (nextSpace.id === activeSpace?.id) {
      if (switchingSpace) {
        switchingSpace = false;
        authLoading = false;
        setCloudStatus('');
        renderConnection();
      }
      $('#activeSpaceSelect').value = nextSpace.id;
      return;
    }
    switchingSpace = true;
    authLoading = true;
    setCloudStatus(`Đang tải không gian “${nextSpace.name}”…`);
    renderConnection();
    let operation = 'data';
    try {
      const loadedData = await withStartupTimeout(loadSpaceData(nextSpace.id, filter), operation);
      if (generation !== spaceSwitchGeneration) return;
      activeSpace = nextSpace;
      data = loadedData;
      sessionStorage.setItem('dong-tien-active-space', nextSpace.id);
      $('#activeSpaceSelect').value = nextSpace.id;
      switchingSpace = false;
      authLoading = false;
      renderConnection();
      renderAll();
      setCloudStatus('');
      operation = 'family';
      try {
        await withStartupTimeout(renderFamilyManagement(), operation);
      } catch (error) {
        if (generation !== spaceSwitchGeneration) return;
        setCloudStatus(startupErrorMessage(operation, error), true);
      }
    } catch (error) {
      if (generation !== spaceSwitchGeneration) return;
      switchingSpace = false;
      authLoading = false;
      $('#activeSpaceSelect').value = activeSpace?.id || '';
      renderConnection();
      renderAll();
      setCloudStatus(startupErrorMessage(operation, error), true);
    }
  }

  async function refreshSpaces(nextSpaceId) {
    const generation = ++authGeneration;
    authLoading = true;
    activeSpace = null;
    data = emptyData();
    renderConnection();
    renderAll();
    let operation = 'spaces';
    try {
      if (!await withStartupTimeout(loadSpaces(generation), operation)) return false;
      activeSpace = spaces.find((space) => space.id === nextSpaceId) || spaces.find((space) => space.kind === 'personal') || spaces[0];
      if (!activeSpace) throw new Error('Không tìm thấy không gian tài chính.');
      $('#activeSpaceSelect').value = activeSpace.id;
      operation = 'data';
      const loadedData = await withStartupTimeout(loadSpaceData(activeSpace.id, filter), operation);
      if (generation !== authGeneration) return;
      data = loadedData;
      sessionStorage.setItem('dong-tien-active-space', activeSpace.id);
      authLoading = false;
      renderConnection();
      renderAll();
      operation = 'family';
      await withStartupTimeout(renderFamilyManagement(), operation);
      return true;
    } catch (error) {
      if (generation !== authGeneration) return;
      if (nextSpaceId) sessionStorage.setItem('dong-tien-active-space', nextSpaceId);
      failAuthStartup(operation, error, generation);
      return false;
    }
  }

  const validPages = new Set(['overview', 'transactions', 'assets', 'analysis']);
  function navigate(page, { history = true, scroll = true } = {}) {
    const target = validPages.has(page) ? page : 'overview';
    if (history && new URLSearchParams(window.location.search).get('page') !== target) {
      const url = new URL(window.location.href);
      url.searchParams.set('page', target);
      window.history.pushState({ financePage: target }, '', url);
    }
    $$('.page').forEach((item) => item.classList.toggle('active', item.dataset.page === target));
    $$('[data-nav]').forEach((item) => {
      const active = item.dataset.nav === target;
      item.classList.toggle('active', active);
      if (active) item.setAttribute?.('aria-current', 'page');
      else item.removeAttribute?.('aria-current');
    });
    if (scroll) window.scrollTo({ top: 0 });
  }

  const purposeOptions = {
    expense: [['none', 'Chi tiêu thông thường'], ['asset', 'Mua / nạp thêm vào tài sản'], ['debt', 'Trả nợ']],
    income: [['none', 'Thu nhập thông thường'], ['asset', 'Bán / rút từ tài sản'], ['debt', 'Vay / nhận tiền vay']],
  };
  const accountKey = (account) => (account ? `${account.kind}:${account.id}` : '');
  const parseAccountKey = (value) => {
    const separator = String(value || '').indexOf(':');
    return separator > 0 ? { kind: value.slice(0, separator), id: value.slice(separator + 1) } : null;
  };
  const findAccount = (account) => (account
    ? (account.kind === 'asset' ? data.assets : data.debts).find((item) => item.id === account.id) || null
    : null);
  const accountBalance = (account) => {
    const found = findAccount(account);
    return found ? (account.kind === 'asset' ? found.value : found.amount) : null;
  };

  function accountOptions(kinds, selected, emptyLabel) {
    const groups = [['asset', 'Tài sản', data.assets], ['liability', 'Khoản phải trả', data.debts]]
      .filter(([kind]) => kinds.includes(kind));
    let html = `<option value="">${escapeHtml(emptyLabel)}</option>`;
    for (const [kind, label, items] of groups) {
      const options = items.map((item) => `<option value="${kind}:${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${formatMoney(kind === 'asset' ? item.value : item.amount)}</option>`);
      if (selected?.kind === kind && selected.id && !items.some((item) => item.id === selected.id)) {
        options.push(`<option value="${kind}:${escapeHtml(selected.id)}">${escapeHtml(selected.name || 'Tài khoản đã ẩn')}</option>`);
      }
      if (options.length) html += `<optgroup label="${label}">${options.join('')}</optgroup>`;
    }
    return html;
  }

  function readTransactionFields() {
    const isTransfer = transactionType === 'transfer';
    const purpose = isTransfer ? 'transfer' : ($('#purposeInput').value || 'none');
    const expectedKind = purpose === 'debt' ? 'liability' : 'asset';
    const purposeAccount = parseAccountKey($('#purposeAccountSelect').value);
    return {
      source: parseAccountKey($('#transactionAccountSelect').value),
      purpose,
      purposeAccount: purpose !== 'none' && purposeAccount?.kind === expectedKind ? purposeAccount : null,
    };
  }

  function renderTransactionFields({ source = null, purpose = 'none', purposeAccount = null } = {}) {
    const isTransfer = transactionType === 'transfer';
    const isExpense = transactionType === 'expense';
    $('#categoryLabel').hidden = isTransfer;
    $('#purposeLabel').hidden = isTransfer;
    $('#transactionAccountLabelText').textContent = isTransfer ? 'CHUYỂN TỪ' : isExpense ? 'TRỪ TỪ TÀI KHOẢN' : 'NHẬN VÀO TÀI KHOẢN';
    const sourceKinds = isTransfer ? ['asset'] : ['asset', 'liability'];
    const validSource = source && sourceKinds.includes(source.kind) ? source : null;
    $('#transactionAccountSelect').innerHTML = accountOptions(sourceKinds, validSource, isTransfer ? 'Chọn tài sản chuyển đi' : 'Không cập nhật số dư');
    $('#transactionAccountSelect').value = accountKey(validSource);
    const activePurpose = isTransfer ? 'transfer' : (purposeOptions[transactionType].some(([value]) => value === purpose) ? purpose : 'none');
    if (!isTransfer) {
      $('#purposeInput').innerHTML = purposeOptions[transactionType]
        .map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`).join('');
      $('#purposeInput').value = activePurpose;
    }
    $('#purposeAccountLabel').hidden = activePurpose === 'none';
    if (activePurpose !== 'none') {
      const kind = activePurpose === 'debt' ? 'liability' : 'asset';
      $('#purposeAccountLabelText').textContent = activePurpose === 'transfer' ? 'CHUYỂN ĐẾN'
        : activePurpose === 'asset' ? (isExpense ? 'TÀI SẢN ĐƯỢC MUA / NẠP THÊM' : 'TÀI SẢN ĐƯỢC BÁN / RÚT')
          : (isExpense ? 'KHOẢN NỢ ĐƯỢC TRẢ' : 'KHOẢN VAY');
      const selected = purposeAccount?.kind === kind ? purposeAccount : null;
      $('#purposeAccountSelect').innerHTML = accountOptions([kind], selected, kind === 'asset' ? 'Chọn tài sản' : 'Chọn khoản phải trả');
      $('#purposeAccountSelect').value = accountKey(selected);
    } else {
      $('#purposeAccountSelect').innerHTML = '';
      $('#purposeAccountSelect').value = '';
    }
    updateTransactionPreview();
  }

  function pendingTransactionLinks() {
    const fields = readTransactionFields();
    if (transactionType === 'transfer') {
      if (fields.source && fields.purposeAccount && fields.source.id === fields.purposeAccount.id) {
        throw new Error('Tài sản chuyển đi và tài sản nhận phải khác nhau.');
      }
      return {
        linkedAssetId: fields.source?.id || null, balanceEffect: fields.source ? 'decrease' : null,
        linkedAssetId2: fields.purposeAccount?.id || null, balanceEffect2: fields.purposeAccount ? 'increase' : null,
      };
    }
    return buildBalanceLinks({
      type: transactionType, source: fields.source,
      purpose: fields.purpose, purposeId: fields.purposeAccount?.id || null,
    });
  }

  function updateTransactionPreview() {
    const help = $('#transactionHelp');
    const parsedAmount = parseMoneyInput($('#amountInput').value);
    const amount = Number.isSafeInteger(parsedAmount) ? parsedAmount : 0;
    let legs = [];
    try {
      legs = transactionLegs(pendingTransactionLinks());
    } catch (error) {
      help.textContent = error.message;
      return;
    }
    if (!legs.length) {
      help.textContent = transactionType === 'transfer'
        ? 'Chọn tài sản chuyển đi và tài sản nhận. Chuyển khoản không tính vào thu nhập hay chi tiêu.'
        : 'Không liên kết tài khoản: giao dịch chỉ được ghi vào thu chi, số dư tài sản và nợ giữ nguyên.';
      return;
    }
    help.innerHTML = 'Số dư sẽ tự cập nhật: ' + legs.map((leg) => {
      const account = findAccount(leg);
      const improvesNetWorth = (leg.kind === 'asset') === (leg.effect === 'increase');
      const sign = leg.effect === 'increase' ? '+' : '−';
      const prefix = leg.kind === 'liability' ? 'dư nợ ' : '';
      return `<b>${escapeHtml(account?.name || 'Tài khoản đã ẩn')}</b> <span class="${improvesNetWorth ? 'up' : 'down'}">${prefix}${sign}${formatMoney(amount)}</span>`;
    }).join(' · ');
  }

  function assertSufficientBalances(links, amount) {
    const signed = (leg, value) => (leg.effect === 'increase' ? value : -value);
    const previousLegs = editingItem && formMode === 'transaction' ? transactionLegs(editingItem) : [];
    for (const leg of transactionLegs(links)) {
      const balance = accountBalance(leg);
      if (balance == null || leg.effect !== 'decrease') continue;
      const restored = balance - previousLegs
        .filter((previous) => previous.kind === leg.kind && previous.id === leg.id)
        .reduce((sum, previous) => sum + signed(previous, editingItem.amount), 0);
      if (restored - amount >= 0) continue;
      const name = findAccount(leg).name;
      throw new Error(leg.kind === 'asset'
        ? `“${name}” chỉ còn ${formatMoney(restored)}, không đủ để giảm ${formatMoney(amount)}. Nếu giá trị thực tế đã tăng (ví dụ giá cổ phiếu), hãy bấm Sửa tài sản để cập nhật số dư trước.`
        : `Dư nợ “${name}” chỉ còn ${formatMoney(restored)}, không thể trả ${formatMoney(amount)}.`);
    }
  }

  function inviteErrorText(error) {
    const message = String(error?.message || '');
    if (/Verify your email/.test(message)) return 'email của bạn chưa được xác minh. Hãy xác nhận email (hoặc đăng nhập bằng Google) rồi mở lại link mời.';
    if (/different email/.test(message)) return 'lời mời này gửi cho một email khác. Hãy đăng nhập đúng email được mời.';
    if (/Invalid invitation token/.test(message)) return 'link mời bị thiếu ký tự. Hãy sao chép lại toàn bộ link, gồm cả phần sau dấu #.';
    if (/invalid, expired, or already used/.test(message)) return 'link mời đã được dùng, đã hết hạn hoặc bị thu hồi. Hãy nhờ chủ không gian tạo link mới.';
    if (/Authentication required/.test(message)) return 'bạn cần đăng nhập trước.';
    return message || 'lỗi không xác định.';
  }

  function friendlyError(error) {
    const message = String(error?.message || error || '');
    if (/Family spaces are read-only/.test(message)) return 'Không gian gia đình chỉ để xem. Hãy ghi ở không gian cá nhân của bạn.';
    if (error?.code === 'PGRST202' && error?.rpcName === 'remove_space_account') {
      return 'Database chưa có hàm xóa tài khoản. Hãy chạy migration 20261204000000_hard_delete_and_adjustment_audit.sql trên Supabase.';
    }
    if (error?.code === 'PGRST202' && ['list_shareable_accounts', 'set_account_share'].includes(error?.rpcName)) {
      return 'Database chưa có tính năng chia sẻ tài khoản. Hãy chạy migration 20261201000000_shared_accounts.sql trên Supabase.';
    }
    if (error?.code === 'PGRST202' && error?.rpcName === 'list_account_ledger') {
      return 'Database chưa có lịch sử theo tài khoản. Hãy chạy migration 20261228000000_reversal_log_and_ledger.sql trên Supabase.';
    }
    if (/Linked account must belong to the transaction space|belongs to another space/.test(message)) {
      return 'Tài khoản này không còn được chia sẻ vào không gian hiện tại.';
    }
    if (/Only accounts in your personal space can be shared/.test(message)) return 'Chỉ chia sẻ được tài khoản trong không gian cá nhân của bạn.';
    if (/Only the account owner or a space manager/.test(message)) return 'Chỉ chủ tài khoản hoặc quản trị viên mới bỏ chia sẻ được.';
    if (/Archived accounts cannot be shared/.test(message)) return 'Tài khoản đã lưu trữ không thể chia sẻ.';
    if (/assets_value_check/.test(message)) return 'Số dư tài sản không thể âm.';
    if (/debts_amount_check/.test(message)) return 'Dư nợ không thể âm.';
    if (/transactions_balance_link_check/.test(message)) return 'Tổ hợp tài khoản này chưa được hỗ trợ.';
    return message;
  }

  function setTransferTabVisible(visible) {
    $('[data-type="transfer"]').hidden = !visible;
    $('#transactionTypeGroup').classList.toggle('segment-3', visible);
  }

  function openForm(mode, event) {
    if (isReadOnlySpace()) { setCloudStatus('Không gian gia đình chỉ để xem. Hãy ghi ở không gian cá nhân của bạn.', true); return; }
    modalTrigger = event?.currentTarget || document.activeElement;
    editingItem = null;
    formMode = mode;
    transactionType = 'expense';
    $$('[data-type]').forEach((button) => { button.hidden = false; button.classList.toggle('active', button.dataset.type === transactionType); });
    setTransferTabVisible(true);
    $('#formTitle').textContent = mode === 'transaction' ? 'Ghi giao dịch' : mode === 'asset' ? 'Thêm tài sản' : 'Thêm khoản nợ';
    $('#transactionTypeGroup').hidden = mode !== 'transaction';
    $('#transactionFields').hidden = mode !== 'transaction';
    $('#assetFields').hidden = mode !== 'asset';
    $('#debtFields').hidden = mode !== 'debt';
    $('#amountLabelText').textContent = mode === 'transaction' ? 'SỐ TIỀN' : 'SỐ DƯ ĐẦU KỲ';
    $('#amountInput').required = mode === 'transaction';
    $('#transactionDateInput').value = mode === 'transaction' ? localDateInputValue(new Date()) : '';
    $('#transactionDateInput').required = mode === 'transaction';
    $('#accountFormHelp').hidden = mode === 'transaction';
    $('#accountFormHelp').textContent = 'Có thể để trống hoặc 0 ₫ nếu chưa có số dư. Giao dịch liên kết sẽ tự cập nhật số dư; thay đổi thủ công được ghi riêng trong nhật ký điều chỉnh.';
    $('#amountInput').value = '';
    $('#nameInput').value = '';
    $('#debtNameInput').value = '';
    $('#noteInput').value = '';
    $('#dueDateInput').value = '';
    $('#formError').hidden = true;
    $('#financeForm .submit').textContent = 'Lưu khoản mục →';
    updateAccountTypeOptions();
    updateCategories();
    renderTransactionFields();
    $('#formModal').hidden = false;
    $('#amountInput').focus();
  }

  function editItem(kind, id) {
    if (isReadOnlySpace()) return;
    const collection = kind === 'transaction' ? data.transactions : kind === 'asset' ? data.assets : data.debts;
    const item = collection.find((entry) => entry.id === id)
      || (kind === 'transaction' ? ledger.rows.find((row) => row.transaction?.id === id)?.transaction : null);
    if (!item) return;
    openForm(kind);
    editingItem = item;
    updateAccountTypeOptions();
    $('#formTitle').textContent = kind === 'transaction' ? 'Sửa giao dịch' : kind === 'asset' ? 'Sửa tài sản' : 'Sửa khoản nợ';
    $('#amountInput').value = String(kind === 'asset' ? item.value : item.amount);
    formatMoneyInput($('#amountInput'));
    if (kind === 'transaction') {
      transactionType = item.type;
      $('#transactionDateInput').value = localDateInputValue(item.date);
      const editingTransfer = item.type === 'transfer';
      setTransferTabVisible(editingTransfer);
      $$('[data-type]').forEach((button) => {
        button.classList.toggle('active', button.dataset.type === transactionType);
        if (editingTransfer) button.hidden = button.dataset.type !== 'transfer';
      });
      if (editingTransfer) $('#transactionTypeGroup').classList.remove('segment-3');
      updateCategories();
      $('#categoryInput').value = item.category;
      $('#noteInput').value = item.note || '';
      const state = transactionFormState(item);
      const legs = transactionLegs(item);
      const withName = (account) => account && {
        ...account, name: legs.find((leg) => leg.kind === account.kind && leg.id === account.id)?.name,
      };
      renderTransactionFields({
        source: withName(state.source),
        purpose: state.purpose,
        purposeAccount: state.purposeId
          ? withName({ kind: state.purpose === 'asset' ? 'asset' : 'liability', id: state.purposeId })
          : null,
      });
    } else {
      $('#amountLabelText').textContent = kind === 'asset' ? 'SỐ DƯ HIỆN TẠI' : 'DƯ NỢ HIỆN TẠI';
      $('#accountFormHelp').textContent = 'Nếu đổi số dư, phần chênh lệch chỉ được lưu trong nhật ký điều chỉnh riêng, không xuất hiện trong biến động giao dịch.';
      if (kind === 'asset') {
        $('#nameInput').value = item.name;
        $('#assetKindInput').value = item.accountTypeId;
      } else {
        $('#debtNameInput').value = item.name;
        $('#debtKindInput').value = item.accountTypeId;
        $('#dueDateInput').value = item.dueDate || '';
      }
    }
    $('#financeForm .submit').textContent = 'Lưu thay đổi →';
  }

  function updateCategories() {
    const categories = data.categories.filter((item) => item.type === transactionType && !item.is_archived);
    const currentCategory = editingItem?.type === transactionType ? editingItem.category : null;
    if (currentCategory && !categories.some((item) => item.label === currentCategory)) {
      categories.push({ label: currentCategory });
    }
    $('#categoryInput').innerHTML = categories.map((item) => `<option value="${escapeHtml(item.label)}">${escapeHtml(item.label)}</option>`).join('');
  }

  function updateAccountTypeOptions() {
    const renderTypes = (kind, selectedId) => data.financeTypes
      .filter((item) => item.account_kind === kind && (!item.is_archived || item.id === selectedId))
      .map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)}${item.is_archived ? ' · Đã lưu trữ' : ''}</option>`)
      .join('');
    $('#assetKindInput').innerHTML = renderTypes('asset', editingItem?.accountTypeId);
    $('#debtKindInput').innerHTML = renderTypes('liability', editingItem?.accountTypeId);
    if (!editingItem && $('#assetKindInput').options.length) {
      const liquidType = data.financeTypes.find((item) => item.account_kind === 'asset' && item.is_liquid && !item.is_archived);
      $('#assetKindInput').value = liquidType?.id || $('#assetKindInput').options[0].value;
    }
    if (!editingItem && $('#debtKindInput').options.length) $('#debtKindInput').value = $('#debtKindInput').options[0].value;
  }


  function restoreModalFocus() {
    if (modalTrigger?.isConnected) modalTrigger.focus();
    modalTrigger = null;
  }

  function openSettings(event) {
    modalTrigger = event?.currentTarget || document.activeElement;
    renderConnection();
    $('#settingsModal').hidden = false;
    $('[data-settings-tab].active').focus();
  }

  function closeSettings() {
    $('#settingsModal').hidden = true;
    restoreModalFocus();
  }

  function closeForm() {
    $('#formModal').hidden = true;
    restoreModalFocus();
  }

  function visibleDialog() {
    if (!$('#formModal').hidden) return $('#financeForm');
    if (!$('#settingsModal').hidden) return $('.settings-panel');
    return null;
  }

  document.addEventListener('keydown', (event) => {
    const dialog = visibleDialog();
    if (!dialog) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (dialog.id === 'financeForm') closeForm();
      else closeSettings();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...dialog.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )].filter((element) => !element.closest('[hidden]'));
    if (!focusable.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  });

  async function deleteBy(id, kind) {
    if (!hasCloudSession()) return;
    if (kind === 'transaction') {
      if (!confirm('Xóa vĩnh viễn giao dịch này và các biến động số dư liên quan? Số dư tài khoản liên kết sẽ được hoàn lại. Thao tác này không thể hoàn tác.')) return;
      try {
        const { error } = await supabaseClient.from('transactions').delete().eq('id', id).eq('space_id', activeSpace.id);
        if (error) throw error;
        data = await loadSpaceData(activeSpace.id, filter);
        renderAll();
      } catch (error) {
        setCloudStatus(`Không thể xóa giao dịch: ${friendlyError(error)}`, true);
      }
      return;
    }
    const isAsset = kind === 'asset';
    const label = isAsset ? 'tài sản' : 'khoản phải trả';
    const account = (isAsset ? data.assets : data.debts).find((item) => item.id === id);
    if (!confirm(`Xóa vĩnh viễn ${label} “${account?.name || ''}” và toàn bộ lịch sử số dư của tài khoản? Giao dịch liên quan vẫn được giữ để bảo toàn thu chi nhưng sẽ bị bỏ liên kết với tài khoản này. Thao tác này không thể hoàn tác.`)) return;
    try {
      const { error } = await rpcWithName('remove_space_account', {
        p_space_id: activeSpace.id, p_account_kind: isAsset ? 'asset' : 'liability', p_account_id: id,
      });
      if (error) throw error;
      data = await loadSpaceData(activeSpace.id, filter);
      renderAll();
      setCloudStatus(`Đã xóa vĩnh viễn ${label} “${account?.name || ''}” và lịch sử số dư của tài khoản.`);
    } catch (error) {
      setCloudStatus(`Không thể xóa ${label}: ${friendlyError(error)}`, true);
    }
  }

  $$('[data-nav]').forEach((button) => button.addEventListener('click', (event) => { event.preventDefault(); navigate(button.dataset.nav); }));
  $$('[data-open-form]').forEach((button) => button.addEventListener('click', (event) => openForm(button.dataset.openForm, event)));
  $('#activeSpaceSelect').addEventListener('change', (event) => { void switchSpace(event.target.value); });
  $$('[data-close-form]').forEach((button) => button.addEventListener('click', closeForm));
  $$('[data-open-settings]').forEach((button) => button.addEventListener('click', openSettings));
  $$('[data-close-settings]').forEach((button) => button.addEventListener('click', closeSettings));
  window.addEventListener?.('popstate', () => {
    navigate(new URLSearchParams(window.location.search).get('page') || 'overview', { history: false });
  });
  $$('[data-filter]').forEach((button) => button.addEventListener('click', async () => {
    filter = button.dataset.filter;
    $$('[data-filter]').forEach((item) => item.classList.toggle('active', item === button));
    try { await reloadTransactions(); }
    catch (error) { setCloudStatus(`Không thể tải giao dịch: ${error.message}`, true); }
  }));
  $$('[data-type]').forEach((button) => button.addEventListener('click', () => {
    const fields = readTransactionFields();
    transactionType = button.dataset.type;
    $$('[data-type]').forEach((item) => item.classList.toggle('active', item === button));
    updateCategories();
    renderTransactionFields(fields);
  }));
  $('#purposeInput').addEventListener('change', () => renderTransactionFields(readTransactionFields()));
  $('#transactionAccountSelect').addEventListener('change', updateTransactionPreview);
  $('#purposeAccountSelect').addEventListener('change', updateTransactionPreview);
  $('#amountInput').addEventListener('input', (event) => {
    formatMoneyInput(event.currentTarget);
    if (formMode === 'transaction') updateTransactionPreview();
  });
  $('#ledgerAccount').addEventListener('change', (event) => { void loadLedger(event.target.value); });
  $('#assetPeriodInput').addEventListener('change', () => { void loadPeriodSummary(); });
  $('#analysisPeriodInput').addEventListener('change', async () => {
    if (!activeSpace) return;
    try {
      data = await loadSpaceData(activeSpace.id, filter);
      renderAll();
    } catch (error) {
      setCloudStatus(`Không thể tải báo cáo: ${friendlyError(error)}`, true);
    }
  });
  $('#openAssetList').addEventListener('click', () => {
    accountListKind = 'asset';
    renderAccountList();
    $('#accountListDialog').showModal();
  });
  $('#openDebtList').addEventListener('click', () => {
    accountListKind = 'liability';
    renderAccountList();
    $('#accountListDialog').showModal();
  });
  $('#closeAccountList').addEventListener('click', () => $('#accountListDialog').close());
  $('#financeTypeKindInput').addEventListener('change', () => {
    $('#financeTypeLiquidInput').disabled = $('#financeTypeKindInput').value === 'liability';
    if ($('#financeTypeLiquidInput').disabled) $('#financeTypeLiquidInput').checked = false;
  });
  $('#loadMoreTransactions').addEventListener('click', async () => {
    if (ledger.key) {
      if (ledger.hasMore && !ledger.loading) await loadLedger(ledger.key, { append: true });
      return;
    }
    if (!activeSpace || !data.transactionCursor || !data.hasMoreTransactions) return;
    $('#loadMoreTransactions').disabled = true;
    try {
      const page = await fetchVisibleTransactionPage(activeSpace.id, data.transactionCursor, filter);
      data.transactions.push(...page.transactions);
      data.hasMoreTransactions = page.hasMore;
      data.transactionCursor = page.cursor;
      renderTransactions();
    } catch (error) {
      setCloudStatus(`Không thể tải thêm giao dịch: ${error.message}`, true);
    } finally {
      $('#loadMoreTransactions').disabled = false;
    }
  });

  async function loadMoreAccounts(kind) {
    const isAsset = kind === 'asset';
    const cursor = isAsset ? data.assetCursor : data.debtCursor;
    const more = isAsset ? data.hasMoreAssets : data.hasMoreDebts;
    if (!activeSpace || !cursor || !more) return;
    const button = $('#loadMoreAccountList');
    button.disabled = true;
    try {
      const page = await fetchAccountPage(activeSpace.id, kind, cursor);
      if (isAsset) {
        data.assets.push(...page.items);
        data.hasMoreAssets = page.hasMore;
        data.assetCursor = page.cursor;
      } else {
        data.debts.push(...page.items);
        data.hasMoreDebts = page.hasMore;
        data.debtCursor = page.cursor;
      }
      renderAssets();
    } catch (error) {
      setCloudStatus(`Không thể tải thêm khoản mục: ${error.message}`, true);
    } finally {
      button.disabled = false;
    }
  }
  $('#loadMoreAccountList').addEventListener('click', () => void loadMoreAccounts(accountListKind));

  $('#categoryForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('#categoryError').hidden = true;
    try {
      const label = $('#categoryNameInput').value.trim();
      const { data: id, error } = await supabaseClient.rpc('create_transaction_category', {
        p_space_id: activeSpace.id,
        p_type: $('#categoryTypeInput').value,
        p_label: label,
      });
      if (error) throw error;
      data.categories.push({ id, type: $('#categoryTypeInput').value, label, is_archived: false });
      $('#categoryNameInput').value = '';
      updateCategories();
      renderCategoryManager();
    } catch (error) {
      $('#categoryError').textContent = `Không thể thêm danh mục: ${error.message}`;
      $('#categoryError').hidden = false;
    }
  });

  $('#financeTypeForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('#financeTypeError').hidden = true;
    try {
      const kind = $('#financeTypeKindInput').value;
      const label = validateFinanceTypeLabel(kind, $('#financeTypeLabelInput').value);
      const isLiquid = kind === 'asset' && $('#financeTypeLiquidInput').checked;
      const { data: id, error } = await supabaseClient.rpc('create_space_finance_type', {
        p_space_id: activeSpace.id, p_account_kind: kind, p_label: label, p_is_liquid: isLiquid,
      });
      if (error) throw error;
      data.financeTypes.push({ id, account_kind: kind, code: `custom-${id}`, label, is_liquid: isLiquid, is_archived: false });
      $('#financeTypeLabelInput').value = '';
      $('#financeTypeLiquidInput').checked = false;
      updateAccountTypeOptions();
      renderFinanceTypeManager();
    } catch (error) {
      $('#financeTypeError').textContent = `Không thể thêm loại tài khoản: ${error.message}`;
      $('#financeTypeError').hidden = false;
    }
  });

  document.addEventListener('click', (event) => {
    const accountHistoryButton = event.target.closest('[data-account-history-kind]');
    const edit = event.target.closest('[data-edit-kind]');
    const saveCategory = event.target.closest('[data-save-category]');
    const saveFinanceType = event.target.closest('[data-save-finance-type]');
    const transaction = event.target.closest('[data-delete-transaction]');
    const asset = event.target.closest('[data-delete-asset]');
    const debt = event.target.closest('[data-delete-debt]');
    const removeMember = event.target.closest('[data-remove-member]');
    const changeRole = event.target.closest('[data-member-role]');
    const revokeInvite = event.target.closest('[data-revoke-invite]');
    const removeCategory = event.target.closest('[data-remove-category]');
    const removeFinanceType = event.target.closest('[data-remove-finance-type]');
    if (accountHistoryButton) {
      const { accountHistoryKind: kind, accountHistoryId: id } = accountHistoryButton.dataset;
      $('#accountListDialog').close();
      navigate('transactions');
      void loadLedger(`${kind}:${id}`);
    } else if (edit) {
      if (edit.closest('#accountListDialog')) $('#accountListDialog').close();
      editItem(edit.dataset.editKind, edit.dataset.editId);
    }
    else if (saveCategory) void (async () => {
      $('#categoryError').hidden = true;
      try {
        const category = data.categories.find((item) => item.id === saveCategory.dataset.saveCategory);
        const row = saveCategory.closest('.member-row');
        const label = row.querySelector('[data-category-label]').value.trim();
        const type = row.querySelector('[data-category-type]').value;
        const { error } = await supabaseClient.rpc('rename_transaction_category', {
          p_space_id: activeSpace.id, p_category_id: category.id, p_type: type, p_label: label,
        });
        if (error) throw error;
        category.label = label;
        category.type = type;
        updateCategories();
        renderCategoryManager();
      } catch (error) {
        $('#categoryError').textContent = `Không thể cập nhật danh mục: ${error.message}`;
        $('#categoryError').hidden = false;
      }
    })();
    else if (saveFinanceType) void (async () => {
      $('#financeTypeError').hidden = true;
      try {
        const financeType = data.financeTypes.find((item) => item.id === saveFinanceType.dataset.saveFinanceType);
        if (!financeType) throw new Error('Không tìm thấy loại tài khoản cần cập nhật. Tải lại trang và thử lại.');
        const label = validateFinanceTypeLabel(
          financeType.account_kind,
          saveFinanceType.closest('.member-row').querySelector('[data-finance-type-label]').value,
          financeType.id,
        );
        const { error } = await supabaseClient.rpc('rename_space_finance_type', {
          p_space_id: activeSpace.id, p_type_id: financeType.id, p_label: label,
        });
        if (error) throw error;
        financeType.label = label;
        data.assets.forEach((asset) => {
          if (asset.accountTypeId === financeType.id) asset.account_type_label = label;
        });
        data.debts.forEach((debt) => {
          if (debt.accountTypeId === financeType.id) debt.account_type_label = label;
        });
        data.liquidAssets.forEach((asset) => {
          if (asset.account_type_id === financeType.id) asset.account_type_label = label;
        });
        updateAccountTypeOptions();
        renderFinanceTypeManager();
        renderAll();
      } catch (error) {
        $('#financeTypeError').textContent = `Không thể cập nhật loại tài khoản: ${error.message}`;
        $('#financeTypeError').hidden = false;
      }
    })();
    else if (transaction) void deleteBy(transaction.dataset.deleteTransaction, 'transaction');
    else if (asset) void deleteBy(asset.dataset.deleteAsset, 'asset');
    else if (debt) void deleteBy(debt.dataset.deleteDebt, 'debt');
    else if (removeCategory) void (async () => {
      if (!confirm('Xóa danh mục này? Nếu đã được dùng, danh mục sẽ được lưu trữ để giữ nguyên lịch sử.')) return;
      $('#categoryError').hidden = true;
      try {
        const categoryId = removeCategory.dataset.removeCategory;
        const { data: result, error } = await supabaseClient.rpc('remove_transaction_category', {
          p_space_id: activeSpace.id,
          p_category_id: categoryId,
        });
        if (error) throw error;
        if (!['deleted', 'archived'].includes(result)) throw new Error('Máy chủ trả về trạng thái xóa không hợp lệ.');
        const category = data.categories.find((item) => item.id === categoryId);
        if (result === 'deleted') data.categories = data.categories.filter((item) => item.id !== categoryId);
        else if (category) category.is_archived = true;
        updateCategories();
        renderCategoryManager();
        setCloudStatus(result === 'deleted' ? 'Đã xóa danh mục chưa sử dụng.' : 'Danh mục đã được lưu trữ để giữ lịch sử giao dịch.');
      } catch (error) {
        $('#categoryError').textContent = `Không thể xóa danh mục: ${error.message}`;
        $('#categoryError').hidden = false;
      }
    })();
    else if (removeFinanceType) void (async () => {
      if (!confirm('Xóa loại tài khoản này? Nếu đang được tài sản hoặc khoản nợ sử dụng, loại sẽ được lưu trữ để giữ nguyên lịch sử.')) return;
      $('#financeTypeError').hidden = true;
      try {
        const typeId = removeFinanceType.dataset.removeFinanceType;
        const { data: result, error } = await supabaseClient.rpc('remove_space_finance_type', {
          p_space_id: activeSpace.id, p_type_id: typeId,
        });
        if (error) throw error;
        if (!['deleted', 'archived'].includes(result)) throw new Error('Máy chủ trả về trạng thái xóa không hợp lệ.');
        const financeType = data.financeTypes.find((item) => item.id === typeId);
        if (result === 'deleted') data.financeTypes = data.financeTypes.filter((item) => item.id !== typeId);
        else if (financeType) financeType.is_archived = true;
        updateAccountTypeOptions();
        renderFinanceTypeManager();
        setCloudStatus(result === 'deleted' ? 'Đã xóa loại tài khoản chưa sử dụng.' : 'Loại tài khoản đã được lưu trữ để giữ các khoản mục hiện có.');
      } catch (error) {
        $('#financeTypeError').textContent = `Không thể xóa loại tài khoản: ${error.message}`;
        $('#financeTypeError').hidden = false;
      }
    })();
    else if (removeMember) void (async () => {
      try {
        const { error } = await supabaseClient.rpc('remove_space_member', { p_space_id: activeSpace.id, p_user_id: removeMember.dataset.removeMember });
        if (error) throw error;
        await renderFamilyManagement();
      } catch (error) { $('#familyError').textContent = `Không thể gỡ thành viên: ${error.message}`; $('#familyError').hidden = false; }
    })();
    else if (changeRole) void (async () => {
      try {
        const { error } = await supabaseClient.rpc('set_space_member_role', { p_space_id: activeSpace.id, p_user_id: changeRole.dataset.memberRole, p_role: changeRole.dataset.roleNext });
        if (error) throw error;
        await renderFamilyManagement();
      } catch (error) { $('#familyError').textContent = `Không thể thay đổi quyền: ${error.message}`; $('#familyError').hidden = false; }
    })();
    else if (revokeInvite) void (async () => {
      try {
        const { error } = await supabaseClient.rpc('revoke_space_invite', { p_invite_id: revokeInvite.dataset.revokeInvite, p_token: null });
        if (error) throw error;
        await renderFamilyManagement();
      } catch (error) { $('#inviteError').textContent = `Không thể thu hồi lời mời: ${error.message}`; $('#inviteError').hidden = false; }
    })();
  });
  document.addEventListener('change', (event) => {
    const share = event.target.closest('[data-share-account]');
    if (!share) return;
    void (async () => {
      $('#shareError').hidden = true;
      share.disabled = true;
      try {
        const { error } = await rpcWithName('set_account_share', {
          p_space_id: activeSpace.id, p_account_kind: share.dataset.shareKind, p_account_id: share.dataset.shareAccount, p_shared: share.checked,
        });
        if (error) throw error;
        data = await loadSpaceData(activeSpace.id, filter);
        renderAll();
      } catch (error) {
        share.checked = !share.checked;
        $('#shareError').textContent = `Không thể cập nhật chia sẻ: ${friendlyError(error)}`;
        $('#shareError').hidden = false;
      } finally {
        share.disabled = false;
      }
    })();
  });
  document.addEventListener('change', (event) => {
    const toggle = event.target.closest('[data-finance-type-liquid]');
    if (!toggle) return;
    void (async () => {
      $('#financeTypeError').hidden = true;
      let saved = false;
      try {
        const { error } = await supabaseClient.rpc('set_space_finance_type_liquidity', {
          p_space_id: activeSpace.id, p_type_id: toggle.dataset.financeTypeLiquid, p_is_liquid: toggle.checked,
        });
        if (error) throw error;
        saved = true;
        const financeType = data.financeTypes.find((item) => item.id === toggle.dataset.financeTypeLiquid);
        if (financeType) financeType.is_liquid = toggle.checked;
        const period = reportPeriod();
        const [summary, liquidAssets] = await Promise.all([
          supabaseClient.rpc('get_space_financial_summary_v2', {
            p_space_id: activeSpace.id, p_month_start: period.start, p_month_end: period.end,
          }),
          fetchLiquidAssetPage(activeSpace.id, null),
        ]);
        if (summary.error) throw summary.error;
        const totals = financialObject(summary.data, 'liquidity_summary');
        data.summary.cash_value = optionalFinancialNumber(
          totals.cash_value ?? totals.liquid_assets_value,
          'cash_value',
          0,
        );
        data.summary.liquid_assets_value = optionalFinancialNumber(
          totals.liquid_assets_value,
          'liquid_assets_value',
          data.summary.cash_value,
        );
        data.liquidAssets = liquidAssets.items;
        data.hasMoreLiquidAssets = liquidAssets.hasMore;
        data.liquidAssetCursor = liquidAssets.cursor;
        data.assets.forEach((asset) => {
          asset.is_liquid = data.financeTypes.find((type) => type.id === asset.accountTypeId)?.is_liquid || false;
        });
        renderAll();
      } catch (error) {
        if (saved) {
          setCloudStatus(`Đã lưu thay đổi thanh khoản nhưng không thể làm mới tổng quan: ${error.message}`, true);
        } else {
          toggle.checked = !toggle.checked;
          $('#financeTypeError').textContent = `Không thể thay đổi tính thanh khoản: ${error.message}`;
          $('#financeTypeError').hidden = false;
        }
      }
    })();
  });
  document.addEventListener('contextmenu', (event) => {
    if (event.target.closest('[data-delete-transaction],[data-delete-asset],[data-delete-debt]')) event.preventDefault();
  });

  $('#financeForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const amount = parseMoneyInput($('#amountInput').value);
    const minimumAmount = formMode === 'transaction' ? 1 : 0;
    if (!Number.isSafeInteger(amount) || amount < minimumAmount) {
      $('#formError').textContent = Number.isFinite(amount) && !Number.isInteger(amount)
        ? 'Số tiền VND phải là số nguyên; hãy bỏ phần thập phân.'
        : minimumAmount ? 'Nhập số tiền hợp lệ lớn hơn 0.' : 'Nhập số dư hợp lệ (có thể bằng 0).';
      $('#formError').hidden = false;
      return;
    }
    try {
      let item;
      let table;
      let transactionDate = null;
      if (formMode === 'transaction') {
        transactionDate = transactionDateTimestamp($('#transactionDateInput').value);
        if (!transactionDate) throw new Error('Vui lòng chọn ngày giao dịch hợp lệ.');
        const links = pendingTransactionLinks();
        if (transactionType === 'transfer') {
          if (!links.linkedAssetId || !links.linkedAssetId2) throw new Error('Chọn tài sản chuyển đi và tài sản nhận.');
          assertSufficientBalances(links, amount);
          item = {
            id:editingItem?.id || makeId(), type:'transfer', amount, category:'Chuyển khoản',
            note:$('#noteInput').value.trim(), date:transactionDate, paymentMethod:editingItem?.paymentMethod || 'cash',
            expenseTarget:'none', ...links, balanceMovementType:'transfer', balanceMovementType2:'transfer',
          };
          table = 'transactions';
        } else {
          assertSufficientBalances(links, amount);
          item = {
            id:editingItem?.id || makeId(), type:transactionType, amount, category:$('#categoryInput').value,
            note:$('#noteInput').value.trim(), date:transactionDate,
            paymentMethod:editingItem?.paymentMethod || 'cash',
            ...links,
          };
          table = 'transactions';
        }
      } else if (formMode === 'asset') {
        const name = $('#nameInput').value.trim();
        if (!name) { $('#formError').textContent = 'Vui lòng nhập tên tài sản.'; $('#formError').hidden = false; return; }
        const accountType = data.financeTypes.find((type) => type.id === $('#assetKindInput').value);
        if (!accountType) throw new Error('Chọn một loại tài sản đang hoạt động.');
        item = { id:editingItem?.id || makeId(), name, kind:accountType.code, accountTypeId:accountType.id, value:amount };
        table = 'assets';
      } else if (formMode === 'debt') {
        const name = $('#debtNameInput').value.trim();
        if (!name) { $('#formError').textContent = 'Vui lòng nhập tên khoản nợ.'; $('#formError').hidden = false; return; }
        const accountType = data.financeTypes.find((type) => type.id === $('#debtKindInput').value);
        if (!accountType) throw new Error('Chọn một loại khoản phải trả đang hoạt động.');
        const dueDate = $('#dueDateInput').value;
        item = { id:editingItem?.id || makeId(), name, kind:accountType.code, accountTypeId:accountType.id, amount, ...(dueDate ? { dueDate } : {}) };
        table = 'debts';
      }
      if (!hasCloudSession()) throw new Error('Bạn cần đăng nhập trước khi lưu dữ liệu.');
      {
        const payload = table === 'transactions' ? transactionPayload(item) : table === 'assets' ? assetPayload(item) : debtPayload(item);
        if (editingItem) {
          item.id = editingItem.id;
          payload.id = item.id;
          delete payload.user_id;
          const { data: updated, error } = await supabaseClient.from(table).update(payload)
            .eq('id', item.id).eq('space_id', activeSpace.id).select('id').maybeSingle();
          if (error) throw error;
          if (!updated) throw new Error('Khoản mục không còn tồn tại trong không gian này.');
        } else {
          const { error } = await supabaseClient.from(table).insert(payload);
          if (error) throw error;
        }
      }
      data = await loadSpaceData(activeSpace.id, filter);
      editingItem = null;
      closeForm();
      renderAll();
      setCloudStatus('');
    } catch (error) {
      $('#formError').textContent = `Không thể lưu khoản mục: ${friendlyError(error)}`;
      $('#formError').hidden = false;
    }
  });

  $('#authForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const action = event.submitter?.dataset.authAction || 'signin';
    const email = $('#authEmail').value.trim();
    const password = $('#authPassword').value;
    $('#authError').hidden = true;
    try {
      const result = action === 'signup'
        ? await supabaseClient.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin + window.location.pathname } })
        : await supabaseClient.auth.signInWithPassword({ email, password });
      if (result.error) throw result.error;
      if (action === 'signup' && !result.data.session) {
        $('#authError').textContent = 'Tài khoản đã tạo. Kiểm tra email để xác nhận trước khi đăng nhập.';
        $('#authError').hidden = false;
      }
    } catch (error) {
      $('#authError').textContent = `Không thể xác thực: ${error.message}`;
      $('#authError').hidden = false;
    }
  });

  $('#signOutButton').addEventListener('click', async () => {
    const { error } = await supabaseClient.auth.signOut();
    if (error) setCloudStatus(`Không thể đăng xuất: ${error.message}`, true);
  });

  $('#googleSignIn').addEventListener('click', async () => {
    $('#authError').hidden = true;
    try {
      const { error } = await supabaseClient.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin + window.location.pathname },
      });
      if (error) throw error;
    } catch (error) {
      $('#authError').textContent = `Không thể đăng nhập bằng Google: ${error.message}`;
      $('#authError').hidden = false;
    }
  });

  $('#uploadLocalData').addEventListener('click', async () => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) { alert('Không tìm thấy dữ liệu đã lưu trên thiết bị này.'); return; }
      const localData = JSON.parse(raw);
      validateData(localData);
      const count = localData.transactions.length + localData.assets.length + localData.debts.length;
      if (!confirm(`Thay thế dữ liệu trong tài khoản Supabase bằng ${localData.transactions.length} giao dịch, ${localData.assets.length} tài sản và ${localData.debts.length} khoản nợ trên thiết bị này? Dữ liệu đám mây hiện tại sẽ bị thay thế.`)) return;
      await replaceCloudData(localData);
      data = await loadSpaceData(activeSpace.id, filter);
      renderAll();
      setCloudStatus(`Đã chuyển ${count} khoản mục lên Supabase.`);
    } catch (error) {
      setCloudStatus(`Không thể chuyển dữ liệu: ${error.message}`, true);
    }
  });

  $('#exportBackup').addEventListener('click', async () => {
    try {
      if (!activeSpace) throw new Error('Không tìm thấy không gian tài chính hiện tại.');
      const backup = {
        format:'dong-tien-backup-v2',
        exportedAt:new Date().toISOString(),
        transactions:await fetchAllTransactions(activeSpace.id),
        assets:await fetchAllAccounts(activeSpace.id, 'asset', true),
        debts:await fetchAllAccounts(activeSpace.id, 'liability', true),
        movements:await fetchAllMovements(activeSpace.id),
      };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type:'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = `dong-tien-${new Date().toISOString().slice(0,10)}.json`; link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setCloudStatus(`Không thể tạo bản sao lưu: ${error.message}`, true);
    }
  });
  $('#importBackup').addEventListener('click', () => $('#backupFileInput').click());
  $('#backupFileInput').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!['dong-tien-backup-v1', 'dong-tien-backup-v2'].includes(parsed.format)) throw new Error('Tệp không đúng định dạng sao lưu của Dòng Tiền.');
      const restored = {
        transactions: parsed.transactions,
        assets: parsed.assets,
        debts: parsed.debts,
        movements: (parsed.movements || []).filter((movement) => movement.movement_type !== 'adjustment'),
      };
      validateData(restored);
      if (!activeSpace || activeSpace.kind !== 'personal') throw new Error('Chỉ có thể khôi phục bản sao lưu trong không gian cá nhân.');
      if (!confirm(`Khôi phục dữ liệu: ${restored.transactions.length} giao dịch, ${restored.assets.length} tài sản và ${restored.debts.length} khoản nợ? Dữ liệu hiện tại sẽ bị thay thế.`)) return;
      if (!hasCloudSession()) throw new Error('Bạn cần đăng nhập trước khi khôi phục bản sao lưu.');
      await replaceCloudData(restored);
      data = await loadSpaceData(activeSpace.id, filter);
      renderAll();
      $('#settingsModal').hidden = true;
      setCloudStatus('Đã khôi phục dữ liệu.');
    } catch (error) {
      setCloudStatus(`Không thể khôi phục: ${error.message}`, true);
    }
    event.target.value = '';
  });
  $('#clearData').addEventListener('click', async () => {
    if (!activeSpace || activeSpace.kind !== 'personal') { setCloudStatus('Chỉ có thể xóa toàn bộ dữ liệu trong không gian cá nhân.', true); return; }
    if (!confirm('Xóa toàn bộ giao dịch, tài sản và khoản nợ hiện tại? Thao tác này không thể hoàn tác.')) return;
    try {
      await replaceCloudData(emptyData());
      data = await loadSpaceData(activeSpace.id, filter);
      renderAll();
      $('#settingsModal').hidden = true;
      setCloudStatus('Đã xóa dữ liệu hiện tại.');
    } catch (error) {
      setCloudStatus(`Không thể xóa dữ liệu: ${error.message}`, true);
    }
  });

  $('#createFamilyForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('#familyError').hidden = true;
    try {
      const { data: spaceId, error } = await supabaseClient.rpc('create_family_space', { p_name: $('#familyNameInput').value.trim() });
      if (error) throw error;
      $('#familyNameInput').value = '';
      if (!await refreshSpaces(spaceId)) return;
      sessionStorage.setItem('dong-tien-active-space', spaceId);
      setCloudStatus('Đã tạo không gian gia đình. Mời người thân tham gia để cùng theo dõi chi tiêu.');
    } catch (error) { $('#familyError').textContent = `Không thể tạo không gian: ${error.message}`; $('#familyError').hidden = false; }
  });

  document.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-settings-tab]');
    if (!tab) return;
    document.querySelectorAll('[data-settings-tab]').forEach((item) => {
      const active = item === tab;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', String(active));
      item.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll('[data-settings-pane]').forEach((pane) => { pane.hidden = pane.dataset.settingsPane !== tab.dataset.settingsTab; });
  });
  document.querySelector('.settings-tabs').addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = $$('[data-settings-tab]');
    const current = tabs.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    event.preventDefault();
    tabs[next].focus();
    tabs[next].click();
  });

  $('#joinInviteForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('#familyError').hidden = true;
    const raw = $('#joinInviteInput').value.trim();
    const token = (raw.match(/invite=([^&\s]+)/)?.[1] || raw).trim();
    try {
      const { data: spaceId, error } = await supabaseClient.rpc('accept_space_invite', { p_token: token });
      if (error) throw error;
      $('#joinInviteInput').value = '';
      if (!await refreshSpaces(spaceId)) return;
      sessionStorage.setItem('dong-tien-active-space', spaceId);
      setCloudStatus('Đã tham gia không gian gia đình.');
    } catch (error) {
      $('#familyError').textContent = `Không thể tham gia: ${inviteErrorText(error)}`;
      $('#familyError').hidden = false;
    }
  });

  $('#createInviteLink').addEventListener('click', async () => {
    $('#inviteError').hidden = true;
    try {
      const { data: token, error } = await supabaseClient.rpc('create_space_invite', { p_space_id: activeSpace.id, p_email: null });
      if (error) throw error;
      const inviteUrl = new URL(window.location.href);
      inviteUrl.search = '';
      inviteUrl.hash = new URLSearchParams({ invite: token }).toString();
      $('#inviteLinkValue').value = inviteUrl.href;
      $('#inviteLinkResult').hidden = false;
      await renderFamilyManagement();
      setCloudStatus('Đã tạo liên kết mời dùng một lần, có hiệu lực trong 7 ngày.');
    } catch (error) { $('#inviteError').textContent = `Không thể tạo liên kết: ${error.message}`; $('#inviteError').hidden = false; }
  });
  $('#copyInviteLink').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#inviteLinkValue').value);
      $('#copyInviteLink').textContent = 'Đã sao chép';
    } catch (error) { $('#inviteError').textContent = `Không thể sao chép liên kết: ${error.message}`; $('#inviteError').hidden = false; }
  });
  $('#deleteFamilySpace').addEventListener('click', async () => {
    if (!confirm('Xóa không gian gia đình và toàn bộ giao dịch, tài sản, khoản nợ cùng lời mời? Thao tác này không thể hoàn tác.')) return;
    try {
      const deletedId = activeSpace.id;
      const { error } = await supabaseClient.rpc('delete_family_space', { p_space_id: deletedId });
      if (error) throw error;
      if (!await refreshSpaces(spaces.find((space) => space.kind === 'personal' && space.id !== deletedId)?.id)) return;
      setCloudStatus('Đã xóa không gian gia đình.');
    } catch (error) { $('#familyError').textContent = `Không thể xóa không gian: ${error.message}`; $('#familyError').hidden = false; }
  });

  $('#authGateRetry').addEventListener('click', () => { void checkAuthSession(); });

  navigate(new URLSearchParams(window.location.search).get('page') || 'overview', { history: false, scroll: false });
  updateCategories();
  renderAll();
  renderConnection();
  initializeSupabase();
})();
