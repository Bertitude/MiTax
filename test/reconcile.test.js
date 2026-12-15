'use strict';

const test   = require('node:test');
const assert = require('node:assert/strict');

const { reconcile, classifyImportRows } = require('../src/reconcile');

// LM tx shape (subset used by reconcile)
const lm = (id, date, amount, payee) => ({ id, date, amount, payee });

test('reconcile: flags a genuine sign mismatch', () => {
  const parsed = [{ date: '2024-03-01', amount: -5000, payee: 'GROCERY' }]; // expense
  const lmTxs  = [lm(1, '2024-03-01', 5000, 'GROCERY')];                     // LM has it as income
  const r = reconcile(parsed, lmTxs, []);
  assert.equal(r.signMismatches.length, 1);
  assert.equal(r.signMismatches[0].lmId, 1);
});

test('reconcile: same-day debit+credit of equal magnitude are NOT false-flagged', () => {
  // Both sides have a -500 and a +500 on the same day; each should pair with its
  // same-sign partner rather than cross-pairing into a mismatch.
  const parsed = [
    { date: '2024-03-02', amount: -500, payee: 'ATM WITHDRAWAL' },
    { date: '2024-03-02', amount:  500, payee: 'ATM REVERSAL' },
  ];
  const lmTxs = [
    lm(1, '2024-03-02', -500, 'ATM WITHDRAWAL'),
    lm(2, '2024-03-02',  500, 'ATM REVERSAL'),
  ];
  const r = reconcile(parsed, lmTxs, []);
  assert.equal(r.signMismatches.length, 0);
});

test('reconcile: a flipped row is flagged, not masked by a same-sign neighbour (N10)', () => {
  // SALARY (+50000) and RENT (-50000) on the same day; LM has BOTH sign-flipped.
  // Payee-exact matching must flag each flip rather than cross-pairing them.
  const parsed = [
    { date: '2024-05-01', amount:  50000, payee: 'SALARY' },
    { date: '2024-05-01', amount: -50000, payee: 'RENT' },
  ];
  const lmTxs = [
    lm(1, '2024-05-01', -50000, 'SALARY'),  // flipped
    lm(2, '2024-05-01',  50000, 'RENT'),    // flipped
  ];
  const r = reconcile(parsed, lmTxs, []);
  assert.equal(r.signMismatches.length, 2);
  assert.deepEqual(r.signMismatches.map(m => m.lmId).sort(), [1, 2]);
});

test('reconcile: statement transactions absent from LM are reported as missing (N23)', () => {
  const parsed = [
    { date: '2024-03-01', amount: -5000, payee: 'GROCERY' },   // in LM
    { date: '2024-03-02', amount: -1200, payee: 'PHARMACY' },  // NOT in LM
  ];
  const lmTxs = [lm(1, '2024-03-01', -5000, 'GROCERY')];
  const r = reconcile(parsed, lmTxs, []);
  assert.equal(r.signMismatches.length, 0);
  assert.equal(r.missingInLM.length, 1);
  assert.equal(r.missingInLM[0].payee, 'PHARMACY');
  assert.equal(r.missingInLM[0].amount, -1200);
});

test('reconcile: phantom only when a statement sentinel confirms it', () => {
  const lmTxs = [
    lm(1, '2024-01-01', 100000, 'Opening Balance'),
    lm(2, '2024-01-31', 120000, 'Closing Balance'),
  ];
  // Only the opening-balance line was seen in the parsed statement.
  const sentinels = [{ date: '2024-01-01', amount: 100000 }];
  const r = reconcile([], lmTxs, sentinels);

  assert.equal(r.phantomBalances.length, 1);
  assert.equal(r.phantomBalances[0].lmId, 1);
  assert.equal(r.suspectedPhantoms.length, 1);
  assert.equal(r.suspectedPhantoms[0].lmId, 2);
});

test('reconcile: no sentinels → balance-like payees are only suspected, never auto-deleted', () => {
  const lmTxs = [lm(1, '2024-01-01', 100000, 'Balance Forward')];
  const r = reconcile([], lmTxs, []);
  assert.equal(r.phantomBalances.length, 0);
  assert.equal(r.suspectedPhantoms.length, 1);
});

// ─── classifyImportRows (import-time duplicate / sign-correction detection) ──

test('classifyImportRows: same-sign twin is a duplicate, opposite-sign twin is a signflip', () => {
  const rows = [
    { date: '2024-03-01', amount: -5000, payee: 'GROCERY' },   // same sign in LM
    { date: '2024-03-02', amount:  9000, payee: 'CLIENT PAY' },// flipped in LM
    { date: '2024-03-03', amount: -1200, payee: 'PHARMACY' },  // not in LM
  ];
  const lmTxs = [
    lm(1, '2024-03-01', -5000, 'GROCERY'),
    lm(2, '2024-03-02', -9000, 'CLIENT PAY'),
  ];
  const r = classifyImportRows(rows, lmTxs);
  assert.deepEqual(r.map(c => c.status), ['duplicate', 'signflip', 'new']);
  assert.equal(r[0].lmId, 1);
  assert.equal(r[1].lmId, 2);
  assert.equal(r[1].lmAmount, -9000);
});

test('classifyImportRows: payee match outranks sign — a flipped row is not absorbed by an unrelated same-sign twin', () => {
  // SALARY (+50000) arrives while LM holds a flipped SALARY (-50000) AND an
  // unrelated legitimate +50000 (RENT REFUND) on the same day. The row must
  // correct the flipped SALARY, not count as a duplicate of the refund.
  const rows  = [{ date: '2024-05-01', amount: 50000, payee: 'SALARY' }];
  const lmTxs = [
    lm(1, '2024-05-01', -50000, 'SALARY'),       // flipped twin
    lm(2, '2024-05-01',  50000, 'RENT REFUND'),  // unrelated same-sign
  ];
  const r = classifyImportRows(rows, lmTxs);
  assert.equal(r[0].status, 'signflip');
  assert.equal(r[0].lmId, 1);
});

test('classifyImportRows: each LM transaction is consumed at most once', () => {
  // Two identical parsed rows, one LM twin: first is a duplicate, second is new.
  const rows = [
    { date: '2024-06-01', amount: -300, payee: 'COFFEE' },
    { date: '2024-06-01', amount: -300, payee: 'COFFEE' },
  ];
  const lmTxs = [lm(1, '2024-06-01', -300, 'COFFEE')];
  const r = classifyImportRows(rows, lmTxs);
  assert.deepEqual(r.map(c => c.status), ['duplicate', 'new']);
});

test('classifyImportRows: a fully flipped statement re-import maps every row to a correction', () => {
  const rows = [
    { date: '2024-02-01', amount:  80000, payee: 'CLIENT A' },
    { date: '2024-02-14', amount: -12000, payee: 'INTERNET' },
  ];
  const lmTxs = [
    lm(1, '2024-02-01', -80000, 'CLIENT A'),   // pre-v1.2.22 flipped upload
    lm(2, '2024-02-14',  12000, 'INTERNET'),
  ];
  const r = classifyImportRows(rows, lmTxs);
  assert.deepEqual(r.map(c => c.status), ['signflip', 'signflip']);
  assert.deepEqual(r.map(c => c.lmId), [1, 2]);
});

test('classifyImportRows: rows without a usable date/amount are new', () => {
  const rows = [
    { date: null, amount: -100, payee: 'X' },
    { date: '2024-07-01', amount: -100, payee: 'FX SHOP' },
  ];
  const lmTxs = [{ id: 9, date: '2024-07-01', amount: -100, payee: 'FX SHOP' }];
  const r = classifyImportRows(rows, lmTxs);
  assert.equal(r[0].status, 'new');
  assert.equal(r[1].status, 'duplicate');
  assert.equal(r[1].lmId, 9);
});

test('classifyImportRows: compares native `amount` (ignoring `to_base` sign disagreements)', () => {
  // `amount` is already normalized to MiTax's signed convention (- debit, + credit).
  // `to_base` (budget primary currency, e.g. JMD) must never override either the
  // sign or the native-currency magnitude during import matching.
  const rows = [{ date: '2024-07-01', amount: -100, payee: 'FX SHOP' }];
  const lmTxs = [{ id: 9, date: '2024-07-01', amount: 100, to_base: -100, payee: 'FX SHOP' }];
  const r = classifyImportRows(rows, lmTxs);
  assert.equal(r[0].status, 'signflip');
  assert.equal(r[0].lmId, 9);
  assert.equal(r[0].lmAmount, 100);
});

test('classifyImportRows: foreign-currency USD statements match native `amount`, not JMD `to_base` (Wise/PayPal/Stripe/UNFCU)', () => {
  // Primary currency in LunchMoney is JMD (~157 JMD/USD), while the imported
  // statement is in USD. Comparing against `to_base` (-7850 JMD) instead of
  // native `amount` (-50 USD) previously broke duplicate & sign-flip detection
  // for every foreign-currency statement.
  const rows = [
    { date: '2024-08-01', amount: -50.00,  currency: 'USD', payee: 'WISE FEE' },
    { date: '2024-08-02', amount:  250.00, currency: 'USD', payee: 'STRIPE PAYOUT' },
    { date: '2024-08-03', amount: -75.00,  currency: 'USD', payee: 'PAYPAL HOSTING' },
    { date: '2024-08-04', amount: -100.00, currency: 'USD', payee: 'UNFCU NEW CHARGE' },
  ];
  const lmTxs = [
    // Exact USD expense duplicate (to_base is -7850 JMD)
    { id: 101, date: '2024-08-01', amount: '-50.0000',  currency: 'usd', to_base: -7850.00,  payee: 'WISE FEE' },
    // Exact USD income duplicate (to_base is +39250 JMD)
    { id: 102, date: '2024-08-02', amount: '250.0000',  currency: 'usd', to_base: 39250.00,  payee: 'STRIPE PAYOUT' },
    // Sign-flipped USD expense (stored as +75 USD in LM; to_base disagrees in both magnitude and sign)
    { id: 103, date: '2024-08-03', amount: '75.0000',   currency: 'usd', to_base: -11775.00, payee: 'PAYPAL HOSTING' },
    // Unrelated tiny USD row whose JMD to_base happens to be -100.00 — must NOT falsely match the -100 USD row!
    { id: 104, date: '2024-08-04', amount: '-0.6400',   currency: 'usd', to_base: -100.00,   payee: 'UNFCU NEW CHARGE' },
  ];

  const r = classifyImportRows(rows, lmTxs);
  assert.deepEqual(r.map(c => c.status), ['duplicate', 'duplicate', 'signflip', 'new']);
  assert.equal(r[0].lmId, 101);
  assert.equal(r[0].lmAmount, -50);
  assert.equal(r[1].lmId, 102);
  assert.equal(r[1].lmAmount, 250);
  assert.equal(r[2].lmId, 103);
  assert.equal(r[2].lmAmount, 75);
});

test('reconcile: foreign-currency USD statements compare native `amount` and ignore malformed LM amounts', () => {
  const parsed = [
    { date: '2024-09-01', amount: -40.00, currency: 'USD', payee: 'WISE TRANSFER' },
    { date: '2024-09-02', amount:  120.00, currency: 'USD', payee: 'PAYPAL CLIENT' },
  ];
  const lmTxs = [
    { id: 201, date: '2024-09-01', amount: '-40.0000', currency: 'usd', to_base: -6280, payee: 'WISE TRANSFER' },
    { id: 202, date: '2024-09-02', amount: '-120.0000', currency: 'usd', to_base: -18840, payee: 'PAYPAL CLIENT' }, // flipped
    { id: 203, date: '2024-09-02', amount: 'bad', currency: 'usd', to_base: 18840, payee: 'MALFORMED' },
  ];
  const r = reconcile(parsed, lmTxs, []);
  assert.equal(r.signMismatches.length, 1);
  assert.equal(r.signMismatches[0].lmId, 202);
  assert.equal(r.signMismatches[0].lmAmount, -120);
  assert.equal(r.signMismatches[0].parsedAmount, 120);
  assert.equal(r.missingInLM.length, 0);
});

test('classifyImportRows: a row whose `amount` is unparseable is excluded even with a valid to_base', () => {
  const rows = [{ date: '2024-07-01', amount: -50, payee: 'BAD ROW' }];
  const lmTxs = [{ id: 5, date: '2024-07-01', amount: 'not-a-number', to_base: -50, payee: 'BAD ROW' }];
  const r = classifyImportRows(rows, lmTxs);
  assert.equal(r[0].status, 'new');   // the malformed LM row was never bucketed
});
