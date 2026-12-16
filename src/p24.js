/**
 * P24 — PAYE Deduction Records (Employment Income)
 *
 * Stores monthly employer payroll deduction data (P24 form entries) so that
 * employment income and taxes already withheld at source can be included when
 * generating the S04 annual return.
 *
 * Table: p24_entries
 *   One row per employer per month. Multiple employers in the same month are
 *   supported (e.g. two part-time jobs).
 */

'use strict';

const { getDB: getSharedDB } = require('./db');
const { encStr, decStr, encNum, decNum, isEncrypted, secureAvailable } = require('./secure-field');

let initializedDb = null;

function getDB() {
  const db = getSharedDB();
  if (initializedDb !== db) {
    initSchema(db);
    migrateSchema(db);
    migrateEncryption(db);
    initializedDb = db;
  }
  return db;
}

// Sensitive value columns (payroll figures + tax registration number + notes).
// year/month/employer_name/is_current_employment stay plaintext — needed for
// filtering, sorting, and boolean employment status.
const ENC_NUM_COLS = [
  'gross_emoluments', 'pension_deducted', 'nis_deducted', 'nht_deducted',
  'ed_tax_deducted', 'paye_deducted', 'net_pay',
  'prev_emp_pay', 'prev_emp_tax',
  'allowances_house', 'allowances_entertainment', 'allowances_utilities',
  'allowances_travelling', 'allowances_other',
  'benefits_house', 'benefits_motor_car', 'benefits_other',
  'agreed_expenses',
];
const ENC_STR_COLS = ['employer_trn', 'notes'];

// One-time, idempotent, non-destructive migration (see filings.js for rationale).
function migrateEncryption(db) {
  if (!secureAvailable()) return;
  try {
    const rows = db.prepare('SELECT * FROM p24_entries').all();
    const upd = db.prepare(`UPDATE p24_entries SET ${[...ENC_NUM_COLS, ...ENC_STR_COLS].map(c => `${c} = ?`).join(', ')} WHERE id = ?`);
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

function decodeRow(row) {
  if (!row) return row;
  for (const c of ENC_NUM_COLS) if (c in row) row[c] = decNum(row[c]);
  for (const c of ENC_STR_COLS) if (c in row) row[c] = decStr(row[c]);
  return row;
}

// Add columns introduced after the initial schema. Safe to re-run — checks
// the current column list before ALTER TABLE. Keep this additive-only.
function migrateSchema(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(p24_entries)').all().map(c => c.name));
  const additions = [
    ['pension_deducted',         'REAL DEFAULT 0'],
    ['is_current_employment',    'INTEGER DEFAULT 1'],
    ['prev_emp_pay',             'REAL DEFAULT 0'],
    ['prev_emp_tax',             'REAL DEFAULT 0'],
    ['allowances_house',         'REAL DEFAULT 0'],
    ['allowances_entertainment', 'REAL DEFAULT 0'],
    ['allowances_utilities',     'REAL DEFAULT 0'],
    ['allowances_travelling',    'REAL DEFAULT 0'],
    ['allowances_other',         'REAL DEFAULT 0'],
    ['benefits_house',           'REAL DEFAULT 0'],
    ['benefits_motor_car',       'REAL DEFAULT 0'],
    ['benefits_other',           'REAL DEFAULT 0'],
    ['agreed_expenses',          'REAL DEFAULT 0'],
  ];
  for (const [name, def] of additions) {
    if (!cols.has(name)) {
      db.exec(`ALTER TABLE p24_entries ADD COLUMN ${name} ${def}`);
    }
  }
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS p24_entries (
      id                       INTEGER PRIMARY KEY AUTOINCREMENT,
      year                     INTEGER NOT NULL,
      month                    INTEGER NOT NULL,  -- 0 = Full Year / Annual P24, 1–12 = monthly
      employer_name            TEXT NOT NULL,
      employer_trn             TEXT,              -- optional Tax Registration Number
      is_current_employment    INTEGER DEFAULT 1, -- 1 = present/current employment, 0 = ceased
      prev_emp_pay             REAL DEFAULT 0,    -- Previous employment gross pay (P24 line)
      prev_emp_tax             REAL DEFAULT 0,    -- Previous employment tax deducted
      gross_emoluments         REAL DEFAULT 0,    -- total gross pay before deductions
      allowances_house         REAL DEFAULT 0,    -- Housing allowance
      allowances_entertainment REAL DEFAULT 0,    -- Entertainment allowance
      allowances_utilities     REAL DEFAULT 0,    -- Utilities allowance
      allowances_travelling    REAL DEFAULT 0,    -- Travelling allowance
      allowances_other         REAL DEFAULT 0,    -- Other allowances
      benefits_house           REAL DEFAULT 0,    -- Housing benefit
      benefits_motor_car       REAL DEFAULT 0,    -- Motor car benefit
      benefits_other           REAL DEFAULT 0,    -- Other benefits
      pension_deducted         REAL DEFAULT 0,    -- Approved Pension / Superannuation
      agreed_expenses          REAL DEFAULT 0,    -- Agreed expenses
      nis_deducted             REAL DEFAULT 0,    -- National Insurance Scheme
      nht_deducted             REAL DEFAULT 0,    -- National Housing Trust
      ed_tax_deducted          REAL DEFAULT 0,    -- Education Tax
      paye_deducted            REAL DEFAULT 0,    -- Income Tax (PAYE)
      net_pay                  REAL DEFAULT 0,    -- take-home (informational)
      notes                    TEXT,
      created_at               TEXT DEFAULT (datetime('now')),
      updated_at               TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_p24_year ON p24_entries(year);
    CREATE INDEX IF NOT EXISTS idx_p24_year_month ON p24_entries(year, month);
  `);
}

// ─── Write ────────────────────────────────────────────────────────────────────

function saveEntry({
  id,
  year, month,
  employerName, employerTrn,
  isCurrentEmployment,
  prevEmpPay, prevEmpTax,
  grossEmoluments,
  allowancesHouse, allowancesEntertainment, allowancesUtilities, allowancesTravelling, allowancesOther,
  benefitsHouse, benefitsMotorCar, benefitsOther,
  pensionDeducted, agreedExpenses,
  nisDeducted, nhtDeducted, edTaxDeducted, payeDeducted, netPay,
  notes,
}) {
  const db = getDB();

  // month = 0 represents Full Year / Annual P24; 1..12 represent monthly slips.
  const normMonth = (month === undefined || month === null || month === '') ? 0 : Number(month);
  if (!Number.isInteger(normMonth) || normMonth < 0 || normMonth > 12) {
    throw new RangeError(`Invalid P24 month: ${month} (expected integer 0–12)`);
  }
  const normIsCurrent = (isCurrentEmployment === undefined || isCurrentEmployment === null)
    ? 1
    : (isCurrentEmployment ? 1 : 0);

  if (id) {
    // Update existing
    db.prepare(`
      UPDATE p24_entries SET
        year = ?, month = ?,
        employer_name = ?, employer_trn = ?,
        is_current_employment = ?,
        prev_emp_pay = ?, prev_emp_tax = ?,
        gross_emoluments = ?,
        allowances_house = ?, allowances_entertainment = ?, allowances_utilities = ?,
        allowances_travelling = ?, allowances_other = ?,
        benefits_house = ?, benefits_motor_car = ?, benefits_other = ?,
        pension_deducted = ?, agreed_expenses = ?,
        nis_deducted = ?, nht_deducted = ?,
        ed_tax_deducted = ?, paye_deducted = ?, net_pay = ?,
        notes = ?,
        updated_at = datetime('now')
      WHERE id = ?
    `).run(
      year, normMonth,
      employerName, encStr(employerTrn || null),
      normIsCurrent,
      encNum(prevEmpPay || 0), encNum(prevEmpTax || 0),
      encNum(grossEmoluments || 0),
      encNum(allowancesHouse || 0), encNum(allowancesEntertainment || 0), encNum(allowancesUtilities || 0),
      encNum(allowancesTravelling || 0), encNum(allowancesOther || 0),
      encNum(benefitsHouse || 0), encNum(benefitsMotorCar || 0), encNum(benefitsOther || 0),
      encNum(pensionDeducted || 0), encNum(agreedExpenses || 0),
      encNum(nisDeducted || 0), encNum(nhtDeducted || 0),
      encNum(edTaxDeducted || 0), encNum(payeDeducted || 0), encNum(netPay || 0),
      encStr(notes || null),
      id,
    );
    return { id };
  }

  // Insert new
  const result = db.prepare(`
    INSERT INTO p24_entries
      (year, month, employer_name, employer_trn,
       is_current_employment, prev_emp_pay, prev_emp_tax,
       gross_emoluments,
       allowances_house, allowances_entertainment, allowances_utilities,
       allowances_travelling, allowances_other,
       benefits_house, benefits_motor_car, benefits_other,
       pension_deducted, agreed_expenses,
       nis_deducted, nht_deducted, ed_tax_deducted, paye_deducted, net_pay, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    year, normMonth,
    employerName, encStr(employerTrn || null),
    normIsCurrent, encNum(prevEmpPay || 0), encNum(prevEmpTax || 0),
    encNum(grossEmoluments || 0),
    encNum(allowancesHouse || 0), encNum(allowancesEntertainment || 0), encNum(allowancesUtilities || 0),
    encNum(allowancesTravelling || 0), encNum(allowancesOther || 0),
    encNum(benefitsHouse || 0), encNum(benefitsMotorCar || 0), encNum(benefitsOther || 0),
    encNum(pensionDeducted || 0), encNum(agreedExpenses || 0),
    encNum(nisDeducted || 0), encNum(nhtDeducted || 0),
    encNum(edTaxDeducted || 0), encNum(payeDeducted || 0), encNum(netPay || 0),
    encStr(notes || null),
  );
  return { id: result.lastInsertRowid };
}

// ─── Read ─────────────────────────────────────────────────────────────────────

function getEntriesForYear(year) {
  const db = getDB();
  return db.prepare(`
    SELECT * FROM p24_entries
    WHERE year = ?
    ORDER BY month ASC, employer_name ASC
  `).all(year).map(decodeRow);
}

/**
 * Pure aggregator over decoded p24_entries rows for a year.
 * Computes payroll totals, distinct normalized employer count, any
 * months (1..12) where more than one distinct employer appears (month === 0
 * represents Full Year / Annual P24 and is excluded from overlap detection),
 * and normalized per-entry `records` for the Step 2 Field Guide.
 */
function summarizeP24Rows(rows) {
  const totals = {
    grossEmoluments:         0,
    prevEmpPay:              0,
    prevEmpTax:              0,
    allowancesHouse:         0,
    allowancesEntertainment: 0,
    allowancesUtilities:     0,
    allowancesTravelling:    0,
    allowancesOther:         0,
    benefitsHouse:           0,
    benefitsMotorCar:        0,
    benefitsOther:           0,
    pensionDeducted:         0,
    agreedExpenses:          0,
    nisDeducted:             0,
    nhtDeducted:             0,
    edTaxDeducted:           0,
    payeDeducted:            0,
    netPay:                  0,
    entryCount:              rows.length,
    employerCount:           0,
    overlappingMonths:       [],
    records:                 [],
  };

  const allEmployers = new Set();
  const employersByMonth = new Map();

  for (const r of rows) {
    const grossEmoluments         = r.gross_emoluments         || 0;
    const prevEmpPay              = r.prev_emp_pay             || 0;
    const prevEmpTax              = r.prev_emp_tax             || 0;
    const allowancesHouse         = r.allowances_house         || 0;
    const allowancesEntertainment = r.allowances_entertainment || 0;
    const allowancesUtilities     = r.allowances_utilities     || 0;
    const allowancesTravelling    = r.allowances_travelling    || 0;
    const allowancesOther         = r.allowances_other         || 0;
    const benefitsHouse           = r.benefits_house           || 0;
    const benefitsMotorCar        = r.benefits_motor_car       || 0;
    const benefitsOther           = r.benefits_other           || 0;
    const pensionDeducted         = r.pension_deducted         || 0;
    const agreedExpenses          = r.agreed_expenses          || 0;
    const nisDeducted             = r.nis_deducted             || 0;
    const nhtDeducted             = r.nht_deducted             || 0;
    const edTaxDeducted           = r.ed_tax_deducted          || 0;
    const payeDeducted            = r.paye_deducted            || 0;
    const netPay                  = r.net_pay                  || 0;

    totals.grossEmoluments         += grossEmoluments;
    totals.prevEmpPay              += prevEmpPay;
    totals.prevEmpTax              += prevEmpTax;
    totals.allowancesHouse         += allowancesHouse;
    totals.allowancesEntertainment += allowancesEntertainment;
    totals.allowancesUtilities     += allowancesUtilities;
    totals.allowancesTravelling    += allowancesTravelling;
    totals.allowancesOther         += allowancesOther;
    totals.benefitsHouse           += benefitsHouse;
    totals.benefitsMotorCar        += benefitsMotorCar;
    totals.benefitsOther           += benefitsOther;
    totals.pensionDeducted         += pensionDeducted;
    totals.agreedExpenses          += agreedExpenses;
    totals.nisDeducted             += nisDeducted;
    totals.nhtDeducted             += nhtDeducted;
    totals.edTaxDeducted           += edTaxDeducted;
    totals.payeDeducted            += payeDeducted;
    totals.netPay                  += netPay;

    const m = Number(r.month);
    const normMonth = Number.isInteger(m) && m >= 0 && m <= 12 ? m : 0;

    totals.records.push({
      id:                      r.id ?? null,
      year:                    r.year ?? null,
      month:                   normMonth,
      employerName:            r.employer_name || '',
      employerTrn:             r.employer_trn  || '',
      isCurrentEmployment:     r.is_current_employment === undefined || r.is_current_employment === null
                                 ? true
                                 : Boolean(r.is_current_employment),
      prevEmpPay,
      prevEmpTax,
      grossEmoluments,
      allowancesHouse,
      allowancesEntertainment,
      allowancesUtilities,
      allowancesTravelling,
      allowancesOther,
      benefitsHouse,
      benefitsMotorCar,
      benefitsOther,
      pensionDeducted,
      agreedExpenses,
      nisDeducted,
      nhtDeducted,
      edTaxDeducted,
      payeDeducted,
      netPay,
    });

    const normEmp = String(r.employer_name || '').trim().toLowerCase();
    if (normEmp) {
      allEmployers.add(normEmp);
      // Only monthly entries (1..12) can overlap across employers; month === 0
      // (Full Year / Annual P24) is intentionally excluded.
      if (normMonth >= 1 && normMonth <= 12) {
        let monthSet = employersByMonth.get(normMonth);
        if (!monthSet) {
          monthSet = new Set();
          employersByMonth.set(normMonth, monthSet);
        }
        monthSet.add(normEmp);
      }
    }
  }

  totals.employerCount = allEmployers.size;
  totals.overlappingMonths = [...employersByMonth.entries()]
    .filter(([, set]) => set.size > 1)
    .map(([m]) => m)
    .sort((a, b) => a - b);

  return totals;
}

/**
 * Returns aggregated P24 totals for a given year — used by the S04 generator.
 */
function getP24TotalsForYear(year) {
  const rows = getEntriesForYear(year);
  return summarizeP24Rows(rows);
}

// ─── Delete ───────────────────────────────────────────────────────────────────

function deleteEntry(id) {
  const db = getDB();
  db.prepare('DELETE FROM p24_entries WHERE id = ?').run(id);
}

module.exports = { saveEntry, getEntriesForYear, getP24TotalsForYear, deleteEntry, summarizeP24Rows, migrateSchema };
