/**
 * Shared SQLite connection singleton for MiTax (`lunchmoney-tracker.db`).
 *
 * All local-storage modules (lm-accounts, filings, p24, tracker) share this
 * single better-sqlite3 handle so they never contend across separate file
 * descriptors. Pragmas applied once on open:
 *   - busy_timeout = 5000 : wait up to 5s on transient lock contention (set
 *                           before journal_mode so WAL switch can wait too)
 *   - journal_mode = WAL  : concurrent readers + safer crash recovery
 *   - foreign_keys = ON   : enforce REFERENCES constraints (SQLite defaults OFF)
 *   - secure_delete = ON  : zero freed pages so migrated plaintext secrets/tax
 *                           fields do not linger in unallocated disk space
 */

'use strict';

const path = require('path');

let _db = null;

function getDB() {
  if (_db) return _db;

  const { app }  = require('electron');
  const Database = require('better-sqlite3');
  const dbPath   = path.join(app.getPath('userData'), 'lunchmoney-tracker.db');
  const db       = new Database(dbPath);

  try {
    db.pragma('busy_timeout = 5000');
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    try { db.pragma('secure_delete = ON'); } catch (_) { /* older sqlite */ }
  } catch (err) {
    try { db.close(); } catch (_) { /* ignore */ }
    throw err;
  }

  _db = db;
  return _db;
}

function closeDB() {
  if (!_db) return;
  try { _db.close(); } catch (_) { /* ignore already-closed handle */ }
  _db = null;
}

module.exports = { getDB, closeDB };
