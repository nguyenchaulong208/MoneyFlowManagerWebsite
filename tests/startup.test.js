const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const signedInSession = { user: { id: 'user-1', email: 'private@example.test' } };
const emptyResult = { data: [], error: null };
const summaryResult = {
  data: {
    transaction_count: 0, income_count: 0, expense_count: 0,
    total_income: 0, total_expense: 0, month_income: 0, month_expense: 0, month_net_cash_flow: 0,
    assets_value: 0, cash_value: 0, debts_value: 0, liabilities_value: 0,
    net_worth: 0, income_expense_ratio: null, savings_rate: null,
    monthly_debt_repayments: 0, monthly_borrowing: 0, monthly_asset_purchases: 0,
    assets_by_type: [], liabilities_by_type: [], month_categories: [],
  },
  error: null,
};
const comparisonResult = {
  data: {
    current: { month_income: 0, month_expense: 0, month_net_cash_flow: 0 },
    previous: { month_income: 0, month_expense: 0, month_net_cash_flow: 0 },
    income_variance: 0, expense_variance: 0, net_variance: 0,
    income_change_pct: null, expense_change_pct: null,
    income_change_text: '', expense_change_text: '',
    savings_rate: null, expense_ratio: null,
  },
  error: null,
};
const visibleTransactionSummaryResult = {
  data: [{
    transaction_count: 0, income_count: 0, expense_count: 0, transfer_count: 0,
    total_income: 0, total_expense: 0, total_transfers: 0,
  }],
  error: null,
};

function never() {
  return new Promise(() => {});
}

function createHarness({
  sessions = [], spaceResults = [], rpcResults = {},
  summary = summaryResult, comparison = comparisonResult, financeTypes = [],
} = {}) {
  const elements = new Map();
  const listeners = new Map();
  const documentListeners = new Map();
  const timers = new Map();
  const warnings = [];
  const sessionValues = new Map();
  const rpcCalls = [];
  const tableCalls = [];
  const insertCalls = [];
  const comparisonChartCalls = [];
  let nextTimerId = 0;
  let authListener = null;
  let spaceQueryCount = 0;
  let rpcCallCount = 0;

  const element = (selector) => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        selector, hidden: false, disabled: false, textContent: '', innerHTML: '',
        value: '', checked: false, options: [], dataset: {}, style: {}, open: false,
        selectionStart: 0, selectionEnd: 0,
        classList: { toggle() {}, add() {}, remove() {} },
        focus() {},
        showModal() { this.open = true; },
        close() { this.open = false; },
        scrollIntoView() {},
        setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
        addEventListener(type, handler) { listeners.set(`${selector}:${type}`, handler); },
      });
    }
    return elements.get(selector);
  };
  const next = (queue, fallback, ...args) => {
    if (!queue.length) return fallback;
    const item = queue.shift();
    return typeof item === 'function' ? item(...args) : item;
  };

  const client = {
    auth: {
      onAuthStateChange(callback) { authListener = callback; },
      getSession() {
        return next(sessions, Promise.resolve({ data: { session: null }, error: null }));
      },
    },
    from(table) {
      tableCalls.push(table);
      if (table === 'spaces') spaceQueryCount += 1;
      const builder = {
        select() { return this; },
        eq() { return this; },
        order() { return this; },
        insert(payload) {
          insertCalls.push({ table, payload });
          return Promise.resolve({ error: null });
        },
        then(resolve, reject) {
          let result = emptyResult;
          if (table === 'spaces') {
            result = next(spaceResults, {
              data: [{ id: 'space-1', name: 'Cá nhân', kind: 'personal', owner_id: 'user-1' }],
              error: null,
            });
          } else if (table === 'space_finance_types') {
            result = { data: financeTypes, error: null };
          }
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return builder;
    },
    rpc(name, args) {
      rpcCallCount += 1;
      rpcCalls.push({ name, args });
      const queue = rpcResults[name] || [];
      const fallback = name === 'get_space_financial_summary_v2' ? summary
        : name === 'get_space_financial_summary_comparison' ? comparison
          : name === 'get_visible_transaction_summary' ? visibleTransactionSummaryResult : emptyResult;
      return next(queue, fallback, args);
    },
  };

  const document = {
    querySelector: element,
    querySelectorAll: () => [],
    addEventListener(type, handler) {
      const handlers = documentListeners.get(type) || [];
      handlers.push(handler);
      documentListeners.set(type, handlers);
    },
    createElement: (selector) => element(selector),
  };
  const window = {
    SUPABASE_CONFIG: { url: 'https://test-project.supabase.co', anonKey: 'test-public-anon-key' },
    supabase: { createClient: () => client },
    FinanceComparisonChart: {
      render(input) {
        comparisonChartCalls.push(input);
        return '<svg class="comparison-chart"></svg>';
      },
    },
    location: { hash: '', pathname: '/', origin: 'https://test.example', href: 'https://test.example/' },
    history: { replaceState() {} },
    setTimeout(callback, delay) {
      const id = ++nextTimerId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    scrollTo() {},
  };
  const storage = {
    getItem: (key) => sessionValues.get(key) || null,
    setItem: (key, value) => sessionValues.set(key, String(value)),
    removeItem: (key) => sessionValues.delete(key),
  };
  const context = {
    window, document, sessionStorage: storage, localStorage: storage,
    URL, URLSearchParams, console: { warn: (...args) => warnings.push(args) },
    navigator: { clipboard: { writeText: async () => {} } },
    confirm: () => true, alert() {},
  };

  vm.runInNewContext(appSource, context, { filename: 'app.js' });

  return {
    elements,
    warnings,
    get spaceQueryCount() { return spaceQueryCount; },
    get rpcCallCount() { return rpcCallCount; },
    rpcCalls,
    insertCalls,
    comparisonChartCalls,
    tableCalls,
    click(selector) {
      const handler = listeners.get(`${selector}:click`);
      assert.ok(handler, `no click handler registered for ${selector}`);
      handler({ preventDefault() {} });
    },
    documentClick(target) {
      const handlers = documentListeners.get('click');
      assert.ok(handlers?.length, 'no delegated click handler registered');
      for (const handler of handlers) handler({ target });
    },
    change(selector, value) {
      element(selector).value = value;
      const handler = listeners.get(`${selector}:change`);
      assert.ok(handler, `no change handler registered for ${selector}`);
      handler({ target: { value }, preventDefault() {} });
    },
    input(selector, value, selectionStart = value.length, selectionEnd = selectionStart) {
      const target = element(selector);
      target.value = value;
      target.selectionStart = selectionStart;
      target.selectionEnd = selectionEnd;
      const handler = listeners.get(`${selector}:input`);
      assert.ok(handler, `no input handler registered for ${selector}`);
      handler({ target, currentTarget: target });
    },
    setValue(selector, value) { element(selector).value = value; },
    submit(selector) {
      const handler = listeners.get(`${selector}:submit`);
      assert.ok(handler, `no submit handler registered for ${selector}`);
      handler({ preventDefault() {} });
    },
    storageGet(key) { return sessionValues.get(key) || null; },
    emitAuth(event, session) {
      assert.ok(authListener, 'auth listener was not registered');
      authListener(event, session);
    },
    expireTimers() {
      for (const [id, timer] of [...timers]) {
        if (!timers.has(id)) continue;
        timers.delete(id);
        timer.callback();
      }
    },
  };
}

async function flushPromises() {
  for (let index = 0; index < 30; index += 1) await new Promise((resolve) => setImmediate(resolve));
}

test('the auth gate includes a visible retry action for startup errors', () => {
  assert.match(indexHtml, /id="authGateRetry"/);
  assert.match(appSource, /#authGateRetry'\)\.addEventListener\('click'/);
});

test('every static ID selector in the app has a matching HTML element', () => {
  const htmlIds = new Set([...indexHtml.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  const appIds = new Set([...appSource.matchAll(/\$\('#([A-Za-z][\w-]*)'\)/g)].map((match) => match[1]));
  const missingIds = [...appIds].filter((id) => !htmlIds.has(id));
  assert.deepEqual(missingIds, []);
});

test('editing an account from the account list closes the dialog before opening its form', () => {
  const clickHandler = appSource.slice(
    appSource.indexOf("document.addEventListener('click', (event) => {"),
    appSource.indexOf("document.addEventListener('change', (event) => {"),
  );
  assert.match(clickHandler, /else if \(edit\) \{\s*if \(edit\.closest\('#accountListDialog'\)\) \$\('#accountListDialog'\)\.close\(\);\s*editItem\(edit\.dataset\.editKind, edit\.dataset\.editId\);/);
});

test('a hung auth session check exits the spinner and retry recovers', async () => {
  const app = createHarness({
    sessions: [never(), Promise.resolve({ data: { session: null }, error: null })],
  });
  assert.equal(app.elements.get('#authGateTitle').textContent, 'Đang kiểm tra phiên đăng nhập…');

  app.expireTimers();
  await flushPromises();
  assert.equal(app.elements.get('#authGateTitle').textContent, 'Không thể mở dữ liệu tài chính');
  assert.equal(app.elements.get('#authGateRetry').hidden, false);
  assert.match(app.elements.get('#authGateMessage').textContent, /thử lại/i);

  app.click('#authGateRetry');
  await flushPromises();
  assert.equal(app.elements.get('#authGateTitle').textContent, 'Đăng nhập để mở tài chính');
  assert.equal(app.elements.get('#authGateRetry').hidden, true);
});

test('a rejected auth session check shows safe diagnostics and retry', async () => {
  const app = createHarness({
    sessions: [Promise.resolve({
      data: { session: null },
      error: { name: 'AuthApiError', code: 'invalid_grant', message: 'secret-token private@example.test' },
    })],
  });
  await flushPromises();

  const message = app.elements.get('#authGateMessage').textContent;
  assert.match(message, /phiên đăng nhập/i);
  assert.match(message, /invalid_grant/);
  assert.doesNotMatch(message, /secret-token|private@example\.test/);
  assert.equal(app.elements.get('#authGateRetry').hidden, false);
  assert.doesNotMatch(JSON.stringify(app.warnings), /secret-token|private@example\.test/);
});

test('signing in closes settings and reveals the dashboard', async () => {
  const app = createHarness();
  await flushPromises();
  app.elements.set('#settingsModal', { hidden: false });

  app.emitAuth('SIGNED_IN', signedInSession);
  await flushPromises();

  assert.equal(app.elements.get('#settingsModal').hidden, true);
  assert.equal(app.elements.get('#appContent').hidden, false);
  assert.match(appSource, /navigate\('overview', \{ history: false, scroll: false \}\)/);
});

test('money input groups thousands while preserving the caret and decimal separator', () => {
  const app = createHarness();
  app.input('#amountInput', '1234567', 4);
  assert.equal(app.elements.get('#amountInput').value, '1.234.567');
  assert.equal(app.elements.get('#amountInput').selectionStart, 5);

  app.input('#amountInput', '1234567,50');
  assert.equal(app.elements.get('#amountInput').value, '1.234.567,50');
  assert.equal(app.elements.get('#amountInput').selectionStart, 12);

  app.input('#amountInput', '-1234567');
  assert.equal(app.elements.get('#amountInput').value, '-1.234.567');
});

test('grouped money values submit as integers and fractional VND is rejected', async () => {
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
  });
  await flushPromises();

  app.input('#amountInput', '12345678');
  app.submit('#financeForm');
  await flushPromises();
  assert.match(app.elements.get('#formError').textContent, /ngày giao dịch/i);
  assert.equal(app.insertCalls.length, 0);

  app.setValue('#transactionDateInput', '2026-11-25');
  app.submit('#financeForm');
  await flushPromises();
  assert.equal(app.insertCalls[0].table, 'transactions');
  assert.equal(app.insertCalls[0].payload.amount, 12345678);
  const savedDate = new Date(app.insertCalls[0].payload.date);
  assert.equal(
    `${savedDate.getFullYear()}-${String(savedDate.getMonth() + 1).padStart(2, '0')}-${String(savedDate.getDate()).padStart(2, '0')}`,
    '2026-11-25',
  );

  app.input('#amountInput', '-123');
  app.submit('#financeForm');
  await flushPromises();
  assert.equal(app.insertCalls.length, 1);

  app.input('#amountInput', '12,5');
  app.submit('#financeForm');
  await flushPromises();
  assert.match(app.elements.get('#formError').textContent, /số nguyên/);
  assert.equal(app.insertCalls.length, 1);
});

test('editing a transaction prepopulates its local calendar date', async () => {
  const transactionDate = '2026-11-25T18:30:00.000Z';
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    rpcResults: {
      list_visible_space_transactions: [
        { data: [{ id: 'tx-date', type: 'expense', amount: 100, category: 'Food', date: transactionDate, source_space_id: 'space-1' }], error: null },
        emptyResult,
      ],
    },
  });
  await flushPromises();

  const editButton = {
    dataset: { editKind: 'transaction', editId: 'tx-date' },
    closest: () => null,
  };
  app.documentClick({
    closest: (selector) => selector === '[data-edit-kind]' ? editButton : null,
  });

  const expectedDate = new Date(transactionDate);
  assert.equal(
    app.elements.get('#transactionDateInput').value,
    `${expectedDate.getFullYear()}-${String(expectedDate.getMonth() + 1).padStart(2, '0')}-${String(expectedDate.getDate()).padStart(2, '0')}`,
  );
});

test('dashboard and analysis merge duplicate labels and add their amounts', async () => {
  const groupedSummary = {
    ...summaryResult.data,
    assets_value: 968000,
    debts_value: 500000,
    liabilities_value: 500000,
    net_worth: 468000,
    assets_by_type: [
      { type: 'Tiền mặt', amount: '500000' },
      { type: '  tiền mặt ', amount: '268000' },
      { type: 'Đầu tư', amount: '200000' },
    ],
    liabilities_by_type: [
      { type: 'Thẻ tín dụng', amount: '300000' },
      { type: ' thẻ tín dụng ', amount: '200000' },
    ],
    month_categories: [
      { category: 'Ăn uống', amount: '100000' },
      { category: ' ăn uống ', amount: '50000' },
    ],
  };
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    summary: { data: groupedSummary, error: null },
  });
  await flushPromises();

  const assetOverview = app.elements.get('#assetTypeBreakdown').innerHTML;
  const assetAnalysis = app.elements.get('#analysisAssetMix').innerHTML;
  const debtOverview = app.elements.get('#liabilityTypeBreakdown').innerHTML;
  const debtAnalysis = app.elements.get('#analysisDebtMix').innerHTML;
  const categoryAnalysis = app.elements.get('#categoryList').innerHTML;
  assert.equal((assetOverview.match(/Tiền mặt/g) || []).length, 1);
  assert.equal((assetAnalysis.match(/Tiền mặt/g) || []).length, 1);
  assert.match(assetOverview, /768\.000 ₫/);
  assert.match(assetAnalysis, /768\.000 ₫/);
  assert.equal((debtOverview.match(/Thẻ tín dụng/g) || []).length, 1);
  assert.equal((debtAnalysis.match(/Thẻ tín dụng/g) || []).length, 1);
  assert.match(debtOverview, /500\.000 ₫/);
  assert.match(debtAnalysis, /500\.000 ₫/);
  assert.equal((categoryAnalysis.match(/Ăn uống/g) || []).length, 1);
  assert.match(categoryAnalysis, /150\.000 ₫/);
});

test('an account history selection renders signed movement and its cumulative balance', async () => {
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    rpcResults: {
      list_space_assets: [{
        data: [{
          id: 'cash-1', name: 'Ví tiền', value: '10000', account_type_id: 'cash-type',
          account_type_label: 'Tiền mặt', is_liquid: true,
        }],
        error: null,
      }],
      list_account_balance_history: [{
        data: [{
          id: 'movement-1', amount: '-500', movement_type: 'transaction', note: 'Ăn trưa',
          occurred_at: '2026-12-01T05:00:00Z', created_at: '2026-12-01T05:00:00Z',
          running_balance: '9500',
        }],
        error: null,
      }],
    },
  });
  await flushPromises();
  assert.match(app.elements.get('#accountHistoryAccount').innerHTML, /Ví tiền/);

  app.change('#accountHistoryAccount', 'asset:cash-1');
  await flushPromises();

  const html = app.elements.get('#accountHistoryContent').innerHTML;
  assert.match(html, /Số dư lũy kế/);
  assert.match(html, /Ăn trưa/);
  assert.match(html, /−500 ₫/);
  assert.match(html, /9\.500 ₫/);
  assert.deepEqual(
    JSON.parse(JSON.stringify(app.rpcCalls.find(({ name }) => name === 'list_account_balance_history').args)),
    {
      p_space_id: 'space-1', p_account_kind: 'asset', p_account_id: 'cash-1',
      p_before_occurred_at: null, p_before_created_at: null, p_before_id: null, p_limit: 51,
    },
  );
});

  test('account summaries show a short preview and open a paginated full list', async () => {
    const firstPage = Array.from({ length: 51 }, (_, index) => ({
      id: `asset-${index}`, name: `Cash ${index}`, kind: 'cash', value: String(index * 1000),
      created_at: `2026-12-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
      account_type_id: 'cash-type', account_type_label: 'Cash', is_liquid: true,
    }));
    const secondPage = [{
      id: 'asset-51', name: 'Cash 51', kind: 'cash', value: '51000',
      created_at: '2026-12-52T00:00:00Z',
      account_type_id: 'cash-type', account_type_label: 'Cash', is_liquid: true,
    }];
    const app = createHarness({
      sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
      rpcResults: {
        list_space_assets: [{ data: firstPage, error: null }, { data: secondPage, error: null }],
      },
    });
    await flushPromises();

    assert.equal((app.elements.get('#assetList').innerHTML.match(/class="item-row"/g) || []).length, 3);
    assert.match(app.elements.get('#openAssetList').textContent, /50\+/);
    app.click('#openAssetList');
    assert.equal(app.elements.get('#accountListDialog').open, true);
    assert.equal((app.elements.get('#accountListBody').innerHTML.match(/class="item-row account-row/g) || []).length, 50);
    assert.equal(app.elements.get('#loadMoreAccountList').hidden, false);

    app.click('#loadMoreAccountList');
    await flushPromises();
    assert.equal((app.elements.get('#accountListBody').innerHTML.match(/class="item-row account-row/g) || []).length, 51);
    assert.equal(app.elements.get('#loadMoreAccountList').hidden, true);
  });

  test('changing the analysis month reloads the matching report period', async () => {
    const nextSummary = {
      data: { ...summaryResult.data, month_income: '54000', month_expense: '18000', month_net_cash_flow: '36000' },
      error: null,
    };
    const app = createHarness({
      sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
      summary: { data: { ...summaryResult.data, month_income: '10000' }, error: null },
      rpcResults: {
        get_space_financial_summary_v2: [summaryResult, nextSummary],
        get_space_financial_summary_comparison: [
          comparisonResult,
          { data: { ...comparisonResult.data, current: { month_income: '54000', month_expense: '18000', month_net_cash_flow: '36000' } }, error: null },
        ],
      },
    });
    await flushPromises();

    app.change('#analysisPeriodInput', '2024-02');
    await flushPromises();

    const summaryCalls = app.rpcCalls.filter(({ name }) => name === 'get_space_financial_summary_v2');
    assert.equal(summaryCalls.length, 2);
    assert.equal(summaryCalls[1].args.p_month_start, new Date(2024, 1, 1).toISOString());
    assert.equal(summaryCalls[1].args.p_month_end, new Date(2024, 2, 1).toISOString());
    assert.equal(app.comparisonChartCalls.at(-1).current.income, 54000);
  });

  test('finance type editor rejects empty and duplicate names before saving', async () => {
    const app = createHarness({
      sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
      financeTypes: [
        { id: 'asset-cash', account_kind: 'asset', label: 'Tiền mặt', is_liquid: true, is_archived: false },
        { id: 'liability-loan', account_kind: 'liability', label: 'Vay', is_liquid: false, is_archived: false },
      ],
      rpcResults: {
        create_space_finance_type: [{ data: 'asset-new', error: null }],
      },
    });
    await flushPromises();

    app.setValue('#financeTypeKindInput', 'asset');
    app.setValue('#financeTypeLabelInput', '   ');
    app.submit('#financeTypeForm');
    await flushPromises();
    assert.match(app.elements.get('#financeTypeError').textContent, /1 đến 60 ký tự/);

    app.setValue('#financeTypeLabelInput', '  TIỀN MẶT ');
    app.submit('#financeTypeForm');
    await flushPromises();
    assert.match(app.elements.get('#financeTypeError').textContent, /đã được dùng/);
    assert.equal(app.rpcCalls.some(({ name }) => name === 'create_space_finance_type'), false);

    app.setValue('#financeTypeKindInput', 'liability');
    app.setValue('#financeTypeLabelInput', 'Tiền mặt');
    app.submit('#financeTypeForm');
    await flushPromises();
    assert.equal(app.rpcCalls.some(({ name }) => name === 'create_space_finance_type'), true);
  });

  test('finance type editor blocks renaming to another active type label', async () => {
    const app = createHarness({
      sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
      financeTypes: [
        { id: 'asset-cash', account_kind: 'asset', label: 'Tiền mặt', is_liquid: true, is_archived: false },
        { id: 'asset-saving', account_kind: 'asset', label: 'Tiết kiệm', is_liquid: false, is_archived: false },
      ],
    });
    await flushPromises();

    const row = { querySelector: () => ({ value: '  tiền MẶT ' }) };
    const saveButton = {
      dataset: { saveFinanceType: 'asset-saving' },
      closest: (selector) => selector === '.member-row' ? row : null,
    };
    app.documentClick({
      closest: (selector) => selector === '[data-save-finance-type]' ? saveButton : null,
    });
    await flushPromises();

    assert.match(app.elements.get('#financeTypeError').textContent, /đã được dùng/);
    assert.equal(app.rpcCalls.some(({ name }) => name === 'rename_space_finance_type'), false);
  });

test('a hung spaces query exits loading and retry completes startup', async () => {
  const app = createHarness({
    sessions: [
      Promise.resolve({ data: { session: signedInSession }, error: null }),
      Promise.resolve({ data: { session: signedInSession }, error: null }),
    ],
    spaceResults: [
      never(),
      () => new Promise((resolve) => setImmediate(() => resolve({
        data: [{ id: 'space-1', name: 'Cá nhân', kind: 'personal', owner_id: 'user-1' }],
        error: null,
      }))),
    ],
  });
  await flushPromises();
  assert.equal(app.spaceQueryCount, 1);

  app.expireTimers();
  await flushPromises();
  assert.equal(app.elements.get('#authGateTitle').textContent, 'Không thể mở dữ liệu tài chính');
  assert.match(app.elements.get('#authGateMessage').textContent, /không gian/i);
  assert.equal(app.elements.get('#authGateRetry').hidden, false);

  app.click('#authGateRetry');
  await flushPromises();
  assert.equal(
    app.elements.get('#appContent').hidden,
    false,
    `${app.elements.get('#authGateTitle').textContent}: ${app.elements.get('#authGateMessage').textContent}; spaces=${app.spaceQueryCount}; rpc=${app.rpcCallCount}`,
  );
  assert.equal(app.elements.get('#authGateRetry').hidden, true);
});

test('a hung financial data RPC times out and can be retried', async () => {
  const app = createHarness({
    sessions: [
      Promise.resolve({ data: { session: signedInSession }, error: null }),
      Promise.resolve({ data: { session: signedInSession }, error: null }),
    ],
    rpcResults: {
      list_visible_space_transactions: [never(), emptyResult],
    },
  });
  await flushPromises();
  assert.ok(app.rpcCallCount > 0);

  app.expireTimers();
  await flushPromises();
  assert.equal(app.elements.get('#authGateRetry').hidden, false);
  assert.match(app.elements.get('#authGateMessage').textContent, /dữ liệu tài chính/i);

  app.click('#authGateRetry');
  await flushPromises();
  assert.equal(
    app.elements.get('#appContent').hidden,
    false,
    `${app.elements.get('#authGateTitle').textContent}: ${app.elements.get('#authGateMessage').textContent}; spaces=${app.spaceQueryCount}; rpc=${app.rpcCallCount}`,
  );
});

test('a timed-out space switch restores the current space and can be retried', async () => {
  const personal = { id: 'space-1', name: 'Cá nhân', kind: 'personal', owner_id: 'user-1' };
  const second = { id: 'space-2', name: 'Không gian 2', kind: 'personal', owner_id: 'user-1' };
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    spaceResults: [{ data: [personal, second], error: null }],
    rpcResults: {
      list_visible_space_transactions: [emptyResult, emptyResult, emptyResult, never(), emptyResult],
    },
  });
  await flushPromises();
  app.change('#activeSpaceSelect', 'space-2');
  await flushPromises();
  app.expireTimers();
  await flushPromises();

  assert.equal(app.elements.get('#authGateRetry').hidden, true);
  assert.equal(app.elements.get('#appContent').hidden, false);
  assert.equal(app.elements.get('#activeSpaceSelect').value, 'space-1');
  assert.match(app.elements.get('#cloudStatus').textContent, /phản hồi quá lâu/);

  app.change('#activeSpaceSelect', 'space-2');
  await flushPromises();
  assert.equal(app.elements.get('#appContent').hidden, false);
  assert.equal(app.elements.get('#activeSpaceSelect').value, 'space-2');
});

test('sequential space switches load and persist data for each selected space', async () => {
  const personal = { id: 'space-1', name: 'Cá nhân', kind: 'personal', owner_id: 'user-1' };
  const second = { id: 'space-2', name: 'Không gian 2', kind: 'personal', owner_id: 'user-1' };
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    spaceResults: [{ data: [personal, second], error: null }],
  });
  await flushPromises();

  app.change('#activeSpaceSelect', 'space-2');
  await flushPromises();
  assert.equal(app.elements.get('#appContent').hidden, false);
  assert.equal(app.elements.get('#activeSpaceSelect').value, 'space-2');
  assert.match(app.elements.get('#connectionSummary').textContent, /Không gian 2/);
  assert.equal(app.storageGet('dong-tien-active-space'), 'space-2');

  app.change('#activeSpaceSelect', 'space-1');
  await flushPromises();
  assert.equal(app.elements.get('#appContent').hidden, false);
  assert.equal(app.elements.get('#activeSpaceSelect').value, 'space-1');
  assert.match(app.elements.get('#connectionSummary').textContent, /Cá nhân/);
  assert.equal(app.storageGet('dong-tien-active-space'), 'space-1');
  const loadedSpaceIds = app.rpcCalls
    .filter(({ name }) => name === 'list_visible_space_transactions')
    .map(({ args }) => args.p_space_id);
  assert.ok(loadedSpaceIds.includes('space-1'));
  assert.ok(loadedSpaceIds.includes('space-2'));
});

test('rapid switches commit only the latest space response', async () => {
  const personal = { id: 'space-1', name: 'Cá nhân', kind: 'personal', owner_id: 'user-1' };
  const second = { id: 'space-2', name: 'Không gian 2', kind: 'personal', owner_id: 'user-1' };
  const third = { id: 'space-3', name: 'Không gian 3', kind: 'personal', owner_id: 'user-1' };
  let resolveSecondSummary;
  const secondSummary = new Promise((resolve) => { resolveSecondSummary = resolve; });
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    spaceResults: [{ data: [personal, second, third], error: null }],
    rpcResults: {
      get_space_financial_summary_v2: [
        summaryResult,
        (args) => args.p_space_id === 'space-2' ? secondSummary : summaryResult,
      ],
    },
  });
  await flushPromises();

  app.change('#activeSpaceSelect', 'space-2');
  await flushPromises();
  assert.equal(app.elements.get('#appContent').hidden, true);
  assert.equal(app.elements.get('#authGateTitle').textContent, 'Đang chuyển không gian tài chính…');
  app.change('#activeSpaceSelect', 'space-3');
  await flushPromises();
  assert.equal(app.elements.get('#appContent').hidden, false);
  assert.equal(app.elements.get('#activeSpaceSelect').value, 'space-3');
  assert.match(app.elements.get('#connectionSummary').textContent, /Không gian 3/);

  resolveSecondSummary({ data: summaryResult.data, error: null });
  await flushPromises();
  assert.equal(app.elements.get('#activeSpaceSelect').value, 'space-3');
  assert.match(app.elements.get('#connectionSummary').textContent, /Không gian 3/);
  assert.equal(app.storageGet('dong-tien-active-space'), 'space-3');
});

test('space switch failures keep the current session usable and can be retried', async () => {
  const personal = { id: 'space-1', name: 'Cá nhân', kind: 'personal', owner_id: 'user-1' };
  const second = { id: 'space-2', name: 'Không gian 2', kind: 'personal', owner_id: 'user-1' };
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    spaceResults: [{ data: [personal, second], error: null }],
    rpcResults: {
      get_space_financial_summary_v2: [
        summaryResult,
        { data: null, error: { code: '42501', message: 'private@example.test secret-token' } },
        summaryResult,
      ],
    },
  });
  await flushPromises();

  app.change('#activeSpaceSelect', 'space-2');
  await flushPromises();
  assert.equal(app.elements.get('#appContent').hidden, false);
  assert.equal(app.elements.get('#authGateRetry').hidden, true);
  assert.equal(app.elements.get('#activeSpaceSelect').value, 'space-1');
  assert.match(app.elements.get('#connectionSummary').textContent, /Cá nhân/);
  assert.equal(app.storageGet('dong-tien-active-space'), 'space-1');
  assert.match(app.elements.get('#cloudStatus').textContent, /get_space_financial_summary_v2.*42501/);
  assert.doesNotMatch(app.elements.get('#cloudStatus').textContent, /private@example\.test|secret-token/);

  app.change('#activeSpaceSelect', 'space-2');
  await flushPromises();
  assert.equal(app.elements.get('#appContent').hidden, false);
  assert.equal(app.elements.get('#activeSpaceSelect').value, 'space-2');
  assert.match(app.elements.get('#connectionSummary').textContent, /Không gian 2/);
  assert.equal(app.storageGet('dong-tien-active-space'), 'space-2');
});

test('a rejected financial RPC does not expose its error text and can be retried', async () => {
  const app = createHarness({
    sessions: [
      Promise.resolve({ data: { session: signedInSession }, error: null }),
      Promise.resolve({ data: { session: signedInSession }, error: null }),
    ],
    rpcResults: {
      list_visible_space_transactions: [
        Promise.resolve({ data: null, error: { code: '42501', message: 'private@example.test secret-token' } }),
        emptyResult,
      ],
    },
  });
  await flushPromises();
  assert.equal(app.elements.get('#authGateRetry').hidden, false);
  assert.match(app.elements.get('#authGateMessage').textContent, /dữ liệu tài chính/i);
  assert.doesNotMatch(app.elements.get('#authGateMessage').textContent, /private@example\.test|secret-token/);

  app.click('#authGateRetry');
  await flushPromises();
  assert.equal(
    app.elements.get('#appContent').hidden,
    false,
    `${app.elements.get('#authGateTitle').textContent}: ${app.elements.get('#authGateMessage').textContent}; spaces=${app.spaceQueryCount}; rpc=${app.rpcCallCount}`,
  );
});

test('PGRST202 identifies the missing startup RPC and required migration without leaking the server error', async () => {
  const app = createHarness({
    sessions: [
      Promise.resolve({ data: { session: signedInSession }, error: null }),
      Promise.resolve({ data: { session: signedInSession }, error: null }),
    ],
    rpcResults: {
      get_space_financial_summary_v2: [
        Promise.resolve({
          data: null,
          error: {
            code: 'PGRST202',
            message: 'Could not find function with secret private@example.test',
            details: 'Sensitive server detail',
          },
        }),
        summaryResult,
      ],
    },
  });
  await flushPromises();

  const message = app.elements.get('#authGateMessage').textContent;
  assert.match(message, /get_space_financial_summary_v2/);
  assert.match(message, /20261127120000/);
  assert.match(message, /schema cache/i);
  assert.doesNotMatch(message, /private@example\.test|Sensitive server detail|secret/);
  assert.match(JSON.stringify(app.warnings), /get_space_financial_summary_v2/);
  assert.doesNotMatch(JSON.stringify(app.warnings), /private@example\.test|Sensitive server detail|secret/);

  app.click('#authGateRetry');
  await flushPromises();
  assert.equal(app.elements.get('#appContent').hidden, false);
});

test('startup error identifies the RPC and migration for PostgreSQL 42883', async () => {
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    rpcResults: {
      get_space_financial_summary_comparison: [
        Promise.resolve({
          data: null,
          error: {
            code: '42883',
            message: 'function format_change_text(numeric,numeric) does not exist',
            details: 'Sensitive SQL detail',
          },
        }),
      ],
    },
  });
  await flushPromises();

  const message = app.elements.get('#authGateMessage').textContent;
  assert.match(message, /get_space_financial_summary_comparison/);
  assert.match(message, /42883/);
  assert.match(message, /20261127140000/);
  assert.doesNotMatch(message, /Sensitive SQL detail|function format_change_text/);
  assert.match(JSON.stringify(app.warnings), /get_space_financial_summary_comparison/);
  assert.doesNotMatch(JSON.stringify(app.warnings), /Sensitive SQL detail|function format_change_text/);
});

test('comparison graph receives server-returned current and previous month totals', async () => {
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    summary: {
      data: { ...summaryResult.data, month_income: 12000000, month_expense: 14500000, month_net_cash_flow: -2500000 },
      error: null,
    },
    comparison: {
      data: {
        current: { month_income: 12000000, month_expense: 14500000, month_net_cash_flow: -2500000 },
        previous: { month_income: 9000000, month_expense: 8000000, month_net_cash_flow: 1000000 },
        income_variance: 3000000, expense_variance: 6500000, net_variance: -3500000,
      },
      error: null,
    },
  });
  await flushPromises();

  const chartData = app.comparisonChartCalls[app.comparisonChartCalls.length - 1];
  assert.deepEqual(JSON.parse(JSON.stringify(chartData.current)), {
    income: 12000000, expense: 14500000, net: -2500000,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(chartData.previous)), {
    income: 9000000, expense: 8000000, net: 1000000,
  });
  assert.equal(chartData.available, true);
  assert.match(app.elements.get('#comparisonChart').innerHTML, /comparison-chart/);
});

test('analysis health indicators and balance mix use server summary aggregates', async () => {
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    summary: {
      data: {
        ...summaryResult.data,
        assets_value: 100000,
        cash_value: 30000,
        liquid_assets_value: 30000,
        debts_value: 25000,
        net_worth: 75000,
        month_income: 80000,
        month_expense: 50000,
        month_net_cash_flow: 30000,
        income_expense_ratio: 0.625,
        savings_rate: 0.375,
        assets_by_type: [
          { type: 'Tiền mặt', amount: 30000 },
          { type: 'Đầu tư', amount: 70000 },
        ],
        liabilities_by_type: [{ type: 'Nợ thẻ', amount: 25000 }],
      },
      error: null,
    },
    comparison: { data: {}, error: null },
  });
  await flushPromises();

  assert.equal(app.elements.get('#analysisNetWorth').textContent, '75.000 ₫');
  assert.equal(app.elements.get('#analysisExpenseRatio').textContent, '62.5%');
  assert.equal(app.elements.get('#analysisSavingsRate').textContent, '37.5%');
  assert.equal(app.elements.get('#analysisReserveMonths').textContent, '0,6 tháng');
  assert.equal(app.elements.get('#analysisDebtRatio').textContent, '25.0%');
  assert.equal(app.elements.get('#analysisNetWorth').style.color, 'var(--primary)');
  assert.match(app.elements.get('#analysisAssetMix').innerHTML, /Tiền mặt/);
  assert.match(app.elements.get('#analysisAssetMix').innerHTML, /30\.0%/);
  assert.match(app.elements.get('#analysisDebtMix').innerHTML, /Nợ thẻ/);
  assert.equal(app.comparisonChartCalls.at(-1).available, false);
  assert.deepEqual(JSON.parse(JSON.stringify(app.comparisonChartCalls.at(-1).current)), {
    income: 80000, expense: 50000, net: 30000,
  });
});

test('empty and nullable summary fields render safe zeroes or unavailable ratios without NaN', async () => {
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    rpcResults: {
      get_space_financial_summary_v2: [Promise.resolve({
        data: {
          transaction_count: '0',
          income_count: '0',
          expense_count: '0',
          total_income: '0',
          total_expense: '0',
          month_income: '0',
          month_expense: '0',
          assets_value: '0',
          cash_value: '0',
          debts_value: '0',
          income_expense_ratio: null,
          savings_rate: null,
        },
        error: null,
      })],
    },
    comparison: { data: {}, error: null },
  });
  await flushPromises();

  assert.equal(app.elements.get('#appContent').hidden, false);
  assert.equal(app.elements.get('#savingsRate').textContent, 'Chưa đủ dữ liệu');
  assert.equal(app.elements.get('#analysisSavingsRate').textContent, 'Chưa đủ dữ liệu');
  assert.equal(app.elements.get('#analysisExpenseRatio').textContent, 'Chưa đủ dữ liệu');
  assert.equal(app.elements.get('#analysisReserveMonths').textContent, 'Chưa có chi tiêu');
  assert.equal(app.elements.get('#analysisHealthEmpty').hidden, false);
  assert.match(app.elements.get('#analysisAssetMix').innerHTML, /Chưa có tài sản được ghi nhận/);
  assert.match(app.elements.get('#analysisDebtMix').innerHTML, /Chưa có khoản nợ được ghi nhận/);
  assert.doesNotMatch(
    [...app.elements.values()].map(({ textContent, innerHTML }) => `${textContent} ${innerHTML}`).join(' '),
    /NaN/,
  );
});

test('bigint strings across transactions and accounts render as numbers', async () => {
  const numericSummary = Object.fromEntries(
    Object.entries(summaryResult.data).map(([field, value]) => [
      field,
      typeof value === 'number' ? String(value) : value,
    ]),
  );
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    rpcResults: {
      list_visible_space_transactions: [
        { data: [{ id: 'tx-1', type: 'expense', amount: '12000', category: 'Food', date: '2026-11-27T00:00:00Z' }], error: null },
        emptyResult,
      ],
      list_space_assets: [{
        data: [{
          id: 'asset-1', name: 'Cash', kind: 'cash', value: '250000',
          account_type_id: 'type-cash', account_type_label: 'Cash', is_liquid: true,
        }],
        error: null,
      }],
      list_space_liabilities: [{
        data: [{
          id: 'debt-1', name: 'Card', kind: 'card', amount: '0',
          account_type_id: 'type-card', account_type_label: 'Card',
        }],
        error: null,
      }],
      list_space_liquid_assets: [{
        data: [{
          id: 'asset-1', name: 'Cash', value: '250000',
          account_type_label: 'Cash', created_at: '2026-11-27T00:00:00Z',
        }],
        error: null,
      }],
    },
    summary: { data: numericSummary, error: null },
  });
  await flushPromises();

  assert.equal(app.elements.get('#appContent').hidden, false);
  assert.match(app.elements.get('#assetList').innerHTML, /250\.000 ₫/);
  assert.equal(app.rpcCalls.some(({ name }) => name === 'list_space_balance_movements'), false);
  assert.doesNotMatch(
    [...app.elements.values()].map(({ textContent, innerHTML }) => `${textContent} ${innerHTML}`).join(' '),
    /NaN/,
  );
});

test('malformed financial summary values fail visibly without rendering NaN or echoing data', async () => {
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    rpcResults: {
      get_space_financial_summary_v2: [Promise.resolve({
        data: {
          ...summaryResult.data,
          total_income: 'not-a-number private@example.test',
        },
        error: null,
      })],
    },
  });
  await flushPromises();

  const message = app.elements.get('#authGateMessage').textContent;
  assert.match(message, /total_income/);
  assert.doesNotMatch(message, /not-a-number|private@example\.test|NaN/);
  assert.equal(app.elements.get('#authGateRetry').hidden, false);
});

test('an auth event supersedes a delayed stale getSession result', async () => {
  let resolveSession;
  const delayedSession = new Promise((resolve) => { resolveSession = resolve; });
  const app = createHarness({ sessions: [delayedSession] });

  app.emitAuth('SIGNED_OUT', null);
  resolveSession({ data: { session: signedInSession }, error: null });
  await flushPromises();

  assert.equal(app.elements.get('#authGateTitle').textContent, 'Đăng nhập để mở tài chính');
  assert.equal(app.spaceQueryCount, 0);
});

test('startup reads bounded pages from a 100,000-transaction mock instead of loading the table', async () => {
  const recordCount = 100000;
  const records = Array.from({ length: recordCount }, (_, index) => ({
    id: `tx-${String(recordCount - index).padStart(6, '0')}`,
    type: 'expense',
    amount: 125,
    category: 'Food',
    note: '',
    date: '2026-06-15T12:00:00.000Z',
  }));
  let returnedRows = 0;
  const pageFromMock = (args) => {
    const page = records.slice(0, args.p_limit);
    returnedRows += page.length;
    return { data: page, error: null };
  };
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    rpcResults: {
      list_visible_space_transactions: [pageFromMock, pageFromMock],
    },
  });

  await flushPromises();

  const transactionCalls = app.rpcCalls.filter(({ name }) => name === 'list_visible_space_transactions');
  assert.deepEqual(transactionCalls.map(({ args }) => args.p_limit), [51, 5]);
  assert.equal(returnedRows, 56);
  assert.ok(returnedRows < recordCount);
  assert.equal(app.tableCalls.includes('transactions'), false);
  assert.equal(app.elements.get('#appContent').hidden, false);
});

test('transaction history includes transactions from both member spaces and marks cross-space rows read-only', async () => {
  const personal = { id: 'space-1', name: 'Cá nhân', kind: 'personal', owner_id: 'user-1' };
  const family = { id: 'space-2', name: 'Nhà', kind: 'family', owner_id: 'user-1' };
  const historyPage = {
    data: [
      { id: 'family-tx', type: 'expense', amount: 2000, category: 'Ăn uống', note: 'Bữa tối', date: '2026-11-27T00:00:00Z', source_space_id: family.id },
      { id: 'personal-tx', type: 'income', amount: 5000, category: 'Lương', note: 'Lương tháng', date: '2026-11-26T00:00:00Z', source_space_id: personal.id },
    ],
    error: null,
  };
  const visibleTotals = {
    data: [{ transaction_count: 2, income_count: 1, expense_count: 1, total_income: 5000, total_expense: 2000 }],
    error: null,
  };
  const app = createHarness({
    sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
    spaceResults: [{ data: [family, personal], error: null }],
    rpcResults: {
      list_visible_space_transactions: [historyPage, historyPage, historyPage, historyPage],
      get_visible_transaction_summary: [visibleTotals, visibleTotals],
    },
  });
    await flushPromises();

    const personalHistory = app.elements.get('#transactionList').innerHTML;
    assert.match(personalHistory, /Bữa tối/);
    assert.match(personalHistory, /Lương tháng/);
    assert.match(personalHistory, /Gia đình · Nhà/);
    assert.doesNotMatch(personalHistory, /data-edit-kind="transaction" data-edit-id="family-tx"/);
    assert.doesNotMatch(personalHistory, /data-delete-transaction="family-tx"/);
    assert.equal(app.elements.get('#filteredCount').textContent, '2');

    app.change('#activeSpaceSelect', family.id);
    await flushPromises();
    const familyHistory = app.elements.get('#transactionList').innerHTML;
    assert.match(familyHistory, /Bữa tối/);
    assert.match(familyHistory, /Lương tháng/);
    assert.match(familyHistory, /Cá nhân · Cá nhân/);
    assert.doesNotMatch(familyHistory, /data-edit-kind="transaction" data-edit-id="personal-tx"/);
});

test('transaction history renders a transfer once with its two accounts and a neutral amount', async () => {
    const transfer = {
      id: 'transfer-00000000-0000-4000-8000-000000000099',
      type: 'transfer',
      amount: '250000',
      category: 'Chuyển khoản',
      note: 'Chuyển tiền tiết kiệm',
      date: '2026-12-03T08:00:00.000Z',
      balance_movement_type: 'transfer',
      balance_movement_type_2: 'transfer',
      linked_asset_id: 'cash-1',
      balance_effect: 'decrease',
      linked_asset_id_2: 'bank-1',
      balance_effect_2: 'increase',
      linked_asset_name: 'Ví tiền mặt',
      linked_asset_name_2: 'Tài khoản ngân hàng',
      source_space_id: 'space-1',
    };
    const app = createHarness({
      sessions: [Promise.resolve({ data: { session: signedInSession }, error: null })],
      rpcResults: {
        list_visible_space_transactions: [
          { data: [transfer], error: null },
          { data: [transfer], error: null },
        ],
        get_visible_transaction_summary: [{
          data: [{
            transaction_count: 1, income_count: 0, expense_count: 0, transfer_count: 1,
            total_income: 0, total_expense: 0, total_transfers: 250000,
          }],
          error: null,
        }],
      },
    });
    await flushPromises();

    const history = app.elements.get('#transactionList').innerHTML;
    assert.equal((history.match(/class="transaction-row [^"]*transfer/g) || []).length, 1);
    assert.match(history, /class="transaction-row .*transfer"/);
    assert.match(history, /Chuyển tiền tiết kiệm/);
    assert.match(history, /Chuyển khoản/);
    assert.match(history, /Ví tiền mặt → Tài khoản ngân hàng/);
    assert.match(history, /250\.000 ₫/);
    assert.doesNotMatch(history, /data-edit-kind="transaction"|data-delete-transaction/);
    assert.equal(app.elements.get('#filteredCount').textContent, '1');
    assert.equal(app.elements.get('#filteredSumLabel').textContent, 'DÒNG TIỀN RÒNG');
    assert.equal(app.elements.get('#filteredSum').textContent, '+0 ₫');
});
