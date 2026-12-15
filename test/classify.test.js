'use strict';

const test   = require('node:test');
const assert = require('node:assert/strict');

const { buildClassifier, matchIncomeType, S04_CATEGORY_PACK } = require('../src/tax/classify');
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
