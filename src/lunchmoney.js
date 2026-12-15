/**
 * LunchMoney API v2 Client
 * Docs: https://lunchmoney.dev (OpenAPI: https://api.lunchmoney.dev/v2)
 *
 * Sign-convention adapter boundary:
 *   LunchMoney API v2 uses the standard bank-ledger / accounting convention
 *   and removed the v1 `debit_as_negative` parameter:
 *     - API v2: positive (+) = debit / expense / outflow
 *               negative (-) = credit / income / inflow
 *   MiTax (parsers, reconcile, S04 tax engine, dashboard, renderer) uses the
 *   cash-flow convention everywhere:
 *     - MiTax:  negative (-) = debit / expense / outflow
 *               positive (+) = credit / income / inflow
 *   Every transaction crossing this module is normalized at the boundary:
 *     - Inbound  (GET /transactions, GET /transactions/:id, PUT response):
 *       `normalizeTransaction()` negates `amount` and `to_base` into MiTax's
 *       convention and aliases v2 `manual_account_id` → `asset_id` for
 *       backward compatibility with callers.
 *     - Outbound (POST /transactions, PUT /transactions/:id):
 *       `toLmV2Amount()` negates MiTax `amount` into v2's ledger convention,
 *       maps `assetId` / `asset_id` → `manual_account_id` (integer), and uses
 *       v2's `status` enum (`'reviewed'` | `'unreviewed'`).
 *
 * Other v1 → v2 adapters preserved for backward compatibility:
 *   - `/assets` → `/manual_accounts` (`type`→`type_name`, `subtype`→`subtype_name`,
 *     `exclude_from_transactions`→`exclude_transactions`, tagged `source: 'asset'`).
 *   - `/categories`: v2 returns hierarchical groups with nested `children`;
 *     `getCategories()` flattens them so every caller sees all subcategories,
 *     and `createCategory()` reads `data.id` (v2 returns the full object).
 *   - `/me`: aliases v2 `name`/`email` → `user_name`/`user_email` alongside the
 *     native v2 keys.
 *   - `DELETE /transactions/:id`: real v2 deletion returning HTTP 204 No Content.
 */

const LM_BASE = 'https://api.lunchmoney.dev/v2';

// ─── API Helpers ────────────────────────────────────────────────────────────

// Retry budget for transient errors (network blips, 429, 5xx). Delays: 1s, 2s, 4s.
const MAX_RETRIES   = 3;
const RETRY_BASE_MS = 1000;
// Per-request timeout so a stalled connection can't hang the UI indefinitely.
const REQUEST_TIMEOUT_MS = 30000;

// Node-level and undici (built-in fetch) transient network error codes worth
// retrying — DNS blips (common on Windows / flaky Wi-Fi), TCP resets,
// connection timeouts, etc. We avoid blanket-retrying all errors so that 4xx
// responses (which throw via `res.ok` check below) still fail fast.
const RETRYABLE_NET_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN',    // DNS resolution failed / temporarily unavailable
  'ECONNRESET', 'ECONNREFUSED',
  'ETIMEDOUT', 'ESOCKETTIMEDOUT',
  'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH',
  // Node built-in fetch (undici) transient socket / timeout codes
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED',
]);

/** Extract an error code from `err` or Node fetch's wrapped `err.cause`. */
function getErrorCode(err) {
  if (!err) return null;
  return err.code || (err.cause && err.cause.code) || null;
}

/** Combine `err.message` and `err.cause.message` for pattern matching. */
function getErrorMessage(err) {
  if (!err) return '';
  const top = String(err.message || '');
  const cause = err.cause && err.cause.message ? String(err.cause.message) : '';
  return cause && !top.includes(cause) ? `${top} (${cause})` : top;
}

/**
 * Classify a LunchMoney API failure into a short, actionable hint. Every
 * lmRequest() throw site appends this to the raw error message, so every
 * consumer — IPC handler responses, error banners, toasts — gets the same
 * useful context automatically instead of a bare "failed" that sends the
 * user (and us) hunting for the actual cause.
 */
function describeLmFailure(err) {
  if (!err) return null;
  const status = err.status;
  const code   = getErrorCode(err);
  const msg    = getErrorMessage(err);

  if (status === 401 || status === 403) {
    return 'Your LunchMoney API key may be invalid, expired, or revoked — reconnect it in Settings.';
  }
  if (status === 429) {
    return 'LunchMoney is rate-limiting requests — wait a moment and try again.';
  }
  if (typeof status === 'number' && status >= 500) {
    return "LunchMoney's servers returned an error — this is usually temporary; try again shortly.";
  }
  if ((code && RETRYABLE_NET_CODES.has(code)) || /premature close|timed out/i.test(msg)) {
    return 'This looks like a network problem between this device and LunchMoney (unstable connection, VPN, or firewall) rather than a problem with your data — try again, or check your connection.';
  }
  if (/non-JSON response|no "transactions" array/i.test(msg)) {
    return 'LunchMoney returned an unexpected response — this may be a temporary server issue; try again, and if it persists this is worth reporting.';
  }
  return null;
}

/** Append describeLmFailure's hint to an error's message, in place, and return it. */
function appendFailureHint(err) {
  if (!err) return err;
  const hint = describeLmFailure(err);
  if (hint && !String(err.message || '').includes(hint)) {
    err.message = `${err.message} — ${hint}`;
  }
  return err;
}

function isRetryableNetworkError(err) {
  if (!err) return false;
  const code = getErrorCode(err);
  if (code && RETRYABLE_NET_CODES.has(code)) return true;
  // Built-in fetch (undici) wraps socket errors in TypeError("fetch failed")
  // with details on `err.cause`; check the combined message as a fallback.
  const msg = getErrorMessage(err);
  for (const netCode of RETRYABLE_NET_CODES) {
    if (msg.includes(netCode)) return true;
  }
  return false;
}

// A response body stream can fail AFTER headers arrive and connection-phase
// errors have already passed — the connection closes (proxy/VPN/keep-alive
// hiccup, server-side timeout on a larger response) mid-read. Node surfaces
// this as ERR_STREAM_PREMATURE_CLOSE / "Premature close" / "terminated", which
// is a completely different failure point from isRetryableNetworkError above
// (that only covers the initial fetch() call) and was previously going
// unhandled — worse, a naive `.json().catch(() => ({}))` swallowed it into a
// fake empty success, which is what made real transactions disappear as "no data".
function isRetryableBodyError(err) {
  if (!err) return false;
  const code = getErrorCode(err);
  if (code === 'ERR_STREAM_PREMATURE_CLOSE') return true;
  const msg = getErrorMessage(err);
  if (/premature close|terminated|body timeout/i.test(msg)) return true;
  return isRetryableNetworkError(err);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Parse a Retry-After header into milliseconds. Accepts delta-seconds
// ("120") or an HTTP-date; returns null when absent/unparseable so the caller
// falls back to its own backoff. Never returns negative.
function parseRetryAfter(value) {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const when = Date.parse(value);
  if (Number.isFinite(when)) return Math.max(0, when - Date.now());
  return null;
}

/**
 * Format a LunchMoney v2 error body (`{ message, errors: [{ errMsg }] }`)
 * or legacy `{ error }` body into a concise human-readable string.
 */
function formatLmErrorBody(data, status) {
  if (!data || typeof data !== 'object') return `HTTP ${status}`;
  const detailList = Array.isArray(data.errors)
    ? data.errors
        .map(e => (typeof e === 'string' ? e : (e && (e.errMsg || e.message)) || ''))
        .filter(Boolean)
    : [];
  const primary = Array.isArray(data.error)
    ? data.error.join('; ')
    : (data.error || data.message || '');
  if (primary && detailList.length) return `${primary}: ${detailList.join('; ')}`;
  if (detailList.length) return detailList.join('; ');
  if (primary) return String(primary);
  return `HTTP ${status}`;
}

async function lmRequest(method, endpoint, apiKey, body = null, attempt = 0) {
  const isIdempotent = method === 'GET';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    // Mitigations for "Premature close" on larger responses (e.g. a full
    // year of transactions), never seen on small ones (e.g. /manual_accounts):
    //  - Accept-Encoding: identity — a common cause of this exact failure
    //    signature is a gzip stream whose final trailer bytes get truncated
    //    by an intermediary (proxy/AV/CDN); Node's zlib decoder is strict and
    //    throws even though the actual JSON payload arrived intact. Requesting
    //    uncompressed responses removes that failure mode entirely.
    //  - Connection: close — rules out a stale pooled keep-alive socket
    //    (closed server-side, silently reused client-side) as a cause.
    'Accept-Encoding': 'identity',
    Connection: 'close',
  };
  const opts = {
    method,
    headers,
    signal: controller.signal,
  };
  if (body != null) {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await globalThis.fetch(`${LM_BASE}${endpoint}`, opts);
  } catch (err) {
    // A timeout abort surfaces as an AbortError — retry it like a transient
    // network failure (no response was received, so it's safe to re-send).
    const isTimeout = err && (err.name === 'AbortError' || err.type === 'aborted');
    if ((isTimeout || isRetryableNetworkError(err)) && attempt < MAX_RETRIES) {
      const delayMs = RETRY_BASE_MS * Math.pow(2, attempt); // 1s, 2s, 4s
      console.warn(`[LunchMoney] ${method} ${endpoint} → ${isTimeout ? 'timeout' : (getErrorCode(err) || err.message)}; retrying in ${delayMs}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
      await sleep(delayMs);
      return lmRequest(method, endpoint, apiKey, body, attempt + 1);
    }
    if (isTimeout) throw appendFailureHint(new Error(`LunchMoney request timed out after ${REQUEST_TIMEOUT_MS}ms`));
    throw appendFailureHint(err);
  } finally {
    clearTimeout(timer);
  }

  // Retry rate limits on any method (the request was not processed). Retry 5xx
  // only for idempotent GETs — re-sending a POST that the server may have
  // already committed would duplicate transactions (e.g. an upload batch).
  const retryable = res.status === 429 || (res.status >= 500 && isIdempotent);
  if (retryable && attempt < MAX_RETRIES) {
    // Honour Retry-After (seconds, or an HTTP-date) on a 429; otherwise use the
    // exponential backoff. Cap it so a hostile/huge value can't hang the UI.
    const backoff = RETRY_BASE_MS * Math.pow(2, attempt); // 1s, 2s, 4s
    const retryAfter = res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('retry-after')
      : null;
    const delayMs = Math.min(parseRetryAfter(retryAfter) ?? backoff, 60000);
    console.warn(`[LunchMoney] ${method} ${endpoint} → ${res.status}; retrying in ${delayMs}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
    await sleep(delayMs);
    return lmRequest(method, endpoint, apiKey, body, attempt + 1);
  }

  // HTTP 204 No Content / 205 Reset Content (e.g. DELETE /v2/transactions/:id)
  // has no response body by specification.
  if (res.status === 204 || res.status === 205) {
    return {};
  }

  // Read as text first (not .json()) so a non-JSON body — an HTML error page
  // from a proxy/WAF, an empty body, a truncated response — can be shown
  // verbatim in the thrown error instead of being silently swallowed into
  // `{}` and misread downstream as "the request succeeded with no data".
  let rawText;
  try {
    rawText = await res.text();
  } catch (err) {
    // Body-stream failure (e.g. "Premature close") — a different failure
    // point from the connection-phase retry above, since it only surfaces
    // once headers have already arrived and reading the body begins. Retry
    // like any other transient network error, but only for idempotent GETs:
    // the request itself was already fully sent by this point, so retrying
    // a POST risks re-submitting (e.g. duplicating an upload batch).
    if (isIdempotent && isRetryableBodyError(err) && attempt < MAX_RETRIES) {
      const delayMs = RETRY_BASE_MS * Math.pow(2, attempt); // 1s, 2s, 4s
      console.warn(`[LunchMoney] ${method} ${endpoint} → body read failed (${err.message}); retrying in ${delayMs}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
      await sleep(delayMs);
      return lmRequest(method, endpoint, apiKey, body, attempt + 1);
    }
    const wrapped = new Error(
      `LunchMoney response body could not be read for ${method} ${endpoint.split('?')[0]} ` +
      `(HTTP ${res.status}) after ${attempt} retr${attempt === 1 ? 'y' : 'ies'}: ${err.message}`
    );
    wrapped.status = res.status;
    throw appendFailureHint(wrapped);
  }

  let data;
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch (_parseErr) {
    const err = new Error(
      `LunchMoney returned a non-JSON response for ${method} ${endpoint.split('?')[0]} ` +
      `(HTTP ${res.status}): ${rawText ? rawText.slice(0, 300) : '(empty body)'}`
    );
    err.status = res.status;
    throw appendFailureHint(err);
  }

  if (!res.ok) {
    const msg = formatLmErrorBody(data, res.status);
    const err = new Error(`LunchMoney API error: ${msg}`);
    err.status = res.status;   // let callers distinguish auth (401/403) from other failures
    throw appendFailureHint(err);
  }

  // Defensive guard: v2 always uses 4xx/5xx for errors, but keep surfacing an
  // unexpected 200-with-error body so list views can never turn rejections into
  // silent empty data.
  if (data && data.error) {
    const msg = Array.isArray(data.error) ? data.error.join('; ') : String(data.error);
    const err = new Error(`LunchMoney API error (${method} ${endpoint.split('?')[0]}): ${msg}`);
    err.status = res.status;
    throw appendFailureHint(err);
  }
  return data;
}

// ─── v2 Normalization Adapters ───────────────────────────────────────────────

/**
 * Coerce numeric-string IDs (e.g. from HTML <select> values) to integers so
 * LunchMoney v2's strict OpenAPI validation never rejects them with HTTP 400.
 */
function toIntId(val) {
  if (val == null || val === '') return null;
  const n = Number(val);
  return Number.isInteger(n) ? n : val;
}

/**
 * Flip the sign of a numeric string or number while preserving exact decimal
 * string formatting (no float precision drift) and avoiding `-0` / `"-0"`.
 */
function flipAmountSign(val) {
  if (val === null || val === undefined || val === '') return val;
  const num = typeof val === 'number' ? val : parseFloat(val);
  if (!Number.isFinite(num)) return val;

  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (num === 0) return trimmed.replace(/^[+-]/, '');
    if (trimmed.startsWith('-')) return trimmed.slice(1);
    if (trimmed.startsWith('+')) return `-${trimmed.slice(1)}`;
    return `-${trimmed}`;
  }
  return num === 0 ? 0 : -num;
}

/**
 * Convert a MiTax-signed amount (negative = expense, positive = income) into
 * LunchMoney v2's bank-ledger string (positive = expense, negative = income).
 */
function toLmV2Amount(amount) {
  return flipAmountSign(String(amount));
}

/**
 * Map a LunchMoney v2 transaction object to MiTax's backward-compatible shape:
 *  - Negates `amount` and `to_base` from v2 ledger sign (+ debit, - credit)
 *    to MiTax cash-flow sign (- debit, + credit).
 *  - Populates `asset_id` from v2 `manual_account_id` (while preserving
 *    `manual_account_id` and `plaid_account_id`).
 */
function normalizeTransaction(tx) {
  if (!tx || typeof tx !== 'object') return tx;
  const manualAccountId = tx.manual_account_id !== undefined
    ? tx.manual_account_id
    : (tx.asset_id ?? null);

  const normalized = {
    ...tx,
    amount:            flipAmountSign(tx.amount),
    manual_account_id: manualAccountId,
    asset_id:          manualAccountId,
    plaid_account_id:  tx.plaid_account_id ?? null,
  };
  if (tx.to_base !== undefined && tx.to_base !== null) {
    normalized.to_base = flipAmountSign(tx.to_base);
  }
  return normalized;
}

/**
 * Map a LunchMoney v2 manual account object (`/v2/manual_accounts`) to MiTax's
 * backward-compatible asset shape (`type_name`, `subtype_name`,
 * `exclude_transactions`, etc.), while retaining native v2 keys.
 */
function normalizeManualAccount(a) {
  if (!a || typeof a !== 'object') return a;
  const type    = a.type ?? a.type_name ?? 'cash';
  const subtype = a.subtype ?? a.subtype_name ?? null;
  const exclude = a.exclude_from_transactions !== undefined
    ? !!a.exclude_from_transactions
    : !!a.exclude_transactions;
  return {
    ...a,
    display_name:              a.display_name || a.name,
    type,
    type_name:                 type,
    subtype,
    subtype_name:              subtype,
    exclude_from_transactions: exclude,
    exclude_transactions:      exclude,
  };
}

/**
 * Map a LunchMoney v2 Plaid account object (`/v2/plaid_accounts`) to MiTax's
 * unified account shape tagged with `source: 'plaid'`.
 */
function normalizePlaidAccount(p) {
  if (!p || typeof p !== 'object') return p;
  return {
    ...p,
    id:               p.id,
    name:             p.name,
    display_name:     p.display_name || p.name,
    institution_name: p.institution_name,
    currency:         p.currency,
    balance:          p.balance ?? p.current_balance,
    balance_as_of:    p.balance_last_update || p.balance_as_of || p.last_sync || null,
    type_name:        p.type,
    subtype_name:     p.subtype,
    status:           p.status,
    source:           'plaid',
  };
}

/**
 * Flatten v2's nested category tree (`children` inside category groups) so
 * every consumer (tax classifier, starter-pack setup, UI dropdowns) sees both
 * groups and leaf subcategories in a single flat array.
 */
function flattenCategories(categories) {
  const flat = [];
  const seen = new Set();
  const visit = (list, parentGroupId = null) => {
    for (const cat of list || []) {
      if (!cat || typeof cat !== 'object') continue;
      const idKey = cat.id != null ? String(cat.id) : null;
      if (!idKey || !seen.has(idKey)) {
        if (idKey) seen.add(idKey);
        const normalized = parentGroupId != null && cat.group_id == null
          ? { ...cat, group_id: parentGroupId }
          : cat;
        flat.push(normalized);
      }
      if (Array.isArray(cat.children) && cat.children.length) {
        visit(cat.children, cat.id ?? parentGroupId);
      }
    }
  };
  visit(categories);
  return flat;
}

// ─── User / Me ───────────────────────────────────────────────────────────────

/**
 * Fetch the authenticated user's profile. GET /v2/me
 * Normalizes v2 `name`/`email` alongside legacy `user_name`/`user_email` so
 * callers expecting `{ user_name, budget_name, primary_currency, ... }` work
 * seamlessly.
 */
async function getMe(apiKey) {
  const data = await lmRequest('GET', '/me', apiKey);
  const userName  = data.user_name  ?? data.name  ?? null;
  const userEmail = data.user_email ?? data.email ?? null;
  return {
    ...data,
    user_name:  userName,
    name:       data.name  ?? userName,
    user_email: userEmail,
    email:      data.email ?? userEmail,
  };
}

// ─── Manual Accounts (v1 Assets) & Plaid Accounts ────────────────────────────

/** Fetch manually-managed accounts. GET /v2/manual_accounts */
async function getAssets(apiKey) {
  const data = await lmRequest('GET', '/manual_accounts', apiKey);
  const list = data.manual_accounts || data.assets || [];
  return list.map(normalizeManualAccount);
}

/** Fetch Plaid-synced (bank-linked) accounts. GET /v2/plaid_accounts */
async function getPlaidAccounts(apiKey) {
  const data = await lmRequest('GET', '/plaid_accounts', apiKey);
  return data.plaid_accounts || [];
}

/**
 * Merged account list: manually-managed accounts AND Plaid-synced accounts,
 * normalized to one shape and tagged with `source: 'asset' | 'plaid'`.
 *
 * The two live in different id namespaces and different transaction filters
 * (`manual_account_id` vs `plaid_account_id`), so every consumer must carry
 * `source` alongside `id`. Statement uploads target manual accounts only —
 * viewing, coverage, and reconcile work for both.
 */
async function getAllLmAccounts(apiKey) {
  const [assets, plaid] = await Promise.all([
    getAssets(apiKey),
    // A budget with no Plaid connection may 404/vary — degrade to manual-accounts-only.
    getPlaidAccounts(apiKey).catch(() => []),
  ]);
  return [
    ...assets.map(a => ({ ...a, source: 'asset' })),
    ...plaid.map(normalizePlaidAccount),
  ];
}

/**
 * Create a new manual account in LunchMoney. POST /v2/manual_accounts
 *
 * Maps MiTax's legacy parameter names (`typeName`, `subtypeName`,
 * `excludeTransactions`) to v2's strict OpenAPI schema (`type`, `subtype`,
 * `exclude_from_transactions`) and normalizes the returned account object.
 *
 * type (required): "cash" | "credit" | "investment" | "other" |
 *   "real estate" | "loan" | "vehicle" | "cryptocurrency" | "employee compensation"
 * subtype (optional, max 25 chars): "checking" | "savings" | "retirement" |
 *   "prepaid credit card" | any custom string
 */
async function createAsset(apiKey, {
  name,
  displayName,
  typeName,
  subtypeName,
  currency,
  institutionName,
  balance = 0,
  balanceAsOf,
  closedOn,
  excludeTransactions = false,
}) {
  const body = {
    name,
    type:                      typeName || 'cash',
    currency:                  (currency || 'JMD').toLowerCase(),
    balance:                   String(balance),
    exclude_from_transactions: !!excludeTransactions,
  };
  if (displayName)     body.display_name     = displayName;
  if (subtypeName)     body.subtype          = subtypeName.substring(0, 25);
  if (institutionName) body.institution_name = institutionName.substring(0, 50);
  if (balanceAsOf)     body.balance_as_of    = balanceAsOf;
  if (closedOn) {
    body.closed_on = closedOn;
    body.status    = 'closed';
  }

  const data = await lmRequest('POST', '/manual_accounts', apiKey, body);
  return normalizeManualAccount(data);
}

// ─── Categories ──────────────────────────────────────────────────────────────

/**
 * Fetch all categories and category groups. GET /v2/categories
 * Flattens v2's nested `children` arrays into a flat list for compatibility.
 */
async function getCategories(apiKey) {
  const data = await lmRequest('GET', '/categories', apiKey);
  return flattenCategories(data.categories || []);
}

/**
 * Create a category in LunchMoney. POST /v2/categories
 * `is_income` marks credits in it as income; `exclude_from_totals` makes
 * LunchMoney (and MiTax) skip it entirely — used for the Transfers category
 * in the S04 starter pack.
 * Returns the new category id (`data.id` in v2, with fallback to `category_id`).
 */
async function createCategory(apiKey, { name, description = null, isIncome = false, excludeFromTotals = false }) {
  const body = {
    name,
    is_income:           !!isIncome,
    exclude_from_totals: !!excludeFromTotals,
  };
  if (description != null) body.description = description;

  const data = await lmRequest('POST', '/categories', apiKey, body);
  return data.id ?? data.category_id;
}

// ─── Payees ──────────────────────────────────────────────────────────────────

/**
 * Fetch distinct payees from recent LunchMoney transactions (last 180 days).
 * Returns an array of unique payee strings.
 */
async function getPayees(apiKey) {
  const end = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  // No fail-open here: a genuinely empty payee list (200 with 0 transactions)
  // never throws — anything that throws is a real failure (auth, network,
  // malformed response) and must propagate so the caller can tell the user
  // payee matching is degraded, rather than silently importing with an
  // empty list that looks identical to "you have no recent transactions".
  const txs = await getTransactions(apiKey, { startDate, endDate: end });
  const seen = new Set();
  const payees = [];
  for (const tx of txs) {
    const p = (tx.payee || '').trim();
    if (p && !seen.has(p.toLowerCase())) {
      seen.add(p.toLowerCase());
      payees.push(p);
    }
  }
  return payees.sort();
}

// ─── Transactions ────────────────────────────────────────────────────────────

/**
 * Fetch transactions across all pages. GET /v2/transactions
 *
 * Paginates with `limit`/`offset` and honors v2's `has_more` flag. Normalizes
 * every transaction via `normalizeTransaction()` so callers receive MiTax's
 * signed amount convention (negative = expense/debit, positive = income/credit)
 * and backward-compatible `asset_id` alongside `manual_account_id`.
 */
async function getTransactions(apiKey, { startDate, endDate, assetId, plaidAccountId } = {}) {
  // LunchMoney v2 paginates with `limit`/`offset` (max 2000) and returns
  // `has_more`. PAGE_SIZE stays deliberately small (100) so responses are less
  // likely to trip a "Premature close" on a response-size-sensitive network
  // intermediary or slow server query; the offset loop below makes this fully
  // transparent to every caller.
  // Loop cap is defensive — 2500 pages × 100 = 250,000 rows.
  const PAGE_SIZE = 100;
  const MAX_PAGES = 2500;

  const all = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams();
    if (startDate) params.append('start_date', startDate);
    if (endDate)   params.append('end_date',   endDate);
    // Manual accounts and Plaid-synced accounts are different id namespaces
    // with different filter params — pass exactly one.
    if (assetId)             params.append('manual_account_id', String(assetId));
    else if (plaidAccountId) params.append('plaid_account_id',  String(plaidAccountId));
    params.append('limit',  String(PAGE_SIZE));
    params.append('offset', String(page * PAGE_SIZE));

    const data = await lmRequest('GET', `/transactions?${params}`, apiKey);
    // A missing array is a response-shape problem, not "no transactions" —
    // never let it masquerade as an empty ledger. Include the actual body
    // shape (keys + a snippet) so a genuinely unexpected shape is visible
    // rather than just its absence.
    if (!Array.isArray(data.transactions)) {
      const keys = Object.keys(data || {});
      const snippet = JSON.stringify(data).slice(0, 300);
      throw new Error(
        `Unexpected LunchMoney response for GET /transactions: no "transactions" array in body ` +
        `(keys present: [${keys.join(', ')}]). Body: ${snippet}`
      );
    }
    const batch = data.transactions.map(normalizeTransaction);
    all.push(...batch);

    // Prefer explicit has_more flag when present; guard against an empty batch
    // looping forever if a server misreports has_more: true; fall back to
    // "batch shorter than page size means we're done" when has_more is absent.
    if (data.has_more === false) break;
    if (batch.length === 0) break;
    if (data.has_more == null && batch.length < PAGE_SIZE) break;
  }
  return all;
}

/**
 * Resolve a transaction's signed amount in the primary currency (e.g. JMD).
 *
 * Uses `amount`'s SIGN (normalized to MiTax's convention: negative = expense,
 * positive = income) and `to_base`'s MAGNITUDE when present (for multi-currency
 * conversion). Falls back entirely to `amount` when `to_base` is absent
 * (same-currency transactions) or unparseable.
 *
 * Use this for tax / dashboard / primary-currency aggregation. For statement
 * duplicate and sign-flip comparison against a native-currency statement (e.g.
 * USD Wise/PayPal/Stripe/UNFCU), compare `parseFloat(tx.amount)` directly.
 */
function resolveTxAmount(tx) {
  const amount = parseFloat(tx && tx.amount);
  if (!Number.isFinite(amount) || amount === 0) return 0;

  const base = tx.to_base != null ? parseFloat(tx.to_base) : NaN;
  const magnitude = Number.isFinite(base) ? Math.abs(base) : Math.abs(amount);

  return amount > 0 ? magnitude : -magnitude;
}

/**
 * Diagnostic: which years actually contain transactions (optionally scoped to
 * one account)? Used when a year-scoped query returns nothing so the UI can
 * say "this account has data in 2025/2026" instead of a bare empty state —
 * the signature of statements uploaded with wrong transaction years.
 * Returns { "2026": 37, "2025": 12, ... }.
 */
async function getTransactionYearSummary(apiKey, { assetId, plaidAccountId } = {}) {
  const txs = await getTransactions(apiKey, {
    startDate: '1990-01-01',
    endDate:   '2100-12-31',
    assetId,
    plaidAccountId,
  });
  const byYear = {};
  for (const t of txs) {
    const y = (t.date || '').slice(0, 4);
    if (/^\d{4}$/.test(y)) byYear[y] = (byYear[y] || 0) + 1;
  }
  return byYear;
}

/**
 * For the Coverage Tracker: returns a 12-month coverage map for a given asset + year.
 * Each month: { month, year, count, hasTxns, earliestDate, latestDate }
 *
 * One API call per year (not 12) — fetch the full year, group by month.
 * This correctly handles overlap: a Dec-Jan statement uploads Dec txns in Dec and Jan txns in Jan.
 */
async function getAssetMonthCoverage(apiKey, accountRef, year) {
  const startDate = `${year}-01-01`;
  const endDate   = `${year}-12-31`;

  // accountRef: a bare asset id (legacy callers) or { assetId, plaidAccountId }.
  const ref = (accountRef && typeof accountRef === 'object')
    ? accountRef
    : { assetId: accountRef };

  // No fail-open here: getTransactions() only ever returns [] for a
  // GENUINELY empty result — anything it throws (auth, network, malformed
  // response) is a real failure and must propagate. Swallowing it here used
  // to render as an all-months-missing coverage grid identical in appearance
  // to an account that really has no statements uploaded.
  const txs = await getTransactions(apiKey, { startDate, endDate, ...ref });

  // Group by month
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    year,
    count: 0,
    hasTxns: false,
    earliestDate: null,
    latestDate: null,
  }));

  for (const tx of txs) {
    if (!tx.date) continue;
    const m = parseInt(tx.date.split('-')[1], 10) - 1;
    if (m < 0 || m > 11) continue;
    months[m].count++;
    months[m].hasTxns = true;
    if (!months[m].earliestDate || tx.date < months[m].earliestDate) months[m].earliestDate = tx.date;
    if (!months[m].latestDate   || tx.date > months[m].latestDate)   months[m].latestDate   = tx.date;
  }

  return months;
}

/**
 * Get coverage for all assets in a given year (one call per asset).
 * Returns { assetId: monthArray[] }
 */
async function getAllAssetsCoverage(apiKey, assets, year) {
  const result = {};
  for (const asset of assets) {
    result[asset.id] = await getAssetMonthCoverage(apiKey, asset.id, year);
  }
  return result;
}

// ─── Upload Transactions ─────────────────────────────────────────────────────

/**
 * Upload normalised transactions to LunchMoney. POST /v2/transactions
 *
 * MiTax input → LunchMoney v2 field mapping:
 *   payee      → displayed name (matched/guessed merchant, max 140 chars)
 *   notes      → the original bank description (max 350 chars)
 *   amount     → negated via toLmV2Amount() (MiTax negative expense → v2 positive)
 *   date       → YYYY-MM-DD
 *   currency   → lowercase ISO code
 *   assetId    → manual_account_id (integer)
 *   categoryId → category_id (integer)
 *   status     → 'reviewed' (v2 review-state enum; replaces v1 'cleared')
 */
async function uploadTransactions(transactions, apiKey, options = {}) {
  const { assetId, skipDuplicates = true, applyRules = true, skipBalanceUpdate } = options;
  const manualAccountId = toIntId(assetId);

  const lmTransactions = transactions.map(tx => {
    const obj = {
      date:     tx.date,
      payee:    (tx.payee || 'Unknown').substring(0, 140),
      amount:   toLmV2Amount(tx.amount),
      currency: (tx.currency || 'JMD').toLowerCase(),
      notes:    (tx.notes || '').substring(0, 350),
      status:   'reviewed',
    };
    if (manualAccountId != null) obj.manual_account_id = manualAccountId;
    const catId = toIntId(tx.categoryId);
    if (catId != null)           obj.category_id       = catId;
    return obj;
  });

  // LunchMoney caps transaction inserts at 500 per request; use 499 to leave
  // headroom for any server-side counting idiosyncrasies.
  const BATCH_SIZE = 499;
  const results = [];

  for (let i = 0; i < lmTransactions.length; i += BATCH_SIZE) {
    const batch = lmTransactions.slice(i, i + BATCH_SIZE);
    const payload = {
      transactions:    batch,
      apply_rules:     !!applyRules,
      skip_duplicates: !!skipDuplicates,
    };
    if (skipBalanceUpdate !== undefined) {
      payload.skip_balance_update = !!skipBalanceUpdate;
    }
    try {
      const r = await lmRequest('POST', '/transactions', apiKey, payload);
      results.push(r);
    } catch (err) {
      results.push({ error: err.message, batch_index: i });
    }
  }

  // v2 returns `{ transactions: [{ id, ... }], skipped_duplicates: [...] }`;
  // fall back to legacy `{ ids, duplicates }` defensively.
  const ids = results.flatMap(r => {
    if (Array.isArray(r.transactions)) {
      return r.transactions.map(t => t && t.id).filter(id => id != null);
    }
    if (Array.isArray(r.ids)) return r.ids;
    return [];
  });
  const errors = results.filter(r => r.error).map(r => r.error);
  const duplicates = results.flatMap(r => {
    if (Array.isArray(r.skipped_duplicates)) return r.skipped_duplicates;
    if (Array.isArray(r.duplicates)) return r.duplicates;
    return [];
  });

  return {
    uploaded:   ids.length,
    ids,
    duplicates: duplicates.length,
    errors,
    success:    errors.length === 0,
  };
}

// ─── CSV Export ──────────────────────────────────────────────────────────────

function formatAsCSV(transactions) {
  const header = ['Date', 'Payee', 'Amount', 'Currency', 'Notes', 'Category'];
  const rows = transactions.map(tx => [
    tx.date || '',
    escapeCsv(tx.payee || ''),
    tx.amount != null ? String(tx.amount) : '0',
    (tx.currency || 'JMD').toUpperCase(),
    escapeCsv(tx.notes || ''),
    escapeCsv(tx.category || ''),
  ]);
  return [header, ...rows].map(r => r.join(',')).join('\n');
}

function escapeCsv(str) {
  str = String(str || '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

// ─── Tax helper ──────────────────────────────────────────────────────────────

async function getTransactionsByYear(apiKey, year) {
  return getTransactions(apiKey, {
    startDate: `${year}-01-01`,
    endDate:   `${year}-12-31`,
  });
}

// ─── Single-transaction read / update / delete ───────────────────────────────

/**
 * Fetch a single transaction by ID. GET /v2/transactions/:id
 * Returns the transaction normalized to MiTax's signed convention.
 */
async function getTransaction(apiKey, txId) {
  const data = await lmRequest('GET', `/transactions/${encodeURIComponent(txId)}`, apiKey);
  if (data && data.amount === undefined && data.transaction && typeof data.transaction === 'object') {
    return normalizeTransaction(data.transaction);
  }
  return normalizeTransaction(data);
}

/**
 * Update a single transaction's editable fields (payee, notes, category_id,
 * amount, etc.). PUT /v2/transactions/:id
 *
 * Unlike v1 (`{ transaction: fields }`), v2 takes the fields directly at the
 * top level of the JSON body. Any `amount` passed in MiTax's convention
 * (negative = expense, positive = income) is converted to v2's ledger sign,
 * and `asset_id` is mapped to `manual_account_id`.
 */
async function updateTransaction(apiKey, txId, fields) {
  const payload = { ...(fields || {}) };
  if (payload.amount !== undefined && payload.amount !== null) {
    payload.amount = toLmV2Amount(payload.amount);
  }
  if (payload.asset_id !== undefined) {
    if (payload.manual_account_id === undefined) {
      payload.manual_account_id = toIntId(payload.asset_id);
    }
    delete payload.asset_id;
  }
  if (payload.manual_account_id !== undefined && payload.manual_account_id !== null) {
    payload.manual_account_id = toIntId(payload.manual_account_id);
  }
  if (payload.category_id !== undefined && payload.category_id !== null) {
    payload.category_id = toIntId(payload.category_id);
  }
  if (payload.status === 'cleared')   payload.status = 'reviewed';
  if (payload.status === 'uncleared') payload.status = 'unreviewed';

  const data = await lmRequest('PUT', `/transactions/${encodeURIComponent(txId)}`, apiKey, payload);
  return normalizeTransaction(data);
}

/**
 * Flip the sign of the `amount` on every transaction in `txIds`.
 *
 * Used to recover from flipped debit/credit signs without re-uploading
 * statements: for each id, GET current amount (MiTax-normalized) → PUT `-amount`
 * (which updateTransaction converts back to v2's ledger sign).
 * Sequential to respect LM rate limits (lmRequest retries 429/5xx).
 *
 * `onProgress({ done, total })` is called after each row so the renderer can
 * draw a progress bar. Transactions deleted in LM (404) count as `skipped`
 * rather than failing the batch.
 *
 * Returns { ok, failed: [{id, error}], skipped: [id, ...] }.
 */
async function flipTransactionSigns(apiKey, txIds, onProgress) {
  const result = { ok: 0, failed: [], skipped: [] };
  const total  = txIds.length;

  for (let i = 0; i < total; i++) {
    const id = txIds[i];
    try {
      const tx  = await getTransaction(apiKey, id);
      const amt = tx && parseFloat(tx.amount);
      if (!Number.isFinite(amt) || amt === 0) {
        result.skipped.push(id);
      } else {
        await updateTransaction(apiKey, id, { amount: flipAmountSign(tx.amount) });
        result.ok++;
      }
    } catch (err) {
      if (err.status === 404 || /HTTP 404|not found/i.test(err.message || '')) {
        result.skipped.push(id);
      } else {
        result.failed.push({ id, error: err.message || String(err) });
      }
    }
    if (typeof onProgress === 'function') {
      try { onProgress({ done: i + 1, total }); } catch { /* ignore */ }
    }
  }

  return result;
}

/**
 * Delete a single transaction by ID. DELETE /v2/transactions/:id
 * LunchMoney v2 supports real transaction deletion and returns 204 No Content.
 */
async function deleteTransaction(apiKey, txId) {
  await lmRequest('DELETE', `/transactions/${encodeURIComponent(txId)}`, apiKey);
  return { deleted: true };
}

/**
 * Batch-update payees for an array of { id, payee } objects.
 * Processes sequentially to stay within API rate limits.
 * Returns { updated: number, errors: [] }
 */
async function batchUpdatePayees(apiKey, updates) {
  const errors = [];
  let updated = 0;
  for (const { id, payee } of updates) {
    try {
      await updateTransaction(apiKey, id, { payee });
      updated++;
    } catch (err) {
      errors.push({ id, error: err.message });
    }
  }
  return { updated, errors };
}

module.exports = {
  getMe,
  getAssets,
  createAsset,
  getCategories,
  createCategory,
  getPayees,
  describeLmFailure,
  resolveTxAmount,
  getTransactions,
  getTransactionsByYear,
  getPlaidAccounts,
  getAllLmAccounts,
  getTransactionYearSummary,
  getAssetMonthCoverage,
  getAllAssetsCoverage,
  uploadTransactions,
  formatAsCSV,
  getTransaction,
  updateTransaction,
  flipTransactionSigns,
  deleteTransaction,
  batchUpdatePayees,
};
