/**
 * Tax Filings — SQLite storage for S04 annual returns and S04A quarterly estimates.
 * Reuses the same database file as the upload tracker (lunchmoney-tracker.db).
 */

const { getDB: getSharedDB } = require('./db');
const { encStr, decStr, encNum, decNum, isEncrypted, secureAvailable } = require('./secure-field');

let initializedDb = null;

function getDB() {
  const db = getSharedDB();
  if (initializedDb !== db) {
    initSchema(db);
    migrateEncryption(db);
    initializedDb = db;
  }
  return db;
}

// Sensitive value columns (money figures + free text + full report). These are
// never used in WHERE/ORDER/GROUP, so encrypting them doesn't affect queries.
const ENC_NUM_COLS = ['gross_income', 'tax_payable', 'nis', 'nht', 'ed_tax', 'income_tax', 'amount_paid'];
const ENC_STR_COLS = ['report_json', 'notes'];

// One-time, idempotent, non-destructive migration: encrypt any row whose
// sensitive columns are still plaintext. Decrypt-then-re-encrypt makes re-runs
// safe, and each row is wrapped so one bad row can't abort the rest or the app.
function migrateEncryption(db) {
  if (!secureAvailable()) return;
  try {
    const rows = db.prepare('SELECT * FROM tax_filings').all();
    const upd = db.prepare(`UPDATE tax_filings SET ${[...ENC_NUM_COLS, ...ENC_STR_COLS].map(c => `${c} = ?`).join(', ')} WHERE id = ?`);
    let migrated = 0;
    for (const r of rows) {
      const alreadyEnc = ENC_STR_COLS.concat(ENC_NUM_COLS).every(c => r[c] == null || isEncrypted(r[c]));
      if (alreadyEnc) continue;
      try {
        const encNums = ENC_NUM_COLS.map(c => encNum(decNum(r[c])));
        const encStrs = ENC_STR_COLS.map(c => encStr(decStr(r[c])));
        upd.run(...encNums, ...encStrs, r.id);
        if (encNums.some(isEncrypted) || encStrs.some(isEncrypted)) migrated++;
      } catch (_) { /* leave this row plaintext-but-readable */ }
    }
    if (migrated > 0) {
      try { db.exec('VACUUM'); } catch (_) { /* best effort */ }
    }
  } catch (_) { /* never fail startup on migration */ }
}

// Decrypt the sensitive columns of a row back to usable values.
function decodeRow(row) {
  if (!row) return row;
  for (const c of ENC_NUM_COLS) if (c in row) row[c] = decNum(row[c]);
  for (const c of ENC_STR_COLS) if (c in row) row[c] = decStr(row[c]);
  return row;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tax_filings (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      type         TEXT NOT NULL,          -- 's04' or 's04a'
      year         INTEGER NOT NULL,
      quarter      INTEGER,                -- NULL for s04; 1-4 for s04a
      filed_date   TEXT,                   -- ISO date the return was lodged
      due_date     TEXT,                   -- TAJ statutory due date
      gross_income REAL DEFAULT 0,
      tax_payable  REAL DEFAULT 0,         -- computed total tax
      nis          REAL DEFAULT 0,
      nht          REAL DEFAULT 0,
      ed_tax       REAL DEFAULT 0,
      income_tax   REAL DEFAULT 0,
      amount_paid  REAL DEFAULT 0,         -- actual payment made
      status       TEXT DEFAULT 'draft',   -- 'draft' | 'filed' | 'paid'
      report_json  TEXT,                   -- full serialised report object
      notes        TEXT,
      created_at   TEXT DEFAULT (datetime('now')),
      updated_at   TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_filings_year_type ON tax_filings(year, type);
  `);
}

// ─── Write ───────────────────────────────────────────────────────────────────

function saveFiling({
  type, year, quarter, filedDate, dueDate,
  grossIncome, taxPayable, nis, nht, edTax, incomeTax,
  amountPaid, status, reportJson, notes,
}) {
  const db = getDB();
  const result = db.prepare(`
    INSERT INTO tax_filings
      (type, year, quarter, filed_date, due_date,
       gross_income, tax_payable, nis, nht, ed_tax, income_tax,
       amount_paid, status, report_json, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    type, year, quarter || null, filedDate || null, dueDate || null,
    encNum(grossIncome || 0), encNum(taxPayable || 0), encNum(nis || 0), encNum(nht || 0), encNum(edTax || 0), encNum(incomeTax || 0),
    encNum(amountPaid || 0), status || 'draft',
    encStr(reportJson ? JSON.stringify(reportJson) : null),
    encStr(notes || null),
  );
  return { id: result.lastInsertRowid };
}

function updateFiling(id, { filedDate, amountPaid, status, notes }) {
  const db = getDB();
  // Only update supplied fields; leave others untouched
  const updates = [];
  const params  = [];

  if (filedDate  !== undefined) { updates.push('filed_date = ?');  params.push(filedDate); }
  if (amountPaid !== undefined) { updates.push('amount_paid = ?'); params.push(encNum(amountPaid)); }
  if (status     !== undefined) { updates.push('status = ?');      params.push(status); }
  if (notes      !== undefined) { updates.push('notes = ?');       params.push(encStr(notes)); }

  if (!updates.length) return getFilingById(id);

  updates.push("updated_at = datetime('now')");
  params.push(id);

  db.prepare(`UPDATE tax_filings SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  return getFilingById(id);
}

// ─── Read ────────────────────────────────────────────────────────────────────

function getFilingById(id) {
  const db  = getDB();
  const row = decodeRow(db.prepare('SELECT * FROM tax_filings WHERE id = ?').get(id));
  if (row && row.report_json) {
    try { row.report = JSON.parse(row.report_json); } catch { /* ignore */ }
    delete row.report_json;
  }
  return row || null;
}

function getAllFilings() {
  const db = getDB();
  return db.prepare(`
    SELECT id, type, year, quarter, filed_date, due_date,
           gross_income, tax_payable, nis, nht, ed_tax, income_tax,
           amount_paid, status, notes, created_at, updated_at
    FROM tax_filings
    ORDER BY year DESC, type ASC, COALESCE(quarter, 0) ASC
  `).all().map(decodeRow);
}

/**
 * Returns the most recent S04 filing for the given year (used to derive S04A).
 */
function getMostRecentS04(year) {
  const db = getDB();
  const row = db.prepare(`
    SELECT * FROM tax_filings
    WHERE type = 's04' AND year = ?
    ORDER BY created_at DESC, id DESC LIMIT 1
  `).get(year);
  return decodeRow(row) || null;
}

/**
 * Sum amount_paid across all S04A provisional filings for the given year.
 * Decodes encrypted numeric values in JS since amount_paid is encrypted at rest.
 */
function getS04APaidForYear(year) {
  const db = getDB();
  const rows = db.prepare(`
    SELECT amount_paid FROM tax_filings
    WHERE type = 's04a' AND year = ?
  `).all(year);
  const totalCents = rows.reduce((sum, r) => sum + Math.round((decNum(r.amount_paid) || 0) * 100), 0);
  return totalCents / 100;
}

// ─── Delete ──────────────────────────────────────────────────────────────────

function deleteFiling(id) {
  const db = getDB();
  db.prepare('DELETE FROM tax_filings WHERE id = ?').run(id);
}

module.exports = {
  saveFiling,
  updateFiling,
  getFilingById,
  getAllFilings,
  getMostRecentS04,
  getS04APaidForYear,
  deleteFiling,
};
