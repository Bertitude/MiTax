'use strict';

const test   = require('node:test');
const assert = require('node:assert/strict');

const {
  buildClassifier,
  matchIncomeType,
  S04_CATEGORY_PACK,
  SCHEDULE1_EXPENSE_LINES,
  mapExpenseToSchedule1Line,
} = require('../src/tax/classify');
const { generateS04 } = require('../src/tax/s04');

// ─── Word-boundary matching: the false positives that motivated the rewrite ──

test('matchIncomeType: "rent" no longer matches inside other words', () => {
  assert.equal(matchIncomeType('CURRENT ACCOUNT TRANSFER'), null);   // cur-RENT
  assert.equal(matchIncomeType('PARENT PAYMENT'), null);
  assert.equal(matchIncomeType('APARTMENT VIEWING'), null);
  assert.equal(matchIncomeType('RENT RECEIVED'), 'rental');          // the real thing still works
});

test('matchIncomeType: "interest" no longer matches PINTEREST', () => {
  assert.equal(matchIncomeType('PINTEREST INC'), null);
  assert.equal(matchIncomeType('INTEREST PAYMENT'), 'investment');
});

test('classifier: a categorized transaction is NEVER classified from its payee text', () => {
  // The user categorized this credit as Groceries; the payee containing an
  // income keyword must not override that into rental income.
  const classify = buildClassifier({
    categories: [{ id: 1, name: 'Groceries' }],
    userCategoryMappings: {},
  });
  const r = classify({ category_id: 1, category_name: 'Groceries', payee: 'RENT REFUND FROM LANDLORD', amount: 5000 });
  assert.equal(r.bucket, 'unclassified');   // Groceries matches no tax bucket — surfaced, not guessed
});

// ─── Priority order ──────────────────────────────────────────────────────────

test('classifier: user mapping outranks the LunchMoney is_income flag', () => {
  const classify = buildClassifier({
    categories: [{ id: 7, name: 'Client Deposits', is_income: true }],
    userCategoryMappings: { 7: { ignore: true } },
  });
  assert.deepEqual(classify({ category_id: 7 }), { bucket: 'ignored', source: 'mapping' });
});

test('classifier: LunchMoney exclude_from_totals / is_group beat everything but mappings', () => {
  const classify = buildClassifier({
    categories: [
      { id: 1, name: 'Transfers', exclude_from_totals: true },
      { id: 2, name: 'Payment Group', is_group: true },
    ],
  });
  assert.deepEqual(classify({ category_id: 1 }), { bucket: 'excluded', source: 'lm-flag' });
  assert.deepEqual(classify({ category_id: 2 }), { bucket: 'excluded', source: 'lm-flag' });
});

test('classifier: is_income categories become income, subtyped from the category name', () => {
  const classify = buildClassifier({
    categories: [
      { id: 1, name: 'Rental Income', is_income: true },
      { id: 2, name: 'Consulting',    is_income: true },   // no subtype keyword → business default
    ],
  });
  assert.deepEqual(classify({ category_id: 1 }), { bucket: 'income:rental',   source: 'lm-flag' });
  assert.deepEqual(classify({ category_id: 2 }), { bucket: 'income:business', source: 'lm-flag' });
});

test('classifier: income is NEVER keyword-guessed — only LunchMoney flags or mappings create income', () => {
  const classify = buildClassifier({
    categories: [{ id: 1, name: 'Deposits' }],   // not flagged as income
  });
  // Income-looking payee text on an uncategorized credit: not counted.
  assert.deepEqual(classify({ payee: 'CLIENT PAYMENT — ACME LTD' }), { bucket: 'unclassified', source: 'none' });
  // Income-looking CATEGORY NAME without LunchMoney's income flag: not counted.
  const classify2 = buildClassifier({ categories: [{ id: 2, name: 'Business Income' }] });   // flag missing
  assert.deepEqual(classify2({ category_id: 2, category_name: 'Business Income' }), { bucket: 'unclassified', source: 'none' });
});

test('classifier: deductible keyword fallback still works on category names (flagged as a guess)', () => {
  const classify = buildClassifier({ categories: [{ id: 1, name: 'Office Supplies' }] });
  assert.deepEqual(classify({ category_id: 1, category_name: 'Office Supplies' }), { bucket: 'expense', source: 'keyword' });
});

// ─── End-to-end through generateS04 (injected data, no API) ─────────────────

const CATS = [
  { id: 1, name: 'Business Income', is_income: true },
  { id: 2, name: 'Office Supplies' },                          // deductible via keyword
  { id: 3, name: 'Transfers', exclude_from_totals: true },
  { id: 4, name: 'Weird Stuff' },                              // matches nothing
];

test('generateS04: refunds in expense categories net against expenses, never income', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    transactions: [
      { date: '2023-02-01', amount: 100000, category_id: 1, category_name: 'Business Income', payee: 'CLIENT' },
      { date: '2023-03-01', amount: -10000, category_id: 2, category_name: 'Office Supplies', payee: 'STAPLES' },
      { date: '2023-03-15', amount:   2000, category_id: 2, category_name: 'Office Supplies', payee: 'STAPLES RETURN' },
    ],
    categories: CATS,
    manualData: { useActualExpenses: true },
  });

  assert.equal(r.income.grossIncome, 100000);          // refund is NOT income
  assert.equal(r.deductions.actualExpenses, 8000);     // 10,000 − 2,000 refund
});

test('generateS04: transfers and unclassified credits never count as income — and are reported', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    transactions: [
      { date: '2023-02-01', amount: 100000, category_id: 1, category_name: 'Business Income', payee: 'CLIENT' },
      { date: '2023-04-01', amount:  50000, category_id: 3, category_name: 'Transfers', payee: 'FROM SAVINGS CURRENT ACCOUNT' },
      { date: '2023-05-01', amount:   7000, category_id: 4, category_name: 'Weird Stuff', payee: 'MYSTERY CREDIT' },
    ],
    categories: CATS,
  });

  assert.equal(r.income.grossIncome, 100000);
  assert.equal(r.classification.excludedTotal, 50000);
  assert.equal(r.classification.unclassifiedCredits, 7000);
  assert.ok(r.notes.some(n => n.includes('NOT counted as income')));
});

test('generateS04: income reversals (debits in an income category) reduce that income', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    transactions: [
      { date: '2023-02-01', amount: 100000, category_id: 1, category_name: 'Business Income', payee: 'CLIENT' },
      { date: '2023-02-20', amount: -20000, category_id: 1, category_name: 'Business Income', payee: 'CLIENT CHARGEBACK' },
    ],
    categories: CATS,
  });
  assert.equal(r.income.businessProfessionalIncome, 80000);
});

test('generateS04: an uncategorized income-looking credit is NOT counted, and the report says why', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    transactions: [
      { date: '2023-02-01', amount: 30000, payee: 'CLIENT PAYMENT — ACME' },   // uncategorized
    ],
    categories: CATS,
  });
  assert.equal(r.income.grossIncome, 0);
  assert.equal(r.classification.unclassifiedCredits, 30000);
  assert.ok(r.notes.some(n => n.includes('not flagged as income in LunchMoney')));
});

test('S04_CATEGORY_PACK: income categories carry is_income, Transfers is excluded, mappings are valid', () => {
  const income = S04_CATEGORY_PACK.filter(c => c.isIncome);
  assert.equal(income.length, 5);
  assert.ok(income.every(c => c.mapping.startsWith('income:')));
  const transfers = S04_CATEGORY_PACK.find(c => c.name === 'Transfers');
  assert.equal(transfers.excludeFromTotals, true);
  assert.equal(transfers.mapping, 'ignore');
  const valid = ['income:business', 'income:foreign', 'income:investment', 'income:rental', 'income:other', 'expense', 'ignore'];
  assert.ok(S04_CATEGORY_PACK.every(c => valid.includes(c.mapping)));
});

test('buildMonthlyBreakdown: uses classify(tx) — skips transfers/ignored/unclassified and nets reversals & refunds', async () => {
  const r = await generateS04({
    year: 2024,
    apiKey: null,
    transactions: [
      // Month 2 (Feb): 100k income - 15k reversal = 85k; 20k expense - 5k refund = 15k; net = 70k
      { date: '2024-02-05', amount:  100_000, category_id: 1, category_name: 'Business Income', payee: 'CLIENT A' },
      { date: '2024-02-12', amount:  -15_000, category_id: 1, category_name: 'Business Income', payee: 'CLIENT A REFUND' },
      { date: '2024-02-15', amount:  -20_000, category_id: 2, category_name: 'Office Supplies', payee: 'STAPLES' },
      { date: '2024-02-20', amount:    5_000, category_id: 2, category_name: 'Office Supplies', payee: 'STAPLES RETURN' },
      // Excluded transfer, unclassified credit, and user-ignored category — must all be skipped
      { date: '2024-02-22', amount:  500_000, category_id: 3, category_name: 'Transfers', payee: 'FROM SAVINGS' },
      { date: '2024-02-25', amount:   40_000, category_id: 4, category_name: 'Weird Stuff', payee: 'MYSTERY CREDIT' },
      { date: '2024-02-26', amount:  -12_000, category_id: 5, category_name: 'Personal', payee: 'IGNORED' },
      // Month 3 (Mar): refund larger than expense in month → floored at 0 (never negative)
      { date: '2024-03-04', amount:    8_000, category_id: 2, category_name: 'Office Supplies', payee: 'PRIOR MONTH RETURN' },
      { date: '2024-03-10', amount:   -5_000, category_id: 1, category_name: 'Business Income', payee: 'PRIOR MONTH REVERSAL' },
    ],
    categories: [...CATS, { id: 5, name: 'Personal' }],
    userCategoryMappings: { 5: { ignore: true } },
  });

  const feb = r.monthlyBreakdown[1];
  assert.equal(feb.month, 2);
  assert.equal(feb.income, 85_000);
  assert.equal(feb.expenses, 15_000);
  assert.equal(feb.net, 70_000);

  const mar = r.monthlyBreakdown[2];
  assert.equal(mar.month, 3);
  assert.equal(mar.income, 0);
  assert.equal(mar.expenses, 0);
  assert.equal(mar.net, 0);
});

// ─── TAJ Schedule 1 Page 1 Expense Lines (Lines 8–37) ───────────────────────

test('SCHEDULE1_EXPENSE_LINES: defines all 30 verbatim TAJ Schedule 1 lines (8 through 37)', () => {
  assert.equal(SCHEDULE1_EXPENSE_LINES.length, 30);
  assert.deepEqual(
    SCHEDULE1_EXPENSE_LINES.map(l => l.line),
    Array.from({ length: 30 }, (_, i) => i + 8),
  );
  assert.equal(SCHEDULE1_EXPENSE_LINES[0].label, 'Rent');
  assert.equal(SCHEDULE1_EXPENSE_LINES[6].label, 'Utilities (Light, Water & Telephone)');
  assert.equal(SCHEDULE1_EXPENSE_LINES[25].label, 'Royal/Franchises/Licenses/Patent Fees');
  assert.equal(SCHEDULE1_EXPENSE_LINES[29].label, 'Other Expenses');
});

test('mapExpenseToSchedule1Line: auto-detects Schedule 1 lines and honors valid user overrides', () => {
  // Auto defaults
  assert.equal(mapExpenseToSchedule1Line('Rent Paid (Business)'), 8);
  assert.equal(mapExpenseToSchedule1Line('Payroll & Wages'), 9);
  assert.equal(mapExpenseToSchedule1Line('Car Maintenance'), 11);
  assert.equal(mapExpenseToSchedule1Line('Bank Fees'), 12);
  assert.equal(mapExpenseToSchedule1Line('Internet & Phone'), 14);
  assert.equal(mapExpenseToSchedule1Line('Professional Services'), 17);
  assert.equal(mapExpenseToSchedule1Line('Business Travel'), 20);
  assert.equal(mapExpenseToSchedule1Line('Advertising & Marketing'), 23);
  assert.equal(mapExpenseToSchedule1Line('Business Insurance'), 31);
  assert.equal(mapExpenseToSchedule1Line('Software & Subscriptions'), 33);
  assert.equal(mapExpenseToSchedule1Line('Home Maintenance'), 34);
  assert.equal(mapExpenseToSchedule1Line('Office Supplies'), 37);
  assert.equal(mapExpenseToSchedule1Line(''), 37);

  // User override wins over auto-detect
  assert.equal(mapExpenseToSchedule1Line('Office Supplies', { schedule1Line: 17 }), 17);
  assert.equal(mapExpenseToSchedule1Line('Rent Paid', { schedule1Line: '23' }), 23);

  // Out-of-range override falls back to auto-detect
  assert.equal(mapExpenseToSchedule1Line('Bank Fees', { schedule1Line: 99 }), 12);
  assert.equal(mapExpenseToSchedule1Line('Bank Fees', { schedule1Line: 5 }), 12);
});

test('generateS04: report.schedule1 aggregates expenses by Schedule 1 line with user overrides and manual additionalExpenses', async () => {
  const r = await generateS04({
    year: 2025,
    apiKey: null,
    transactions: [
      { date: '2025-02-01', amount: 1_000_000, category_id: 1, category_name: 'Business Income', payee: 'CLIENT' },
      { date: '2025-03-01', amount:   -50_000, category_id: 2, category_name: 'Office Supplies', payee: 'STAPLES' },
      { date: '2025-03-05', amount:   -30_000, category_id: 6, category_name: 'Internet & Phone', payee: 'FLOW' },
      { date: '2025-03-10', amount:   -20_000, category_id: 7, category_name: 'Software & Subscriptions', payee: 'GITHUB' },
    ],
    categories: [
      ...CATS,
      { id: 6, name: 'Internet & Phone' },
      { id: 7, name: 'Software & Subscriptions' },
    ],
    userCategoryMappings: {
      // Override Office Supplies (auto Line 37) to Line 17 (Professional Fees)
      2: { isDeductible: true, schedule1Line: 17 },
    },
    manualData: { additionalExpenses: 15_000 },
  });

  assert.equal(r.schedule1.allLines.length, 30);
  assert.equal(r.schedule1.totalExpenses, 115_000);
  assert.equal(r.schedule1.tradingTotal, 115_000);

  const byLine = Object.fromEntries(r.schedule1.lines.map(l => [l.line, l]));
  assert.equal(byLine[14].amount, 30_000);                          // Internet & Phone -> Line 14
  assert.equal(byLine[17].amount, 50_000);                          // Office Supplies overridden -> Line 17
  assert.equal(byLine[33].amount, 20_000);                          // Software & Subscriptions -> Line 33
  assert.equal(byLine[37].amount, 15_000);                          // manual additionalExpenses -> Line 37
  assert.equal(r.schedule1.lines.length, 4);
});

test('generateS04: resolves category names from lmCategories when LunchMoney v2 omits category_name', async () => {
  const r = await generateS04({
    year: 2025,
    apiKey: null,
    transactions: [
      { date: '2025-02-01', amount: 1_000_000, category_id: 1, payee: 'CLIENT' },
      { date: '2025-03-01', amount:   -45_000, category_id: 3365820, payee: 'ADOBE' },
      { date: '2025-03-05', amount:   -25_000, category_id: 3903012, payee: 'UPWORK' },
      { date: '2025-03-10', amount:   -12_000, category_id: 3903008, payee: 'TOTAL' },
    ],
    categories: [
      { id: 1, name: 'Business Income', is_income: true },
      { id: 3365820, name: 'Business — Software & Licenses' },
      { id: 3903012, name: 'Business — Professional & Accounting Fees' },
      { id: 3903008, name: 'Business — Motor Vehicle' },
    ],
  });

  assert.equal(r.deductions.allowableBusinessExpenses, 82_000);
  assert.equal(r.deductions.expenseBreakdown['Business — Software & Licenses'], 45_000);
  assert.equal(r.deductions.expenseBreakdown['Business — Professional & Accounting Fees'], 25_000);
  assert.equal(r.deductions.expenseBreakdown['Business — Motor Vehicle'], 12_000);
  const byLine = Object.fromEntries(r.schedule1.lines.map(l => [l.line, l]));
  assert.equal(byLine[33].amount, 45_000);
  assert.equal(byLine[16].amount || byLine[17].amount, 25_000);
  assert.equal(byLine[11].amount, 12_000);
});
