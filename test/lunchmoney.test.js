'use strict';

const test   = require('node:test');
const assert = require('node:assert/strict');

const lm = require('../src/lunchmoney');
const { describeLmFailure, resolveTxAmount } = lm;

// ─── Mock fetch helper ──────────────────────────────────────────────────────

function jsonResponse(body, status = 200, headers = {}) {
  const hdrs = new Headers(headers);
  const raw = body === null ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: hdrs,
    async text() { return raw; },
  };
}

/**
 * Replace globalThis.fetch for the duration of `fn(calls)`, recording every
 * `{ url, opts }` call and dispatching to `handler(url, opts, index)`.
 */
async function withMockFetch(handler, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    const idx = calls.length;
    calls.push({ url, opts });
    return handler(url, opts, idx);
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = original;
  }
}

// ─── describeLmFailure ──────────────────────────────────────────────────────

// describeLmFailure is the single point that turns a raw LunchMoney API
// failure into an actionable hint — every lmRequest() throw site appends it,
// so every consumer (IPC handlers, error banners, toasts) gets the same
// useful context automatically. See CHANGELOG: the $0 transaction views were
// caused by exactly this class of failure going unclassified and silently
// swallowed into fake empty data.

test('describeLmFailure: 401/403 point at reconnecting the API key', () => {
  assert.match(describeLmFailure({ status: 401 }), /reconnect it in Settings/i);
  assert.match(describeLmFailure({ status: 403 }), /reconnect it in Settings/i);
});

test('describeLmFailure: 429 points at rate limiting', () => {
  assert.match(describeLmFailure({ status: 429 }), /rate-limiting/i);
});

test('describeLmFailure: 5xx points at a temporary server error', () => {
  assert.match(describeLmFailure({ status: 500 }), /server/i);
  assert.match(describeLmFailure({ status: 503 }), /server/i);
});

test('describeLmFailure: node network error codes point at a network problem', () => {
  assert.match(describeLmFailure({ code: 'ECONNRESET', message: 'socket hang up' }), /network problem/i);
  assert.match(describeLmFailure({ code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' }), /network problem/i);
});

test('describeLmFailure: Node built-in fetch (undici) cause codes point at a network problem', () => {
  const err = new TypeError('fetch failed');
  err.cause = Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' });
  assert.match(describeLmFailure(err), /network problem/i);

  const undiciErr = new TypeError('fetch failed');
  undiciErr.cause = { code: 'UND_ERR_CONNECT_TIMEOUT', message: 'Connect Timeout Error' };
  assert.match(describeLmFailure(undiciErr), /network problem/i);
});

test('describeLmFailure: "Premature close" body-stream errors point at a network problem', () => {
  // The bug this whole mechanism was built to catch: a response whose BODY
  // stream closes mid-read, well after headers arrived successfully.
  assert.match(describeLmFailure({ message: 'Premature close' }), /network problem/i);
  assert.match(describeLmFailure({ message: 'LunchMoney response body could not be read: Premature close' }), /network problem/i);
});

test('describeLmFailure: unexpected response shape points at a temporary issue, not user data', () => {
  assert.match(
    describeLmFailure({ status: 200, message: 'LunchMoney returned a non-JSON response for GET /transactions' }),
    /unexpected response/i
  );
  assert.match(
    describeLmFailure({ status: 200, message: 'Unexpected LunchMoney response for GET /transactions: no "transactions" array in body' }),
    /unexpected response/i
  );
});

test('describeLmFailure: an ordinary/unrecognized error gets no hint (null)', () => {
  assert.equal(describeLmFailure({ status: 400, message: 'bad request' }), null);
  assert.equal(describeLmFailure(null), null);
});

// ─── resolveTxAmount ────────────────────────────────────────────────────────

test('resolveTxAmount: to_base disagreeing in sign with amount does not flip the result', () => {
  assert.equal(resolveTxAmount({ amount: 100, to_base: -100 }), 100);
  assert.equal(resolveTxAmount({ amount: -100, to_base: 100 }), -100);
});

test('resolveTxAmount: to_base still supplies the magnitude for currency conversion', () => {
  assert.equal(resolveTxAmount({ amount: 50, to_base: 7500 }), 7500);
  assert.equal(resolveTxAmount({ amount: -50, to_base: -7500 }), -7500);
});

test('resolveTxAmount: falls back entirely to amount when to_base is absent', () => {
  assert.equal(resolveTxAmount({ amount: 42 }), 42);
  assert.equal(resolveTxAmount({ amount: -42, to_base: null }), -42);
  assert.equal(resolveTxAmount({ amount: '-13.5' }), -13.5);
});

test('resolveTxAmount: zero, missing, or unparseable amounts resolve to 0', () => {
  assert.equal(resolveTxAmount({ amount: 0, to_base: 500 }), 0);
  assert.equal(resolveTxAmount({ amount: undefined }), 0);
  assert.equal(resolveTxAmount({ amount: 'not-a-number' }), 0);
  assert.equal(resolveTxAmount({}), 0);
});

// ─── API v2 transport, headers, retries, error formatting ───────────────────

test('v2 transport: uses api.lunchmoney.dev/v2, global fetch, premature-close headers, and no node-fetch compress option', async () => {
  await withMockFetch(
    () => jsonResponse({ id: 1, name: 'Jane Doe', email: 'jane@example.com', budget_name: 'Personal', primary_currency: 'jmd' }),
    async (calls) => {
      const me = await lm.getMe('secret-key');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://api.lunchmoney.dev/v2/me');
      assert.equal(calls[0].opts.method, 'GET');
      assert.equal(calls[0].opts.headers.Authorization, 'Bearer secret-key');
      assert.equal(calls[0].opts.headers['Accept-Encoding'], 'identity');
      assert.equal(calls[0].opts.headers.Connection, 'close');
      assert.equal('compress' in calls[0].opts, false);
      assert.ok(calls[0].opts.signal instanceof AbortSignal);

      // Normalized v2 -> backward-compatible MiTax fields
      assert.equal(me.user_name, 'Jane Doe');
      assert.equal(me.name, 'Jane Doe');
      assert.equal(me.user_email, 'jane@example.com');
      assert.equal(me.budget_name, 'Personal');
      assert.equal(me.primary_currency, 'jmd');
    }
  );
});

test('v2 transport: retries 429 honoring Retry-After and surfaces v2 validation errors with hints', async () => {
  let attempts = 0;
  await withMockFetch(
    () => {
      attempts++;
      if (attempts === 1) return jsonResponse({ message: 'Too many requests' }, 429, { 'retry-after': '0' });
      return jsonResponse({ name: 'OK User', budget_name: 'Budget' }, 200);
    },
    async () => {
      const me = await lm.getMe('k');
      assert.equal(attempts, 2);
      assert.equal(me.user_name, 'OK User');
    }
  );

  await withMockFetch(
    () => jsonResponse({
      message: 'Request Validation Failure',
      errors: [{ errMsg: 'must have required property "name"' }],
    }, 400),
    async () => {
      await assert.rejects(
        () => lm.createAsset('k', { name: '' }),
        err => {
          assert.equal(err.status, 400);
          assert.match(err.message, /Request Validation Failure/);
          assert.match(err.message, /required property "name"/);
          return true;
        }
      );
    }
  );

  await withMockFetch(
    () => jsonResponse({ message: 'Invalid token' }, 401),
    async () => {
      await assert.rejects(
        () => lm.getMe('bad'),
        err => {
          assert.equal(err.status, 401);
          assert.match(err.message, /reconnect it in Settings/i);
          return true;
        }
      );
    }
  );
});

// ─── Manual Accounts (formerly Assets) & Plaid Accounts ─────────────────────

test('getAssets & getAllLmAccounts: calls /v2/manual_accounts and normalizes account shapes', async () => {
  await withMockFetch(
    (url) => {
      if (url.endsWith('/manual_accounts')) {
        return jsonResponse({
          manual_accounts: [{
            id: 10,
            name: 'NCB Checking',
            display_name: 'NCB Main',
            type: 'cash',
            subtype: 'checking',
            institution_name: 'NCB',
            balance: '150000.0000',
            currency: 'jmd',
            balance_as_of: '2026-06-01',
            exclude_from_transactions: false,
            status: 'active',
          }],
        });
      }
      if (url.endsWith('/plaid_accounts')) {
        return jsonResponse({
          plaid_accounts: [{
            id: 20,
            name: 'UNFCU Savings',
            display_name: null,
            type: 'cash',
            subtype: 'savings',
            institution_name: 'UNFCU',
            balance: '2450.5000',
            currency: 'usd',
            balance_last_update: '2026-06-02T10:00:00Z',
            status: 'active',
          }],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    async (calls) => {
      const all = await lm.getAllLmAccounts('k');
      assert.equal(calls.length, 2);
      assert.equal(all.length, 2);

      const manual = all[0];
      assert.equal(manual.source, 'asset');
      assert.equal(manual.type, 'cash');
      assert.equal(manual.type_name, 'cash');
      assert.equal(manual.subtype, 'checking');
      assert.equal(manual.subtype_name, 'checking');
      assert.equal(manual.exclude_from_transactions, false);
      assert.equal(manual.exclude_transactions, false);

      const plaid = all[1];
      assert.equal(plaid.source, 'plaid');
      assert.equal(plaid.display_name, 'UNFCU Savings');
      assert.equal(plaid.type_name, 'cash');
      assert.equal(plaid.subtype_name, 'savings');
      assert.equal(plaid.balance_as_of, '2026-06-02T10:00:00Z');
    }
  );
});

test('createAsset: POSTs v2 /manual_accounts schema without legacy v1 keys and normalizes response', async () => {
  await withMockFetch(
    (url, opts) => {
      assert.equal(url, 'https://api.lunchmoney.dev/v2/manual_accounts');
      assert.equal(opts.method, 'POST');
      const body = JSON.parse(opts.body);
      assert.equal(body.name, 'Wise USD');
      assert.equal(body.display_name, 'Wise Business');
      assert.equal(body.type, 'cash');
      assert.equal(body.subtype, 'checking');
      assert.equal(body.currency, 'usd');
      assert.equal(body.balance, '500');
      assert.equal(body.institution_name, 'Wise');
      assert.equal(body.balance_as_of, '2026-01-01');
      assert.equal(body.exclude_from_transactions, true);
      assert.equal(body.closed_on, '2026-12-31');
      assert.equal(body.status, 'closed');
      // Must NOT send v1 keys that fail v2 strict validation
      assert.equal('type_name' in body, false);
      assert.equal('subtype_name' in body, false);
      assert.equal('exclude_transactions' in body, false);

      return jsonResponse({
        id: 77,
        name: body.name,
        display_name: body.display_name,
        type: body.type,
        subtype: body.subtype,
        currency: body.currency,
        balance: '500.0000',
        exclude_from_transactions: true,
        status: 'closed',
        closed_on: '2026-12-31',
      }, 201);
    },
    async () => {
      const created = await lm.createAsset('k', {
        name: 'Wise USD',
        displayName: 'Wise Business',
        typeName: 'cash',
        subtypeName: 'checking',
        currency: 'USD',
        institutionName: 'Wise',
        balance: 500,
        balanceAsOf: '2026-01-01',
        closedOn: '2026-12-31',
        excludeTransactions: true,
      });
      assert.equal(created.id, 77);
      assert.equal(created.type_name, 'cash');
      assert.equal(created.subtype_name, 'checking');
      assert.equal(created.exclude_transactions, true);
    }
  );
});

// ─── Categories ─────────────────────────────────────────────────────────────

test('getCategories: flattens v2 nested category groups and children', async () => {
  await withMockFetch(
    (url) => {
      assert.equal(url, 'https://api.lunchmoney.dev/v2/categories');
      return jsonResponse({
        categories: [
          {
            id: 100,
            name: 'Business Expenses',
            is_group: true,
            is_income: false,
            exclude_from_totals: false,
            children: [
              { id: 101, name: 'Software & Subscriptions', is_group: false, is_income: false, exclude_from_totals: false },
              { id: 102, name: 'Bank Fees', is_group: false, group_id: 100, is_income: false, exclude_from_totals: false },
            ],
          },
          { id: 200, name: 'Business Income', is_group: false, is_income: true, exclude_from_totals: false },
        ],
      });
    },
    async () => {
      const cats = await lm.getCategories('k');
      assert.deepEqual(cats.map(c => c.id), [100, 101, 102, 200]);
      assert.equal(cats[1].group_id, 100);
      assert.equal(cats[3].is_income, true);
    }
  );
});

test('createCategory: POSTs /v2/categories and returns data.id from v2 object response', async () => {
  await withMockFetch(
    (url, opts) => {
      assert.equal(url, 'https://api.lunchmoney.dev/v2/categories');
      assert.equal(opts.method, 'POST');
      const body = JSON.parse(opts.body);
      assert.deepEqual(body, {
        name: 'Foreign Income',
        description: 'Wise / PayPal',
        is_income: true,
        exclude_from_totals: false,
      });
      return jsonResponse({ id: 555, ...body }, 201);
    },
    async () => {
      const id = await lm.createCategory('k', {
        name: 'Foreign Income',
        description: 'Wise / PayPal',
        isIncome: true,
        excludeFromTotals: false,
      });
      assert.equal(id, 555);
    }
  );
});

// ─── Transactions: GET, pagination, sign normalization ──────────────────────

test('getTransactions: paginates with has_more, uses manual_account_id, omits debit_as_negative, and normalizes signs', async () => {
  await withMockFetch(
    (url, _opts, idx) => {
      const parsed = new URL(url);
      assert.equal(parsed.pathname, '/v2/transactions');
      assert.equal(parsed.searchParams.get('start_date'), '2026-01-01');
      assert.equal(parsed.searchParams.get('end_date'), '2026-12-31');
      assert.equal(parsed.searchParams.get('manual_account_id'), '42');
      assert.equal(parsed.searchParams.has('asset_id'), false);
      assert.equal(parsed.searchParams.has('debit_as_negative'), false);
      assert.equal(parsed.searchParams.get('limit'), '100');
      assert.equal(parsed.searchParams.get('offset'), String(idx * 100));

      if (idx === 0) {
        return jsonResponse({
          transactions: [
            // v2 positive = expense/debit → MiTax negative
            { id: 1, date: '2026-01-10', amount: '25.5000', currency: 'usd', to_base: 4000, payee: 'AWS', manual_account_id: 42 },
            // v2 negative = income/credit → MiTax positive
            { id: 2, date: '2026-01-15', amount: '-1200.0000', currency: 'usd', to_base: -188000, payee: 'CLIENT', manual_account_id: 42 },
          ],
          has_more: true,
        });
      }
      return jsonResponse({
        transactions: [
          // Zero must not become -0
          { id: 3, date: '2026-01-20', amount: '0.0000', currency: 'usd', to_base: 0, payee: 'ZERO', manual_account_id: 42 },
        ],
        has_more: false,
      });
    },
    async (calls) => {
      const txs = await lm.getTransactions('k', {
        startDate: '2026-01-01',
        endDate:   '2026-12-31',
        assetId:   42,
      });
      assert.equal(calls.length, 2);
      assert.equal(txs.length, 3);

      // Expense normalized to MiTax negative
      assert.equal(txs[0].amount, '-25.5000');
      assert.equal(txs[0].to_base, -4000);
      assert.equal(txs[0].asset_id, 42);
      assert.equal(txs[0].manual_account_id, 42);
      assert.equal(resolveTxAmount(txs[0]), -4000);

      // Income normalized to MiTax positive
      assert.equal(txs[1].amount, '1200.0000');
      assert.equal(txs[1].to_base, 188000);
      assert.equal(resolveTxAmount(txs[1]), 188000);

      // Zero remains unsigned
      assert.equal(txs[2].amount, '0.0000');
      assert.equal(Object.is(txs[2].to_base, 0), true);
    }
  );
});

test('getTransactions: throws on missing transactions array', async () => {
  await withMockFetch(
    () => jsonResponse({ unexpected: true }),
    async () => {
      await assert.rejects(
        () => lm.getTransactions('k', { startDate: '2026-01-01', endDate: '2026-01-31' }),
        /no "transactions" array/i
      );
    }
  );
});

// ─── Transactions: POST uploadTransactions ──────────────────────────────────

test('uploadTransactions: converts signs to v2 ledger convention, sends manual_account_id & status=reviewed, parses v2 201 response', async () => {
  await withMockFetch(
    (url, opts) => {
      assert.equal(url, 'https://api.lunchmoney.dev/v2/transactions');
      assert.equal(opts.method, 'POST');
      const body = JSON.parse(opts.body);

      assert.equal(body.apply_rules, true);
      assert.equal(body.skip_duplicates, true);
      // Removed v1 options must NOT be present
      assert.equal('debit_as_negative' in body, false);
      assert.equal('check_for_recurring' in body, false);

      assert.equal(body.transactions.length, 2);
      // Expense (-50.25 MiTax) → +50.25 v2
      assert.equal(body.transactions[0].amount, '50.25');
      assert.equal(body.transactions[0].manual_account_id, 42);
      assert.equal(body.transactions[0].category_id, 7);
      assert.equal(body.transactions[0].status, 'reviewed');
      assert.equal('asset_id' in body.transactions[0], false);
      // Income (+1200 MiTax) → -1200 v2
      assert.equal(body.transactions[1].amount, '-1200');
      assert.equal(body.transactions[1].manual_account_id, 42);

      return jsonResponse({
        transactions: [{ id: 901, amount: '50.2500' }],
        skipped_duplicates: [{ date: '2026-02-02', amount: '-1200' }],
      }, 201);
    },
    async () => {
      const res = await lm.uploadTransactions(
        [
          { date: '2026-02-01', payee: 'Coffee', amount: -50.25, currency: 'USD', notes: 'Latte', categoryId: '7' },
          { date: '2026-02-02', payee: 'Client', amount: 1200,   currency: 'USD', notes: 'Invoice' },
        ],
        'k',
        { assetId: '42', skipDuplicates: true, applyRules: true }
      );
      assert.equal(res.success, true);
      assert.equal(res.uploaded, 1);
      assert.deepEqual(res.ids, [901]);
      assert.equal(res.duplicates, 1);
      assert.deepEqual(res.errors, []);
    }
  );
});

// ─── Transactions: GET/:id, PUT/:id, flipTransactionSigns ───────────────────

test('updateTransaction: sends flat v2 body, negates amount, maps asset_id -> manual_account_id', async () => {
  await withMockFetch(
    (url, opts) => {
      assert.equal(url, 'https://api.lunchmoney.dev/v2/transactions/500');
      assert.equal(opts.method, 'PUT');
      const body = JSON.parse(opts.body);
      assert.equal('transaction' in body, false);
      assert.equal(body.payee, 'Updated Merchant');
      assert.equal(body.amount, '88.50');           // MiTax -88.50 → v2 +88.50
      assert.equal(body.manual_account_id, 12);
      assert.equal('asset_id' in body, false);
      assert.equal(body.status, 'reviewed');        // mapped from 'cleared'
      return jsonResponse({
        id: 500,
        payee: 'Updated Merchant',
        amount: '88.5000',
        manual_account_id: 12,
        status: 'reviewed',
      });
    },
    async () => {
      const updated = await lm.updateTransaction('k', 500, {
        payee: 'Updated Merchant',
        amount: '-88.50',
        asset_id: '12',
        status: 'cleared',
      });
      assert.equal(updated.amount, '-88.5000');
      assert.equal(updated.asset_id, 12);
      assert.equal(updated.manual_account_id, 12);
    }
  );
});

test('flipTransactionSigns: round-trips v2 GET -> PUT sign flip and skips 404/zero cleanly', async () => {
  const putBodies = [];
  const progressEvents = [];

  await withMockFetch(
    (url, opts) => {
      if (url.endsWith('/transactions/1') && opts.method === 'GET') {
        // v2 +5000 (expense) should flip to v2 -5000 (income)
        return jsonResponse({ id: 1, amount: '5000.0000' });
      }
      if (url.endsWith('/transactions/1') && opts.method === 'PUT') {
        const b = JSON.parse(opts.body);
        putBodies.push({ id: 1, body: b });
        return jsonResponse({ id: 1, amount: b.amount });
      }
      if (url.endsWith('/transactions/2') && opts.method === 'GET') {
        return jsonResponse({ message: 'Transaction does not exist' }, 404);
      }
      if (url.endsWith('/transactions/3') && opts.method === 'GET') {
        return jsonResponse({ id: 3, amount: '0.0000' });
      }
      throw new Error(`Unexpected ${opts.method} ${url}`);
    },
    async () => {
      const res = await lm.flipTransactionSigns('k', [1, 2, 3], p => progressEvents.push(p));
      assert.equal(res.ok, 1);
      assert.deepEqual(res.skipped, [2, 3]);
      assert.deepEqual(res.failed, []);
      assert.deepEqual(putBodies, [{ id: 1, body: { amount: '-5000.0000' } }]);
      assert.deepEqual(progressEvents, [
        { done: 1, total: 3 },
        { done: 2, total: 3 },
        { done: 3, total: 3 },
      ]);
    }
  );
});

// ─── Transactions: DELETE/:id (204 No Content) ──────────────────────────────

test('deleteTransaction: calls DELETE /v2/transactions/:id and handles 204 No Content cleanly', async () => {
  await withMockFetch(
    (url, opts) => {
      assert.equal(url, 'https://api.lunchmoney.dev/v2/transactions/99');
      assert.equal(opts.method, 'DELETE');
      assert.equal('Content-Type' in opts.headers, false);
      return {
        ok: true,
        status: 204,
        headers: new Headers(),
        async text() { throw new Error('should not read body on 204'); },
      };
    },
    async () => {
      const res = await lm.deleteTransaction('k', 99);
      assert.deepEqual(res, { deleted: true });
    }
  );
});
