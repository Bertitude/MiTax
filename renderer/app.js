/**
 * LunchMoney Importer — Renderer / UI Logic  v1.1
 */

// ─── State ───────────────────────────────────────────────────────────────────

const state = {
  // Connection flag only — the raw API key never lives in the renderer. The
  // main process resolves the active account's key from the encrypted store
  // for every LunchMoney call.
  connected:    false,
  queue:        [],     // { id, name, path, status, parsed, assetId, assetName }
  lmAssets:     [],
  lmPayees:     [],
  lmCategories: [],
  prefs:        JSON.parse(localStorage.getItem('lm_prefs') || '{}'),
  validateRows:  [],    // enriched, editable transaction rows
  taxReport:     null,
  parseOptions:  null,   // { formats, institutions } for the "Read as…" picker; fetched once
};

// ─── Timezone Utilities ───────────────────────────────────────────────────────

const TZ_KEY       = 'lm_timezone';
const SETUP_DONE_KEY = 'lm_setup_complete';

/** Returns the IANA timezone string the user has configured, or 'system'. */
function getAppTimezone() {
  return localStorage.getItem(TZ_KEY) || 'system';
}

/** Returns the system's IANA timezone string detected by the browser. */
function getSystemTimezone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Returns the current date as YYYY-MM-DD in the configured (or system) timezone.
 * Used wherever "today" matters for date-range calculations.
 */
function getAppNow() {
  const tz = getAppTimezone();
  const resolved = tz === 'system' ? getSystemTimezone() : tz;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: resolved,
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find(p => p.type === 'year').value;
    const m = parts.find(p => p.type === 'month').value;
    const d = parts.find(p => p.type === 'day').value;
    return `${y}-${m}-${d}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** Friendly label for a timezone string. */
function tzLabel(tz) {
  if (tz === 'system') return `Auto — ${getSystemTimezone()}`;
  try {
    const offset = new Intl.DateTimeFormat('en', { timeZoneName: 'short', timeZone: tz })
      .formatToParts(new Date()).find(p => p.type === 'timeZoneName')?.value || '';
    return `${tz.replace(/_/g, ' ')} (${offset})`;
  } catch { return tz; }
}

// ─── Category Mappings ────────────────────────────────────────────────────────
// Persisted in localStorage as { [categoryId]: { _raw, incomeType?, isDeductible?, ignore? } }

const CAT_MAPPING_KEY = 'lm_cat_mappings';

function getCategoryMappings() {
  try { return JSON.parse(localStorage.getItem(CAT_MAPPING_KEY) || '{}'); }
  catch { return {}; }
}

function saveCategoryMapping(categoryId, value) {
  const mappings = getCategoryMappings();
  if (!value) { delete mappings[categoryId]; }
  else        { mappings[categoryId] = value; }
  localStorage.setItem(CAT_MAPPING_KEY, JSON.stringify(mappings));
}

const CAT_MAP_OPTIONS = [
  { value: '',                 label: '— Not mapped (use keyword rules)' },
  { value: 'income:business',  label: 'Income → Business / Professional' },
  { value: 'income:foreign',   label: 'Income → Foreign-Sourced' },
  { value: 'income:investment',label: 'Income → Investment' },
  { value: 'income:rental',    label: 'Income → Rental' },
  { value: 'income:other',     label: 'Income → Other' },
  { value: 'expense',          label: 'Deductible Expense' },
  { value: 'ignore',           label: 'Ignore (exclude from tax)' },
];

// TAJ Form S04 Schedule 1 Page 1 Expense Lines (Lines 8–37 verbatim)
const SCHEDULE1_EXPENSE_LINES = [
  { line: 8,  label: 'Rent' },
  { line: 9,  label: 'Salaries and Wages' },
  { line: 10, label: "Employers' Statutory (NIS, NHT, Ed Tax, HEART)" },
  { line: 11, label: 'Motor Vehicle Expenses' },
  { line: 12, label: 'Bank Charges' },
  { line: 13, label: 'Interest Paid' },
  { line: 14, label: 'Utilities (Light, Water & Telephone)' },
  { line: 15, label: 'Legal Fees' },
  { line: 16, label: 'Accounting Fees' },
  { line: 17, label: 'Professional Fees' },
  { line: 18, label: 'Trade License Fee' },
  { line: 19, label: 'Entertainment' },
  { line: 20, label: 'Travelling' },
  { line: 21, label: 'Staff Welfare' },
  { line: 22, label: 'Transportation' },
  { line: 23, label: 'Advertising' },
  { line: 24, label: 'Commission' },
  { line: 25, label: 'Depreciation' },
  { line: 26, label: 'Bad Debts' },
  { line: 27, label: 'Donations' },
  { line: 28, label: 'Directors Fees' },
  { line: 29, label: 'Security' },
  { line: 30, label: 'Management Fees' },
  { line: 31, label: 'General Insurance' },
  { line: 32, label: 'Auditing Fees' },
  { line: 33, label: 'Royal/Franchises/Licenses/Patent Fees' },
  { line: 34, label: 'Repairs and Maintenance' },
  { line: 35, label: 'Expenditure on Research and Development' },
  { line: 36, label: 'Training Expenditure' },
  { line: 37, label: 'Other Expenses' },
];

/** Mappings ready for the main process: internal _raw display field stripped. */
function getCleanCategoryMappings() {
  const clean = {};
  for (const [catId, val] of Object.entries(getCategoryMappings())) {
    const { _raw, ...rest } = val;  // eslint-disable-line no-unused-vars
    clean[catId] = rest;
  }
  return clean;
}

function renderCategoryMappings() {
  const tbody = document.getElementById('cat-map-tbody');
  if (!tbody) return;
  const cats = state.lmCategories;
  if (!cats.length) {
    tbody.innerHTML = '<tr><td colspan="2" style="color:var(--text-muted);text-align:center;padding:24px;">Connect your LunchMoney API to load categories.</td></tr>';
    updateCatMapBadge();
    return;
  }
  const mappings = getCategoryMappings();
  tbody.innerHTML = '';
  cats.forEach(cat => {
    const id      = String(cat.id);
    const curMap  = mappings[id] || null;
    const cur     = curMap ? curMap._raw : '';
    const curLine = curMap && curMap.schedule1Line ? Number(curMap.schedule1Line) : '';
    const opts = CAT_MAP_OPTIONS.map(o =>
      `<option value="${escAttr(o.value)}"${cur === o.value ? ' selected' : ''}>${escHtml(o.label)}</option>`
    ).join('');
    const sched1Opts = `<option value="">Schedule 1 Line: Auto-detect</option>` +
      SCHEDULE1_EXPENSE_LINES.map(l =>
        `<option value="${l.line}"${curLine === l.line ? ' selected' : ''}>Line ${String(l.line).padStart(2, '0')} — ${escHtml(l.label)}</option>`
      ).join('');
    const cls = cur === 'expense' ? ' mapped-expense' : cur === 'ignore' ? ' mapped-ignore' : cur ? ' mapped' : '';
    const sched1Cls = curLine ? ' has-line' : '';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="font-size:12px;vertical-align:top;padding-top:9px;">${escHtml(cat.name)}</td>
      <td>
        <select class="cat-map-select${cls}" data-cat-id="${id}">${opts}</select>
        <select class="cat-map-sched1-select${sched1Cls}" data-cat-id="${id}" title="TAJ Schedule 1 Page 1 expense line (Lines 8–37)" style="${cur === 'expense' ? '' : 'display:none;'}">${sched1Opts}</select>
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll('.cat-map-select').forEach(sel => {
    sel.addEventListener('change', e => {
      const catId    = e.target.dataset.catId;
      const val      = e.target.value;
      const schedSel = e.target.parentElement?.querySelector('.cat-map-sched1-select');
      e.target.classList.remove('mapped', 'mapped-expense', 'mapped-ignore');
      if      (val === 'expense') e.target.classList.add('mapped-expense');
      else if (val === 'ignore')  e.target.classList.add('mapped-ignore');
      else if (val)               e.target.classList.add('mapped');
      if (!val) {
        if (schedSel) { schedSel.style.display = 'none'; schedSel.value = ''; schedSel.classList.remove('has-line'); }
        saveCategoryMapping(catId, null);
      } else {
        const mapping = { _raw: val };
        if (val.startsWith('income:')) mapping.incomeType = val.split(':')[1];
        if (val === 'expense') {
          mapping.isDeductible = true;
          if (schedSel) {
            schedSel.style.display = '';
            const lineNum = parseInt(schedSel.value, 10);
            if (lineNum >= 8 && lineNum <= 37) mapping.schedule1Line = lineNum;
          }
        } else if (schedSel) {
          schedSel.style.display = 'none';
          schedSel.value = '';
          schedSel.classList.remove('has-line');
        }
        if (val === 'ignore')          mapping.ignore = true;
        saveCategoryMapping(catId, mapping);
      }
      updateCatMapBadge();
    });
  });

  tbody.querySelectorAll('.cat-map-sched1-select').forEach(sel => {
    sel.addEventListener('change', e => {
      const catId   = e.target.dataset.catId;
      const lineNum = parseInt(e.target.value, 10);
      const current = getCategoryMappings()[catId] || { _raw: 'expense', isDeductible: true };
      if (lineNum >= 8 && lineNum <= 37) {
        current.schedule1Line = lineNum;
        e.target.classList.add('has-line');
      } else {
        delete current.schedule1Line;
        e.target.classList.remove('has-line');
      }
      saveCategoryMapping(catId, current);
    });
  });
  updateCatMapBadge();
}

function updateCatMapBadge() {
  const count = Object.keys(getCategoryMappings()).length;
  const badge = document.getElementById('cat-map-badge');
  if (badge) {
    badge.textContent  = count ? `${count} mapped` : '';
    badge.style.display = count ? '' : 'none';
  }
}

// ─── Init ────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  initYearSelects();
  setupNav();
  setupDashboard();
  setupDropZone();
  setupImportButtons();
  setupSettings();
  setupTaxView();
  setupAccountModal();
  setupReadAsModal();
  setupValidateModal();
  setupAccountView();
  setupHistoryDetailModal();
  setupSidebarAccountSwitcher();
  restorePrefs();
  restoreProfile();

  // ── Multi-account startup ──────────────────────────────────────────────
  // 1. Try to load the active account from the DB (main-process only; the raw
  //    key never crosses to the renderer — get-active returns a `connected`
  //    flag, not the key).
  // 2. If none exists but a pre-1.3 plaintext key sits in localStorage, migrate
  //    it into the encrypted store, then remove the plaintext copy.
  // 3. Connect using the stored active key.

  let activeRes = await window.electronAPI.lmAccounts.getActive();

  const legacyKey = localStorage.getItem('lm_api_key');
  if (!activeRes?.data?.connected && legacyKey) {
    // First run after upgrade: migrate the localStorage key into the DB.
    await window.electronAPI.lmAccounts.migrate({ apiKey: legacyKey });
    activeRes = await window.electronAPI.lmAccounts.getActive();
  }
  // The plaintext key must not linger in localStorage — it defeats safeStorage.
  if (legacyKey) localStorage.removeItem('lm_api_key');

  if (activeRes?.data?.connected) {
    await connectAPI(false);
  }

  // Warn once if the OS has no keychain backend so the API key is stored
  // unencrypted at rest.
  if (activeRes?.data?.keyStorageInsecure && !localStorage.getItem('mitax_insecure_key_warned')) {
    toast('Your OS has no secure keychain available — the LunchMoney API key is stored unencrypted on disk.', 'error');
    localStorage.setItem('mitax_insecure_key_warned', '1');
  }

  // Render account list in Settings (even if not connected)
  renderLMAccountsList();

  // Warn if the bundled tax parameters predate the most recent April 1
  // threshold change — computed tax figures may be wrong until the app is
  // updated. Persistent banner (not a toast): this matters at filing time.
  checkTaxParamsFreshness();

  refreshDashboard();
  refreshTracker();
  refreshHistory();
  refreshFilingHistory();
  initTrackerYearSelect();

  // Show first-run welcome modal if the user hasn't completed setup yet
  maybeShowWelcomeModal();
});

// ─── First-Run Welcome Modal ──────────────────────────────────────────────────

/**
 * Shows the first-run welcome modal the very first time the app is launched.
 * When the user clicks "Get Started", their timezone & currency selections are
 * persisted, setup is marked complete, and the modal closes.
 */
function maybeShowWelcomeModal() {
  if (localStorage.getItem(SETUP_DONE_KEY)) return;   // already done

  const modal    = document.getElementById('welcome-modal');
  const tzSel    = document.getElementById('welcome-timezone-select');
  const tzLblEl  = document.getElementById('welcome-tz-label');
  const currSel  = document.getElementById('welcome-currency-select');
  const startBtn = document.getElementById('welcome-get-started-btn');

  if (!modal || !tzSel || !startBtn) return;

  // Pre-select the system timezone
  tzSel.value = 'system';
  if (tzLblEl) tzLblEl.textContent = `Detected: ${getSystemTimezone()}`;

  // Update label whenever timezone selection changes
  tzSel.addEventListener('change', () => {
    if (tzLblEl) tzLblEl.textContent = tzSel.value === 'system'
      ? `Detected: ${getSystemTimezone()}`
      : tzLabel(tzSel.value);
  });

  // Show the modal (backdrop already has display:none; remove it)
  modal.style.display = 'flex';

  startBtn.addEventListener('click', () => {
    // Persist timezone
    const chosenTz = tzSel.value || 'system';
    localStorage.setItem(TZ_KEY, chosenTz);

    // Persist currency by updating the prefs selector then calling savePrefs
    const settingsCurrSel = document.getElementById('default-currency');
    if (settingsCurrSel && currSel) settingsCurrSel.value = currSel.value;
    savePrefs();

    // Sync the Settings timezone selector to match
    const settingsTzSel = document.getElementById('timezone-select');
    if (settingsTzSel) {
      settingsTzSel.value = chosenTz;
      updateTimezoneLabel();
    }

    // Mark setup as complete
    localStorage.setItem(SETUP_DONE_KEY, '1');

    // Close modal
    modal.style.display = 'none';
  });
}

// ─── Year Selects ─────────────────────────────────────────────────────────────

/**
 * Populate year-selection dropdowns.
 * The tracker year select is populated separately by initTrackerYearSelect()
 * once the oldest DB record is known.
 */
function initYearSelects() {
  const currentYear = new Date().getFullYear();

  // Tracker year — seed with a minimal fallback range; expanded async by initTrackerYearSelect()
  const trackerSel = document.getElementById('tracker-year');
  if (trackerSel) {
    trackerSel.innerHTML = '';
    for (let y = currentYear; y >= currentYear - 4; y--) {
      const opt = document.createElement('option');
      opt.value       = y;
      opt.textContent = y;
      if (y === currentYear) opt.selected = true;
      trackerSel.appendChild(opt);
    }
  }

  // Tax year — include current year as top option for previewing, default to prior year (S04 is filed for previous tax year)
  const taxSel = document.getElementById('tax-year-select');
  if (taxSel) {
    taxSel.innerHTML = '';
    for (let y = currentYear; y >= currentYear - 5; y--) {
      const opt = document.createElement('option');
      opt.value       = y;
      opt.textContent = y === currentYear ? `${y} (Current Year Preview)` : String(y);
      if (y === currentYear - 1) opt.selected = true;
      taxSel.appendChild(opt);
    }
  }

  // S04A year — default to current year (provisional tax is for the current year)
  const s04aSel = document.getElementById('s04a-year-select');
  if (s04aSel) {
    s04aSel.innerHTML = '';
    for (let y = currentYear; y >= currentYear - 3; y--) {
      const opt = document.createElement('option');
      opt.value       = y;
      opt.textContent = y;
      if (y === currentYear) opt.selected = true;
      s04aSel.appendChild(opt);
    }
  }
}

/**
 * Async: fetches the year of the oldest upload from SQLite and repopulates the
 * tracker year select so it goes back as far as the user's actual data.
 * Called once on DOMContentLoaded and again after each successful upload.
 */
async function initTrackerYearSelect() {
  const sel = document.getElementById('tracker-year');
  if (!sel) return;

  const currentYear = new Date().getFullYear();
  let oldestYear = currentYear - 4; // fallback if no uploads yet

  try {
    const res = await window.electronAPI.getOldestUploadYear();
    if (res.success && res.data != null) {
      oldestYear = Math.min(res.data, currentYear);
    }
  } catch { /* leave fallback */ }

  // Preserve the currently selected year if possible
  const prevVal = parseInt(sel.value) || currentYear;

  sel.innerHTML = '';
  for (let y = currentYear; y >= oldestYear; y--) {
    const opt = document.createElement('option');
    opt.value       = y;
    opt.textContent = y;
    if (y === (prevVal >= oldestYear ? prevVal : currentYear)) opt.selected = true;
    sel.appendChild(opt);
  }
}

// ─── Navigation ───────────────────────────────────────────────────────────────

const PAGE_TITLES = {
  dashboard: 'Dashboard',      import: 'Import Statements',
  tracker:   'Coverage Tracker', history: 'Upload History',
  tax:       'S04 Tax Return', settings: 'Settings',
  account:   'Account Summary',
};

function setupNav() {
  document.querySelectorAll('.nav-item').forEach(item => {
    item.addEventListener('click', () => {
      const view = item.dataset.view;
      navigateTo(view);
      if (view === 'dashboard') refreshDashboard();
      if (view === 'tracker')   refreshTracker();
      if (view === 'history')   refreshHistory();
    });
  });
}

/** Navigate to any view by name (including non-nav views like 'account'). */
function navigateTo(view) {
  document.querySelectorAll('.nav-item').forEach(n => {
    n.classList.toggle('active', n.dataset.view === view);
  });
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  const target = document.getElementById(`${view}-view`);
  if (target) target.classList.add('active');
  document.getElementById('page-title').textContent = PAGE_TITLES[view] || view;
}

// ─── API Connection ───────────────────────────────────────────────────────────

// Connects using the active account's stored key, resolved in the main process
// — no key is passed from the renderer. Assumes an active account exists.
async function connectAPI(showFeedback = true) {
  const dot   = document.getElementById('api-dot');
  const label = document.getElementById('api-label');
  try {
    const [assetsRes, payeesRes, catsRes] = await Promise.all([
      window.electronAPI.getLMAssets(),
      window.electronAPI.getLMPayees(),
      window.electronAPI.getLMCategories(),
    ]);
    if (!assetsRes.success) throw new Error(assetsRes.error);

    state.lmAssets     = assetsRes.data || [];
    state.lmPayees     = payeesRes.data || [];
    state.lmCategories = catsRes.data   || [];
    state.connected    = true;

    dot.className     = 'status-dot connected';
    label.textContent = `Connected · ${state.lmAssets.length} accounts`;

    renderCategoryMappings();
    updateSidebarAccountName();   // pull name from DB active account

    if (showFeedback) {
      document.getElementById('settings-success').style.display = 'block';
      toast('Connected to LunchMoney!', 'success');
    }
    // Assets/categories loaded fine (else the throw above would have fired),
    // but payees are fetched separately and can fail independently — an
    // empty payee list here looks IDENTICAL to "you have no recent
    // transactions to derive payees from" unless we say otherwise.
    if (!payeesRes.success) {
      toast(`Connected, but couldn't load existing payees from LunchMoney — payee-matching suggestions will be less accurate. ${payeesRes.error || ''}`, 'error', 10000);
    }
    return true;
  } catch (err) {
    dot.className     = 'status-dot error';
    label.textContent = 'Connection failed';
    if (showFeedback) toast(`API Error: ${err.message}`, 'error');
    return false;
  }
}

// ─── Drop Zone ────────────────────────────────────────────────────────────────

function setupDropZone() {
  const zone      = document.getElementById('drop-zone');
  const browseBtn = document.getElementById('browse-btn');

  zone.addEventListener('dragover',  e  => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', ()  => zone.classList.remove('drag-over'));
  zone.addEventListener('drop',      async e  => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    const dropped = [...e.dataTransfer.files].map(f => ({
      name: f.name,
      // File.path was removed in Electron 32; resolve via webUtils in preload.
      path: window.electronAPI.getPathForFile(f),
    }));
    // Dropped files bypass the file dialog, so authorize each for parsing.
    for (const f of dropped) {
      if (f.path) await window.electronAPI.registerStatementFile(f.path);
    }
    addFilesToQueue(dropped);
  });
  browseBtn.addEventListener('click', async () => {
    const paths = await window.electronAPI.openFileDialog();
    if (paths.length) addFilesToQueue(paths.map(p => ({ name: p.split(/[\/\\]/).pop(), path: p })));
  });

  // Delegated queue actions (CSP-safe; replaces inline onclick)
  document.getElementById('file-queue').addEventListener('click', (e) => {
    const remove = e.target.closest('[data-remove-id]');
    if (remove) { removeFromQueue(remove.dataset.removeId); return; }
    const readAs = e.target.closest('[data-readas-id]');
    if (readAs) openReadAsModal(readAs.dataset.readasId);
  });
}

// ─── File Queue ───────────────────────────────────────────────────────────────

function addFilesToQueue(files) {
  for (const f of files) {
    state.queue.push({
      id: Date.now() + Math.random(), name: f.name, path: f.path,
      status: 'pending', parsed: null, assetId: null, assetName: null,
    });
  }
  renderQueue();
  document.getElementById('mapping-section').style.display = state.queue.length ? 'block' : 'none';
}

function renderQueue() {
  const container = document.getElementById('file-queue');
  container.innerHTML = '';

  if (!state.queue.length) {
    document.getElementById('mapping-section').style.display = 'none';
    return;
  }

  for (const item of state.queue) {
    const icon        = item.name.toLowerCase().endsWith('.pdf') ? '📄' : '📊';
    const statusLabel = {
      pending:  'Pending',
      parsing:  'Parsing…',
      ready:    `Ready · ${item.parsed?.transactions?.length || 0} txns`,
      error:    'Error',
      uploaded: 'Uploaded',
    }[item.status] || item.status;
    const pct = { ready: 100, uploaded: 100, parsing: 50 }[item.status] || 0;

    const el  = document.createElement('div');
    el.className  = 'file-item';
    el.dataset.id = item.id;
    el.innerHTML  = `
      <div class="file-icon">${icon}</div>
      <div class="file-info">
        <div class="file-name">${escHtml(item.name)}</div>
        <div class="file-meta">${item.parsed
          ? `${escHtml(item.parsed.institution)} · ${escHtml(item.parsed.accountName)} · ${escHtml(item.parsed.currency)} · ${escHtml(item.parsed.period?.start || '?')} → ${escHtml(item.parsed.period?.end || '?')}`
          : escHtml(item.path)}</div>
      </div>
      ${item.readAs ? `<span class="badge badge-yellow" title="Manual override">read as ${escHtml(item.readAs)}</span>` : ''}
      ${item.assetName ? `<span class="badge badge-blue">→ ${escHtml(item.assetName)}</span>` : ''}
      <span class="file-status ${item.status}">${statusLabel}</span>
      ${canReadAs(item) ? `<button class="btn btn-sm btn-secondary" data-readas-id="${item.id}" title="Tell MiTax which institution and layout this statement uses">Read as…</button>` : ''}
      <span class="file-remove" title="Remove" data-remove-id="${item.id}">✕</span>
      <div class="progress-bar" style="width:${pct}%"></div>
    `;
    container.appendChild(el);
  }
}

/**
 * Offer the manual override once a file has been through the parser — either it
 * failed, or it produced nothing, or auto-detection picked the wrong reader and
 * the user can see that from the queue row.
 */
function canReadAs(item) {
  return item.status === 'error'
      || (item.status === 'ready' && !!item.parsed)
      || item.status === 'pending';
}

// ─── "Read Statement As…" — manual institution / format override ─────────────
//
// Auto-detection keys off institution markers in the PDF text. Statements
// exported from an online-banking activity view often carry none (the branding
// is a logo image), so no amount of pattern-matching can route them — the user
// has to say what the file is. This is that escape hatch.

function setupReadAsModal() {
  document.getElementById('readas-cancel').addEventListener('click', closeReadAsModal);
  document.getElementById('readas-apply').addEventListener('click', applyReadAs);
  document.getElementById('readas-institution').addEventListener('change', (e) => {
    const other = document.getElementById('readas-institution-other');
    other.style.display = e.target.value === '__other__' ? 'block' : 'none';
    if (e.target.value === '__other__') other.focus();
  });
}

async function openReadAsModal(itemId) {
  const item = state.queue.find(q => String(q.id) === String(itemId));
  if (!item) return;

  // Fetched from the main process so the lists stay in step with the parsers
  // actually registered, rather than a copy that drifts.
  if (!state.parseOptions) {
    const res = await window.electronAPI.getParseOptions();
    if (!res.success) { toast(`Could not load import options: ${res.error}`, 'error'); return; }
    state.parseOptions = res.data;
  }

  document.getElementById('readas-filename').textContent = item.name;
  document.getElementById('readas-error').style.display = 'none';

  const fmtSel = document.getElementById('readas-format');
  fmtSel.innerHTML = `<option value="">Auto-detect</option>` +
    state.parseOptions.formats.map(f => `<option value="${escHtml(f.value)}">${escHtml(f.label)}</option>`).join('');
  fmtSel.value = item.readAsFormat || '';

  const instSel = document.getElementById('readas-institution');
  instSel.innerHTML = `<option value="">Auto-detect</option>` +
    state.parseOptions.institutions.map(n => `<option value="${escHtml(n)}">${escHtml(n)}</option>`).join('') +
    `<option value="__other__">Other (type a name)…</option>`;

  const known = state.parseOptions.institutions.includes(item.readAsInstitution);
  instSel.value = known ? item.readAsInstitution : (item.readAsInstitution ? '__other__' : '');
  const other = document.getElementById('readas-institution-other');
  other.value = known ? '' : (item.readAsInstitution || '');
  other.style.display = instSel.value === '__other__' ? 'block' : 'none';

  document.getElementById('readas-modal').classList.add('open');
  document.getElementById('readas-modal').dataset.itemId = item.id;
}

function closeReadAsModal() {
  document.getElementById('readas-modal').classList.remove('open');
}

async function applyReadAs() {
  const modal = document.getElementById('readas-modal');
  const item  = state.queue.find(q => String(q.id) === String(modal.dataset.itemId));
  if (!item) { closeReadAsModal(); return; }

  const format   = document.getElementById('readas-format').value || undefined;
  const instVal  = document.getElementById('readas-institution').value;
  const institution = (instVal === '__other__'
    ? document.getElementById('readas-institution-other').value.trim()
    : instVal) || undefined;

  const errEl = document.getElementById('readas-error');
  if (!format && !institution) {
    errEl.textContent = 'Choose a layout or an institution — otherwise this is just the auto-detect that already ran.';
    errEl.style.display = 'block';
    return;
  }

  const btn = document.getElementById('readas-apply');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Re-reading…';

  const result = await window.electronAPI.parsePDF({ filePath: item.path, format, institution });

  btn.disabled = false;
  btn.textContent = 'Re-read Statement';

  if (!result.success) {
    errEl.textContent = `Error: ${result.error}`;
    errEl.style.display = 'block';
    return;
  }

  // Remember the choice so the badge shows it and reopening the modal keeps it.
  item.readAsFormat      = format || '';
  item.readAsInstitution = institution || '';
  const fmtLabel = (state.parseOptions.formats.find(f => f.value === format) || {}).label;
  item.readAs = [institution, fmtLabel].filter(Boolean).join(' · ');

  // A single PDF can hold several accounts (UNFCU); expand as the normal
  // import path does so each is mapped independently.
  if (Array.isArray(result.data)) {
    const idx = state.queue.indexOf(item);
    state.queue.splice(idx, 1, ...result.data.map((parsed, i) => ({
      ...item,
      id:     `${item.id}-${i}`,
      name:   `${item.name} — ${parsed.accountName}`,
      status: 'ready',
      parsed,
      assetId: null, assetName: null,
    })));
  } else {
    item.parsed = result.data;
    item.status = 'ready';
  }

  const count = Array.isArray(result.data)
    ? result.data.reduce((n, r) => n + (r.transactions?.length || 0), 0)
    : (result.data.transactions?.length || 0);
  toast(count ? `✓ Re-read ${item.name} — ${count} transaction(s)` : `Re-read ${item.name}, but still no transactions`, count ? 'success' : 'error');
  surfaceParseWarnings(item.name, result.data);

  renderQueue();
  updateImportButtons();
  closeReadAsModal();
}

function removeFromQueue(id) {
  state.queue = state.queue.filter(q => String(q.id) !== String(id));
  renderQueue();
  updateImportButtons();
}

// ─── Import Buttons ───────────────────────────────────────────────────────────

function setupImportButtons() {
  document.getElementById('parse-all-btn').addEventListener('click',  parseAll);
  document.getElementById('validate-btn').addEventListener('click',   openAccountModal);
  document.getElementById('export-csv-btn').addEventListener('click', exportCSV);
  document.getElementById('clear-queue-btn').addEventListener('click', () => {
    state.queue = [];
    renderQueue();
    updateImportButtons();
  });
}

function updateImportButtons() {
  const readyCount = state.queue.filter(q => q.status === 'ready').length;
  document.getElementById('validate-btn').disabled   = readyCount === 0;
  document.getElementById('export-csv-btn').disabled = readyCount === 0;
}

// ─── Parse All ────────────────────────────────────────────────────────────────

async function parseAll() {
  const pending = state.queue.filter(q => q.status === 'pending');
  if (!pending.length) { toast('No pending files to parse', 'info'); return; }

  const btn     = document.getElementById('parse-all-btn');
  btn.disabled  = true;
  btn.innerHTML = '<span class="spinner"></span> Parsing…';

  try {
    for (const item of pending) {
      item.status = 'parsing';
      renderQueue();
      const result = await window.electronAPI.parsePDF(item.path);
      if (result.success) {
        // Some parsers (e.g. UNFCU) return an array when a single PDF contains
        // multiple accounts. Expand them into separate queue items so each account
        // can be mapped and imported independently.
        if (Array.isArray(result.data)) {
          const idx = state.queue.indexOf(item);
          const expanded = result.data.map((parsed, i) => ({
            id:        Date.now() + Math.random() + i,
            name:      `${item.name} — ${parsed.accountName}`,
            path:      item.path,
            status:    'ready',
            parsed,
            assetId:   null,
            assetName: null,
          }));
          state.queue.splice(idx, 1, ...expanded);
        } else {
          item.parsed = result.data;
          item.status = 'ready';
        }
        surfaceParseWarnings(item.name, result.data);
      } else {
        item.status = 'error';
        toast(`Failed to parse ${item.name}: ${result.error}`, 'error');
      }
      renderQueue();
    }

    const readyCount = state.queue.filter(q => q.status === 'ready').length;
    if (readyCount > 0) toast(`${readyCount} statement(s) parsed — click "Review & Validate"`, 'success');
  } finally {
    btn.disabled  = false;
    btn.innerHTML = '⚡ Parse All';
    updateImportButtons();
  }
}

// Surface parser warnings (unparseable dates dropped, empty statement, missing
// period header, etc.) as a toast without blocking the import.
function surfaceParseWarnings(name, data) {
  const results = Array.isArray(data) ? data : [data];
  const warnings = results.flatMap(r => (r && r.warnings) || []);
  if (warnings.length) toast(`${name}: ${warnings.join(' ')}`, 'error');
}

// ═══════════════════════════════════════════════════════════════════════════════
//  ACCOUNT SELECTION MODAL
// ═══════════════════════════════════════════════════════════════════════════════

function setupAccountModal() {
  document.getElementById('account-modal-cancel').addEventListener('click',  closeAccountModal);
  document.getElementById('account-modal-confirm').addEventListener('click', confirmAccountModal);
  document.getElementById('cancel-create-btn').addEventListener('click',     hideCreateForm);
  document.getElementById('create-account-btn').addEventListener('click',    createNewAccount);
}

function openAccountModal() {
  const readyItems = state.queue.filter(q => q.status === 'ready');
  if (!readyItems.length) return;

  const rows = document.getElementById('account-modal-rows');
  rows.innerHTML = '';

  // Uploads can only target manually-managed assets — the LunchMoney API
  // does not allow inserting transactions into Plaid-synced accounts.
  const assetOptions = () => state.lmAssets.filter(a => a.source !== 'plaid').map(a =>
    `<option value="${a.id}">${escHtml(a.display_name || a.name)} (${(a.currency || '').toUpperCase()})</option>`
  ).join('');

  for (const item of readyItems) {
    const { asset: suggestion, confidence, reasons } = autoSuggestAsset(item.parsed);

    const confidenceBadge = suggestion
      ? confidence === 'high'
        ? `<span class="confidence-badge confidence-high">● High confidence</span>`
        : confidence === 'medium'
          ? `<span class="confidence-badge confidence-medium">◑ Medium confidence</span>`
          : `<span class="confidence-badge confidence-low">○ Low confidence</span>`
      : `<span class="confidence-badge confidence-none">No match found</span>`;

    const matchReasons = reasons.length
      ? `<div class="match-reasons">${reasons.map(r => `<span>✓ ${escHtml(r)}</span>`).join('')}</div>`
      : '';

    const accNumInfo = item.parsed.accountNumber
      ? `<span style="font-family:monospace;background:var(--surface2);padding:1px 6px;border-radius:4px;font-size:11px;">···${escHtml(item.parsed.accountNumber)}</span>`
      : '';

    const row = document.createElement('div');
    row.className = 'account-modal-row';
    row.innerHTML = `
      <div class="account-modal-info">
        <div class="account-modal-label">
          <strong>${escHtml(item.parsed.institution)}</strong> — ${escHtml(item.parsed.accountName)}
          ${accNumInfo}
          <span class="badge badge-yellow" style="margin-left:4px;">${escHtml(item.parsed.currency)}</span>
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">
          ${item.parsed.transactions?.length || 0} transactions · ${escHtml(item.parsed.period?.start || '?')} → ${escHtml(item.parsed.period?.end || '?')}
        </div>
      </div>
      <div style="flex:1;min-width:0;">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
          ${confidenceBadge}
          ${matchReasons}
        </div>
        <select class="account-select" data-id="${item.id}" style="width:100%;">
          <option value="">— Select account —</option>
          ${assetOptions()}
          <option value="__create__">➕ Create new account in LunchMoney…</option>
        </select>
      </div>
    `;

    const sel = row.querySelector('.account-select');
    if (suggestion) sel.value = String(suggestion.id);

    sel.addEventListener('change', e => {
      if (e.target.value === '__create__') {
        openCreateForm(item);
        e.target.value = suggestion ? String(suggestion.id) : '';
      }
    });

    rows.appendChild(row);
  }

  document.getElementById('account-modal').classList.add('open');
}

/**
 * Score-based asset matching.
 * Returns { asset, confidence: 'high'|'medium'|'low'|null, reasons: [] }
 */
function autoSuggestAsset(parsed) {
  // Suggest only manually-managed assets — the mapping dropdown excludes
  // Plaid-synced accounts (uploads can't target them), so a Plaid suggestion
  // would point at an option that doesn't exist.
  const candidates = state.lmAssets.filter(a => a.source !== 'plaid');
  if (!parsed || !candidates.length) return { asset: null, confidence: null, reasons: [] };

  const inst    = (parsed.institution || '').toLowerCase().trim();
  const cur     = (parsed.currency    || '').toLowerCase();
  const accNum  = (parsed.accountNumber || '').replace(/\D/g, '');
  const pType   = parsed.accountType || '';

  // LunchMoney type → parsed accountType mapping for scoring
  const typeMap = {
    cash:                  ['chequing','savings','checking'],
    credit:                ['credit_card','credit'],
    investment:            ['investment','brokerage','securities'],
    loan:                  ['loan','mortgage'],
    'real estate':         ['real_estate','property'],
    vehicle:               ['vehicle','auto'],
    cryptocurrency:        ['crypto','cryptocurrency'],
    'employee compensation':['payroll','employment'],
  };

  // Extract meaningful keywords from the parsed account name to use as a
  // tiebreaker when multiple accounts share the same institution and currency.
  // Strip the institution name and account number suffix, then keep words
  // that are meaningful identifiers (e.g. "savings", "checking", "share",
  // "visa", "platinum"). This lets "UNFCU Savings Account ···3462" prefer
  // a LM asset called "UNFCU Savings" over one called "UNFCU Checking".
  const nameKeywords = (() => {
    const raw = (parsed.accountName || '')
      .toLowerCase()
      // remove institution prefix
      .replace(inst, '')
      // remove account number suffixes like ···3462 or (3462)
      .replace(/[·.]{2,}\d+|\(\d+\)/g, '')
      .trim();
    // Keep only words >3 chars that aren't generic noise
    const NOISE = new Set(['account','bank','the','and','for','from','with','ltd','inc']);
    return raw.split(/\s+/).filter(w => w.length > 3 && !NOISE.has(w));
  })();

  let best = null;
  let bestScore = 0;
  let bestReasons = [];

  for (const a of candidates) {
    let score = 0;
    const reasons = [];

    const aName = ((a.display_name || a.name || '') + ' ' + (a.institution_name || '')).toLowerCase();
    const aCur  = (a.currency || '').toLowerCase();
    const aType = (a.type_name || '').toLowerCase();

    // ── Account number match (strongest signal) ─────────────────────────────
    if (accNum.length >= 4) {
      const aNameDigits = aName.replace(/\D/g, '');
      if (aNameDigits.endsWith(accNum) || aName.includes(accNum)) {
        score += 50;
        reasons.push(`Account ···${accNum} matched`);
      }
    }

    // ── Institution name match ───────────────────────────────────────────────
    if (inst && aName.includes(inst)) {
      score += 20;
      reasons.push('Institution name matched');
    } else if (inst) {
      // Partial: first word of institution in asset name
      const firstWord = inst.split(/\s+/)[0];
      if (firstWord.length > 2 && aName.includes(firstWord)) {
        score += 8;
        reasons.push('Institution partially matched');
      }
    }

    // ── Currency match ───────────────────────────────────────────────────────
    if (cur && aCur === cur) {
      score += 10;
      reasons.push(`Currency ${cur.toUpperCase()} matched`);
    }

    // ── Account type match ───────────────────────────────────────────────────
    if (pType && typeMap[aType] && typeMap[aType].includes(pType)) {
      score += 8;
      reasons.push('Account type matched');
    }

    // ── Account name keyword match ───────────────────────────────────────────
    // Critical tiebreaker for institutions with multiple accounts (e.g. UNFCU
    // Savings vs Checking vs Membership Share). Checks whether descriptive
    // words from the parsed account name appear in the LM asset name.
    // Also checks type-derived synonyms so "chequing" matches "checking".
    const typeSynonyms = {
      chequing:   ['checking','chequing','current'],
      savings:    ['savings','share','membership'],
      credit_card:['credit','visa','mastercard','card'],
    };
    const kwToCheck = [
      ...nameKeywords,
      ...(typeSynonyms[pType] || []),
    ];
    const matchedKws = kwToCheck.filter(kw => aName.includes(kw));
    if (matchedKws.length) {
      // +15 per keyword, capped at +25 so it doesn't overpower account number
      const kwScore = Math.min(25, matchedKws.length * 15);
      score += kwScore;
      reasons.push(`Name keyword matched (${matchedKws.join(', ')})`);
    }

    if (score > bestScore) {
      bestScore   = score;
      best        = a;
      bestReasons = reasons;
    }
  }

  if (!best || bestScore < 8) return { asset: null, confidence: null, reasons: [] };

  const confidence = bestScore >= 50 ? 'high' : bestScore >= 20 ? 'medium' : 'low';
  return { asset: best, confidence, reasons: bestReasons };
}

function openCreateForm(item) {
  const typeMap = {
    chequing:'cash', checking:'cash', savings:'cash', credit_card:'credit',
    loan:'loan', mortgage:'loan', investment:'investment', brokerage:'investment',
    international:'cash', unknown:'other',
  };

  document.getElementById('new-account-name').value         = (item.parsed.accountName || '').substring(0, 45);
  document.getElementById('new-account-display-name').value = '';
  document.getElementById('new-account-institution').value  = (item.parsed.institution || '').substring(0, 50);
  document.getElementById('new-account-type').value         = typeMap[item.parsed.accountType] || 'cash';
  document.getElementById('new-account-subtype').value      = item.parsed.accountType === 'savings' ? 'savings'
                                                            : item.parsed.accountType === 'credit_card' ? 'prepaid credit card'
                                                            : item.parsed.accountType === 'investment' ? 'brokerage' : '';
  document.getElementById('new-account-currency').value     = item.parsed.currency || 'JMD';
  document.getElementById('new-account-balance').value      = '0';
  document.getElementById('new-account-balance-date').value = getAppNow();
  document.getElementById('new-account-closed-on').value    = '';
  document.getElementById('new-account-exclude-tx').checked = false;

  const form = document.getElementById('create-account-form');
  form.style.display  = 'block';
  form.dataset.forId  = item.id;
  document.getElementById('create-account-error').style.display = 'none';
  form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function createNewAccount() {
  const name          = document.getElementById('new-account-name').value.trim();
  const displayName   = document.getElementById('new-account-display-name').value.trim();
  const institution   = document.getElementById('new-account-institution').value.trim();
  const typeName      = document.getElementById('new-account-type').value;
  const subtypeName   = document.getElementById('new-account-subtype').value.trim();
  const currency      = document.getElementById('new-account-currency').value;
  const balance       = parseFloat(document.getElementById('new-account-balance').value) || 0;
  const balanceAsOf   = document.getElementById('new-account-balance-date').value || null;
  const closedOn      = document.getElementById('new-account-closed-on').value || null;
  const excludeTx     = document.getElementById('new-account-exclude-tx').checked;
  const errEl         = document.getElementById('create-account-error');

  if (!name)          { errEl.textContent = 'Account name is required.'; errEl.style.display = 'block'; return; }
  if (!state.connected)  { errEl.textContent = 'No API key. Connect in Settings first.'; errEl.style.display = 'block'; return; }

  const btn     = document.getElementById('create-account-btn');
  btn.disabled  = true;
  btn.innerHTML = '<span class="spinner"></span> Creating…';

  const result = await window.electronAPI.createLMAsset({
    name, displayName, typeName, subtypeName, currency,
    institutionName: institution, balance, balanceAsOf, closedOn,
    excludeTransactions: excludeTx,
  });

  btn.disabled  = false;
  btn.innerHTML = 'Create in LunchMoney';

  if (!result.success) {
    errEl.textContent   = `Error: ${result.error}`;
    errEl.style.display = 'block';
    return;
  }

  const newAsset = { ...result.data, source: 'asset' };
  state.lmAssets.push(newAsset);
  toast(`✓ Created "${name}" in LunchMoney`, 'success');

  // Add the new account to EVERY row's dropdown, not just the row that opened
  // the form. `state.lmAssets` is shared, but each <select> is rendered once in
  // openAccountModal() and never re-reads it — so without this, a second
  // statement in the same batch cannot be assigned to the account just created.
  // Appending an <option> does not disturb a select's current selection, so
  // rows that already have a choice keep it.
  const optLabel = `${newAsset.display_name || newAsset.name} (${(newAsset.currency || currency || '').toUpperCase()})`;
  document.querySelectorAll('.account-select').forEach(sel => {
    const opt       = document.createElement('option');
    opt.value       = newAsset.id;
    opt.textContent = optLabel;
    // Keep "➕ Create new account…" pinned last (insertBefore(…, null) appends).
    sel.insertBefore(opt, sel.querySelector('option[value="__create__"]'));
  });

  // Only the row that requested the account gets it auto-selected.
  const forId = document.getElementById('create-account-form').dataset.forId;
  const selEl = document.querySelector(`.account-select[data-id="${forId}"]`);
  if (selEl) selEl.value = String(newAsset.id);

  hideCreateForm();
  errEl.style.display = 'none';
}

function hideCreateForm() {
  document.getElementById('create-account-form').style.display = 'none';
}

function closeAccountModal() {
  document.getElementById('account-modal').classList.remove('open');
}

async function confirmAccountModal() {
  document.querySelectorAll('.account-select').forEach(sel => {
    const item = state.queue.find(q => String(q.id) === sel.dataset.id);
    if (!item) return;
    const assetId    = sel.value && sel.value !== '__create__' ? parseInt(sel.value) : null;
    item.assetId     = assetId;
    const asset      = state.lmAssets.find(a => a.source !== 'plaid' && a.id === assetId);
    item.assetName   = asset ? (asset.display_name || asset.name) : null;
  });

  renderQueue();
  closeAccountModal();
  await openValidateModal();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  TRANSACTION VALIDATION MODAL
// ═══════════════════════════════════════════════════════════════════════════════

function setupValidateModal() {
  document.getElementById('validate-modal-cancel').addEventListener('click', () => {
    document.getElementById('validate-modal').classList.remove('open');
  });
  document.getElementById('validate-upload-btn').addEventListener('click', uploadValidated);
  document.getElementById('val-select-all').addEventListener('click',    () => setAllChecked(true));
  document.getElementById('val-deselect-all').addEventListener('click',  () => setAllChecked(false));
  document.getElementById('val-credits-only').addEventListener('click',  () => filterRows('credit'));
  document.getElementById('val-debits-only').addEventListener('click',   () => filterRows('debit'));
  document.getElementById('val-deselect-dupes').addEventListener('click', () => {
    // Uncheck (but keep visible) all rows flagged as duplicates
    state.validateRows.forEach((row, i) => {
      if (!row._isDupe) return;
      row._include = false;
      const cb = document.querySelector(`#validate-tbody .val-row-check[data-idx="${i}"]`);
      if (cb) cb.checked = false;
    });
    document.getElementById('val-check-all').checked = false;
    updateSelectedCount();
    toast('Duplicate rows deselected.', 'info');
  });
  document.getElementById('val-check-all').addEventListener('change',    e  => setAllChecked(e.target.checked));
  document.getElementById('val-search').addEventListener('input', e => {
    const q = e.target.value.toLowerCase();
    document.querySelectorAll('#validate-tbody tr').forEach(tr => {
      tr.style.display = tr.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
    updateSelectedCount();
  });
}

async function openValidateModal() {
  toast('Running payee matching…', 'info', 2000);

  const readyItems = state.queue.filter(q => q.status === 'ready' && q.parsed?.transactions?.length);
  let allTxs = [];
  for (const item of readyItems) {
    for (const tx of item.parsed.transactions) {
      allTxs.push({ ...tx, _sourceFile: item.name, _assetId: item.assetId, _assetName: item.assetName });
    }
  }

  if (allTxs.length) {
    const result = await window.electronAPI.processPayees({ transactions: allTxs, existingPayees: state.lmPayees });
    if (result.success) allTxs = result.data;
  }

  state.validateRows = allTxs.map((tx, idx) => ({
    _idx:       idx,
    _include:   true,
    _isDupe:    false,
    _assetId:   tx._assetId,
    _assetName: tx._assetName,
    _source:    tx._sourceFile,
    _matched:   tx._matched || false,
    date:       tx.date       || '',
    payee:      tx.payee      || '',
    amount:     tx.amount     != null ? tx.amount : 0,
    currency:   tx.currency   || 'JMD',
    notes:      tx.notes      || '',
    category:   tx.category   || '',
    categoryId: tx.categoryId || null,
  }));

  // ── Duplicate + sign-correction check against LunchMoney ─────────────────
  // 'duplicate' rows are pre-unchecked (same-sign twin already in LM).
  // 'signflip' rows stay checked but are converted from inserts into
  // corrections of the existing flipped entry — LM's skip_duplicates matches
  // signed amounts, so inserting would add a copy beside the flipped one.
  if (state.connected && state.validateRows.length) {
    try {
      toast('Checking for existing transactions…', 'info', 2500);
      const checkPayload = state.validateRows.map(r => ({
        assetId: r._assetId,
        date:    r.date,
        amount:  r.amount,
        payee:   r.payee,
      }));
      const clsRes = await window.electronAPI.classifyImport({
        transactions: checkPayload,
      });
      if (clsRes.success && Array.isArray(clsRes.data)) {
        clsRes.data.forEach((c, i) => {
          if (!c) return;
          if (c.status === 'duplicate') {
            state.validateRows[i]._isDupe   = true;
            state.validateRows[i]._include  = false;  // pre-uncheck
          } else if (c.status === 'signflip') {
            state.validateRows[i]._flipLmId    = c.lmId;
            state.validateRows[i]._flipLmAmount = c.lmAmount;
          }
        });
      }
      // The handler fails open (every row defaults to 'new') rather than
      // blocking the upload — but "open" must not mean "silent": tell the
      // user duplicate/sign-correction detection didn't actually run, so an
      // unusually clean-looking list isn't mistaken for a verified one.
      if (clsRes.warning) {
        toast(`Could not check LunchMoney for duplicates/sign corrections — proceeding without that check. ${clsRes.warning}`, 'error', 10000);
      }
    } catch (e) {
      console.warn('[openValidateModal] classify error:', e);
      toast(`Could not check LunchMoney for duplicates/sign corrections — proceeding without that check: ${e.message || e}`, 'error', 10000);
    }
  }

  const dupeCount = state.validateRows.filter(r => r._isDupe).length;
  const dupeBtn   = document.getElementById('val-deselect-dupes');
  const dupeCnt   = document.getElementById('val-dupe-count');
  if (dupeBtn) {
    dupeBtn.style.display = dupeCount ? '' : 'none';
    if (dupeCnt) dupeCnt.textContent = `(${dupeCount})`;
  }

  const flipCount = state.validateRows.filter(r => r._flipLmId).length;
  if (flipCount) {
    toast(`⇄ ${flipCount} row${flipCount === 1 ? '' : 's'} match existing LunchMoney entries with flipped signs — uploading will correct those entries instead of inserting copies.`, 'info', 6000);
  }

  renderValidateTable(state.validateRows);
  document.getElementById('validate-modal').classList.add('open');
}

function renderValidateTable(rows) {
  const tbody = document.getElementById('validate-tbody');
  tbody.innerHTML = '';

  const catOptions = state.lmCategories.map(c =>
    `<option value="${c.id}">${escHtml(c.name)}</option>`
  ).join('');

  rows.forEach((row, i) => {
    const tr    = document.createElement('tr');
    tr.dataset.idx = i;
    if (row._isDupe) tr.classList.add('dupe-row');
    tr.innerHTML   = `
      <td style="text-align:center;">
        <input type="checkbox" class="val-row-check" data-idx="${i}" ${row._include ? 'checked' : ''} />
      </td>
      <td>
        <input class="val-cell" data-idx="${i}" data-field="date" value="${escAttr(row.date)}" style="width:96px;" />
      </td>
      <td>
        <input class="val-cell val-payee" data-idx="${i}" data-field="payee"
               value="${escAttr(row.payee)}" style="width:100%;min-width:140px;" />
        ${row._matched ? '<span title="Matched existing LM payee" style="font-size:10px;color:var(--accent2);margin-left:3px;">✓matched</span>' : ''}
        ${row._isDupe  ? '<span class="dupe-badge" title="Already exists in LunchMoney">DUPE</span>' : ''}
        ${row._flipLmId ? `<span class="flip-badge" title="An entry with the opposite sign (${Number(row._flipLmAmount).toLocaleString('en', {minimumFractionDigits:2})}) already exists in LunchMoney — uploading corrects its sign instead of inserting a copy">⇄ FIXES SIGN</span>` : ''}
      </td>
      <td class="${row.amount >= 0 ? 'amount-pos' : 'amount-neg'}" style="text-align:right;">
        <input class="val-cell" data-idx="${i}" data-field="amount" type="number"
               step="0.01" value="${row.amount}" style="width:90px;text-align:right;" />
      </td>
      <td style="font-size:11px;color:var(--text-muted);">${escHtml(row.currency)}</td>
      <td>
        <input class="val-cell" data-idx="${i}" data-field="notes"
               value="${escAttr(row.notes)}" style="width:100%;min-width:160px;" />
      </td>
      <td>
        <select class="val-cell val-cat" data-idx="${i}" data-field="categoryId" style="width:100%;min-width:120px;">
          <option value="">Uncategorized</option>
          ${catOptions}
        </select>
      </td>
      <td style="font-size:10px;color:var(--text-muted);white-space:nowrap;">
        ${row._assetName ? `<span class="badge badge-blue" style="font-size:10px;">${escHtml(row._assetName)}</span>` : '<span style="color:var(--border);">No account</span>'}
      </td>
    `;

    const catSel = tr.querySelector('.val-cat');
    if (row.categoryId) catSel.value = String(row.categoryId);

    tbody.appendChild(tr);
  });

  // Live-edit listeners
  tbody.querySelectorAll('.val-cell').forEach(el => {
    el.addEventListener('change', e => {
      const idx   = parseInt(e.target.dataset.idx);
      const field = e.target.dataset.field;
      state.validateRows[idx][field] = e.target.type === 'number' ? parseFloat(e.target.value) : e.target.value;
    });
  });

  tbody.querySelectorAll('.val-row-check').forEach(cb => {
    cb.addEventListener('change', e => {
      state.validateRows[parseInt(e.target.dataset.idx)]._include = e.target.checked;
      updateSelectedCount();
    });
  });

  const total   = rows.length;
  // Final sign convention: positive = credit/income, negative = debit/expense.
  const credits = rows.filter(r => r.amount > 0).length;
  const debits  = rows.filter(r => r.amount <= 0).length;
  const flips   = rows.filter(r => r._flipLmId).length;
  document.getElementById('validate-counts').textContent =
    `${total} total · ${credits} credits · ${debits} debits` + (flips ? ` · ${flips} sign fix${flips === 1 ? '' : 'es'}` : '');
  updateSelectedCount();
}

function updateSelectedCount() {
  const visible = [...document.querySelectorAll('#validate-tbody tr')].filter(tr => tr.style.display !== 'none');
  const checked = visible.filter(tr => tr.querySelector('.val-row-check')?.checked).length;
  document.getElementById('val-selected-count').textContent =
    `${checked} of ${state.validateRows.length} selected`;

  // Split the upload button label into inserts vs sign corrections so the
  // user sees, before clicking, that some rows repair existing LM entries.
  const btn = document.getElementById('validate-upload-btn');
  if (btn && !btn.disabled) {
    const sel   = state.validateRows.filter(r => r._include);
    const fixes = sel.filter(r => r._flipLmId).length;
    const inserts = sel.length - fixes;
    btn.innerHTML = fixes
      ? `☁️ Upload ${inserts} new · ⇄ Fix ${fixes} sign${fixes === 1 ? '' : 's'}`
      : '☁️ Upload Selected to LunchMoney';
  }
}

function setAllChecked(checked) {
  state.validateRows.forEach(r => r._include = checked);
  document.querySelectorAll('.val-row-check').forEach(cb => cb.checked = checked);
  document.getElementById('val-check-all').checked = checked;
  updateSelectedCount();
}

function filterRows(type) {
  // Rows arrive in the final (LunchMoney) sign convention:
  // positive = credit / money in, negative = debit / money out.
  state.validateRows.forEach((row, i) => {
    const tr = document.querySelector(`#validate-tbody tr[data-idx="${i}"]`);
    if (!tr) return;
    if (type === 'credit')  tr.style.display = row.amount >  0 ? '' : 'none';
    else if (type === 'debit') tr.style.display = row.amount <= 0 ? '' : 'none';
    else tr.style.display = '';
  });
  updateSelectedCount();
}

// ─── Upload validated ─────────────────────────────────────────────────────────

async function uploadValidated() {
  if (!state.connected) { toast('Set your LunchMoney API key in Settings first.', 'error'); return; }

  const selected = state.validateRows.filter(r => r._include);
  if (!selected.length) { toast('No transactions selected.', 'info'); return; }

  // Rows matching an opposite-sign LM twin become in-place sign corrections;
  // everything else is a plain insert.
  const flipRows   = selected.filter(r => r._flipLmId);
  const insertRows = selected.filter(r => !r._flipLmId);

  if (flipRows.length) {
    const ok = confirm(
      `${flipRows.length} of the selected row${flipRows.length === 1 ? ' matches an' : 's match'} existing LunchMoney ` +
      `entr${flipRows.length === 1 ? 'y' : 'ies'} with a flipped sign (from an upload made before v1.2.22).\n\n` +
      `Instead of inserting duplicates, those entries will have their signs corrected in place. Continue?`
    );
    if (!ok) return;
  }

  const btn     = document.getElementById('validate-upload-btn');
  btn.disabled  = true;
  btn.innerHTML = '<span class="spinner"></span> Uploading…';

  try {
  const prefs          = getPrefs();
  let totalUp          = 0;
  let totalFixed       = 0;
  const allErrors      = [];
  const processedFiles = new Set(selected.map(r => r._source));

  // Per-source-file outcome, so history records cover flip-only re-imports too.
  const fileAgg = new Map();
  const aggFor  = (f) => {
    if (!fileAgg.has(f)) fileAgg.set(f, { insertedIds: [], insertFailedMsg: null, insertSkipNote: null, flippedIds: [], flipFailed: 0 });
    return fileAgg.get(f);
  };

  // ── 1. Sign corrections — repair the existing LM entries in place ────────
  if (flipRows.length) {
    let flipData = null;
    try {
      const flipRes = await window.electronAPI.applyReconciliation({
        flipIds:   flipRows.map(r => r._flipLmId),
        deleteIds: [],
      });
      if (flipRes.success) flipData = flipRes.data;
      else allErrors.push(`Sign corrections failed: ${flipRes.error || 'unknown error'}`);
    } catch (err) {
      allErrors.push(`Sign corrections failed: ${err.message || err}`);
    }

    const notOk = new Set([
      ...((flipData?.failedFlips) || []).map(f => Number(f.id)),
      ...((flipData?.skipped)     || []).map(Number),
    ]);
    for (const r of flipRows) {
      const agg = aggFor(r._source);
      const id  = Number(r._flipLmId);
      if (flipData && !notOk.has(id)) { agg.flippedIds.push(id); totalFixed++; }
      else agg.flipFailed++;
    }
    if (flipData && notOk.size) {
      allErrors.push(`${notOk.size} sign correction${notOk.size === 1 ? '' : 's'} failed or the entry no longer exists in LunchMoney`);
    }
  }

  // ── 2. Inserts, grouped by source file ───────────────────────────────────
  // One POST per file (each file maps to exactly one asset) so the returned
  // LM ids belong to that file alone. Grouping by asset shared the whole
  // group's ids across every file's history record, which made "Fix Signs"
  // flip a full batch while claiming one statement's count.
  const byFile = {};
  for (const row of insertRows) {
    const key = row._source || '__nofile__';
    if (!byFile[key]) byFile[key] = { assetId: row._assetId, assetName: row._assetName, rows: [] };
    byFile[key].rows.push(row);
  }

  for (const group of Object.values(byFile)) {
    const txs = group.rows.map(r => ({
      date:       r.date,
      payee:      r.payee,
      amount:     r.amount,
      currency:   r.currency,
      notes:      r.notes,
      categoryId: r.categoryId || null,
    }));

    const result = await window.electronAPI.uploadTransactions({
      transactions:   txs,
      assetId:        group.assetId || null,
      skipDuplicates: prefs.skipDuplicates,
      applyRules:     prefs.applyRules,
    });

    const sources = [...new Set(group.rows.map(r => r._source))];

    if (result.success && result.data) {
      const uploaded = result.data.uploaded || 0;
      totalUp += uploaded;

      if (uploaded > 0) {
        // Groups are single-file, so these ids are exactly this file's.
        for (const f of sources) aggFor(f).insertedIds.push(...(result.data.ids || []));
      } else {
        const lmErrors = (result.data.errors || []).filter(Boolean).join('; ');
        const skipNote = lmErrors
          ? `No transactions uploaded. LunchMoney error: ${lmErrors}`
          : 'No transactions uploaded — all may be duplicates or were rejected by LunchMoney';
        for (const f of sources) aggFor(f).insertSkipNote = skipNote;
        allErrors.push(`${group.assetName || sources.join(', ')}: ${skipNote}`);
      }
    } else {
      // Request itself failed — log to history and surface the error
      const msg = result.error || (result.data?.errors || []).join(', ') || 'Unknown error';
      allErrors.push(`${group.assetName || 'Upload'}: ${msg}`);
      for (const f of sources) aggFor(f).insertFailedMsg = msg;
    }
  }

  // ── 3. One tracker record per source file, covering inserts + corrections ─
  for (const filename of processedFiles) {
    const qItem = state.queue.find(q => q.name === filename);
    if (!qItem?.parsed) continue;

    const agg      = aggFor(filename);
    const fileRows = selected.filter(r => r._source === filename);
    const lmIds    = [...agg.insertedIds, ...agg.flippedIds];
    const landed   = lmIds.length > 0;

    const noteParts = [];
    if (agg.flippedIds.length)  noteParts.push(`⇄ Corrected flipped signs on ${agg.flippedIds.length} existing LunchMoney entr${agg.flippedIds.length === 1 ? 'y' : 'ies'} (re-import).`);
    if (agg.flipFailed)         noteParts.push(`${agg.flipFailed} sign correction${agg.flipFailed === 1 ? '' : 's'} failed.`);
    if (agg.insertSkipNote)     noteParts.push(agg.insertSkipNote);
    if (agg.insertFailedMsg)    noteParts.push(agg.insertFailedMsg);

    const status = landed ? 'uploaded'
      : (agg.insertFailedMsg || agg.flipFailed) ? 'failed'
      : 'skipped';

    await window.electronAPI.saveUpload({
      institution: qItem.parsed.institution,
      accountName: qItem.parsed.accountName,
      accountType: qItem.parsed.accountType,
      currency:    qItem.parsed.currency,
      lmAssetId:   fileRows.find(r => r._assetId)?._assetId || null,
      filename,
      period:      qItem.parsed.period,
      txCount:     fileRows.length,
      lmIds:       landed ? lmIds : null,
      status,
      notes:       noteParts.join('\n') || null,
    });
    qItem.status = status;
  }

  // Always close the modal and remove processed files from the queue
  document.getElementById('validate-modal').classList.remove('open');
  state.queue = state.queue.filter(q => !processedFiles.has(q.name));
  renderQueue();
  refreshHistory();
  refreshTracker();
  initTrackerYearSelect();

  if (totalUp > 0 || totalFixed > 0) {
    const parts = [];
    if (totalUp)    parts.push(`Uploaded ${totalUp} transaction${totalUp !== 1 ? 's' : ''}`);
    if (totalFixed) parts.push(`corrected ${totalFixed} flipped sign${totalFixed !== 1 ? 's' : ''}`);
    toast(`✓ ${parts.join(' · ')}`, 'success');
  } else if (!allErrors.length) {
    toast('No new transactions were uploaded.', 'info');
  }
  if (allErrors.length) toast(`Upload issues: ${allErrors.join('; ')}`, 'error', 8000);
  } catch (err) {
    toast(`Upload failed: ${err.message || err}`, 'error');
  } finally {
    btn.disabled  = false;
    btn.innerHTML = '☁️ Upload Selected to LunchMoney';
  }
}

// ─── CSV Export ───────────────────────────────────────────────────────────────

async function exportCSV() {
  const txs = state.queue
    .filter(q => q.parsed?.transactions?.length)
    .flatMap(q => q.parsed.transactions);
  if (!txs.length) { toast('No transactions to export.', 'info'); return; }
  const result = await window.electronAPI.exportCSV({ transactions: txs, filename: `lunchmoney-${today()}.csv` });
  if (result.success) toast(`CSV exported to ${result.filePath}`, 'success');
}

// ═══════════════════════════════════════════════════════════════════════════════
//  COVERAGE TRACKER — live from LunchMoney, handles overlapping months
// ═══════════════════════════════════════════════════════════════════════════════

// Manual assets filter transactions by asset_id; Plaid-synced accounts by
// plaid_account_id (different id namespaces). Every per-account transaction
// query must go through this.
function accountRefParams(asset) {
  return asset && asset.source === 'plaid'
    ? { plaidAccountId: asset.id }
    : { assetId: asset ? asset.id : null };
}

// Namespaced key for per-account UI state (coverage exclusion, card wiring) —
// a Plaid account id can collide numerically with a manual asset id.
function accountKey(asset) {
  return asset.source === 'plaid' ? `p${asset.id}` : asset.id;
}

// Resolve a transaction's signed amount in the primary currency. Renderer-
// local copy of src/lunchmoney.js's resolveTxAmount — this process has no
// require() access (contextIsolation), so the two are kept in sync by hand.
//
// `to_base` (LunchMoney's primary-currency-converted amount) does not
// reliably honor the `debit_as_negative` request the way `amount` does — it
// can carry the account's own native/opposite sign convention regardless of
// what was requested. `amount`'s SIGN is trustworthy (every fetch pins
// debit_as_negative=true); `to_base` supplies only the MAGNITUDE, for
// correct multi-currency conversion. Reading to_base for both sign and
// magnitude is what silently inverted credits/debits in the account summary.
function resolveTxAmount(tx) {
  const amount = parseFloat(tx && tx.amount);
  if (!Number.isFinite(amount) || amount === 0) return 0;
  const base = tx.to_base != null ? parseFloat(tx.to_base) : NaN;
  const magnitude = Number.isFinite(base) ? Math.abs(base) : Math.abs(amount);
  return amount > 0 ? magnitude : -magnitude;
}

// ─── Exclusion persistence ────────────────────────────────────────────────────
const COVERAGE_EXCLUDED_KEY = 'coverageExcluded';

function getCoverageExcluded() {
  try { return new Set(JSON.parse(localStorage.getItem(COVERAGE_EXCLUDED_KEY) || '[]')); }
  catch { return new Set(); }
}

function setCoverageExcluded(set) {
  localStorage.setItem(COVERAGE_EXCLUDED_KEY, JSON.stringify([...set]));
}

function toggleCoverageExcluded(assetId) {
  const ex = getCoverageExcluded();
  if (ex.has(assetId)) { ex.delete(assetId); } else { ex.add(assetId); }
  setCoverageExcluded(ex);
}

async function refreshTracker() {
  const yearSel     = document.getElementById('tracker-year');
  const year        = parseInt(yearSel ? yearSel.value : new Date().getFullYear());
  const container   = document.getElementById('tracker-accounts');
  const statsEl     = document.getElementById('tracker-stats');
  const refreshBtn  = document.getElementById('tracker-refresh-btn');
  if (refreshBtn) refreshBtn.disabled = true;

  const uploads = await window.electronAPI.getUploads();
  statsEl.innerHTML = `
    <div class="stat-card"><div class="stat-label">LunchMoney Accounts</div><div class="stat-value">${state.lmAssets.length}</div></div>
    <div class="stat-card"><div class="stat-label">Total Uploads</div><div class="stat-value">${uploads.length}</div><div class="stat-sub">${uploads.reduce((s,u) => s+(u.tx_count||0),0)} transactions</div></div>
  `;

  if (!state.lmAssets.length) {
    container.innerHTML = '<div class="empty-state"><div class="empty-icon">📭</div><p>Connect to LunchMoney in Settings to see account coverage.</p></div>';
    if (refreshBtn) refreshBtn.disabled = false;
    return;
  }

  container.innerHTML = `<div style="color:var(--text-muted);font-size:13px;padding:16px;">
    <span class="spinner"></span> Fetching ${year} coverage from LunchMoney…</div>`;

  const now       = new Date();
  const MONTHS    = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const excluded  = getCoverageExcluded();
  const cards     = [];      // visible cards
  const hiddenCards = [];    // excluded cards (built but hidden by default)

  for (const asset of state.lmAssets) {
    const isExcluded = excluded.has(accountKey(asset));

    let monthData = Array.from({ length: 12 }, (_, i) => ({ month: i+1, year, hasTxns: false, count: 0, earliestDate: null, latestDate: null }));
    let coverageError = null;

    if (state.connected) {
      const cov = await window.electronAPI.getAssetCoverage({ ...accountRefParams(asset), year });
      if (cov.success) monthData = cov.data;
      // A failed fetch must not render as an all-missing grid — that's
      // indistinguishable from "genuinely nothing uploaded" and is exactly
      // the pattern that made real data disappear elsewhere in this app.
      else coverageError = cov.error || 'Unknown error';
    }

    // Fetch which months have an uploaded statement in the local DB for this
    // asset — split into two very different meanings when LM has no txns:
    //   dbDormantMonths: the upload recorded ZERO transactions (dormant
    //     statement month) — genuinely covered, LM empty by design.
    //   dbStaleMonths: the upload DID insert transactions, but LunchMoney now
    //     has none for the month — they were deleted (or never landed). These
    //     must NOT be shown as covered.
    let dbDormantMonths = new Set();
    let dbStaleMonths   = new Set();
    try {
      // Local upload records are keyed by manual-asset id — a Plaid account's
      // id is a different namespace and could collide, so skip the overlay.
      const dbMonths = asset.source === 'plaid'
        ? []
        : await window.electronAPI.getDbCoverage({ lmAssetId: asset.id, year });
      if (Array.isArray(dbMonths)) {
        for (const entry of dbMonths) {
          if (entry && typeof entry === 'object') {
            (entry.expectedTxns ? dbStaleMonths : dbDormantMonths).add(entry.month);
          }
        }
      }
    } catch { /* non-fatal — fall back to LM-only coverage */ }

    const cells = monthData.map((m, idx) => {
      const isFuture  = new Date(year, idx, 1) > now;
      const dbDormant = dbDormantMonths.has(m.month);
      const dbStale   = !m.hasTxns && dbStaleMonths.has(m.month);
      // Priority: future → has LM txns → dormant-statement coverage →
      // uploaded-but-gone warning → truly missing
      const cls = isFuture  ? 'future'
                : m.hasTxns ? 'covered'
                : dbDormant ? 'db-covered'
                : dbStale   ? 'db-stale'
                :             'missing';
      const title = isFuture
        ? `${MONTHS[idx]} ${year} — future`
        : m.hasTxns
          ? `${MONTHS[idx]} ${year} — ${m.count} transaction${m.count !== 1 ? 's' : ''} · ${m.earliestDate} → ${m.latestDate}`
          : dbDormant
            ? `${MONTHS[idx]} ${year} — statement uploaded, no transactions recorded (dormant month)`
            : dbStale
              ? `${MONTHS[idx]} ${year} — a statement was uploaded WITH transactions, but LunchMoney has none for this month now. They may have been deleted — re-import the statement to restore them.`
              : `${MONTHS[idx]} ${year} — no transactions found`;
      const countLabel = m.hasTxns ? `<span style="font-size:9px;color:var(--accent2);">${m.count}</span>` : '';
      return `<div class="month-cell ${cls}" title="${title}">${MONTHS[idx]}${countLabel}</div>`;
    }).join('');

    // A month counts as covered only when LM has transactions or a dormant
    // (zero-transaction) statement covers it. "Uploaded but now empty in LM"
    // is a problem to surface, so it counts toward missing.
    const staleIdxs    = monthData.reduce((acc, m, i) =>
      (!m.hasTxns && dbStaleMonths.has(m.month) && new Date(year, i, 1) <= now ? [...acc, i] : acc), []);
    const missingIdxs  = monthData.reduce((acc, m, i) =>
      (!m.hasTxns && !dbDormantMonths.has(m.month) && new Date(year, i, 1) <= now ? [...acc, i] : acc), []);
    const coveredCount = monthData.filter((m, i) => m.hasTxns || dbDormantMonths.has(m.month)).length;
    const maxMonth     = now.getFullYear() === year ? now.getMonth() + 1 : 12;

    const card   = document.createElement('div');
    card.className = 'card' + (isExcluded ? ' tracker-card-excluded' : '');
    card.dataset.assetId = accountKey(asset);
    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8px;gap:8px;">
        <div style="min-width:0;">
          <div style="font-weight:600;">${escHtml(asset.display_name || asset.name)}${asset.source === 'plaid' ? ' <span class="badge badge-blue" style="font-size:10px;vertical-align:middle;" title="Bank-synced via Plaid — transactions arrive automatically; statements cannot be imported into this account">🔄 synced</span>' : ''}</div>
          <div style="font-size:12px;color:var(--text-muted);">
            ${escHtml(asset.institution_name || '')}
            · ${(asset.currency || '').toUpperCase()}
            · Balance: ${fmtAmount(asset.balance)} ${(asset.currency||'').toUpperCase()}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
          ${isExcluded
            ? `<span class="badge badge-gray" style="flex-shrink:0;">Hidden</span>`
            : coverageError
              ? `<span class="badge badge-red" title="${escAttr(coverageError)}">⚠ Error loading coverage</span>`
              : missingIdxs.length > 0
                ? `<span class="badge badge-red">⚠ ${missingIdxs.length} month${missingIdxs.length!==1?'s':''} missing</span>`
                : `<span class="badge badge-green">✓ ${coveredCount}/${maxMonth} months</span>`}
          <button class="btn btn-ghost btn-xs tracker-exclude-btn"
                  data-asset-id="${asset.id}"
                  title="${isExcluded ? 'Add back to coverage tracker' : 'Exclude from coverage tracker'}"
                  style="padding:2px 7px;font-size:11px;opacity:0.7;">
            ${isExcluded ? '＋ Track' : '− Exclude'}
          </button>
        </div>
      </div>
      ${isExcluded ? '' : `
      <div style="font-size:11px;color:var(--text-muted);margin-bottom:6px;">
        ${year} coverage · Live from LunchMoney · Overlapping periods handled per transaction date
      </div>
      ${coverageError
        ? `<div style="padding:10px 12px;border:1px solid var(--warn,#d29922);border-radius:6px;background:rgba(210,153,34,0.10);font-size:12px;">
             ⚠ Could not load coverage from LunchMoney for this account. This does NOT mean months are actually missing — try refreshing.<br>${escHtml(coverageError)}
           </div>`
        : `<div class="coverage-grid">${cells}</div>
      ${missingIdxs.length > 0
        ? `<div style="margin-top:8px;font-size:12px;color:var(--warn);">
             Missing: ${missingIdxs.slice(0,6).map(i => `${MONTHS[i]} ${year}${staleIdxs.includes(i) ? ' (uploaded, now empty in LM)' : ''}`).join(', ')}${missingIdxs.length>6?' + '+(missingIdxs.length-6)+' more':''}
           </div>`
        : ''}`}
      `}
    `;

    // Wire the exclude/include button
    card.querySelector('.tracker-exclude-btn').addEventListener('click', () => {
      toggleCoverageExcluded(accountKey(asset));
      refreshTracker();
    });

    if (isExcluded) { hiddenCards.push(card); } else { cards.push(card); }
  }

  container.innerHTML = '';
  cards.forEach(c => container.appendChild(c));

  // Hidden-accounts bar
  if (hiddenCards.length > 0) {
    const bar = document.createElement('div');
    bar.id = 'tracker-hidden-bar';
    bar.style.cssText = 'margin-top:12px;padding:10px 14px;border-radius:8px;background:var(--surface2);display:flex;align-items:center;gap:10px;font-size:13px;color:var(--text-muted);';
    bar.innerHTML = `
      <span style="flex:1;">${hiddenCards.length} account${hiddenCards.length!==1?'s':''} hidden from coverage tracker</span>
      <button class="btn btn-secondary btn-sm" id="tracker-show-hidden-btn">Show</button>
    `;
    container.appendChild(bar);

    bar.querySelector('#tracker-show-hidden-btn').addEventListener('click', () => {
      hiddenCards.forEach(c => container.insertBefore(c, bar));
      bar.querySelector('#tracker-show-hidden-btn').style.display = 'none';
      bar.querySelector('span').textContent = `${hiddenCards.length} hidden account${hiddenCards.length!==1?'s':''} shown above`;
    });
  }

  if (refreshBtn) refreshBtn.disabled = false;
}

// Hook year selector + refresh button
document.addEventListener('DOMContentLoaded', () => {
  const ys = document.getElementById('tracker-year');
  const rb = document.getElementById('tracker-refresh-btn');
  if (ys) ys.addEventListener('change', refreshTracker);
  if (rb) rb.addEventListener('click',  refreshTracker);
});

// ─── History ──────────────────────────────────────────────────────────────────

// Fix-dates for the debit/credit sign-flip bug. Uploads made *before* these
// dates used parsers that emitted flipped signs; the "Fix Signs" action
// corrects them in place in LunchMoney.
const SIGN_FIX_V1217 = new Date('2026-03-02T00:00:00Z'); // NCB, UNFCU, Scotiabank, JMMB
const SIGN_FIX_V1218 = new Date('2026-04-15T00:00:00Z'); // PayPal, Wise, Stripe, generic/CSV
const SIGN_FIX_V1222 = new Date('2026-04-16T00:00:00Z'); // ALL parsers — v1.2.22 global convention flip
const V1217_PARSERS  = ['ncb', 'unfcu', 'scotiabank', 'jmmb'];
const V1218_PARSERS  = ['paypal', 'wise', 'stripe', 'csv import', 'unknown'];

/**
 * True when an upload's transactions in LunchMoney have flipped debit/credit
 * signs and haven't yet been corrected. Eligible uploads show a "Flipped"
 * chip in Upload History and expose a "Fix signs" button in the detail modal.
 */
function isFlippedEligible(u) {
  if (!u || u.status !== 'uploaded') return false;
  if (u.signs_fixed_at)               return false;
  if (!u.lm_ids || u.lm_ids === 'null' || u.lm_ids === '[]') return false;
  const uploadedAt = u.uploaded_at ? new Date(u.uploaded_at) : null;
  if (!uploadedAt || isNaN(uploadedAt)) return false;
  const inst = (u.institution || '').toLowerCase();
  // Pre-v1.2.17/18 parser-specific sign-flip bug
  if (V1217_PARSERS.some(p => inst.includes(p)) && uploadedAt < SIGN_FIX_V1217) return true;
  if (V1218_PARSERS.some(p => inst.includes(p)) && uploadedAt < SIGN_FIX_V1218) return true;
  // v1.2.22 global convention flip — every upload from before this date used
  // positive-debit (old convention) and needs its LM amounts negated
  if (uploadedAt < SIGN_FIX_V1222) return true;
  return false;
}

async function refreshHistory() {
  const uploads = await window.electronAPI.getUploads();
  const tbody   = document.getElementById('history-tbody');
  if (!uploads.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:32px;">No uploads yet</td></tr>';
    return;
  }

  // Store in a map for quick lookup when a row is clicked
  state.uploadMap = {};
  uploads.forEach(u => { state.uploadMap[u.id] = u; });

  tbody.innerHTML = uploads.map(u => {
    const badgeCls = u.status === 'uploaded' ? 'badge-green' : u.status === 'failed' ? 'badge-red' : 'badge-yellow';
    const hasNote  = u.notes ? ' title="Click for details"' : '';
    const flippedChip = isFlippedEligible(u)
      ? '<span class="badge badge-yellow" style="margin-left:6px;" title="Transactions in LunchMoney used the old positive-debit convention (pre-v1.2.22). Click the row to fix.">⚠ Flipped</span>'
      : '';
    return `
      <tr data-upload-id="${u.id}" style="cursor:pointer;" class="history-row"${hasNote}>
        <td style="color:var(--text-muted);font-size:12px;">${fmtUploadTime(u.uploaded_at)}</td>
        <td>${escHtml(u.institution||'')}</td>
        <td>${escHtml(u.account_name||'')}</td>
        <td style="font-size:12px;">${u.period_start?u.period_start.slice(0,7):'—'} ${u.period_end&&u.period_end!==u.period_start?'→ '+u.period_end.slice(0,7):''}</td>
        <td>${u.tx_count||0}</td>
        <td><span class="badge ${badgeCls}">${u.status||'unknown'}</span>${u.notes?'<span style="margin-left:6px;font-size:10px;color:var(--text-muted);">ⓘ</span>':''}${flippedChip}</td>
      </tr>
    `;
  }).join('');
}

function showUploadDetail(u) {
  const body = document.getElementById('upload-detail-body');
  const badgeCls = u.status === 'uploaded' ? 'badge-green' : u.status === 'failed' ? 'badge-red' : 'badge-yellow';

  let lmIds = null;
  try { lmIds = JSON.parse(u.lm_ids || 'null'); } catch { /* ignore */ }

  const isError  = u.status === 'failed' || u.status === 'skipped';
  const eligible = isFlippedEligible(u);
  const alreadyFixed = !!u.signs_fixed_at;

  // Records saved by pre-v1.3.2 versions stored the whole upload batch's LM
  // ids on every file's record — surface the mismatch instead of silently
  // claiming one statement's count while acting on the full batch.
  const isBatchRecord = !!(lmIds && u.tx_count && lmIds.length > u.tx_count);

  body.innerHTML = `
    <div style="display:grid;grid-template-columns:130px 1fr;gap:8px 16px;font-size:13px;margin-bottom:16px;">
      <span style="color:var(--text-muted);">Status</span>
      <span><span class="badge ${badgeCls}">${u.status || 'unknown'}</span>${alreadyFixed ? ' <span class="badge badge-green" style="margin-left:6px;">signs fixed</span>' : ''}</span>

      <span style="color:var(--text-muted);">Date</span>
      <span>${fmtUploadTime(u.uploaded_at)}</span>

      <span style="color:var(--text-muted);">Institution</span>
      <span>${escHtml(u.institution || '—')}</span>

      <span style="color:var(--text-muted);">Account</span>
      <span>${escHtml(u.account_name || '—')}</span>

      <span style="color:var(--text-muted);">File</span>
      <span style="word-break:break-all;font-size:12px;color:var(--text-muted);">${escHtml(u.filename || '—')}</span>

      <span style="color:var(--text-muted);">Period</span>
      <span>${u.period_start ? u.period_start.slice(0,7) : '—'}${u.period_end && u.period_end !== u.period_start ? ' → ' + u.period_end.slice(0,7) : ''}</span>

      <span style="color:var(--text-muted);">Transactions</span>
      <span>${u.tx_count || 0}</span>

      ${lmIds && lmIds.length ? `
        <span style="color:var(--text-muted);">LM IDs</span>
        <span style="font-size:11px;color:var(--text-muted);">
          ${lmIds.slice(0,12).join(', ')}${lmIds.length > 12 ? ` + ${lmIds.length - 12} more` : ''}
          ${isBatchRecord ? `<br><span style="color:var(--warn);">⚠ ${lmIds.length} ids recorded vs ${u.tx_count} transactions parsed from this file — this record was saved by an older version that stored the ids for the whole upload batch (every statement uploaded together).</span>` : ''}
        </span>
      ` : ''}
    </div>

    ${eligible ? `
      <div id="fix-signs-panel" style="border:1px solid var(--warn);border-radius:6px;padding:12px;margin-bottom:12px;background:rgba(255,193,7,0.05);">
        <div style="font-size:12px;font-weight:600;color:var(--warn);margin-bottom:6px;">⚠ Flipped debit/credit signs detected</div>
        <div style="font-size:12px;color:var(--text-muted);margin-bottom:10px;">
          This upload was made before v1.2.22 (which changed the debit/credit convention). Amounts in LunchMoney are currently inverted.
          Clicking below will flip the sign on <strong>${(lmIds || []).length}</strong> transaction${(lmIds || []).length === 1 ? '' : 's'} in LunchMoney.
          ${isBatchRecord ? `<br><span style="color:var(--warn);">This covers the <strong>entire upload batch</strong> (${(lmIds || []).length} transactions across all statements uploaded together), not just this file's ${u.tx_count}. The batch's other records will be marked fixed automatically so they can't re-flip the same transactions.</span>` : ''}
        </div>
        <button class="btn btn-primary btn-sm" id="fix-signs-btn" data-upload-id="${u.id}">🔧 Fix signs for this upload</button>
        <div id="fix-signs-progress" style="display:none;margin-top:10px;font-size:12px;color:var(--text-muted);"></div>
      </div>
    ` : ''}

    ${u.notes ? `
      <div style="font-size:12px;font-weight:600;color:${isError ? 'var(--warn)' : 'var(--text-muted)'};margin-bottom:6px;">
        ${isError ? '⚠ Error Details' : 'Notes'}
      </div>
      <pre style="background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:12px;
                  font-size:12px;white-space:pre-wrap;word-break:break-word;margin:0;
                  max-height:200px;overflow-y:auto;color:${isError ? 'var(--warn)' : 'inherit'};">
${escHtml(u.notes)}</pre>
    ` : ''}
  `;

  // Show copy button only when there are notes to copy
  const copyBtn = document.getElementById('upload-detail-copy');
  if (u.notes) {
    copyBtn.style.display = '';
    copyBtn.textContent = '📋 Copy Errors';
    copyBtn._notesText = u.notes;
  } else {
    copyBtn.style.display = 'none';
    copyBtn._notesText = '';
  }

  // Wire the Fix Signs button (re-created each time the modal opens).
  const fixBtn = document.getElementById('fix-signs-btn');
  if (fixBtn) fixBtn.addEventListener('click', () => runFixSigns(u));

  document.getElementById('upload-detail-modal').classList.add('open');
}

/**
 * Handle "Fix signs" click. Confirms intent, calls the IPC handler,
 * streams progress into the modal, toasts the outcome, and refreshes
 * history so the ⚠ chip disappears.
 */
async function runFixSigns(u) {
  if (!state.connected) {
    toast('Connect a LunchMoney API key in Settings first.', 'error');
    return;
  }
  let lmIds = [];
  try { lmIds = JSON.parse(u.lm_ids || '[]') || []; } catch { lmIds = []; }
  if (!lmIds.length) {
    toast('This upload has no LunchMoney transaction IDs recorded.', 'error');
    return;
  }

  const isBatch = !!(u.tx_count && lmIds.length > u.tx_count);
  const scope = isBatch
    ? `the ENTIRE upload batch that included "${u.filename || u.account_name}" (${lmIds.length} transactions across all statements uploaded together — this record predates per-file id tracking). The batch's other history records will be marked fixed automatically.`
    : `"${u.filename || u.account_name}"`;
  const msg = `This will flip the sign on ${lmIds.length} transaction${lmIds.length === 1 ? '' : 's'} in LunchMoney for ${scope}\n\nThis cannot be undone by this tool (you would need to run it again to revert).\n\nProceed?`;
  if (!window.confirm(msg)) return;

  const btn       = document.getElementById('fix-signs-btn');
  const progEl    = document.getElementById('fix-signs-progress');
  if (btn)    { btn.disabled = true; btn.textContent = 'Fixing…'; }
  if (progEl) { progEl.style.display = ''; progEl.textContent = `Starting… 0 / ${lmIds.length}`; }

  // Subscribe to progress events for the duration of this run.
  const unsub = window.electronAPI.onFixFlippedProgress(({ uploadId, done, total }) => {
    if (String(uploadId) !== String(u.id)) return;
    if (progEl) progEl.textContent = `Fixing ${done} / ${total}…`;
  });

  try {
    const res = await window.electronAPI.fixFlippedSigns({ uploadId: u.id });
    if (!res.success) {
      toast(`Fix failed: ${res.error}`, 'error');
      if (btn) { btn.disabled = false; btn.textContent = '🔧 Fix signs for this upload'; }
      return;
    }
    const { ok, failed, skipped, alreadyCovered } = res.data;
    const skippedCount = Array.isArray(skipped) ? skipped.length : (skipped || 0);
    const parts = [`${ok} fixed`];
    if (alreadyCovered) parts.push(`${alreadyCovered} already fixed earlier (left untouched)`);
    if (skippedCount) parts.push(`${skippedCount} skipped`);
    if (failed && failed.length) parts.push(`${failed.length} failed`);
    toast(`Flipped signs: ${parts.join(', ')}.`, failed && failed.length ? 'error' : 'success');
    // Close modal + refresh history so the chip disappears.
    document.getElementById('upload-detail-modal').classList.remove('open');
    await refreshHistory();
  } catch (err) {
    toast(`Fix failed: ${err.message}`, 'error');
    if (btn) { btn.disabled = false; btn.textContent = '🔧 Fix signs for this upload'; }
  } finally {
    if (typeof unsub === 'function') unsub();
  }
}

// Wire history row clicks and upload-detail close (called once after DOM ready)
function setupHistoryDetailModal() {
  const tbody = document.getElementById('history-tbody');
  tbody.addEventListener('click', e => {
    const row = e.target.closest('tr[data-upload-id]');
    if (!row) return;
    const u = state.uploadMap?.[row.dataset.uploadId];
    if (u) showUploadDetail(u);
  });

  document.getElementById('upload-detail-close').addEventListener('click', () => {
    document.getElementById('upload-detail-modal').classList.remove('open');
  });

  document.getElementById('upload-detail-copy').addEventListener('click', async function () {
    const text = this._notesText;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      this.textContent = '✓ Copied!';
      setTimeout(() => { this.textContent = '📋 Copy Errors'; }, 2000);
    } catch {
      toast('Could not copy to clipboard', 'error');
    }
  });
  document.getElementById('upload-detail-modal').addEventListener('click', e => {
    if (e.target === e.currentTarget) e.currentTarget.classList.remove('open');
  });
}

// ─── Settings ─────────────────────────────────────────────────────────────────

function setupSettings() {
  // ── Add LunchMoney account ───────────────────────────────────────────────
  document.getElementById('add-account-btn').addEventListener('click', addLMAccount);
  document.getElementById('new-account-key').addEventListener('keydown', e => {
    if (e.key === 'Enter') addLMAccount();
  });

  // ── Legacy single-key fallback (hidden once accounts exist) ─────────────
  const saveApiBtn = document.getElementById('save-api-key-btn');
  const testApiBtn = document.getElementById('test-api-btn');
  // Both legacy buttons now validate the key against LunchMoney and store it
  // encrypted (via lm-accounts:add) instead of holding it in the renderer.
  const connectWithKey = async () => {
    const input = document.getElementById('api-key-input');
    const key   = input.value.trim();
    if (!key) { toast('Please enter an API key', 'error'); return; }
    const res = await window.electronAPI.lmAccounts.add({ apiKey: key });
    input.value = '';               // never keep the key in the DOM
    if (!res.success) { toast(`Failed to connect: ${res.error}`, 'error'); return; }
    state.connected = true;
    await connectAPI(true);
    renderLMAccountsList();
  };
  if (saveApiBtn) saveApiBtn.addEventListener('click', connectWithKey);
  if (testApiBtn) testApiBtn.addEventListener('click', connectWithKey);

  document.getElementById('save-prefs-btn').addEventListener('click', savePrefs);

  // ── Taxpayer profile ────────────────────────────────────────────────────
  document.getElementById('save-profile-btn').addEventListener('click', saveProfile);

  // ── Connected Persons / Related Parties (Schedule 8) ────────────────────
  setupConnectedPersons();

  // ── TAJ Portal shortcut ─────────────────────────────────────────────────
  const tajBtn = document.getElementById('open-taj-btn');
  if (tajBtn) {
    tajBtn.addEventListener('click', e => {
      e.preventDefault();
      window.electronAPI.openExternal('https://mytaxes.ads.taj.gov.jm/_/');
    });
  }

  // ── Category → Tax mapping panel ────────────────────────────────────────
  const toggleArea = document.getElementById('cat-map-toggle');
  const toggleBtn  = document.getElementById('cat-map-toggle-btn');
  const panel      = document.getElementById('cat-map-panel');
  if (toggleArea && panel) {
    toggleArea.addEventListener('click', e => {
      if (e.target.closest('#cat-map-panel')) return;
      const open = panel.style.display !== 'none';
      panel.style.display = open ? 'none' : 'block';
      if (toggleBtn) toggleBtn.textContent = open ? '▶ Show' : '▼ Hide';
    });
  }

  const catSearch = document.getElementById('cat-map-search');
  if (catSearch) {
    catSearch.addEventListener('input', e => {
      const q = e.target.value.toLowerCase();
      document.querySelectorAll('#cat-map-tbody tr').forEach(tr => {
        tr.style.display = tr.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    });
  }

  const clearAllBtn = document.getElementById('cat-map-clear-all');
  if (clearAllBtn) {
    clearAllBtn.addEventListener('click', () => {
      localStorage.removeItem(CAT_MAPPING_KEY);
      renderCategoryMappings();
      toast('All category mappings cleared.', 'info');
    });
  }

  const setupCatsBtn = document.getElementById('setup-tax-cats-btn');
  if (setupCatsBtn) {
    setupCatsBtn.addEventListener('click', async () => {
      const ok = confirm(
        'This creates a tax-ready category set in your LunchMoney budget:\n\n' +
        '• 5 income categories (flagged as income in LunchMoney)\n' +
        '• 11 deductible business expense categories\n' +
        '• a Transfers category excluded from totals\n\n' +
        'Categories that already exist are left untouched, and everything is ' +
        'auto-mapped to its S04 treatment here. Continue?'
      );
      if (!ok) return;

      setupCatsBtn.disabled = true;
      setupCatsBtn.innerHTML = '<span class="spinner"></span> Creating…';
      const res = await window.electronAPI.setupTaxCategories();
      setupCatsBtn.disabled = false;
      setupCatsBtn.innerHTML = '🏷 Create S04 Categories in LunchMoney';

      if (!res.success) { toast(`Category setup failed: ${res.error}`, 'error'); return; }

      const { created, skipped, errors } = res.data;
      // Auto-map every pack category (created or pre-existing) to its S04
      // treatment — without clobbering a mapping the user already set.
      const mappings = getCategoryMappings();
      for (const c of [...created, ...skipped]) {
        const id = String(c.id);
        if (mappings[id]) continue;
        const mapping = { _raw: c.mapping };
        if (c.mapping.startsWith('income:')) mapping.incomeType = c.mapping.split(':')[1];
        if (c.mapping === 'expense')         mapping.isDeductible = true;
        if (c.mapping === 'ignore')          mapping.ignore = true;
        mappings[id] = mapping;
      }
      localStorage.setItem(CAT_MAPPING_KEY, JSON.stringify(mappings));

      // Refresh the category list so the new ones appear in the panel.
      try {
        const catsRes = await window.electronAPI.getLMCategories();
        if (catsRes.success) state.lmCategories = catsRes.data || [];
      } catch (_) { /* panel just refreshes on next connect */ }
      renderCategoryMappings();

      if (errors && errors.length) {
        toast(`Created ${created.length}, ${skipped.length} already existed — ${errors.length} failed (${errors[0].name}: ${errors[0].error})`, 'warn');
      } else {
        toast(`✓ ${created.length} categories created in LunchMoney, ${skipped.length} already existed — all mapped for S04.`, 'success');
      }
    });
  }
}

// ─── Taxpayer Profile ─────────────────────────────────────────────────────────

// ═══════════════════════════════════════════════════════════════════════════════
//  LUNCHMONEY MULTI-ACCOUNT MANAGEMENT
// ═══════════════════════════════════════════════════════════════════════════════

/** Render the saved-accounts list in Settings. */
async function renderLMAccountsList() {
  const el = document.getElementById('lm-accounts-list');
  if (!el) return;

  const res = await window.electronAPI.lmAccounts.list();
  const accounts = res?.data || [];

  if (!accounts.length) {
    el.innerHTML = `<div style="color:var(--text-muted);font-size:13px;padding:4px 0 12px;">
      No accounts saved yet. Add one below.
    </div>`;
    return;
  }

  el.innerHTML = accounts.map(acc => {
    const initials = (acc.user_name || acc.label || '?')
      .split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
    const meta = [acc.user_name, acc.budget_name].filter(Boolean).join(' · ') || 'LunchMoney account';
    return `<div class="lm-account-row ${acc.is_active ? 'active' : ''}" data-id="${acc.id}">
      <div class="lm-account-avatar">${escHtml(initials)}</div>
      <div class="lm-account-info">
        <div class="lm-account-label">${escHtml(acc.label)}</div>
        <div class="lm-account-meta">${escHtml(meta)}</div>
      </div>
      ${acc.is_active
        ? `<span class="lm-account-active-badge">Active</span>`
        : `<button class="btn btn-secondary btn-sm lm-switch-btn" data-id="${acc.id}" style="font-size:11px;padding:3px 10px;">Switch</button>`}
      <button class="btn btn-danger btn-sm lm-remove-btn" data-id="${acc.id}" style="font-size:11px;padding:3px 8px;" title="Remove account">✕</button>
    </div>`;
  }).join('');

  // Wire switch buttons
  el.querySelectorAll('.lm-switch-btn').forEach(btn => {
    btn.addEventListener('click', () => switchLMAccount(parseInt(btn.dataset.id)));
  });
  // Wire remove buttons
  el.querySelectorAll('.lm-remove-btn').forEach(btn => {
    btn.addEventListener('click', () => removeLMAccount(parseInt(btn.dataset.id)));
  });
}

/** Connect & save a new LunchMoney account from the Settings form. */
async function addLMAccount() {
  const keyInput    = document.getElementById('new-account-key');
  const labelInput  = document.getElementById('new-account-label');
  const statusEl    = document.getElementById('add-account-status');
  const btn         = document.getElementById('add-account-btn');

  const apiKey = keyInput?.value.trim();
  const label  = labelInput?.value.trim();

  if (!apiKey) { toast('Please paste an API key', 'error'); return; }

  btn.disabled     = true;
  btn.textContent  = 'Connecting…';
  if (statusEl) statusEl.textContent = '';

  const res = await window.electronAPI.lmAccounts.add({ label, apiKey });

  btn.disabled    = false;
  btn.textContent = 'Connect & Save';

  if (!res.success) {
    if (statusEl) statusEl.textContent = `✗ ${res.error}`;
    toast(`Failed to connect: ${res.error}`, 'error');
    return;
  }

  // Clear form
  if (keyInput)   keyInput.value   = '';
  if (labelInput) labelInput.value = '';
  if (statusEl)   statusEl.textContent = '✓ Connected';
  setTimeout(() => { if (statusEl) statusEl.textContent = ''; }, 3000);

  // The main process stored + activated the account; connect using it.
  state.connected = true;
  await connectAPI(false);
  renderLMAccountsList();
  toast(`Account added: ${res.data.userName || res.data.budgetName || label || 'new account'}`, 'success');
}

/** Switch to a different saved LunchMoney account. */
async function switchLMAccount(id) {
  const res = await window.electronAPI.lmAccounts.switch(id);
  if (!res.success) { toast(`Switch failed: ${res.error}`, 'error'); return; }
  if (!res.data?.connected) { toast('Could not activate this account', 'error'); return; }

  // The account is now active in the encrypted store; connect using it.
  state.connected = true;
  await connectAPI(false);
  renderLMAccountsList();
  refreshDashboard();
  refreshTracker();
  closeSidebarSwitcher();
  toast(`Switched to ${res.data.user_name || res.data.label || 'account'}`, 'success');
}

/** Remove a saved account (prompts if it's the active one). */
async function removeLMAccount(id) {
  const res = await window.electronAPI.lmAccounts.remove(id);
  if (!res.success) { toast(`Remove failed: ${res.error}`, 'error'); return; }

  // If a new active account was returned, connect to it; else clear connection
  const newActive = res.data;
  if (newActive?.connected) {
    state.connected = true;
    await connectAPI(false);
  } else {
    state.connected = false;
    const dot   = document.getElementById('api-dot');
    const label = document.getElementById('api-label');
    if (dot)   dot.className     = 'status-dot';
    if (label) label.textContent = 'Not connected';
    updateSidebarAccountName();
  }

  renderLMAccountsList();
  toast('Account removed.', 'info');
}

/** Pull the active account's user/budget name from DB and update the sidebar. */
async function updateSidebarAccountName() {
  const block  = document.getElementById('sidebar-account-block');
  const nameEl = document.getElementById('sidebar-account-name');
  const budgEl = document.getElementById('sidebar-account-budget');
  if (!block) return;

  const res = await window.electronAPI.lmAccounts.getActive();
  const acc  = res?.data;

  if (acc && (acc.user_name || acc.budget_name || acc.label)) {
    nameEl.textContent = acc.user_name || acc.label;
    budgEl.textContent = acc.budget_name && acc.budget_name !== acc.user_name
      ? acc.budget_name : '';
    block.style.display = 'block';
  } else {
    block.style.display = 'none';
    closeSidebarSwitcher();
  }
}

/** Set up the sidebar account-switcher popover (called once on DOMContentLoaded). */
function setupSidebarAccountSwitcher() {
  const block   = document.getElementById('sidebar-account-block');
  const popover = document.getElementById('account-switcher-popover');
  if (!block || !popover) return;

  // Toggle popover on block click
  block.addEventListener('click', async () => {
    const isOpen = popover.style.display !== 'none';
    if (isOpen) {
      closeSidebarSwitcher();
    } else {
      await openSidebarSwitcher();
    }
  });

  // Close when clicking anywhere outside the sidebar
  document.addEventListener('click', e => {
    if (!block.contains(e.target) && !popover.contains(e.target)) {
      closeSidebarSwitcher();
    }
  }, true);
}

async function openSidebarSwitcher() {
  const block   = document.getElementById('sidebar-account-block');
  const popover = document.getElementById('account-switcher-popover');
  const list    = document.getElementById('account-switcher-list');

  const res      = await window.electronAPI.lmAccounts.list();
  const accounts = res?.data || [];

  if (accounts.length <= 1) {
    // Only one account — navigate to Settings instead of showing a one-item list
    closeSidebarSwitcher();
    navigateTo('settings');
    return;
  }

  list.innerHTML = accounts.map(acc => {
    const initials = (acc.user_name || acc.label || '?')
      .split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
    const label = acc.label || acc.user_name || 'Account';
    const meta  = acc.budget_name && acc.budget_name !== acc.user_name
      ? acc.budget_name : acc.user_name || '';
    return `
      <div class="switcher-row ${acc.is_active ? 'active' : ''}" data-id="${acc.id}">
        <div class="switcher-avatar">${escHtml(initials)}</div>
        <div class="switcher-info">
          <div class="switcher-label">${escHtml(label)}</div>
          ${meta ? `<div class="switcher-meta">${escHtml(meta)}</div>` : ''}
        </div>
        ${acc.is_active ? '<span class="switcher-check">✓</span>' : ''}
      </div>`;
  }).join('');

  // Wire row clicks
  list.querySelectorAll('.switcher-row').forEach(row => {
    row.addEventListener('click', async () => {
      const id = parseInt(row.dataset.id);
      const active = row.classList.contains('active');
      closeSidebarSwitcher();
      if (!active) await switchLMAccount(id);
    });
  });

  popover.style.display = 'block';
  block.classList.add('switcher-open');
}

function closeSidebarSwitcher() {
  const block   = document.getElementById('sidebar-account-block');
  const popover = document.getElementById('account-switcher-popover');
  if (popover) popover.style.display = 'none';
  if (block)   block.classList.remove('switcher-open');
}

// ─── Taxpayer Profile ─────────────────────────────────────────────────────────

const PROFILE_KEY = 'lm_taxpayer_profile';

function getProfile() {
  try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}'); }
  catch { return {}; }
}

function saveProfile() {
  const profile = {
    fullName:          document.getElementById('profile-name')?.value.trim()        || '',
    trn:               document.getElementById('profile-trn')?.value.trim()         || '',
    businessName:      document.getElementById('profile-business')?.value.trim()    || '',
    address:           document.getElementById('profile-address')?.value.trim()     || '',
    nisNumber:         document.getElementById('profile-nis')?.value.trim()         || '',
    contactNumber:     document.getElementById('profile-phone')?.value.trim()       || '',
    startDateOfTrade:  document.getElementById('profile-trade-start')?.value        || '',
    withinFirst6Years: !!document.getElementById('profile-first-6-years')?.checked,
  };
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  toast('Taxpayer profile saved.', 'success');
}

function restoreProfile() {
  const p = getProfile();
  const set = (id, val) => { const el = document.getElementById(id); if (el && val) el.value = val; };
  set('profile-name',        p.fullName);
  set('profile-trn',         p.trn);
  set('profile-business',    p.businessName);
  set('profile-address',     p.address);
  set('profile-nis',         p.nisNumber);
  set('profile-phone',       p.contactNumber);
  set('profile-trade-start', p.startDateOfTrade);
  const cb = document.getElementById('profile-first-6-years');
  if (cb) cb.checked = !!p.withinFirst6Years;
}

// ─── Connected Persons / Related Parties (Schedule 8) ─────────────────────────

const CONNECTED_PERSONS_KEY = 'mitax_connected_persons';

function getConnectedPersons() {
  try {
    const raw = JSON.parse(localStorage.getItem(CONNECTED_PERSONS_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function saveConnectedPersons(list) {
  localStorage.setItem(CONNECTED_PERSONS_KEY, JSON.stringify(Array.isArray(list) ? list : []));
}

function renderConnectedPersons() {
  const wrap = document.getElementById('cp-list');
  if (!wrap) return;
  const list = getConnectedPersons();
  if (!list.length) {
    wrap.innerHTML = '<div style="font-size:12px;color:var(--text-muted);text-align:center;padding:10px 0;">No connected persons registered.</div>';
    return;
  }
  wrap.innerHTML = list.map((cp, idx) => {
    const kwText = Array.isArray(cp.keywords) ? cp.keywords.join(', ') : (cp.keywords || cp.name || '');
    const metaParts = [
      cp.relationship || '',
      [cp.location, cp.country].filter(Boolean).join(', '),
      cp.description || '',
    ].filter(Boolean);
    return `
      <div class="cp-row">
        <div class="cp-info">
          <div class="cp-name">${escHtml(cp.name || '')}</div>
          <div class="cp-meta">Keywords: <strong>${escHtml(kwText)}</strong>${metaParts.length ? ` · ${escHtml(metaParts.join(' · '))}` : ''}</div>
        </div>
        <button class="btn btn-danger btn-xs" type="button" data-cp-remove="${idx}">Remove</button>
      </div>
    `;
  }).join('');
}

function setupConnectedPersons() {
  const addBtn = document.getElementById('cp-add-btn');
  const listEl = document.getElementById('cp-list');

  if (addBtn) {
    addBtn.addEventListener('click', () => {
      const nameEl = document.getElementById('cp-name');
      const kwEl   = document.getElementById('cp-keywords');
      const relEl  = document.getElementById('cp-relationship');
      const ctryEl = document.getElementById('cp-country');
      const locEl  = document.getElementById('cp-location');
      const descEl = document.getElementById('cp-description');

      const name = (nameEl?.value || '').trim();
      if (!name) { toast('Enter a Connected Person / Entity name', 'error'); return; }

      const rawKw = (kwEl?.value || '').trim();
      const keywords = rawKw
        ? rawKw.split(',').map(s => s.trim()).filter(Boolean)
        : [name];

      const entry = {
        name,
        keywords,
        relationship: (relEl?.value || '').trim() || 'Connected Person',
        country:      (ctryEl?.value || '').trim() || 'Jamaica',
        location:     (locEl?.value || '').trim() || 'Jamaica',
        description:  (descEl?.value || '').trim() || 'Services / Transactions',
      };

      const list = getConnectedPersons();
      list.push(entry);
      saveConnectedPersons(list);
      renderConnectedPersons();

      if (nameEl) nameEl.value = '';
      if (kwEl)   kwEl.value   = '';
      if (relEl)  relEl.value  = '';
      if (descEl) descEl.value = '';
      if (ctryEl) ctryEl.value = 'Jamaica';
      if (locEl)  locEl.value  = 'Jamaica';
      toast(`Added connected person: ${name}`, 'success');
    });
  }

  if (listEl) {
    listEl.addEventListener('click', e => {
      const btn = e.target.closest('[data-cp-remove]');
      if (!btn) return;
      const idx = parseInt(btn.dataset.cpRemove, 10);
      const list = getConnectedPersons();
      if (Number.isInteger(idx) && idx >= 0 && idx < list.length) {
        const removed = list.splice(idx, 1)[0];
        saveConnectedPersons(list);
        renderConnectedPersons();
        toast(`Removed ${removed?.name || 'connected person'}`, 'info');
      }
    });
  }

  renderConnectedPersons();
}

function getPrefs() {
  return {
    defaultCurrency: document.getElementById('default-currency')?.value || 'JMD',
    skipDuplicates:  document.getElementById('skip-duplicates')?.checked  ?? true,
    applyRules:      document.getElementById('apply-rules')?.checked      ?? true,
  };
}
function savePrefs() {
  const prefs = getPrefs();
  localStorage.setItem('lm_prefs', JSON.stringify(prefs));
  state.prefs = prefs;

  // Timezone is stored separately so it's always accessible without loading full prefs
  const tzSel = document.getElementById('timezone-select');
  if (tzSel) localStorage.setItem(TZ_KEY, tzSel.value);

  toast('Preferences saved', 'success');
}
function restorePrefs() {
  const p = state.prefs;
  if (p.defaultCurrency) document.getElementById('default-currency').value = p.defaultCurrency;
  if (p.skipDuplicates != null) document.getElementById('skip-duplicates').checked = p.skipDuplicates;
  if (p.applyRules      != null) document.getElementById('apply-rules').checked     = p.applyRules;

  // Restore timezone selector and live label
  const tzSel = document.getElementById('timezone-select');
  if (tzSel) {
    tzSel.value = getAppTimezone();
    updateTimezoneLabel();
    tzSel.addEventListener('change', updateTimezoneLabel);
  }
}

/** Updates the descriptive label shown below the timezone <select> in Settings. */
function updateTimezoneLabel() {
  const tzSel  = document.getElementById('timezone-select');
  const lbl    = document.getElementById('timezone-current-label');
  if (!tzSel || !lbl) return;
  lbl.textContent = `Current: ${tzLabel(tzSel.value)}`;
}

// ─── S04 Tax ──────────────────────────────────────────────────────────────────

function setupTaxView() {
  document.getElementById('generate-tax-btn').addEventListener('click', generateTax);

  // ── S04A button ────────────────────────────────────────────────────────
  const s04aBtn = document.getElementById('generate-s04a-btn');
  if (s04aBtn) s04aBtn.addEventListener('click', generateS04AEstimate);

  // ── Filing history refresh ─────────────────────────────────────────────
  const refreshFilingsBtn = document.getElementById('refresh-filings-btn');
  if (refreshFilingsBtn) refreshFilingsBtn.addEventListener('click', refreshFilingHistory);

  // ── P24 ────────────────────────────────────────────────────────────────
  setupP24();
}

// ─── P24 Employment Income ────────────────────────────────────────────────────

const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function setupP24() {
  // Sync P24 table when tax year changes
  const taxYearSel = document.getElementById('tax-year-select');
  taxYearSel.addEventListener('change', () => loadP24Entries(parseInt(taxYearSel.value)));

  // Add button
  document.getElementById('p24-add-btn').addEventListener('click', () => openP24Modal());

  // Delegated Edit/Delete on the entries table (CSP-safe; replaces inline onclick)
  document.getElementById('p24-tbody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-p24-action]');
    if (!btn) return;
    const id = parseInt(btn.dataset.p24Id, 10);
    if (btn.dataset.p24Action === 'edit')   openP24Modal(id);
    if (btn.dataset.p24Action === 'delete') deleteP24Entry(id);
  });

  // Modal cancel / backdrop
  document.getElementById('p24-modal-cancel').addEventListener('click', closeP24Modal);
  document.getElementById('p24-modal').addEventListener('click', e => {
    if (e.target === e.currentTarget) closeP24Modal();
  });

  // Modal save
  document.getElementById('p24-modal-save').addEventListener('click', saveP24Entry);

  // Import P24 PDF button
  const importPdfBtn = document.getElementById('p24-import-pdf-btn');
  if (importPdfBtn) importPdfBtn.addEventListener('click', importP24Pdf);

  // Load entries for the current year once the view initialises
  const initialYear = parseInt(taxYearSel.value) || new Date().getFullYear() - 1;
  loadP24Entries(initialYear);
}

async function importP24Pdf() {
  const btn = document.getElementById('p24-import-pdf-btn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Importing…'; }
  try {
    const res = await window.electronAPI.parseP24Pdf();
    if (!res || res.cancelled) return;
    if (!res.success) {
      toast(`P24 PDF import failed: ${res.error || 'Unknown error'}`, 'error');
      return;
    }
    const d = res.data || {};
    const setNum = (id, val) => {
      const el = document.getElementById(id);
      if (el && val != null && Number(val) !== 0) el.value = Number(val).toFixed(2);
    };

    if (d.taxYear) document.getElementById('p24-year').value = d.taxYear;
    document.getElementById('p24-month').value = '0';
    setNum('p24-gross',    d.grossEmoluments);
    setNum('p24-paye',     d.payeDeducted);
    setNum('p24-pension',  d.pensionDeducted);
    setNum('p24-nht',      d.nhtDeducted);
    setNum('p24-edtax',    d.edTaxDeducted);
    setNum('p24-nis',      d.nisDeducted);
    setNum('p24-prev-pay', d.prevEmpPay);
    setNum('p24-prev-tax', d.prevEmpTax);

    if (Number(d.prevEmpPay || 0) > 0 || Number(d.prevEmpTax || 0) > 0) {
      const details = document.getElementById('p24-breakdown-details');
      if (details) details.open = true;
    }

    // If Taxpayer Profile NIS # is blank and PDF has nisNumber, fill & persist it
    let nisNote = '';
    if (d.nisNumber) {
      const profile = getProfile();
      if (!profile.nisNumber) {
        profile.nisNumber = String(d.nisNumber).trim();
        localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
        const nisEl = document.getElementById('profile-nis');
        if (nisEl && !nisEl.value.trim()) nisEl.value = profile.nisNumber;
        nisNote = ` · NIS # ${profile.nisNumber} saved to Profile`;
      }
    }

    const f = v => `$${Number(v || 0).toLocaleString('en-JM', { minimumFractionDigits: 2 })}`;
    toast(
      `Imported P24 (${d.taxYear || 'Annual'}): Gross ${f(d.grossEmoluments)}, PAYE ${f(d.payeDeducted)}, NIS ${f(d.nisDeducted)}, NHT ${f(d.nhtDeducted)}, Ed Tax ${f(d.edTaxDeducted)}${d.pensionDeducted ? `, Pension ${f(d.pensionDeducted)}` : ''}${nisNote}`,
      'success',
      7000
    );
  } catch (err) {
    toast(`P24 PDF import error: ${err.message}`, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '📄 Import P24 PDF'; }
  }
}

async function loadP24Entries(year) {
  const result = await window.electronAPI.p24.getForYear(year);
  if (!result.success) { console.error('P24 load error:', result.error); return; }

  const entries = result.data || [];
  const tbody   = document.getElementById('p24-tbody');
  const tfoot   = document.getElementById('p24-tfoot');
  const table   = document.getElementById('p24-table');
  const empty   = document.getElementById('p24-empty');
  const banner  = document.getElementById('p24-overlap-banner');
  const fmt     = v => `$${Number(v||0).toLocaleString('en-JM',{minimumFractionDigits:2})}`;

  // Store raw entries on state for reference (always updated, even when empty)
  state.p24Entries = entries;

  if (!entries.length) {
    table.style.display = 'none';
    empty.style.display = '';
    if (banner) { banner.style.display = 'none'; banner.innerHTML = ''; }
    return;
  }

  empty.style.display = 'none';
  table.style.display = '';

  // Detect months (1..12) with > 1 distinct normalized employer name; ignore month === 0 (Full Year)
  const employersByMonth = new Map();
  for (const e of entries) {
    const m = Number(e.month ?? 0);
    if (m === 0) continue;
    const norm = String(e.employer_name || '').trim().toLowerCase();
    if (!employersByMonth.has(m)) employersByMonth.set(m, new Set());
    if (norm) employersByMonth.get(m).add(norm);
  }
  const overlappingMonths = [...employersByMonth.entries()]
    .filter(([, set]) => set.size > 1)
    .map(([m]) => m)
    .sort((a, b) => a - b);
  const overlappingMonthSet = new Set(overlappingMonths);

  if (banner) {
    if (overlappingMonths.length > 0) {
      const monthList = overlappingMonths
        .map(m => MONTH_NAMES[(m || 1) - 1] || String(m))
        .join(', ');
      banner.style.display = 'block';
      banner.innerHTML = `⚠ <strong>Overlapping employers detected</strong> (${escHtml(monthList)}): multiple employers in the same month may each have applied the monthly personal threshold (creating PAYE under-withholding reconciled on S04) and combined employee NIS may exceed the JMD 150,000 annual maximum.`;
    } else {
      banner.style.display = 'none';
      banner.innerHTML = '';
    }
  }

  // Body rows
  tbody.innerHTML = entries.map(e => {
    const mIdx = Number(e.month ?? 0);
    const monthLabel = mIdx === 0 ? 'Full Year' : (MONTH_NAMES[mIdx - 1] || String(mIdx));
    const overlapBadge = (mIdx > 0 && overlappingMonthSet.has(mIdx))
      ? ' <span class="badge badge-yellow" style="font-size:10px;vertical-align:middle;" title="Multiple distinct employers recorded in this month">⚠ Overlapping</span>'
      : '';
    return `
    <tr data-p24-id="${escAttr(e.id)}">
      <td>${escHtml(monthLabel)} ${escHtml(e.year)}${overlapBadge}</td>
      <td>${escHtml(e.employer_name)}</td>
      <td style="text-align:right;">${fmt(e.gross_emoluments)}</td>
      <td style="text-align:right;">${fmt(e.pension_deducted)}</td>
      <td style="text-align:right;">${fmt(e.nis_deducted)}</td>
      <td style="text-align:right;">${fmt(e.nht_deducted)}</td>
      <td style="text-align:right;">${fmt(e.ed_tax_deducted)}</td>
      <td style="text-align:right;">${fmt(e.paye_deducted)}</td>
      <td style="text-align:right;white-space:nowrap;">
        <button class="btn btn-secondary btn-sm" data-p24-action="edit" data-p24-id="${escAttr(e.id)}" style="padding:2px 8px;font-size:11px;">Edit</button>
        <button class="btn btn-sm" style="padding:2px 8px;font-size:11px;background:var(--warn);color:#fff;border:none;" data-p24-action="delete" data-p24-id="${escAttr(e.id)}">✕</button>
      </td>
    </tr>
  `;
  }).join('');

  // Footer totals
  const totals = entries.reduce((acc, e) => {
    acc.gross   += e.gross_emoluments || 0;
    acc.pension += e.pension_deducted || 0;
    acc.nis     += e.nis_deducted     || 0;
    acc.nht     += e.nht_deducted     || 0;
    acc.ed      += e.ed_tax_deducted  || 0;
    acc.paye    += e.paye_deducted    || 0;
    return acc;
  }, { gross: 0, pension: 0, nis: 0, nht: 0, ed: 0, paye: 0 });

  tfoot.innerHTML = `
    <tr style="font-weight:700;border-top:2px solid var(--border);">
      <td colspan="2" style="color:var(--text-muted);font-size:12px;">TOTALS (${entries.length} entr${entries.length !== 1 ? 'ies' : 'y'})</td>
      <td style="text-align:right;">${fmt(totals.gross)}</td>
      <td style="text-align:right;">${fmt(totals.pension)}</td>
      <td style="text-align:right;">${fmt(totals.nis)}</td>
      <td style="text-align:right;">${fmt(totals.nht)}</td>
      <td style="text-align:right;">${fmt(totals.ed)}</td>
      <td style="text-align:right;">${fmt(totals.paye)}</td>
      <td></td>
    </tr>
  `;
}

function openP24Modal(id) {
  const modal    = document.getElementById('p24-modal');
  const title    = document.getElementById('p24-modal-title');
  const taxYear  = parseInt(document.getElementById('tax-year-select').value) || new Date().getFullYear() - 1;
  const details  = document.getElementById('p24-breakdown-details');

  // Clear form
  document.getElementById('p24-entry-id').value      = '';
  document.getElementById('p24-year').value          = taxYear;
  document.getElementById('p24-month').value         = '0';
  document.getElementById('p24-employer-name').value = '';
  document.getElementById('p24-employer-trn').value  = '';
  document.getElementById('p24-gross').value         = '';
  document.getElementById('p24-pension').value       = '';
  document.getElementById('p24-nis').value           = '';
  document.getElementById('p24-nht').value           = '';
  document.getElementById('p24-edtax').value         = '';
  document.getElementById('p24-paye').value          = '';
  document.getElementById('p24-net').value           = '';
  document.getElementById('p24-notes').value         = '';

  // Clear breakdown fields
  const isCurEl = document.getElementById('p24-is-current');
  if (isCurEl) isCurEl.checked = true;
  const breakdownIds = [
    'p24-prev-pay', 'p24-prev-tax',
    'p24-allow-house', 'p24-allow-ent', 'p24-allow-util', 'p24-allow-travel', 'p24-allow-other',
    'p24-ben-house', 'p24-ben-car', 'p24-ben-other',
    'p24-agreed-exp',
  ];
  for (const bid of breakdownIds) {
    const el = document.getElementById(bid);
    if (el) el.value = '';
  }
  if (details) details.open = false;

  if (id) {
    // Populate with existing entry
    const entry = (state.p24Entries || []).find(e => e.id === id);
    if (entry) {
      title.textContent = '🧾 Edit P24 Entry';
      document.getElementById('p24-entry-id').value      = entry.id;
      document.getElementById('p24-year').value          = entry.year;
      document.getElementById('p24-month').value         = String(entry.month ?? 0);
      document.getElementById('p24-employer-name').value = entry.employer_name;
      document.getElementById('p24-employer-trn').value  = entry.employer_trn || '';
      document.getElementById('p24-gross').value         = entry.gross_emoluments || '';
      document.getElementById('p24-pension').value       = entry.pension_deducted || '';
      document.getElementById('p24-nis').value           = entry.nis_deducted     || '';
      document.getElementById('p24-nht').value           = entry.nht_deducted     || '';
      document.getElementById('p24-edtax').value         = entry.ed_tax_deducted  || '';
      document.getElementById('p24-paye').value          = entry.paye_deducted    || '';
      document.getElementById('p24-net').value           = entry.net_pay          || '';
      document.getElementById('p24-notes').value         = entry.notes            || '';

      const isCur = entry.is_current_employment === undefined
        ? (entry.isCurrentEmployment !== false)
        : Boolean(entry.is_current_employment);
      if (isCurEl) isCurEl.checked = isCur;

      const setField = (elId, val) => {
        const el = document.getElementById(elId);
        if (el) el.value = val || '';
        return Number(val || 0) > 0;
      };
      const anyBreakdown = [
        setField('p24-prev-pay',     entry.prev_emp_pay),
        setField('p24-prev-tax',     entry.prev_emp_tax),
        setField('p24-allow-house',  entry.allowances_house),
        setField('p24-allow-ent',    entry.allowances_entertainment),
        setField('p24-allow-util',   entry.allowances_utilities),
        setField('p24-allow-travel', entry.allowances_travelling),
        setField('p24-allow-other',  entry.allowances_other),
        setField('p24-ben-house',    entry.benefits_house),
        setField('p24-ben-car',      entry.benefits_motor_car),
        setField('p24-ben-other',    entry.benefits_other),
        setField('p24-agreed-exp',   entry.agreed_expenses),
      ].some(Boolean) || !isCur;
      if (details) details.open = anyBreakdown;
    }
  } else {
    title.textContent = '🧾 Add P24 Entry';
  }

  modal.classList.add('open');
}

function closeP24Modal() {
  document.getElementById('p24-modal').classList.remove('open');
}

async function saveP24Entry() {
  const employerName = document.getElementById('p24-employer-name').value.trim();
  const year         = parseInt(document.getElementById('p24-year').value, 10);
  const rawMonth     = parseInt(document.getElementById('p24-month').value, 10);
  const month        = Number.isNaN(rawMonth) ? 0 : rawMonth;

  if (!employerName) { toast('Employer name is required', 'error'); return; }
  if (!year || year < 2000 || year > 2099) { toast('Enter a valid tax year', 'error'); return; }

  const id = document.getElementById('p24-entry-id').value;
  const num = elId => parseFloat(document.getElementById(elId)?.value) || 0;

  const payload = {
    id:                      id ? parseInt(id, 10) : undefined,
    year,
    month,
    employerName,
    employerTrn:             document.getElementById('p24-employer-trn').value.trim() || null,
    isCurrentEmployment:     document.getElementById('p24-is-current')?.checked ?? true,
    prevEmpPay:              num('p24-prev-pay'),
    prevEmpTax:              num('p24-prev-tax'),
    grossEmoluments:         num('p24-gross'),
    allowancesHouse:         num('p24-allow-house'),
    allowancesEntertainment: num('p24-allow-ent'),
    allowancesUtilities:     num('p24-allow-util'),
    allowancesTravelling:    num('p24-allow-travel'),
    allowancesOther:         num('p24-allow-other'),
    benefitsHouse:           num('p24-ben-house'),
    benefitsMotorCar:        num('p24-ben-car'),
    benefitsOther:           num('p24-ben-other'),
    agreedExpenses:          num('p24-agreed-exp'),
    pensionDeducted:         num('p24-pension'),
    nisDeducted:             num('p24-nis'),
    nhtDeducted:             num('p24-nht'),
    edTaxDeducted:           num('p24-edtax'),
    payeDeducted:            num('p24-paye'),
    netPay:                  num('p24-net'),
    notes:                   document.getElementById('p24-notes').value.trim() || null,
  };

  const result = await window.electronAPI.p24.save(payload);
  if (!result.success) { toast(`Failed to save P24 entry: ${result.error}`, 'error'); return; }

  closeP24Modal();
  toast(id ? 'P24 entry updated' : 'P24 entry added', 'success');
  loadP24Entries(year);
}

async function deleteP24Entry(id) {
  if (!confirm('Delete this P24 entry?')) return;
  const result = await window.electronAPI.p24.delete(id);
  if (!result.success) { toast(`Failed to delete: ${result.error}`, 'error'); return; }
  toast('P24 entry deleted', 'info');
  const year = parseInt(document.getElementById('tax-year-select').value);
  loadP24Entries(year);
}

async function generateTax() {
  const year = parseInt(document.getElementById('tax-year-select').value);
  const btn  = document.getElementById('generate-tax-btn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Generating…';

  const numVal = id => parseFloat(document.getElementById(id)?.value) || 0;
  const profile = getProfile();
  const first6El = document.getElementById('profile-first-6-years');
  const withinFirst6Years = first6El ? !!first6El.checked : !!profile.withinFirst6Years;

  const manualData = {
    businessIncome:            numVal('tax-business'),
    foreignIncome:             numVal('tax-foreign'),
    rentalIncome:              numVal('tax-rental'),
    investmentIncome:          numVal('tax-investment'),
    additionalExpenses:        numVal('tax-expenses'),
    lossesBroughtForward:      numVal('tax-losses-bf'),
    capitalAllowances:         numVal('tax-capital-allowances'),
    covenantedDonations:       numVal('tax-covenanted-donations'),
    approvedRetirementScheme:  numVal('tax-approved-retirement'),
    otherDonations:            numVal('tax-other-donations'),
    contractorsLevy:           numVal('tax-contractors-levy'),
    solarPvCredit:             numVal('tax-solar-pv'),
    otherNonRefundableCredits: numVal('tax-other-nr-credits'),
    interestTaxWithheld:       numVal('tax-interest-wht'),
    specifiedServices3Pct:     numVal('tax-specified-3pct'),
    otherRefundableCredits:    numVal('tax-other-ref-credits'),
    estimatedTaxPaid:          numVal('tax-s04a-paid'),
    withinFirst6Years,
  };

  const result = await window.electronAPI.generateS04({
    year,
    manualData,
    userCategoryMappings: getCleanCategoryMappings(),
    connectedPersons:     getConnectedPersons(),
  });
  btn.disabled  = false;
  btn.innerHTML = '📊 Generate S04 Report';
  if (!result.success) { toast(`Tax generation failed: ${result.error}`, 'error'); return; }
  state.taxReport = result.data;
  renderTaxReport(result.data);
}

// Human labels for the classification transparency table.
const CLASSIFY_BUCKET_LABELS = {
  'income:business':   'Income — Business',
  'income:foreign':    'Income — Foreign',
  'income:investment': 'Income — Investment',
  'income:rental':     'Income — Rental',
  'income:other':      'Income — Other',
  'expense':           'Deductible Expense',
  'excluded':          'Excluded',
  'ignored':           'Ignored (your mapping)',
  'unclassified':      'Not counted',
};
const CLASSIFY_SOURCE_LABELS = {
  'mapping': 'Your mapping',
  'lm-flag': 'LunchMoney setting',
  'keyword': '⚠ Keyword guess (deduction)',
  'none':    '—',
};

/**
 * "How your money was classified" — per-category audit table so income/expense
 * treatment is verifiable instead of trusted. Amber rows = keyword guesses and
 * unclassified money; both deserve a mapping in the Category Mapping panel.
 */
function buildClassificationSection(report) {
  const c = report.classification;
  if (!c || !c.rows || !c.rows.length) return '';
  const fmt = v => `$${Number(v || 0).toLocaleString('en-JM', { minimumFractionDigits: 2 })}`;

  const txByCat = report.deductions?.transactionsByCategory || {};
  const rows = c.rows.map(r => {
    const flagged = r.source === 'keyword' || r.bucket === 'unclassified';
    const hasDrilldown = r.bucket === 'expense' && Array.isArray(txByCat[r.category]) && txByCat[r.category].length > 0;
    const rowAttrs = hasDrilldown
      ? ` class="drilldown-clickable" data-drilldown-cat="${escAttr(r.category)}" title="Click to inspect backing transactions"`
      : '';
    return `<tr${rowAttrs}${flagged ? ' style="background:rgba(210,153,34,0.08);"' : ''}>
      <td style="padding:5px 8px;">${escHtml(r.category)}${hasDrilldown ? '<span class="drilldown-hint" aria-hidden="true">🔍</span>' : ''}</td>
      <td style="padding:5px 8px;white-space:nowrap;">${escHtml(CLASSIFY_BUCKET_LABELS[r.bucket] || r.bucket)}</td>
      <td style="padding:5px 8px;white-space:nowrap;color:${r.source === 'keyword' ? 'var(--warn)' : 'var(--text-muted)'};">${escHtml(CLASSIFY_SOURCE_LABELS[r.source] || r.source)}</td>
      <td style="padding:5px 8px;text-align:right;">${r.credits ? fmt(r.credits) : '—'}</td>
      <td style="padding:5px 8px;text-align:right;">${r.debits ? fmt(r.debits) : '—'}</td>
      <td style="padding:5px 8px;text-align:right;color:var(--text-muted);">${r.count}</td>
    </tr>`;
  }).join('');

  const warnBits = [];
  if (c.unclassifiedCredits > 0) warnBits.push(`${fmt(c.unclassifiedCredits)} in credits was NOT counted — its categories aren't flagged as income in LunchMoney`);
  if (!c.categoriesLoaded)      warnBits.push('LunchMoney category flags were unavailable — only your mappings could classify income');

  return `
    <div class="tax-section">
      <div class="card-title">How Your Money Was Classified</div>
      <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">
        Income and exclusions come straight from your LunchMoney settings: categories flagged as
        <em>income</em> count as income, categories excluded from totals (transfers, groups) are skipped —
        MiTax never guesses income from bank text. Your Category Mapping overrides either, and picks the
        S04 income line. Highlighted rows are uncounted money or keyword-guessed deductions — fix them in
        LunchMoney or map them here. Refunds in expense categories reduce the expense; they are not income.
      </div>
      ${warnBits.length ? `<div style="padding:8px 12px;margin-bottom:10px;border:1px solid var(--warn,#d29922);border-radius:6px;background:rgba(210,153,34,0.10);font-size:12px;">⚠ ${escHtml(warnBits.join(' · '))}</div>` : ''}
      <div style="overflow-x:auto;max-height:320px;overflow-y:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:12px;">
          <thead>
            <tr style="color:var(--text-muted);border-bottom:1px solid var(--border);text-align:left;">
              <th style="padding:5px 8px;">Category</th>
              <th style="padding:5px 8px;">Treated as</th>
              <th style="padding:5px 8px;">Why</th>
              <th style="padding:5px 8px;text-align:right;">Credits</th>
              <th style="padding:5px 8px;text-align:right;">Debits</th>
              <th style="padding:5px 8px;text-align:right;">Txns</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${c.excludedTotal > 0 ? `<div style="font-size:11px;color:var(--text-muted);margin-top:6px;">Excluded by LunchMoney flags (transfers, groups): ${fmt(c.excludedTotal)} · Ignored by your mappings: ${fmt(c.ignoredTotal)}</div>` : ''}
    </div>`;
}

function renderTaxReport(report) {
  const wrap = document.getElementById('tax-report-wrap');
  wrap.style.display = 'block';
  const fmt = v => `$${Number(v||0).toLocaleString('en-JM',{minimumFractionDigits:2})}`;
  const bars = buildBarChart(report.monthlyBreakdown || []);

  const params      = report.taxParams || {};
  const seGross     = report.income.selfEmployedGrossIncome ?? Math.max(0, (report.income.grossIncome || 0) - (report.income.employmentIncome || 0));
  const seNetProfit = report.selfEmployedNetProfit ?? Math.max(0, seGross - (report.deductions.allowableBusinessExpenses || 0));
  const seStatutory = report.selfEmployedStatutoryIncome ?? Math.max(0, seNetProfit - (report.contributions.nis || 0));
  const p24         = report.p24 || null;
  const p24Pension  = p24 ? (p24.pensionDeducted || 0) : 0;
  const p24EffNis   = p24 ? (p24.effectiveNisDeducted ?? p24.nisDeducted ?? 0) : 0;
  const p24Statutory = p24 ? Math.max(0, (p24.grossEmoluments || 0) - p24EffNis - p24Pension) : 0;
  const p24Overlaps = p24 && Array.isArray(p24.overlappingMonths) ? p24.overlappingMonths : [];
  const p24NisOver  = p24 ? (p24.nisOverpayment || 0) : 0;
  const maxEmpNis   = (params.nisMaxIncome || 5000000) * (params.nisRateEmployee || 0.03);
  const totalItax   = report.tax.totalIncomeTaxLiability ?? report.tax.incomeTax ?? 0;
  const itaxRefund  = report.tax.incomeTaxRefundable ?? report.summary?.incomeTaxRefundable ?? 0;
  const overlapMonthNames = p24Overlaps
    .map(m => MONTH_NAMES[(Number(m) || 1) - 1] || String(m))
    .join(', ');

  const expenseBreakdownEntries = Object.entries(report.deductions?.expenseBreakdown || {})
    .filter(([, amt]) => Number(amt) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  const txByCategory = report.deductions?.transactionsByCategory || {};
  const expenseBreakdownHtml = expenseBreakdownEntries.length ? `
    <div class="expense-breakdown-wrap">
      <div class="expense-breakdown-header">Allowable Expenses Breakdown — click any category to inspect transactions</div>
      ${expenseBreakdownEntries.map(([catName, amt]) => {
        const catTxs = Array.isArray(txByCategory[catName]) ? txByCategory[catName] : [];
        const clickable = catTxs.length > 0;
        return `
          <div class="expense-breakdown-row${clickable ? ' drilldown-clickable' : ''}"${clickable ? ` data-drilldown-cat="${escAttr(catName)}" title="Click to inspect ${catTxs.length} backing transaction${catTxs.length === 1 ? '' : 's'}"` : ''}>
            <span>
              ${escHtml(catName)}
              ${catTxs.length ? `<span class="expense-breakdown-count">${catTxs.length} txn${catTxs.length === 1 ? '' : 's'}</span><span class="drilldown-hint" aria-hidden="true">🔍</span>` : ''}
            </span>
            <span class="tax-amount" style="font-size:12px;">${fmt(amt)}</span>
          </div>
        `;
      }).join('')}
    </div>` : '';

  wrap.innerHTML = `
    <div class="card">
      ${report.dataWarning ? `
        <div style="padding:10px 12px;margin-bottom:14px;border:1px solid var(--warn,#f85149);border-radius:6px;background:rgba(248,81,73,0.10);font-size:12px;">
          ⚠ ${escHtml(report.dataWarning)}
        </div>` : ''}
      ${params.provisional ? `
        <div style="padding:10px 12px;margin-bottom:14px;border:1px solid var(--accent,#58a6ff);border-radius:6px;background:rgba(88,166,255,0.10);font-size:12px;">
          ℹ <strong>Provisional ${escHtml(report.year)} Tax Parameters:</strong> Threshold and rates reflect scheduled MOFPS figures and remain provisional pending TAJ's official Technical Advisory.
        </div>` : ''}
      ${p24Overlaps.length > 0 ? `
        <div style="padding:10px 12px;margin-bottom:14px;border:1px solid var(--warn2,#d29922);border-radius:6px;background:rgba(210,153,34,0.12);font-size:12px;line-height:1.5;">
          ⚠ <strong>Overlapping P24 Employers Detected (${escHtml(overlapMonthNames)}):</strong>
          ${escHtml(String(p24.employerCount || 'Multiple'))} employers recorded for ${escHtml(report.year)}.
          Multiple employers in the same month may each have applied the monthly personal threshold (causing PAYE under-withholding that is reconciled on Form S04 below) and combined NIS may exceed the JMD 5,000,000 annual ceiling.
        </div>` : ''}
      ${p24NisOver > 0 ? `
        <div style="padding:10px 12px;margin-bottom:14px;border:1px solid var(--warn,#f85149);border-radius:6px;background:rgba(248,81,73,0.12);font-size:12px;line-height:1.5;">
          ⚠ <strong>MLSS / TAJ NIS Overpayment Refund Due (${fmt(p24NisOver)}):</strong>
          Your employers withheld ${fmt(p24.nisDeducted)} in employee NIS, exceeding the annual employee maximum of ${fmt(maxEmpNis)} (3% of $5,000,000).
          Per TAJ rules, excess employee NIS is <strong>not</strong> credited against S04 Income Tax — claim <strong>${fmt(p24NisOver)}</strong> separately from MLSS / TAJ.
        </div>` : ''}
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:16px;gap:12px;flex-wrap:wrap;">
        <div>
          <div style="font-size:18px;font-weight:700;">S04 — Self Employed Income Tax Return</div>
          <div style="font-size:13px;color:var(--text-muted);">Tax Year: ${escHtml(report.year)}</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="badge badge-blue">ESTIMATE ONLY</span>
          <button class="btn btn-secondary btn-sm" id="show-field-map-btn">📋 TAJ Field Guide</button>
          <button class="btn btn-secondary btn-sm" id="export-pdf-btn">📄 Export PDF</button>
          <button class="btn btn-secondary btn-sm" id="export-pnl-pdf-btn">📊 Export P&amp;L PDF</button>
          <button class="btn btn-secondary btn-sm" id="export-sched1-csv-btn">📑 Schedule 1 CSV</button>
        </div>
      </div>
      <div class="grid-3" style="margin-bottom:24px;">
        <div class="stat-card"><div class="stat-label">Gross Income</div><div class="stat-value" style="font-size:18px;">${fmt(report.summary.grossIncome)}</div><div class="stat-sub">JMD</div></div>
        <div class="stat-card">
          <div class="stat-label">${p24 ? 'Additional Tax Payable on S04' : 'Total Tax Payable'}</div>
          <div class="stat-value" style="font-size:18px;color:var(--warn);">${fmt(report.summary.totalTaxPayable)}</div>
          <div class="stat-sub">Rate: ${escHtml(report.tax.effectiveRate)}${itaxRefund > 0 ? ` · Refundable: ${fmt(itaxRefund)}` : ''}</div>
        </div>
        <div class="stat-card"><div class="stat-label">Net After Tax</div><div class="stat-value" style="font-size:18px;color:var(--accent2);">${fmt(report.summary.netIncomeAfterTax)}</div><div class="stat-sub">JMD</div></div>
      </div>
      <div class="tax-section"><div class="card-title">Part A — Income</div>
        <div class="tax-row"><span>Business / Professional</span><span class="tax-amount">${fmt(report.income.businessProfessionalIncome)}</span></div>
        <div class="tax-row"><span>Foreign-Sourced</span><span class="tax-amount">${fmt(report.income.foreignSourcedIncome)}</span></div>
        <div class="tax-row"><span>Investment (Dividends, Interest)</span><span class="tax-amount">${fmt(report.income.investmentIncome)}</span></div>
        <div class="tax-row"><span>Rental</span><span class="tax-amount">${fmt(report.income.rentalIncome)}</span></div>
        ${(report.income.otherIncome || 0) > 0 ? `<div class="tax-row"><span>Other Income</span><span class="tax-amount">${fmt(report.income.otherIncome)}</span></div>` : ''}
        ${p24 ? `
        <div class="tax-row" style="font-weight:600;"><span>Self-Employed Gross Income</span><span class="tax-amount">${fmt(seGross)}</span></div>
        <div class="tax-row"><span>Employment Income <span class="badge badge-blue" style="font-size:10px;vertical-align:middle;">P24 — ${escHtml(p24.entryCount)} entr${p24.entryCount !== 1 ? 'ies' : 'y'}${p24.employerCount > 1 ? ` · ${escHtml(p24.employerCount)} employers` : ''}</span></span><span class="tax-amount">${fmt(report.income.employmentIncome)}</span></div>
        ` : ''}
        <div class="tax-row tax-row-total"><strong>Gross Income</strong><span class="tax-amount highlight">${fmt(report.income.grossIncome)}</span></div>
      </div>
      <div class="tax-section"><div class="card-title">Part B — Allowable Deductions &amp; Statutory Income</div>
        <div class="tax-row"><span>Allowable Business Expenses (Actual)</span><span class="tax-amount">− ${fmt(report.deductions.allowableBusinessExpenses)}</span></div>
        ${expenseBreakdownHtml}
        <div class="tax-row"><span>Self-Employed Net Profit (pre-NIS)</span><span class="tax-amount">${fmt(seNetProfit)}</span></div>
        <div class="tax-row"><span>Less: Self-Employed NIS (6%)</span><span class="tax-amount">− ${fmt(report.contributions.nis)}</span></div>
        <div class="tax-row" style="font-weight:600;"><span>Self-Employed Statutory Income (pre-loss)</span><span class="tax-amount">${fmt(seStatutory)}</span></div>
        ${p24 ? `
        <div class="tax-row"><span>P24 Employment Gross</span><span class="tax-amount">${fmt(p24.grossEmoluments)}</span></div>
        <div class="tax-row"><span>Less: P24 Effective Employee NIS (capped at ${fmt(maxEmpNis)})</span><span class="tax-amount">− ${fmt(p24EffNis)}</span></div>
        ${p24Pension > 0 ? `<div class="tax-row"><span>Less: P24 Approved Pension / Superannuation</span><span class="tax-amount">− ${fmt(p24Pension)}</span></div>` : ''}
        <div class="tax-row" style="font-weight:600;"><span>P24 Statutory Income</span><span class="tax-amount">${fmt(p24Statutory)}</span></div>
        ` : ''}
        <div class="tax-row tax-row-total"><strong>${p24 ? 'Combined Statutory Income' : 'Statutory Income'}</strong><span class="tax-amount highlight">${fmt(report.statutoryIncome)}</span></div>
        ${report.lossRelief ? `
        <div class="tax-row"><span>Losses Brought Forward (entered)</span><span class="tax-amount">${fmt(report.lossRelief.lossesBroughtForward)}</span></div>
        <div class="tax-row"><span>Allowable Loss Claimed${report.lossRelief.capApplied ? ' <span class="badge badge-yellow" style="font-size:10px;vertical-align:middle;">capped at 50%</span>' : ''}</span><span class="tax-amount" style="color:var(--accent2);">− ${fmt(report.lossRelief.lossApplied)}</span></div>
        <div class="tax-row tax-row-total"><strong>${p24 ? 'Combined Statutory Income after Loss Relief' : 'Statutory Income after Loss Relief'}</strong><span class="tax-amount highlight">${fmt(report.statutoryIncomeAfterLoss)}</span></div>
        ${report.lossRelief.currentYearLoss > 0 ? `<div class="tax-row"><span>Current-Year Net Loss (new)</span><span class="tax-amount" style="color:var(--warn);">${fmt(report.lossRelief.currentYearLoss)}</span></div>` : ''}
        <div class="tax-row"><span>Losses to Carry Forward to ${escHtml(Number(report.year) + 1)}</span><span class="tax-amount">${fmt(report.lossRelief.lossCarriedForward)}</span></div>
        ` : ''}
      </div>
      <div class="tax-section"><div class="card-title">Part C — Self-Employed Contributions (Due on Form S04)</div>
        <div class="tax-row"><span>NIS (6% self-employed${p24 ? ', shared $5M ceiling with P24' : ', capped at $5M'})</span><span class="tax-amount">${fmt(report.contributions.nis)}</span></div>
        <div class="tax-row"><span>NHT (3% self-employed)</span><span class="tax-amount">${fmt(report.contributions.nht)}</span></div>
        <div class="tax-row"><span>Education Tax (2.25% on post-NIS SE statutory income)</span><span class="tax-amount">${fmt(report.contributions.educationTax)}</span></div>
        <div class="tax-row tax-row-total"><strong>Total Self-Employed Contributions</strong><span class="tax-amount highlight">${fmt(report.contributions.totalContributions)}</span></div>
      </div>
      <div class="tax-section"><div class="card-title">Part D — Income Tax</div>
        <div class="tax-row"><span>Personal Threshold (Allowance)</span><span class="tax-amount">− ${fmt(report.personalThresholdApplied)}</span></div>
        <div class="tax-row"><span>Chargeable Income</span><span class="tax-amount">${fmt(report.chargeableIncome)}</span></div>
        <div class="tax-row"><span>${p24 ? 'Total Income Tax Liability' : 'Income Tax Payable'} (25% up to $6M statutory / 30% above)</span><span class="tax-amount">${fmt(totalItax)}</span></div>
        ${p24 ? `
        <div class="tax-row"><span>Less: P24 PAYE Income Tax Withheld</span><span class="tax-amount" style="color:var(--accent2);">− ${fmt(p24.payeDeducted)}</span></div>
        ${itaxRefund > 0
          ? `<div class="tax-row tax-row-total"><strong>Income Tax Refundable (PAYE Overpayment)</strong><span class="tax-amount" style="color:var(--accent2);">${fmt(itaxRefund)}</span></div>`
          : `<div class="tax-row tax-row-total"><strong>Additional Income Tax Payable on S04</strong><span class="tax-amount highlight">${fmt(report.tax.incomeTax)}</span></div>`}
        ` : ''}
      </div>
      ${buildClassificationSection(report)}
      ${p24 ? `
      <div class="tax-section">
        <div class="card-title">Part E — P24 Withholdings (Already Paid via PAYE)</div>
        <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">
          Statutory deductions already remitted by your employer(s) via PAYE/S01. P24 gross consumes the shared $5M NIS ceiling first, P24 employment is excluded from S04 NHT &amp; Ed Tax, and P24 PAYE is credited against your combined Income Tax liability below.
        </div>
        ${p24Pension > 0 ? `<div class="tax-row"><span>Approved Pension / Superannuation deducted</span><span class="tax-amount">${fmt(p24Pension)}</span></div>` : ''}
        <div class="tax-row"><span>Employee NIS withheld (3%)${p24NisOver > 0 ? ` <span class="badge badge-red" style="font-size:10px;vertical-align:middle;">Overpaid by ${fmt(p24NisOver)} — MLSS refund</span>` : ''}</span><span class="tax-amount" style="color:var(--accent2);">${fmt(p24.nisDeducted)}</span></div>
        <div class="tax-row"><span>Employee NHT withheld (2%)</span><span class="tax-amount" style="color:var(--accent2);">${fmt(p24.nhtDeducted)}</span></div>
        <div class="tax-row"><span>Education Tax withheld (2.25%)</span><span class="tax-amount" style="color:var(--accent2);">${fmt(p24.edTaxDeducted)}</span></div>
        <div class="tax-row"><span>PAYE Income Tax withheld (credited against Income Tax)</span><span class="tax-amount" style="color:var(--accent2);">− ${fmt(p24.payeDeducted)}</span></div>
        <div class="tax-row tax-row-total"><strong>Total P24 Statutory Withholdings</strong><span class="tax-amount" style="color:var(--accent2);">${fmt(p24.totalWithheld)}</span></div>
      </div>` : ''}
      <div style="background:var(--surface2);border-radius:8px;padding:16px;margin:16px 0;">
        ${p24 ? `
        <div class="tax-row" style="border:none;font-size:13px;color:var(--text-muted);padding-bottom:4px;">
          <span>Total Income Tax Liability (Combined)</span>
          <span>${fmt(totalItax)}</span>
        </div>
        <div class="tax-row" style="border:none;font-size:13px;color:var(--accent2);padding-bottom:6px;">
          <span>Less: P24 PAYE Income Tax Withheld</span>
          <span>− ${fmt(p24.payeDeducted)}</span>
        </div>
        ${itaxRefund > 0 ? `
        <div class="tax-row" style="border:none;font-size:13px;color:var(--accent2);font-weight:600;padding-bottom:6px;">
          <span>Income Tax Refundable (PAYE Overpayment)</span>
          <span>${fmt(itaxRefund)}</span>
        </div>` : `
        <div class="tax-row" style="border:none;font-size:13px;padding-bottom:6px;">
          <span>Additional Income Tax Payable on S04</span>
          <span>${fmt(report.tax.incomeTax)}</span>
        </div>`}
        <div class="tax-row" style="border:none;font-size:13px;color:var(--text-muted);padding-bottom:10px;border-bottom:1px solid var(--border);">
          <span>Plus: Self-Employed Contributions (NIS + NHT + Ed Tax)</span>
          <span>+ ${fmt(report.contributions.totalContributions)}</span>
        </div>` : ''}
        <div class="tax-row" style="border:none;font-size:16px;font-weight:700;padding-top:${p24 ? '10px' : '0'};">
          <span>${p24 ? 'Additional Tax Payable on S04' : 'Total Tax Payable on S04'}</span>
          <span style="color:var(--warn);font-size:20px;">${fmt(report.totalTaxPayable)}</span>
        </div>
        ${itaxRefund > 0 ? `
        <div class="tax-row" style="border:none;font-size:13px;font-weight:600;color:var(--accent2);padding-top:6px;">
          <span>Income Tax Refundable (TAJ PAYE Overpayment)</span>
          <span>${fmt(itaxRefund)}</span>
        </div>` : ''}
        ${p24NisOver > 0 ? `
        <div class="tax-row" style="border:none;font-size:13px;font-weight:600;color:var(--warn2,#d29922);padding-top:6px;">
          <span>Separate MLSS / TAJ NIS Overpayment Refund</span>
          <span>${fmt(p24NisOver)}</span>
        </div>` : ''}
      </div>
      <div class="tax-section"><div class="card-title">Monthly Breakdown</div>${bars}</div>
      <div style="margin-top:16px;">${(report.notes || []).map(n => {
        const isWarn = typeof n === 'string' && n.trim().startsWith('⚠');
        const cls    = isWarn ? 'tax-note tax-note-warn' : 'tax-note';
        const style  = isWarn
          ? 'background:#fff3cd;border-left:3px solid #f0ad4e;padding:8px 10px;margin:6px 0;color:#8a6d3b;border-radius:4px;font-weight:600;'
          : '';
        return `<div class="${cls}"${style ? ` style="${style}"` : ''}>${isWarn ? '' : '• '}${escHtml(String(n))}</div>`;
      }).join('')}</div>

      <!-- Save as Filed form (collapsed by default) -->
      <div style="margin-top:20px;border-top:1px solid var(--border);padding-top:16px;">
        <button class="btn btn-secondary btn-sm" id="show-save-filing-btn">💾 Save as Filed</button>
        <div id="save-filing-form" class="filing-save-form" style="display:none;margin-top:12px;">
          <div style="font-size:13px;font-weight:700;margin-bottom:12px;color:var(--accent);">Record S04 Filing for ${escHtml(report.year)}</div>
          <div class="grid-3">
            <div class="form-group">
              <label style="font-size:12px;">Filed Date</label>
              <input type="date" id="filing-date" value="${escAttr(getAppNow())}" style="font-size:12px;" />
            </div>
            <div class="form-group">
              <label style="font-size:12px;">Amount Paid (JMD)</label>
              <input type="number" id="filing-amount-paid" step="0.01" value="${escAttr(report.totalTaxPayable)}" style="font-size:12px;" />
            </div>
            <div class="form-group">
              <label style="font-size:12px;">Status</label>
              <select id="filing-status" style="font-size:12px;">
                <option value="draft">Draft (not yet submitted)</option>
                <option value="filed" selected>Filed (submitted to TAJ)</option>
                <option value="paid">Filed &amp; Paid</option>
              </select>
            </div>
          </div>
          <div class="form-group" style="margin-top:4px;">
            <label style="font-size:12px;">Notes (optional)</label>
            <input type="text" id="filing-notes" placeholder="e.g. TAJ reference number, agent name…" style="font-size:12px;" />
          </div>
          <div style="display:flex;gap:8px;margin-top:10px;">
            <button class="btn btn-success btn-sm" id="confirm-save-filing-btn">✓ Save Filing</button>
            <button class="btn btn-secondary btn-sm" id="cancel-save-filing-btn">Cancel</button>
          </div>
        </div>
      </div>
    </div>
  `;

  // Wire the save-filing form controls (inside the dynamic HTML)
  document.getElementById('show-save-filing-btn').addEventListener('click', () => {
    const form = document.getElementById('save-filing-form');
    const btn  = document.getElementById('show-save-filing-btn');
    const open = form.style.display !== 'none';
    form.style.display = open ? 'none' : 'block';
    btn.textContent    = open ? '💾 Save as Filed' : '▲ Collapse';
  });
  document.getElementById('cancel-save-filing-btn').addEventListener('click', () => {
    document.getElementById('save-filing-form').style.display = 'none';
    document.getElementById('show-save-filing-btn').textContent = '💾 Save as Filed';
  });
  document.getElementById('confirm-save-filing-btn').addEventListener('click', () => saveS04Filing(report));

  // ── TAJ Field Guide card (injected after report card) ───────────────────
  const fieldMapCard = buildFieldMappingCard(report);
  wrap.appendChild(fieldMapCard);

  // Toggle field map card
  document.getElementById('show-field-map-btn').addEventListener('click', () => {
    const open = fieldMapCard.style.display !== 'none';
    fieldMapCard.style.display = open ? 'none' : 'block';
    document.getElementById('show-field-map-btn').textContent = open ? '📋 TAJ Field Guide' : '▲ Hide Guide';
    if (!open) fieldMapCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  // Export PDF, P&L PDF, and Schedule 1 CSV buttons
  document.getElementById('export-pdf-btn').addEventListener('click', () => exportS04PDF(report));
  document.getElementById('export-pnl-pdf-btn').addEventListener('click', () => exportPnLPDF(report));
  document.getElementById('export-sched1-csv-btn').addEventListener('click', () => exportSchedule1CSV(report));

  // Wire clickable expense breakdown & classification rows -> drilldown modal
  wrap.querySelectorAll('[data-drilldown-cat]').forEach(el => {
    el.addEventListener('click', () => {
      const catName = el.dataset.drilldownCat;
      const txs = report.deductions?.transactionsByCategory?.[catName] || [];
      if (!txs.length) return;
      openTxDrilldownModal({ title: catName, transactions: txs });
    });
  });
}

// ─── S04 Expense Transaction Drilldown & Live Category Editor ───────────────

let _txDrilldownWired = false;
let _txDrilldownChanges = 0;

function ensureTxDrilldownModalWired() {
  if (_txDrilldownWired) return;
  _txDrilldownWired = true;
  const modal    = document.getElementById('tx-drilldown-modal');
  const closeBtn = document.getElementById('tx-drilldown-close-btn');
  const regenBtn = document.getElementById('tx-drilldown-regen-btn');
  if (!modal) return;

  const closeModal = () => modal.classList.remove('open');
  if (closeBtn) closeBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', e => {
    if (e.target.id === 'tx-drilldown-modal') closeModal();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && modal.classList.contains('open')) closeModal();
  });
  if (regenBtn) {
    regenBtn.addEventListener('click', () => {
      closeModal();
      generateTax();
    });
  }
}

async function openTxDrilldownModal({ title, transactions }) {
  ensureTxDrilldownModalWired();
  const modal    = document.getElementById('tx-drilldown-modal');
  const titleEl  = document.getElementById('tx-drilldown-title');
  const subEl    = document.getElementById('tx-drilldown-subtitle');
  const tbody    = document.getElementById('tx-drilldown-tbody');
  const statusEl = document.getElementById('tx-drilldown-status');
  const regenBtn = document.getElementById('tx-drilldown-regen-btn');
  if (!modal || !tbody) return;

  const txs = Array.isArray(transactions) ? transactions : [];
  _txDrilldownChanges = 0;
  if (regenBtn) {
    regenBtn.disabled = true;
    regenBtn.classList.remove('has-changes');
  }
  if (statusEl) statusEl.textContent = '';

  const netTotal = txs.reduce((s, t) => s + (t.isRefund ? -Number(t.amount || 0) : Number(t.amount || 0)), 0);
  const fmt = v => `$${Number(v || 0).toLocaleString('en-JM', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (titleEl) {
    titleEl.textContent = `🔍 ${title} (${txs.length} transaction${txs.length === 1 ? '' : 's'} · ${fmt(Math.max(0, netTotal))} JMD)`;
  }

  // Ensure LunchMoney categories are cached when connected
  if (state.connected && !state.lmCategories.length) {
    try {
      const catsRes = await window.electronAPI.getLMCategories();
      if (catsRes && catsRes.success) state.lmCategories = catsRes.data || [];
    } catch (_) { /* degrade gracefully */ }
  }

  const leafCats = (state.lmCategories || []).filter(c => c && !c.is_group);
  const selectableCats = (leafCats.length ? leafCats : (state.lmCategories || []))
    .filter(c => c && c.id != null)
    .slice()
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  const canEdit = Boolean(state.connected);
  if (subEl) {
    subEl.textContent = canEdit
      ? "Change a transaction's LunchMoney category inline — updates live in LunchMoney."
      : 'Offline / LunchMoney not connected — connect LunchMoney in Settings to edit categories inline.';
  }

  if (!txs.length) {
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:20px;">No backing transactions found.</td></tr>';
    modal.classList.add('open');
    return;
  }

  const buildCatOptions = (selectedId) => {
    const selStr = selectedId != null ? String(selectedId) : '';
    const hasMatch = selStr && selectableCats.some(c => String(c.id) === selStr);
    let html = `<option value=""${!selStr ? ' selected' : ''}>— Uncategorized —</option>`;
    if (selStr && !hasMatch) {
      html += `<option value="${escAttr(selStr)}" selected>Category #${escHtml(selStr)}</option>`;
    }
    for (const c of selectableCats) {
      const idStr = String(c.id);
      html += `<option value="${escAttr(idStr)}"${idStr === selStr ? ' selected' : ''}>${escHtml(c.name)}</option>`;
    }
    return html;
  };

  tbody.innerHTML = txs.map((tx, idx) => {
    const curVal = tx.category_id != null ? String(tx.category_id) : '';
    const origInfo = (tx.currency && String(tx.currency).toUpperCase() !== 'JMD' && tx.originalAmount != null)
      ? `<div style="font-size:10.5px;color:var(--text-muted);">${escHtml(String(tx.originalAmount))} ${escHtml(String(tx.currency).toUpperCase())}</div>`
      : '';
    const metaBits = [tx.notes, tx.account].filter(Boolean);
    const selectDisabledAttr = canEdit ? '' : ' disabled title="Connect LunchMoney to edit categories"';
    return `
      <tr data-tx-idx="${idx}">
        <td style="white-space:nowrap;color:var(--text-muted);font-family:monospace;font-size:11.5px;">${escHtml(tx.date || '—')}</td>
        <td>
          <div style="font-weight:500;">${escHtml(tx.payee || '(No payee)')}${tx.isRefund ? '<span class="tx-drilldown-refund">Refund</span>' : ''}</div>
          ${metaBits.length ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;word-break:break-word;">${escHtml(metaBits.join(' · '))}</div>` : ''}
        </td>
        <td style="text-align:right;font-family:monospace;font-weight:600;white-space:nowrap;color:${tx.isRefund ? 'var(--accent2)' : 'var(--text)'};">
          ${tx.isRefund ? '− ' : ''}${fmt(tx.amount)}
          ${origInfo}
        </td>
        <td>
          <div class="tx-drilldown-cat-cell">
            <select class="tx-drilldown-select" data-tx-idx="${idx}" data-prev-val="${escAttr(curVal)}"${selectDisabledAttr}>
              ${buildCatOptions(tx.category_id)}
            </select>
            <span class="tx-drilldown-feedback" data-feedback-idx="${idx}"></span>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  if (canEdit) {
    tbody.querySelectorAll('.tx-drilldown-select').forEach(sel => {
      sel.addEventListener('change', async () => {
        const idx      = Number(sel.dataset.txIdx);
        const tx       = txs[idx];
        const prevVal  = sel.dataset.prevVal ?? '';
        const nextVal  = sel.value;
        const catId    = nextVal === '' ? null : Number(nextVal);
        const fbEl     = tbody.querySelector(`[data-feedback-idx="${idx}"]`);

        if (!tx || tx.id == null) {
          sel.value = prevVal;
          toast('Cannot update transaction without a LunchMoney ID.', 'error');
          return;
        }

        sel.disabled = true;
        if (fbEl) {
          fbEl.className = 'tx-drilldown-feedback saving';
          fbEl.textContent = 'Saving…';
        }

        const res = await window.electronAPI.updateTxCategory({ id: tx.id, categoryId: catId });
        sel.disabled = false;

        if (res && res.success) {
          tx.category_id = catId;
          sel.dataset.prevVal = nextVal;
          _txDrilldownChanges++;
          if (fbEl) {
            fbEl.className = 'tx-drilldown-feedback saved';
            fbEl.textContent = '✓ Saved';
          }
          if (regenBtn) {
            regenBtn.disabled = false;
            regenBtn.classList.add('has-changes');
          }
          if (statusEl) {
            statusEl.textContent = `${_txDrilldownChanges} category change${_txDrilldownChanges === 1 ? '' : 's'} saved — click Regenerate S04 to refresh figures.`;
          }
        } else {
          sel.value = prevVal;
          const errMsg = (res && res.error) || 'Update failed';
          if (fbEl) {
            fbEl.className = 'tx-drilldown-feedback error';
            fbEl.textContent = `✗ ${errMsg}`;
          }
          toast(`Category update failed: ${errMsg}`, 'error');
        }
      });
    });
  }

  modal.classList.add('open');
}

function buildBarChart(months) {
  if (!months.length) return '<p style="color:var(--text-muted);">No monthly data.</p>';
  const maxVal = Math.max(...months.map(m => Math.max(m.income, m.expenses)), 1);
  const legend = `<div style="display:flex;gap:16px;font-size:11px;color:var(--text-muted);margin-bottom:6px;">
    <span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:rgba(63,185,80,0.6);margin-right:4px;"></span>Income</span>
    <span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:rgba(248,81,73,0.5);margin-right:4px;"></span>Expenses</span>
  </div>`;
  const barHtml = months.map(m => {
    const iH = Math.max(4, Math.round((m.income/maxVal)*80));
    const eH = Math.max(4, Math.round((m.expenses/maxVal)*80));
    return `<div class="bar-group" title="${m.label}"><div class="bar-wrap"><div class="bar-inc" style="height:${iH}px"></div><div class="bar-exp" style="height:${eH}px"></div></div><div class="bar-label">${m.label.slice(0,3)}</div></div>`;
  }).join('');
  return legend + `<div class="bar-chart">${barHtml}</div>`;
}

// ═══════════════════════════════════════════════════════════════════════════════
//  DASHBOARD
// ═══════════════════════════════════════════════════════════════════════════════

const QUARTER_MONTHS     = [[1,2,3],[4,5,6],[7,8,9],[10,11,12]];
const QUARTER_MONTH_NAMES = [['January','March'],['April','June'],['July','September'],['October','December']];
const QUARTER_DUE_DATES   = ['March 15','June 15','September 15','December 15'];

function currentQuarter() {
  const now = new Date();
  return Math.ceil((now.getMonth() + 1) / 3);
}

function setupDashboard() {
  const btn = document.getElementById('dash-refresh-btn');
  if (btn) btn.addEventListener('click', refreshDashboard);
}

async function refreshDashboard() {
  const now     = new Date();
  const year    = now.getFullYear();
  const quarter = currentQuarter();
  const qLabel  = `Q${quarter} ${year}`;
  const qSub    = `${QUARTER_MONTH_NAMES[quarter-1][0]} – ${QUARTER_MONTH_NAMES[quarter-1][1]} ${year}`;

  document.getElementById('dash-quarter-label').textContent  = qLabel;
  document.getElementById('dash-quarter-sub').textContent    = qSub;
  document.getElementById('dash-missing-quarter').textContent = qLabel;

  const btn = document.getElementById('dash-refresh-btn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Loading…'; }

  const result = await window.electronAPI.getDashboardData({
    year,
    quarter,
    userCategoryMappings: getCleanCategoryMappings(),
  });

  if (btn) { btn.disabled = false; btn.innerHTML = '↻ Refresh'; }
  if (!result.success) { toast(`Dashboard error: ${result.error}`, 'error'); return; }

  const { assets, ytdIncome, trackerAccounts, quarterlyTaxEstimate } = result.data;

  // Keep state in sync if we got fresh asset data
  if (assets && assets.length) {
    state.lmAssets = assets;
    document.getElementById('api-label').textContent = `Connected · ${assets.length} accounts`;
  }

  renderDashboardBalances(assets || []);
  renderDashboardMissing(trackerAccounts || [], qLabel);
  renderDashboardTaxEstimate(quarterlyTaxEstimate, ytdIncome || 0, year, quarter);
}

function renderDashboardBalances(assets) {
  const el      = document.getElementById('dash-balances');
  const countEl = document.getElementById('dash-balance-count');
  if (!assets.length) {
    if (countEl) countEl.textContent = '';
    el.innerHTML = `<div class="empty-state" style="padding:24px 0;">
      <div class="empty-icon">🔗</div>
      <p>Connect to LunchMoney in Settings to see live account balances.</p>
    </div>`;
    return;
  }

  if (countEl) countEl.textContent = `${assets.length} account${assets.length !== 1 ? 's' : ''}`;

  const typeIcon = {
    cash:'💳', credit:'💳', investment:'📈', loan:'🏦',
    'real estate':'🏠', vehicle:'🚗', cryptocurrency:'₿', other:'💰',
  };

  // Group by institution name for visual clarity
  const totalByCurrency = {};
  assets.forEach(a => {
    const cur = (a.currency || 'JMD').toUpperCase();
    totalByCurrency[cur] = (totalByCurrency[cur] || 0) + parseFloat(a.balance || 0);
  });

  el.innerHTML = assets.map((a, idx) => {
    const icon = typeIcon[(a.type_name || '').toLowerCase()] || '💰';
    const bal  = parseFloat(a.balance || 0);
    const isNeg = bal < 0;
    const cur  = (a.currency || 'JMD').toUpperCase();
    const asOf = a.balance_as_of || '';
    return `<div class="dash-balance-card" data-asset-idx="${idx}" style="cursor:pointer;" title="Click to view account summary">
      <div class="dash-balance-icon">${icon}</div>
      <div class="dash-balance-body">
        <div class="dash-balance-name" title="${escHtml(a.display_name || a.name)}">${escHtml(a.display_name || a.name)}${a.source === 'plaid' ? ' <span class="badge badge-blue" style="font-size:9px;vertical-align:middle;" title="Bank-synced via Plaid">🔄</span>' : ''}</div>
        <div class="dash-balance-inst">${escHtml(a.institution_name || a.type_name || '')}</div>
        <div class="dash-balance-amount ${isNeg ? 'amount-neg' : ''}">
          ${cur} ${fmtAmount(bal)}
        </div>
        ${asOf ? `<div class="dash-balance-date">as of ${escHtml(String(asOf).slice(0, 10))}</div>` : ''}
      </div>
    </div>`;
  }).join('');

  // Wire click → account summary view. Index-keyed: manual-asset ids and
  // Plaid-account ids are different namespaces and can collide numerically.
  el.querySelectorAll('.dash-balance-card[data-asset-idx]').forEach(card => {
    card.addEventListener('click', () => {
      const asset = assets[parseInt(card.dataset.assetIdx, 10)];
      if (asset) showAccountView(asset);
    });
  });
}

function renderDashboardMissing(trackerAccounts, qLabel) {
  const el = document.getElementById('dash-missing');

  // Filter out accounts the user has excluded from the coverage tracker
  const excluded = getCoverageExcluded();
  const activeAccounts = trackerAccounts.filter(a => !excluded.has(a.id));

  if (!activeAccounts.length) {
    el.innerHTML = `<div style="color:var(--text-muted);font-size:13px;padding:4px 0;">
      No uploaded accounts tracked yet. Upload statements to start tracking coverage.
    </div>`;
    return;
  }

  const withMissing    = activeAccounts.filter(a => a.quarterMissing.length > 0);
  const withoutMissing = activeAccounts.filter(a => a.quarterMissing.length === 0);
  const hiddenCount    = trackerAccounts.length - activeAccounts.length;

  if (!withMissing.length) {
    const hiddenNote = hiddenCount > 0
      ? `<span style="font-size:11px;color:var(--text-muted);margin-left:6px;">(${hiddenCount} excluded)</span>`
      : '';
    el.innerHTML = `<div style="display:flex;align-items:center;gap:10px;color:var(--accent2);font-size:13px;padding:4px 0;">
      <span style="font-size:20px;">✓</span>
      <span>All ${activeAccounts.length} tracked account${activeAccounts.length !== 1 ? 's' : ''} have statements for ${qLabel}.${hiddenNote}</span>
    </div>`;
    return;
  }

  const warningRows = withMissing.map(acc => {
    const months = acc.quarterMissing.map(m => m.label).join(', ');
    return `<div class="dash-missing-row dash-missing-warn">
      <span class="dash-missing-status warn">⚠</span>
      <span class="dash-missing-name">${escHtml(acc.institution)} · ${escHtml(acc.account_name)}</span>
      <span class="dash-missing-detail">Missing: ${escHtml(months)}</span>
    </div>`;
  }).join('');

  const okRows = withoutMissing.map(acc =>
    `<div class="dash-missing-row">
      <span class="dash-missing-status ok">✓</span>
      <span class="dash-missing-name">${escHtml(acc.institution)} · ${escHtml(acc.account_name)}</span>
      <span class="dash-missing-detail">All months covered for ${qLabel}</span>
    </div>`
  ).join('');

  const hiddenRow = hiddenCount > 0
    ? `<div style="font-size:11px;color:var(--text-muted);padding:6px 0 2px;">${hiddenCount} account${hiddenCount!==1?'s':''} excluded from tracker — manage in Coverage Tracker view.</div>`
    : '';

  el.innerHTML = warningRows + okRows + hiddenRow;
}

function renderDashboardTaxEstimate(estimate, ytdIncome, year, quarter) {
  const el  = document.getElementById('dash-tax');
  const fmt = v => `$${Number(v || 0).toLocaleString('en-JM', { minimumFractionDigits: 2 })}`;
  const dueDate = `${QUARTER_DUE_DATES[quarter-1]}, ${year}`;

  if (!estimate) {
    el.innerHTML = `<div style="color:var(--text-muted);font-size:13px;padding:4px 0;">
      ${state.connected
        ? 'No income transactions found in LunchMoney for this year yet.'
        : 'Connect to LunchMoney in Settings to see quarterly tax estimates.'}
    </div>`;
    return;
  }

  if (estimate.annualEstimate === 0) {
    el.innerHTML = `<div style="color:var(--text-muted);font-size:13px;padding:4px 0;">
      No income found for ${year} yet — estimates will appear once income transactions are present in LunchMoney.
    </div>`;
    return;
  }

  const contribTotal = estimate.nis + estimate.nht + estimate.edTax;
  const expenseNote  = (estimate.annualExpenseEstimate || 0) > 0
    ? `Projected expenses: <strong style="color:var(--text);">${fmt(estimate.annualExpenseEstimate)}</strong> (actual expenses applied)`
    : 'Based on classified YTD income &amp; actual expenses';

  el.innerHTML = `
    <div style="font-size:12px;color:var(--text-muted);margin-bottom:14px;line-height:1.6;">
      Based on <strong style="color:var(--text);">${fmt(ytdIncome)} YTD income</strong>
      (${estimate.monthsElapsed.toFixed(1)} months elapsed) · Projected annual: <strong style="color:var(--text);">${fmt(estimate.annualEstimate)}</strong>
      · ${expenseNote} · Amounts in JMD
    </div>
    <div class="grid-3" style="margin-bottom:16px;">
      <div class="stat-card">
        <div class="stat-label">Q${escHtml(quarter)} Total Due</div>
        <div class="stat-value" style="color:var(--warn);">${fmt(estimate.total)}</div>
        <div class="stat-sub">Due ${escHtml(dueDate)}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Income Tax</div>
        <div class="stat-value" style="font-size:18px;">${fmt(estimate.incomeTax)}</div>
        <div class="stat-sub">25% / 30% rate</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">NIS + NHT + Ed Tax</div>
        <div class="stat-value" style="font-size:18px;">${fmt(contribTotal)}</div>
        <div class="stat-sub">Contributions</div>
      </div>
    </div>
    <div style="display:flex;gap:20px;flex-wrap:wrap;font-size:13px;margin-bottom:12px;">
      <div><span style="color:var(--text-muted);">NIS (6%): </span><strong>${fmt(estimate.nis)}</strong></div>
      <div><span style="color:var(--text-muted);">NHT (3%): </span><strong>${fmt(estimate.nht)}</strong></div>
      <div><span style="color:var(--text-muted);">Education Tax (2.25%): </span><strong>${fmt(estimate.edTax)}</strong></div>
      <div><span style="color:var(--text-muted);">Income Tax: </span><strong>${fmt(estimate.incomeTax)}</strong></div>
    </div>
    <div style="font-size:11px;color:var(--text-muted);">
      ⚠ Quarterly installments are due March 15, June 15, September 15, and December 15.
      Go to <em>S04 Tax Return</em> for a full annual estimate. Consult TAJ for official guidance.
    </div>
  `;
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function fmtAmount(v) {
  if (v == null) return '—';
  return Number(v).toLocaleString('en-JM', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function escHtml(s)  { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function escAttr(s)  { return String(s||'').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function today()     { return getAppNow(); }   // timezone-aware (not UTC)

/**
 * Formats a SQLite-stored UTC timestamp (e.g. "2024-01-15 14:30:00" or
 * "2024-01-15T14:30:00") into the user's configured local timezone.
 * Returns "YYYY-MM-DD HH:MM" in local time so past records are also corrected.
 */
function fmtUploadTime(utcStr) {
  if (!utcStr) return '—';
  // SQLite datetime('now') produces "YYYY-MM-DD HH:MM:SS" with no tz suffix.
  // Replace the space separator and append Z so Date() treats it as UTC.
  const iso = utcStr.trim().replace(' ', 'T').replace(/(\.\d+)?$/, 'Z');
  const d   = new Date(iso);
  if (isNaN(d)) return utcStr.slice(0, 16).replace('T', ' ');

  const tz = getAppTimezone();
  const resolved = tz === 'system' ? getSystemTimezone() : tz;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: resolved,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(d);
    const get = t => parts.find(p => p.type === t)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  } catch {
    return utcStr.slice(0, 16).replace('T', ' ');
  }
}

function toast(message, type = 'info', duration = 4000) {
  const el = document.createElement('div');
  el.className   = `toast ${type}`;
  el.textContent = message;
  document.getElementById('toast-container').appendChild(el);
  setTimeout(() => el.remove(), duration);
}

// ═══════════════════════════════════════════════════════════════════════════════
//  ACCOUNT SUMMARY VIEW
// ═══════════════════════════════════════════════════════════════════════════════

// ─── Payee Detection + Suggestion (renderer-side mirror of src/payee-detect.js) ─

const PAYEE_LEADING_PREFIXES = [
  /^Point\s+Of\s+Sale\s+Withdrawal\s+/i,
  /^ATM\s+Withdrawal\s+/i,
  /^IAT\s+(Deposit|Withdrawal)\s+/i,
  /^External\s+(Deposit|Withdrawal)\s+/i,
  /^(Deposit|Withdrawal)\s+Digital\s+Transfer\s+(from|to)\s+\S+\s+(SAV|CK|CHK)\s*/i,
  /^(Deposit|Withdrawal)\s+/i,
  /^FX\s+International\s+Fee\s+Non\s+US\s+Funds\s*/i,
  /^Credit\s+Interest\s*/i,
  /^Service\s+Charge\s*/i,
  /^Excessive\s+Transaction\s+Fee\s*/i,
  /^ACH\s+/i,
  /^WIRE\s+/i,
  /^MercuryACH\s+.*?\s+From\s+/i,
  /\s+via\s+mercury\.com\s*$/i,
];

const PAYEE_TRAILING_NOISE = [
  /\b[A-Z]{2}\s+[A-Z]{2}\s*$/,
  /\b(Kingston|St\.?\s*Andrew|St\.?\s*James|Montego\s*Bay|Portmore|Spanish\s*Town|Liguanea|Barbican|Manor\s*Park|Half\s*Way\s*Tree|Cross\s*Roads|New\s*Kingston|Mona)\s*\d*\s*(JM|Jamaica)?\s*$/i,
  /\s*\b\d{3}-\d{3}-\d{4}\b\s*/g,
  /\s+(JM|Jamaica|CA|US|GB|UK)\s*$/i,
];

const PAYEE_ACRONYMS = new Set(['ATM','BNS','NCB','JN','ACH','FX','IAT','NHT','NIS','TAJ',
  'KFC','BMW','LLC','INC','LTD','PLC','CO']);

function payeeTitleCase(str) {
  return str.replace(/\S+/g, w => {
    if (PAYEE_ACRONYMS.has(w.toUpperCase())) return w.toUpperCase();
    if (/^\d/.test(w)) return w;
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  });
}

function isRawBankText(str) {
  if (!str || str.length < 4) return false;
  const letters = str.replace(/[^a-zA-Z]/g, '');
  if (letters.length > 4 && str.replace(/[^A-Z]/g, '').length / letters.length > 0.7) return true;
  if (/^(Point\s+Of\s+Sale|ATM\s+Withdrawal|IAT\s+(Deposit|Withdrawal)|External\s+(Deposit|Withdrawal)|ACH\s+|WIRE\s+|FX\s+International|Deposit\s+Digital|Withdrawal\s+Digital|Credit\s+Interest|Service\s+Charge|Excessive\s+Transaction)/i.test(str)) return true;
  if (/\b\d{3}-\d{3}-\d{4}\b/.test(str)) return true;
  if (/\b[A-Z]{2}\s+[A-Z]{2}\s*$/.test(str)) return true;
  return false;
}

function needsPayeeCleanup(tx) {
  const payee = (tx.payee || '').trim();
  const orig  = (tx.original_name || '').trim();
  if (!payee) return true;
  if (payee === orig && isRawBankText(payee)) return true;
  return false;
}

function suggestPayee(tx) {
  let name = (tx.original_name || tx.payee || '').trim();
  if (!name) return '';
  for (const re of PAYEE_LEADING_PREFIXES) name = name.replace(re, '').trim();
  name = name.replace(/\d[\d,]*\.?\d*\s*(JMD|USD|GBP|EUR)?\s*\*?\s*/gi, ' ').trim();
  name = name.replace(/\*\s*(BNS|NCB|JN|RBC|CIBC|JMMB|SCOTIABANK)\s*/gi, ' ').trim();
  for (const re of PAYEE_TRAILING_NOISE) name = name.replace(re, '').trim();
  name = name.replace(/\s{2,}/g, ' ').trim();
  if (!name || name.length < 2) return '';
  return payeeTitleCase(name);
}

// ─── Payee Cleanup UI ─────────────────────────────────────────────────────────

function renderPayeeCleanup(txs) {
  const card      = document.getElementById('payee-cleanup-card');
  const body      = document.getElementById('payee-cleanup-body');
  const countBadge = document.getElementById('payee-cleanup-count');
  const applyBtn  = document.getElementById('payee-apply-btn');
  const selAllBtn = document.getElementById('payee-select-all-btn');

  if (!card || !body) return;

  const candidates = txs
    .filter(needsPayeeCleanup)
    .map(tx => ({ tx, suggested: suggestPayee(tx) }))
    .filter(c => c.suggested); // only show if we have a useful suggestion

  if (!candidates.length) {
    card.style.display = 'none';
    return;
  }

  card.style.display = '';
  if (countBadge) { countBadge.textContent = `${candidates.length} to review`; countBadge.style.display = ''; }

  // Build table rows — each row has a checkbox, date, original name, and editable suggestion
  body.innerHTML = `
    <div style="overflow-x:auto;">
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="color:var(--text-muted);border-bottom:1px solid var(--border);">
            <th style="padding:6px 8px;width:32px;"></th>
            <th style="padding:6px 8px;white-space:nowrap;">Date</th>
            <th style="padding:6px 8px;">Current / Original Name</th>
            <th style="padding:6px 8px;">Suggested Payee</th>
          </tr>
        </thead>
        <tbody>
          ${candidates.map((c, i) => `
            <tr class="payee-cleanup-row" data-idx="${i}" data-txid="${c.tx.id}"
                style="border-bottom:1px solid var(--border);">
              <td style="padding:6px 8px;text-align:center;">
                <input type="checkbox" class="payee-row-cb" data-idx="${i}" checked />
              </td>
              <td style="padding:6px 8px;white-space:nowrap;color:var(--text-muted);">${escHtml(c.tx.date || '')}</td>
              <td style="padding:6px 8px;max-width:280px;">
                <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(c.tx.original_name || c.tx.payee || '')}">
                  ${escHtml(c.tx.payee || c.tx.original_name || '—')}
                </div>
              </td>
              <td style="padding:4px 8px;">
                <input type="text" class="payee-suggestion-input" data-idx="${i}"
                  value="${escHtml(c.suggested)}"
                  style="width:100%;min-width:160px;background:var(--surface2);border:1px solid var(--border);border-radius:4px;padding:4px 6px;color:var(--text);font-size:12px;" />
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;

  // Store candidates on the card element for use during apply
  card._candidates = candidates;

  // Update apply button state based on checkbox state
  function updateApplyBtn() {
    const anyChecked = body.querySelectorAll('.payee-row-cb:checked').length > 0;
    if (applyBtn) applyBtn.disabled = !anyChecked;
  }
  body.addEventListener('change', e => { if (e.target.classList.contains('payee-row-cb')) updateApplyBtn(); });
  updateApplyBtn();

  // Select all / deselect all toggle
  if (selAllBtn) {
    selAllBtn._allSelected = true;
    selAllBtn.addEventListener('click', () => {
      selAllBtn._allSelected = !selAllBtn._allSelected;
      body.querySelectorAll('.payee-row-cb').forEach(cb => { cb.checked = selAllBtn._allSelected; });
      selAllBtn.textContent = selAllBtn._allSelected ? 'Deselect All' : 'Select All';
      updateApplyBtn();
    });
    selAllBtn.textContent = 'Deselect All'; // all start checked
    selAllBtn._allSelected = true;
  }

  // Apply button
  if (applyBtn) {
    // Remove old listener by replacing the button node
    const fresh = applyBtn.cloneNode(true);
    applyBtn.replaceWith(fresh);
    fresh.addEventListener('click', () => applyPayeeUpdates(card, body, fresh, countBadge));
  }
}

async function applyPayeeUpdates(card, body, applyBtn, countBadge) {
  if (!state.connected) { toast('Not connected to LunchMoney', 'error'); return; }

  const candidates = card._candidates || [];
  const updates = [];

  body.querySelectorAll('.payee-row-cb:checked').forEach(cb => {
    const idx     = parseInt(cb.dataset.idx);
    const input   = body.querySelector(`.payee-suggestion-input[data-idx="${idx}"]`);
    const row     = body.querySelector(`.payee-cleanup-row[data-idx="${idx}"]`);
    const txId    = parseInt(row?.dataset.txid);
    const payee   = input?.value.trim();
    if (txId && payee) updates.push({ id: txId, payee });
  });

  if (!updates.length) { toast('No transactions selected', 'info'); return; }

  applyBtn.disabled = true;
  applyBtn.innerHTML = `<span class="spinner"></span> Updating ${updates.length}…`;

  let res;
  try {
    res = await window.electronAPI.updatePayeeBatch({ updates });
  } catch (err) {
    toast(`Update failed: ${err.message || err}`, 'error');
    return;
  } finally {
    applyBtn.disabled = false;
    applyBtn.innerHTML = 'Apply Selected';
  }

  if (!res.success) { toast(`Update failed: ${res.error}`, 'error'); return; }

  const { updated, errors } = res.data;
  if (errors.length) toast(`Updated ${updated}, ${errors.length} error(s)`, 'warn');
  else               toast(`✓ Updated ${updated} payee${updated !== 1 ? 's' : ''} in LunchMoney`, 'success');

  // Reload the account view to reflect the changes
  if (state._accountViewAsset) loadAccountSummary(state._accountViewAsset);
}

const COLLAPSED_SECTIONS_KEY = 'mitax_collapsed_sections';

function getCollapsedSections() {
  try { return JSON.parse(localStorage.getItem(COLLAPSED_SECTIONS_KEY) || '{}'); }
  catch { return {}; }
}

function setSectionCollapsed(key, collapsed) {
  const map = getCollapsedSections();
  if (collapsed) map[key] = true; else delete map[key];
  localStorage.setItem(COLLAPSED_SECTIONS_KEY, JSON.stringify(map));
}

/** Wire a card section's toggle/chevron/body trio into a collapse/expand control, persisted per section key. */
function wireCollapsible(key, toggleId, chevronId, bodyId) {
  const toggle = document.getElementById(toggleId);
  const chevron = document.getElementById(chevronId);
  const body = document.getElementById(bodyId);
  if (!toggle || !chevron || !body) return;

  const collapsed = !!getCollapsedSections()[key];
  body.style.display = collapsed ? 'none' : '';
  chevron.classList.toggle('collapsed', collapsed);

  toggle.addEventListener('click', () => {
    const nowCollapsed = body.style.display !== 'none';
    body.style.display = nowCollapsed ? 'none' : '';
    chevron.classList.toggle('collapsed', nowCollapsed);
    setSectionCollapsed(key, nowCollapsed);
  });
}

/** Wire up the static controls on the account summary view (back btn, year change). */
function setupAccountView() {
  wireCollapsible('accountTxList', 'account-tx-toggle', 'account-tx-chevron', 'account-tx-body');
  wireCollapsible('payeeCleanup', 'payee-cleanup-toggle', 'payee-cleanup-chevron', 'payee-cleanup-content');

  document.getElementById('account-back-btn').addEventListener('click', () => {
    navigateTo('dashboard');
  });
  document.getElementById('account-refresh-btn').addEventListener('click', () => {
    const asset = state._accountViewAsset;
    if (asset) loadAccountSummary(asset);
  });
  document.getElementById('account-year-select').addEventListener('change', () => {
    const asset = state._accountViewAsset;
    if (asset) loadAccountSummary(asset);
  });
  document.getElementById('account-reconcile-btn').addEventListener('click', startReconcile);

  // Reconcile modal close
  document.getElementById('reconcile-close-btn').addEventListener('click', () => {
    document.getElementById('reconcile-modal').classList.remove('open');
  });
  document.getElementById('reconcile-modal').addEventListener('click', (e) => {
    if (e.target.id === 'reconcile-modal') e.target.classList.remove('open');
  });
}

// ─── Reconcile from statement ───────────────────────────────────────────────

async function startReconcile() {
  const asset = state._accountViewAsset;
  if (!asset)         { toast('No account selected', 'error'); return; }
  if (!state.connected)  { toast('Not connected to LunchMoney', 'error'); return; }

  const fileResult = await window.electronAPI.openFileDialog();
  if (!fileResult || !fileResult.length) return;
  const filePath = Array.isArray(fileResult) ? fileResult[0] : fileResult;

  const year = parseInt(document.getElementById('account-year-select').value);
  const body = document.getElementById('reconcile-body');
  const applyBtn = document.getElementById('reconcile-apply-btn');
  applyBtn.disabled = true;

  body.innerHTML = '<div style="padding:20px;color:var(--text-muted);"><span class="spinner"></span> Parsing statement and comparing with LunchMoney…</div>';
  const errBox = document.getElementById('reconcile-apply-errors');
  if (errBox) { errBox.style.display = 'none'; errBox.innerHTML = ''; }
  document.getElementById('reconcile-modal').classList.add('open');

  let res;
  try {
    res = await window.electronAPI.reconcileStatement({ ...accountRefParams(asset), filePath, year });
  } catch (err) {
    body.innerHTML = `<div style="padding:20px;color:var(--warn);">Error: ${escHtml(err.message || String(err))}</div>`;
    return;
  }

  if (!res.success) {
    body.innerHTML = `<div style="padding:20px;color:var(--warn);">Error: ${escHtml(res.error)}</div>`;
    return;
  }

  const { signMismatches, phantomBalances, suspectedPhantoms = [], missingInLM = [], statement = null, warning } = res.data;

  const cur = (asset.currency || 'JMD').toUpperCase();
  // Missing rows can be uploaded straight from this modal — but only into
  // manually-managed assets (the API can't insert into Plaid-synced accounts).
  const canUploadMissing = asset.source !== 'plaid';

  // Banner shown above results: a period-mismatch warning, or an all-clear only
  // when there is genuinely nothing outstanding (including nothing missing).
  const warnHtml = warning
    ? `<div style="padding:10px 12px;margin-bottom:10px;border:1px solid var(--warn,#d29922);border-radius:6px;background:rgba(210,153,34,0.10);font-size:12px;">⚠ ${escHtml(warning)}</div>`
    : '';

  if (!signMismatches.length && !phantomBalances.length && !suspectedPhantoms.length && !missingInLM.length) {
    body.innerHTML = warnHtml + '<div style="padding:20px;color:var(--text-muted);">All statement transactions were found in LunchMoney with matching signs — nothing to fix.</div>';
    return;
  }

  let html = warnHtml;

  if (missingInLM.length) {
    const shown = missingInLM.slice(0, 200);
    html += `
      <div style="margin-bottom:16px;">
        <div style="font-weight:600;font-size:13px;margin-bottom:4px;">
          ⬆ On statement but not in LunchMoney <span class="badge badge-yellow">${missingInLM.length}</span>
          ${canUploadMissing ? `
          <label style="font-weight:400;font-size:11px;margin-left:12px;cursor:pointer;">
            <input type="checkbox" id="reconcile-missing-all" checked> Select all
          </label>` : ''}
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-bottom:8px;">
          ${canUploadMissing
            ? 'Select rows to upload them into this account when you apply. Untick anything you can see in LunchMoney under a different account — uploading those would create duplicates.'
            : 'This is a bank-synced account — transactions arrive via sync and cannot be uploaded here.'}
        </div>
        <div style="max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;">
          <table style="width:100%;font-size:12px;border-collapse:collapse;">
            <thead><tr style="background:var(--surface2);position:sticky;top:0;">
              ${canUploadMissing ? '<th style="padding:6px;width:30px;"></th>' : ''}
              <th style="padding:6px;text-align:left;">Date</th>
              <th style="padding:6px;text-align:left;">Payee</th>
              <th style="padding:6px;text-align:right;">Amount</th>
            </tr></thead>
            <tbody>${shown.map((m, i) => `
              <tr>
                ${canUploadMissing ? `<td style="padding:4px 6px;"><input type="checkbox" class="reconcile-missing-cb" data-idx="${i}" checked></td>` : ''}
                <td style="padding:4px 6px;">${escHtml(m.date || '')}</td>
                <td style="padding:4px 6px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(m.payee || '')}</td>
                <td style="padding:4px 6px;text-align:right;">${cur} ${Number(m.amount).toLocaleString('en', {minimumFractionDigits:2})}</td>
              </tr>
            `).join('')}</tbody>
          </table>
        </div>
        ${missingInLM.length > shown.length
          ? `<div style="font-size:11px;color:var(--warn);margin-top:4px;">Only the first ${shown.length} rows are shown/selectable — use Import Statements for the full set.</div>`
          : ''}
      </div>`;
  }

  if (signMismatches.length) {
    html += `
      <div style="margin-bottom:16px;">
        <div style="font-weight:600;font-size:13px;margin-bottom:8px;">
          ⇄ Sign Mismatches <span class="badge badge-yellow">${signMismatches.length}</span>
          <label style="font-weight:400;font-size:11px;margin-left:12px;cursor:pointer;">
            <input type="checkbox" id="reconcile-flip-all" checked> Select all
          </label>
        </div>
        <div style="max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;">
          <table style="width:100%;font-size:12px;border-collapse:collapse;">
            <thead><tr style="background:var(--surface2);position:sticky;top:0;">
              <th style="padding:6px;width:30px;"></th>
              <th style="padding:6px;text-align:left;">Date</th>
              <th style="padding:6px;text-align:left;">Payee</th>
              <th style="padding:6px;text-align:right;">LM Amount</th>
              <th style="padding:6px;text-align:right;">Correct</th>
            </tr></thead>
            <tbody>${signMismatches.map(m => `
              <tr>
                <td style="padding:4px 6px;"><input type="checkbox" class="reconcile-flip-cb" data-lm-id="${m.lmId}" checked></td>
                <td style="padding:4px 6px;">${escHtml(m.date)}</td>
                <td style="padding:4px 6px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(m.payee)}</td>
                <td style="padding:4px 6px;text-align:right;color:var(--warn);">${cur} ${Number(m.lmAmount).toLocaleString('en', {minimumFractionDigits:2})}</td>
                <td style="padding:4px 6px;text-align:right;color:var(--accent2);">${cur} ${Number(m.parsedAmount).toLocaleString('en', {minimumFractionDigits:2})}</td>
              </tr>
            `).join('')}</tbody>
          </table>
        </div>
      </div>`;
  }

  if (phantomBalances.length) {
    html += `
      <div style="margin-bottom:16px;">
        <div style="font-weight:600;font-size:13px;margin-bottom:8px;">
          🗑 Phantom Balance Entries <span class="badge badge-red">${phantomBalances.length}</span>
          <label style="font-weight:400;font-size:11px;margin-left:12px;cursor:pointer;">
            <input type="checkbox" id="reconcile-delete-all" checked> Select all
          </label>
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-bottom:6px;">
          These entries match "Beginning Balance" / "Balance Forward" patterns — they are not real transactions.
        </div>
        <div style="max-height:150px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;">
          <table style="width:100%;font-size:12px;border-collapse:collapse;">
            <thead><tr style="background:var(--surface2);position:sticky;top:0;">
              <th style="padding:6px;width:30px;"></th>
              <th style="padding:6px;text-align:left;">Date</th>
              <th style="padding:6px;text-align:left;">Payee</th>
              <th style="padding:6px;text-align:right;">Amount</th>
            </tr></thead>
            <tbody>${phantomBalances.map(p => `
              <tr>
                <td style="padding:4px 6px;"><input type="checkbox" class="reconcile-delete-cb" data-lm-id="${p.lmId}" checked></td>
                <td style="padding:4px 6px;">${escHtml(p.date)}</td>
                <td style="padding:4px 6px;">${escHtml(p.payee)}</td>
                <td style="padding:4px 6px;text-align:right;">${cur} ${Number(p.amount).toLocaleString('en', {minimumFractionDigits:2})}</td>
              </tr>
            `).join('')}</tbody>
          </table>
        </div>
      </div>`;
  }

  if (suspectedPhantoms.length) {
    html += `
      <div style="margin-bottom:16px;">
        <div style="font-weight:600;font-size:13px;margin-bottom:8px;">
          ⚠ Suspected Phantom Balances <span class="badge badge-yellow">${suspectedPhantoms.length}</span>
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-bottom:6px;">
          These match a balance-line payee pattern but were <strong>not</strong> confirmed against the parsed
          statement. Review each carefully before deleting — real transactions can share this wording.
          Left unchecked by default.
        </div>
        <div style="max-height:150px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;">
          <table style="width:100%;font-size:12px;border-collapse:collapse;">
            <thead><tr style="background:var(--surface2);position:sticky;top:0;">
              <th style="padding:6px;width:30px;"></th>
              <th style="padding:6px;text-align:left;">Date</th>
              <th style="padding:6px;text-align:left;">Payee</th>
              <th style="padding:6px;text-align:right;">Amount</th>
            </tr></thead>
            <tbody>${suspectedPhantoms.map(p => `
              <tr>
                <td style="padding:4px 6px;"><input type="checkbox" class="reconcile-suspected-cb" data-lm-id="${p.lmId}"></td>
                <td style="padding:4px 6px;">${escHtml(p.date)}</td>
                <td style="padding:4px 6px;">${escHtml(p.payee)}</td>
                <td style="padding:4px 6px;text-align:right;">${cur} ${Number(p.amount).toLocaleString('en', {minimumFractionDigits:2})}</td>
              </tr>
            `).join('')}</tbody>
          </table>
        </div>
      </div>`;
  }

  body.innerHTML = html;
  // Only enable Apply when something is actually actionable — an enabled
  // button over a purely informational list is a dead end ("Nothing selected").
  applyBtn.disabled = !body.querySelector(
    '.reconcile-flip-cb, .reconcile-delete-cb, .reconcile-suspected-cb, .reconcile-missing-cb'
  );

  // Select-all toggles
  const flipAll = document.getElementById('reconcile-flip-all');
  if (flipAll) flipAll.addEventListener('change', () => {
    body.querySelectorAll('.reconcile-flip-cb').forEach(cb => { cb.checked = flipAll.checked; });
  });
  const deleteAll = document.getElementById('reconcile-delete-all');
  if (deleteAll) deleteAll.addEventListener('change', () => {
    body.querySelectorAll('.reconcile-delete-cb').forEach(cb => { cb.checked = deleteAll.checked; });
  });
  const missingAll = document.getElementById('reconcile-missing-all');
  if (missingAll) missingAll.addEventListener('change', () => {
    body.querySelectorAll('.reconcile-missing-cb').forEach(cb => { cb.checked = missingAll.checked; });
  });

  // Apply handler (remove old listeners by replacing the button)
  const newApply = applyBtn.cloneNode(true);
  applyBtn.parentNode.replaceChild(newApply, applyBtn);
  newApply.addEventListener('click', async () => {
    const flipIds   = [...body.querySelectorAll('.reconcile-flip-cb:checked')].map(cb => parseInt(cb.dataset.lmId, 10));
    const deleteIds = [...body.querySelectorAll('.reconcile-delete-cb:checked, .reconcile-suspected-cb:checked')].map(cb => parseInt(cb.dataset.lmId, 10));
    const uploadRows = [...body.querySelectorAll('.reconcile-missing-cb:checked')]
      .map(cb => missingInLM[parseInt(cb.dataset.idx, 10)])
      .filter(Boolean);

    if (!flipIds.length && !deleteIds.length && !uploadRows.length) { toast('Nothing selected', 'error'); return; }

    const msg = [];
    if (uploadRows.length) msg.push(`upload ${uploadRows.length} missing transaction${uploadRows.length !== 1 ? 's' : ''} into "${asset.display_name || asset.name}"`);
    if (flipIds.length)    msg.push(`flip ${flipIds.length} sign${flipIds.length !== 1 ? 's' : ''}`);
    if (deleteIds.length)  msg.push(`delete ${deleteIds.length} phantom${deleteIds.length !== 1 ? 's' : ''}`);
    if (!confirm(`This will ${msg.join(' and ')} in LunchMoney. Proceed?`)) return;

    newApply.disabled    = true;
    newApply.textContent = 'Applying…';

    const parts = [];
    const errRows = [];
    let errorCount = 0;

    try {
      // ── Flips + phantom deletions ─────────────────────────────────────────
      if (flipIds.length || deleteIds.length) {
        let result;
        try {
          result = await window.electronAPI.applyReconciliation({ flipIds, deleteIds });
        } catch (err) {
          // The main process may have mutated some rows before failing — tell
          // the user to re-run reconcile (which safely recomputes) rather than
          // leaving a stuck "Applying…" button.
          toast(`Apply failed: ${err.message || err}. Re-run reconcile to see current state.`, 'error');
          return;
        }
        if (!result.success) { toast(`Error: ${result.error}`, 'error'); return; }
        const d = result.data;
        if (d.flipped)  parts.push(`${d.flipped} flipped`);
        if (d.deleted)  parts.push(`${d.deleted} deleted`);
        errorCount += d.errorCount || 0;
        errRows.push(
          ...d.failedDeletes.map(f => `Delete #${escHtml(String(f.id))}: ${escHtml(f.error || 'failed')}`),
          ...d.failedFlips.map(f => `Flip #${escHtml(String(f.id))}: ${escHtml(f.error || 'failed')}`),
          ...d.skipped.map(id => `Flip #${escHtml(String(id))}: not found in LunchMoney (skipped)`),
        );
      }

      // ── Upload missing statement rows into this asset ─────────────────────
      if (uploadRows.length) {
        const prefs = getPrefs();
        const upRes = await window.electronAPI.uploadTransactions({
          transactions: uploadRows.map(m => ({
            date: m.date, payee: m.payee, amount: m.amount,
            currency: m.currency || asset.currency, notes: m.notes || '', categoryId: null,
          })),
          assetId:        asset.id,
          skipDuplicates: prefs.skipDuplicates,
          applyRules:     prefs.applyRules,
        });

        const up = (upRes.success && upRes.data) ? upRes.data : null;
        const uploaded = up ? (up.uploaded || 0) : 0;
        if (uploaded) parts.push(`${uploaded} uploaded`);
        const upErrors = up ? (up.errors || []).filter(Boolean) : [upRes.error || 'upload failed'];
        if (!uploaded && !upErrors.length) parts.push('0 uploaded (all duplicates?)');
        errorCount += upErrors.length;
        errRows.push(...upErrors.map(e => `Upload: ${escHtml(String(e))}`));

        // Record it in upload history like a normal import
        if (statement) {
          try {
            await window.electronAPI.saveUpload({
              institution: statement.institution,
              accountName: statement.accountName,
              accountType: statement.accountType,
              currency:    statement.currency,
              lmAssetId:   asset.id,
              filename:    statement.filename,
              period:      statement.period,
              txCount:     uploadRows.length,
              lmIds:       uploaded ? up.ids : null,
              status:      uploaded ? 'uploaded' : 'failed',
              notes:       `Uploaded via Reconcile.${upErrors.length ? `\n${upErrors.join('; ')}` : ''}`,
            });
            refreshHistory();
            refreshTracker();
          } catch { /* history record is best-effort */ }
        }
      }
    } finally {
      newApply.disabled    = false;
      newApply.textContent = 'Apply Selected Fixes';
    }

    toast(parts.join(', ') || 'Done', errorCount ? 'error' : 'success');

    if (errorCount) {
      // Keep the modal open and list exactly which rows failed (esp. deletes).
      const errBox = document.getElementById('reconcile-apply-errors');
      if (errBox) {
        errBox.innerHTML = `<strong>${errorCount} operation(s) failed:</strong><ul>${errRows.map(r => `<li>${r}</li>`).join('')}</ul>`;
        errBox.style.display = 'block';
      }
      if (state._accountViewAsset) loadAccountSummary(state._accountViewAsset);
    } else {
      document.getElementById('reconcile-modal').classList.remove('open');
      if (state._accountViewAsset) loadAccountSummary(state._accountViewAsset);
    }
  });
}

/** Navigate to the account view for a given LunchMoney asset object. */
function showAccountView(asset) {
  state._accountViewAsset = asset;

  // Populate year selector (current year back to oldest or 5 years)
  const sel = document.getElementById('account-year-select');
  const cur = new Date().getFullYear();
  sel.innerHTML = '';
  for (let y = cur; y >= cur - 6; y--) {
    const opt = document.createElement('option');
    opt.value = y; opt.textContent = y;
    if (y === cur) opt.selected = true;
    sel.appendChild(opt);
  }

  // Update header
  document.getElementById('account-view-name').textContent =
    asset.display_name || asset.name || 'Account';
  document.getElementById('account-view-meta').textContent =
    [asset.institution_name, asset.type_name, (asset.currency || '').toUpperCase(),
     asset.source === 'plaid' ? '🔄 bank-synced' : null]
      .filter(Boolean).join(' · ');

  navigateTo('account');
  loadAccountSummary(asset);
}

/** Fetch transactions for the selected year and render the account summary. */
async function loadAccountSummary(asset) {
  const year    = parseInt(document.getElementById('account-year-select').value);
  const statsEl = document.getElementById('account-summary-stats');
  const monthEl = document.getElementById('account-monthly-wrap');
  const txEl    = document.getElementById('account-tx-list');
  const cntEl   = document.getElementById('account-tx-count');

  statsEl.innerHTML = monthEl.innerHTML = txEl.innerHTML = '';
  monthEl.innerHTML = `<div style="color:var(--text-muted);font-size:13px;padding:12px 0;"><span class="spinner"></span> Loading ${year} transactions…</div>`;

  if (!state.connected) {
    monthEl.innerHTML = `<div class="empty-state"><p>Connect to LunchMoney in Settings to view account data.</p></div>`;
    return;
  }

  const res = await window.electronAPI.getAccountTransactions({
    ...accountRefParams(asset),
    year,
  });

  if (!res.success) {
    monthEl.innerHTML = `<div style="color:var(--warn);padding:12px 0;">Error: ${escHtml(res.error)}</div>`;
    return;
  }

  const txs = res.data || [];
  renderAccountSummary(asset, year, txs, res.yearsWithData || null);
}

function renderAccountSummary(asset, year, txs, yearsWithData = null) {
  const fmt     = v => `$${Number(v || 0).toLocaleString('en-JM', { minimumFractionDigits: 2 })}`;
  const cur     = (asset.currency || 'JMD').toUpperCase();
  const MONTHS  = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const now     = new Date();

  // Build per-month buckets
  const months = Array.from({ length: 12 }, (_, i) => ({
    label: MONTHS[i], idx: i,
    income: 0, expenses: 0, count: 0,
    isFuture: new Date(year, i, 1) > now,
  }));

  txs.forEach(tx => {
    const m = parseInt((tx.date || '').slice(5, 7), 10) - 1;
    if (m < 0 || m > 11) return;
    const amount = resolveTxAmount(tx);
    months[m].count++;
    if (amount > 0)  months[m].income   += amount;
    else             months[m].expenses += Math.abs(amount);
  });

  // Summary stats
  const totalIncome   = months.reduce((s, m) => s + m.income, 0);
  const totalExpenses = months.reduce((s, m) => s + m.expenses, 0);
  const net           = totalIncome - totalExpenses;
  const statsEl       = document.getElementById('account-summary-stats');
  statsEl.innerHTML   = `
    <div class="stat-card">
      <div class="stat-label">Total Income (${year})</div>
      <div class="stat-value" style="font-size:18px;color:var(--accent2);">${fmt(totalIncome)}</div>
      <div class="stat-sub">${cur}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Total Expenses (${year})</div>
      <div class="stat-value" style="font-size:18px;color:var(--warn);">${fmt(totalExpenses)}</div>
      <div class="stat-sub">${cur}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Net (${year})</div>
      <div class="stat-value" style="font-size:18px;color:${net >= 0 ? 'var(--accent2)' : 'var(--warn)'};">${fmt(net)}</div>
      <div class="stat-sub">${txs.length} transactions</div>
    </div>
  `;

  // Monthly breakdown table
  const maxBar = Math.max(...months.map(m => m.income + m.expenses), 1);
  const monthEl = document.getElementById('account-monthly-wrap');
  if (!txs.length) {
    // Distinguish "this account is empty" from "this account HAS data, just
    // not in the selected year" — the latter is the signature of statements
    // uploaded with wrong transaction years (old parsers defaulted the year
    // when a statement's period header didn't parse).
    const yearEntries = Object.entries(yearsWithData || {}).sort((a, b) => b[0].localeCompare(a[0]));
    const yearsHint = yearEntries.length
      ? `<div style="max-width:520px;margin:10px auto 0;padding:10px 12px;border:1px solid var(--warn,#d29922);border-radius:6px;background:rgba(210,153,34,0.10);font-size:12px;text-align:left;">
           ⚠ This account is <strong>not empty</strong> — LunchMoney has transactions for it in:
           ${yearEntries.map(([y, n]) => `<strong>${escHtml(y)}</strong> (${n})`).join(', ')}.
           If those should belong to ${year}, the statement was uploaded with wrong transaction dates —
           switch the year selector to check, and re-import the statement to correct it.
         </div>`
      : '';
    monthEl.innerHTML = `<div class="empty-state" style="padding:24px 0;"><div class="empty-icon">📭</div><p>No transactions found for ${year}.</p>${yearsHint}</div>`;
  } else {
    monthEl.innerHTML = `
      <table class="acct-monthly-table">
        <thead>
          <tr>
            <th>Month</th>
            <th class="num">Income</th>
            <th class="num">Expenses</th>
            <th class="num">Net</th>
            <th class="num"># Txns</th>
          </tr>
        </thead>
        <tbody>
          ${months.map(m => {
            if (m.isFuture && m.count === 0) return '';
            const netM = m.income - m.expenses;
            const barW = Math.round(((m.income + m.expenses) / maxBar) * 100);
            return `
              <tr>
                <td>
                  <div>${m.label}</div>
                  <div class="acct-month-bar" style="width:${barW}%;background:${netM >= 0 ? 'var(--accent2)' : 'var(--warn)'};"></div>
                </td>
                <td class="num pos">${m.income  > 0 ? fmt(m.income)  : '—'}</td>
                <td class="num neg">${m.expenses > 0 ? fmt(m.expenses) : '—'}</td>
                <td class="num ${netM >= 0 ? 'pos' : 'neg'}">${m.income > 0 || m.expenses > 0 ? fmt(netM) : '—'}</td>
                <td class="num">${m.count || '—'}</td>
              </tr>`;
          }).join('')}
          <tr class="month-total">
            <td>Total</td>
            <td class="num pos">${fmt(totalIncome)}</td>
            <td class="num neg">${fmt(totalExpenses)}</td>
            <td class="num ${net >= 0 ? 'pos' : 'neg'}">${fmt(net)}</td>
            <td class="num">${txs.length}</td>
          </tr>
        </tbody>
      </table>
    `;
  }

  // Transaction list (newest first)
  const cntEl = document.getElementById('account-tx-count');
  const txEl  = document.getElementById('account-tx-list');
  if (cntEl) cntEl.textContent = `${txs.length} transaction${txs.length !== 1 ? 's' : ''}`;

  renderPayeeCleanup(txs);

  if (!txs.length) {
    txEl.innerHTML = `<div style="color:var(--text-muted);font-size:13px;padding:8px 0;">No transactions for ${year}.</div>`;
    return;
  }

  const sorted = [...txs].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  txEl.innerHTML = sorted.map(tx => {
    const amount = resolveTxAmount(tx);
    // LunchMoney convention: positive = income/credit, negative = expense/debit
    // (matches the monthly totals above and the S04 tax engine).
    const isCredit = amount > 0;
    const dispAmt  = Math.abs(amount);
    return `<div class="acct-tx-row" data-tx-id="${tx.id}">
      <div class="acct-tx-date">${escHtml(tx.date || '')}</div>
      <div style="flex:1;min-width:0;">
        <div class="acct-tx-payee">${escHtml(tx.payee || tx.original_name || '—')}</div>
        ${tx.category_name ? `<div class="acct-tx-cat">${escHtml(tx.category_name)}</div>` : ''}
      </div>
      <button class="acct-tx-flip-btn" data-tx-id="${tx.id}" title="Flip the sign of this transaction in LunchMoney">⇄</button>
      <div class="acct-tx-amount ${isCredit ? 'credit' : 'debit'}">
        ${isCredit ? '+' : '−'} ${cur} ${fmtAmount(dispAmt)}
      </div>
    </div>`;
  }).join('');

  // Wire per-transaction flip buttons
  txEl.querySelectorAll('.acct-tx-flip-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const txId = parseInt(btn.dataset.txId, 10);
      if (!txId) return;
      if (!state.connected) { toast('Not connected to LunchMoney', 'error'); return; }
      if (!confirm('Flip the sign of this transaction in LunchMoney?')) return;
      btn.disabled    = true;
      btn.textContent = '…';
      const res = await window.electronAPI.flipSingleTransaction({ txId });
      if (res.success) {
        toast('Sign flipped', 'success');
        if (state._accountViewAsset) loadAccountSummary(state._accountViewAsset);
      } else {
        btn.disabled    = false;
        btn.textContent = '⇄';
        toast(`Failed: ${res.error}`, 'error');
      }
    });
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  TAX-PARAMS FRESHNESS BANNER
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Ask the main process whether the bundled TAX_PARAMS have been re-verified
 * since the most recent April 1 threshold change; if not, show a persistent
 * warning banner. Dismissable for the session only — it returns on next
 * launch until the app is updated.
 */
async function checkTaxParamsFreshness() {
  try {
    const tz  = getAppTimezone();
    const res = await window.electronAPI.taxParamsStatus({
      timezone: tz === 'system' ? getSystemTimezone() : tz,
    });
    if (!res?.success || !res.data?.stale) return;

    const banner = document.getElementById('tax-params-banner');
    banner.textContent = '';

    const icon = document.createElement('span');
    icon.className   = 'update-banner-icon';
    icon.textContent = '⚠️';

    const text  = document.createElement('div');
    text.className = 'update-banner-text';
    const title = document.createElement('div');
    title.className   = 'update-banner-title';
    title.textContent = 'Tax parameters may be outdated';
    const sub = document.createElement('div');
    sub.className   = 'update-banner-sub';
    sub.textContent = `${res.data.reason || ''} Update MiTax before generating or filing a return.`.trim();
    text.append(title, sub);

    const dismiss = document.createElement('button');
    dismiss.className   = 'banner-dismiss';
    dismiss.textContent = '✕';
    dismiss.title       = 'Dismiss for this session';
    dismiss.addEventListener('click', () => { banner.style.display = 'none'; });

    banner.append(icon, text, dismiss);
    banner.style.display = 'flex';
  } catch (_) {
    // Freshness check is best-effort; never block startup on it.
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  AUTO-UPDATER UI
// ═══════════════════════════════════════════════════════════════════════════════

function setupUpdater() {
  if (!window.electronAPI?.updater) return;

  const updater = window.electronAPI.updater;
  const banner  = document.getElementById('update-banner');
  const checkBtn = document.getElementById('check-update-btn');

  // Show current version (top banner + sidebar footer + About card)
  updater.getVersion().then(v => {
    const versionStr = `v${v}`;
    const appEl      = document.getElementById('app-version');
    const sideEl     = document.getElementById('sidebar-version');
    const aboutEl    = document.getElementById('about-version');
    if (appEl)   appEl.textContent   = versionStr;
    if (sideEl)  sideEl.textContent  = `${versionStr} · MiTax`;
    if (aboutEl) aboutEl.textContent = `MiTax ${versionStr}`;
  }).catch(() => {});

  // Manual check button
  if (checkBtn) {
    checkBtn.addEventListener('click', async () => {
      checkBtn.disabled  = true;
      checkBtn.textContent = 'Checking…';
      await updater.check();
      setTimeout(() => {
        checkBtn.disabled  = false;
        checkBtn.textContent = '↑ Check for updates';
      }, 3000);
    });
  }

  // ─── Event handlers ────────────────────────────────────────────────────

  updater.on('updater:checking', () => {
    showBanner('checking', '🔍', 'Checking for updates…', '');
  });

  updater.on('updater:not-available', data => {
    showBanner('available', '✓', `You're on the latest version`, `v${data?.version || ''} is up to date`);
    setTimeout(() => { banner.style.display = 'none'; }, 4000);
  });

  updater.on('updater:available', data => {
    showBanner('available', '🆕',
      `Update available — v${data.version}`,
      `A new version is ready to download.`,
      [{
        label: 'Download Now',
        action: async () => {
          await updater.download();
        },
        style: 'btn-primary',
      }, {
        label: 'Dismiss',
        action: () => { banner.style.display = 'none'; },
        style: 'btn-secondary',
      }]
    );
  });

  updater.on('updater:progress', data => {
    showBanner('progress', '⬇️',
      `Downloading update… ${data.percent}%`,
      `${data.transferred} / ${data.total}  ·  ${data.bytesPerSecond}`,
      [], data.percent
    );
  });

  updater.on('updater:downloaded', data => {
    showBanner('downloaded', '✅',
      `Update v${data.version} ready to install`,
      'The app will restart automatically. Save your work first.',
      [{
        label: 'Restart & Install Now',
        action: () => updater.install(),
        style: 'btn-success',
      }, {
        label: 'Install on Next Close',
        action: () => { banner.style.display = 'none'; },
        style: 'btn-secondary',
      }]
    );
  });

  updater.on('updater:error', data => {
    showBanner('error-state', '⚠️',
      'Update check failed',
      data?.message || 'Could not reach update server.',
      [{ label: 'Dismiss', action: () => { banner.style.display = 'none'; }, style: 'btn-secondary' }]
    );
  });
}

/**
 * Render the update banner with given state.
 * @param {string} stateClass  CSS class (available|progress|downloaded|error-state)
 * @param {string} icon        Emoji icon
 * @param {string} title       Bold title
 * @param {string} sub         Subtitle / detail
 * @param {Array}  buttons     [{ label, action, style }]
 * @param {number} [pct]       Download percent (0–100) for progress bar
 */
function showBanner(stateClass, icon, title, sub, buttons = [], pct = null) {
  const banner = document.getElementById('update-banner');
  banner.className = stateClass;
  banner.style.display = 'flex';

  const progressBar = pct != null
    ? `<div class="update-progress-bar"><div class="update-progress-fill" style="width:${pct}%"></div></div>`
    : '';

  const btnHtml = buttons.map(b =>
    `<button class="btn ${b.style} btn-sm update-action-btn">${b.label}</button>`
  ).join('');

  banner.innerHTML = `
    <div class="update-banner-icon">${icon}</div>
    <div class="update-banner-text">
      <div class="update-banner-title">${escHtml(title)}</div>
      ${sub ? `<div class="update-banner-sub">${escHtml(sub)}</div>` : ''}
      ${progressBar}
    </div>
    ${btnHtml}
  `;

  // Attach button actions
  const btns = banner.querySelectorAll('.update-action-btn');
  buttons.forEach((b, i) => {
    if (btns[i]) btns[i].addEventListener('click', b.action);
  });
}

// Init updater after DOMContentLoaded
document.addEventListener('DOMContentLoaded', () => {
  setupUpdater();
});

// ═══════════════════════════════════════════════════════════════════════════════
//  TAX FILINGS — History + Save + S04A
// ═══════════════════════════════════════════════════════════════════════════════

const fmt = v => `$${Number(v || 0).toLocaleString('en-JM', { minimumFractionDigits: 2 })}`;

// ─── Save S04 Filing ──────────────────────────────────────────────────────────

async function saveS04Filing(report) {
  const btn = document.getElementById('confirm-save-filing-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }

  const filedDate = document.getElementById('filing-date')?.value || null;
  const amtPaid   = parseFloat(document.getElementById('filing-amount-paid')?.value || 0);
  const status    = document.getElementById('filing-status')?.value  || 'filed';
  const notes     = document.getElementById('filing-notes')?.value   || null;

  const payload = {
    type:        's04',
    year:        report.year,
    quarter:     null,
    filedDate,
    dueDate:     null,
    grossIncome: report.income.grossIncome,
    taxPayable:  report.totalTaxPayable,
    nis:         report.contributions.nis,
    nht:         report.contributions.nht,
    edTax:       report.contributions.educationTax,
    incomeTax:   report.tax.incomeTax,
    amountPaid:  amtPaid,
    status,
    reportJson:  report,
    notes,
  };

  let res;
  try {
    res = await window.electronAPI.saveFilingRecord(payload);
  } catch (err) {
    toast(`Failed to save filing: ${err.message || err}`, 'error');
    return;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '✓ Save Filing'; }
  }

  if (!res.success) {
    toast(`Failed to save filing: ${res.error}`, 'error');
    return;
  }

  toast(`S04 ${report.year} filing saved!`, 'success');
  document.getElementById('save-filing-form').style.display = 'none';
  document.getElementById('show-save-filing-btn').textContent = '💾 Save as Filed';
  refreshFilingHistory();
}

// ─── Filing History ───────────────────────────────────────────────────────────

async function refreshFilingHistory() {
  const wrap = document.getElementById('filing-history-wrap');
  if (!wrap) return;

  const res = await window.electronAPI.getFilingRecords();
  if (!res.success) {
    wrap.innerHTML = `<div class="filing-empty" style="color:var(--warn);">Error loading filings: ${escHtml(res.error || '')}</div>`;
    return;
  }

  const filings = res.data || [];
  if (!filings.length) {
    wrap.innerHTML = '<div class="filing-empty">No filings saved yet. Generate an S04 report and click <strong>Save as Filed</strong>.</div>';
    return;
  }

  const statusBadge = s => `<span class="filing-status ${s}">${s}</span>`;
  const fmtDate     = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-JM', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
  const typeLabel   = (type, q) => type === 's04a' ? `S04A Q${q}` : 'S04';

  wrap.innerHTML = `
    <div class="table-wrap" style="max-height:280px;overflow-y:auto;">
      <table class="filing-table">
        <thead>
          <tr>
            <th>Type</th><th>Year</th><th>Filed</th><th>Gross Income</th>
            <th>Tax Payable</th><th>Paid</th><th>Status</th><th style="width:60px;"></th>
          </tr>
        </thead>
        <tbody>
          ${filings.map(f => `
            <tr data-filing-id="${f.id}">
              <td><strong>${typeLabel(f.type, f.quarter)}</strong></td>
              <td>${f.year}</td>
              <td style="font-size:11px;">${fmtDate(f.filed_date)}</td>
              <td>${fmt(f.gross_income)}</td>
              <td style="color:var(--warn);">${fmt(f.tax_payable)}</td>
              <td style="color:var(--accent2);">${fmt(f.amount_paid)}</td>
              <td>${statusBadge(f.status)}</td>
              <td>
                <button class="btn btn-danger btn-sm filing-delete-btn" data-id="${f.id}" title="Delete this record" style="padding:2px 8px;font-size:11px;">✕</button>
              </td>
            </tr>
            ${f.notes ? `<tr><td colspan="8" style="font-size:11px;color:var(--text-muted);padding-top:0;border-top:none;">↳ ${escHtml(f.notes)}</td></tr>` : ''}
          `).join('')}
        </tbody>
      </table>
    </div>
  `;

  wrap.querySelectorAll('.filing-delete-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      const id = parseInt(e.target.dataset.id);
      if (!confirm('Delete this filing record? This cannot be undone.')) return;
      const res = await window.electronAPI.deleteFilingRecord(id);
      if (res.success) { refreshFilingHistory(); toast('Filing deleted.', 'info'); }
      else toast(`Delete failed: ${res.error}`, 'error');
    });
  });
}

// ─── S04A Provisional Tax Estimate ───────────────────────────────────────────

async function generateS04AEstimate() {
  const btn  = document.getElementById('generate-s04a-btn');
  const wrap = document.getElementById('s04a-wrap');
  const year = parseInt(document.getElementById('s04a-year-select')?.value || new Date().getFullYear());

  btn.disabled = true;
  btn.textContent = '…';
  wrap.innerHTML = '<div style="color:var(--text-muted);text-align:center;padding:20px;"><span class="spinner"></span> Generating…</div>';

  const tz  = getAppTimezone();
  const res = await window.electronAPI.generateS04A({ currentYear: year, timezone: tz === 'system' ? getSystemTimezone() : tz, userCategoryMappings: getCleanCategoryMappings() });
  btn.disabled = false;
  btn.textContent = 'Generate';

  if (!res.success) {
    wrap.innerHTML = `<div style="color:var(--warn);padding:12px;">Error: ${escHtml(res.error || 'Unknown error')}</div>`;
    return;
  }

  renderS04AEstimate(res.data);
}

function renderS04AEstimate(est) {
  const wrap = document.getElementById('s04a-wrap');
  if (!wrap) return;

  const adjBadge = est.useAdjusted
    ? `<span class="badge" style="background:rgba(210,153,34,0.18);color:var(--warn2);font-size:10px;margin-left:8px;">Trend-adjusted</span>`
    : est.insufficientSignal
    ? `<span class="badge" style="background:rgba(88,166,255,0.16);color:var(--accent);font-size:10px;margin-left:8px;" title="Current-year income data looks incomplete — showing the prior-year base. Upload more statements for a trend-adjusted estimate.">Prior-year base</span>`
    : '';
  const priorInfo = est.hasPriorFiling
    ? `Prior year (${est.priorYear}) S04 on file · Tax: ${fmt(est.priorYearTaxPayable)}`
    : `No prior-year S04 filing found — estimated from current-year trends`;

  const quartersHtml = est.quarters.map(q => {
    const isPast    = q.isPast;   // server-computed, timezone-correct
    const cls       = isPast ? ' overdue' : '';
    const diffBadge = est.useAdjusted && q.baseAmount !== q.recommendedAmount
      ? `<div class="s04a-quarter-base">Base: ${fmt(q.baseAmount)}</div>`
      : '';

    return `
      <div class="s04a-quarter${cls}">
        <div class="s04a-quarter-label">${escHtml(q.label)}</div>
        <div class="s04a-quarter-due">Due: ${escHtml(q.dueDateFormatted)}${isPast ? ' <span style="color:var(--warn);font-size:10px;">● Past due</span>' : ''}</div>
        <div class="s04a-quarter-amount">${fmt(q.recommendedAmount)}</div>
        ${diffBadge}
        <div class="s04a-quarter-save">
          <button class="btn btn-secondary btn-sm save-s04a-btn" data-quarter="${q.quarter}" data-due="${q.dueDate}" data-amount="${q.recommendedAmount}" data-year="${est.currentYear}" style="font-size:10px;padding:3px 8px;">
            💾 Save
          </button>
        </div>
      </div>`;
  }).join('');

  wrap.innerHTML = `
    <div style="margin-bottom:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      <div style="font-size:13px;font-weight:600;">${est.currentYear} Quarterly Provisional Tax${adjBadge}</div>
      <div style="font-size:11px;color:var(--text-muted);flex:1;">${escHtml(priorInfo)}</div>
    </div>
    <div class="s04a-quarters">${quartersHtml}</div>
    <ul class="s04a-notes">${est.notes.map(n => `<li>${escHtml(n)}</li>`).join('')}</ul>
  `;

  // Wire "Save" buttons for individual quarters
  wrap.querySelectorAll('.save-s04a-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      const { quarter, due, amount, year } = e.target.dataset;
      const res = await window.electronAPI.saveFilingRecord({
        type:        's04a',
        year:        parseInt(year),
        quarter:     parseInt(quarter),
        filedDate:   null,
        dueDate:     due,
        grossIncome: est.priorYearGrossIncome || 0,
        taxPayable:  parseFloat(amount),
        nis:         0, nht: 0, edTax: 0, incomeTax: 0,
        amountPaid:  0,
        status:      'draft',
        reportJson:  null,
        notes:       `S04A Q${quarter} ${year} provisional estimate`,
      });
      if (res.success) {
        toast(`S04A Q${quarter} saved to filing history.`, 'success');
        refreshFilingHistory();
      } else {
        toast(`Save failed: ${res.error}`, 'error');
      }
    });
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  TAJ FIELD MAPPING CARD  +  PDF EXPORT
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Normalize a MiTax S04 report (v1.5.0 or legacy saved report) into the exact
 * 6-step Jamaica TAJ Form S04 structure with year-accurate line numbers.
 * All new fields are guarded with optional chaining and safe defaults.
 */
function extractS04GuideData(report, profile = {}) {
  const r      = report || {};
  const year   = Number(r.year) || new Date().getFullYear();
  const params = r.taxParams || {};
  const inc    = r.income || {};
  const ded    = r.deductions || {};
  const contrib = r.contributions || {};
  const tax    = r.tax || {};
  const sum    = r.summary || {};
  const p24    = r.p24 || null;
  const prof   = (profile && Object.keys(profile).length) ? profile : getProfile();

  // Year-accurate TAJ form line numbers
  const sectionBTotalLine   = params.sectionBTotalLine   ?? (year <= 2021 ? 49 : 50);
  const sectionFNetLine     = params.sectionFNetLine     ?? (year <= 2022 ? 30 : 31);
  const hasSolarCredit      = params.hasSolarCredit      ?? (year >= 2023);
  const lossGrossSalesLimit = params.lossGrossSalesLimit ?? (year <= 2024 ? 10000000 : (year === 2025 ? 13750000 : 15000000));
  const fsThreshold         = params.fsThreshold         ?? (year <= 2024 ? 10000000 : (year === 2025 ? 13750000 : 15000000));
  const nisMaxIncome        = params.nisMaxIncome        ?? 5000000;
  const nisMinContribution  = params.nisMinContribution  ?? 13000;
  const edTaxMinWage        = params.edTaxMinWage        ?? null;
  const threshold           = r.personalThresholdApplied ?? params.personalThreshold ?? 1500096;
  const band1Max            = params.incomeTaxBand1Max   ?? 6000000;
  const rate1               = params.incomeTaxRate1      ?? 0.25;
  const rate2               = params.incomeTaxRate2      ?? 0.30;

  // Step 2 — Section B & Schedule 1 Page 1
  const businessGross      = inc.businessProfessionalIncome || 0;
  const businessExpenses   = ded.allowableBusinessExpenses  || 0;
  const rentalIncome       = inc.rentalIncome               || 0;
  const employmentIncome   = inc.employmentIncome           || 0;
  const investmentIncome   = inc.investmentIncome           || 0;
  const foreignIncome      = inc.foreignSourcedIncome       || 0;
  const otherIncome        = inc.otherIncome                || 0;
  const seGross            = inc.selfEmployedGrossIncome ?? Math.max(0, (inc.grossIncome || 0) - employmentIncome);
  const seNetProfit        = r.selfEmployedNetProfit ?? Math.max(0, seGross - businessExpenses);
  const businessNetProfit  = r.schedule1?.netProfit ?? Math.max(0, businessGross - businessExpenses);
  const sectionBTotal      = r.sectionB?.totalIncome ?? (businessNetProfit + rentalIncome + employmentIncome + investmentIncome + foreignIncome + otherIncome);

  const rawSched1Lines = Array.isArray(r.schedule1?.lines) ? r.schedule1.lines : [];
  const schedule1Lines = rawSched1Lines
    .map(item => ({
      line:         Number(item.line),
      label:        item.label || (SCHEDULE1_EXPENSE_LINES.find(l => l.line === Number(item.line))?.label) || `Line ${item.line}`,
      amount:       Number(item.amount ?? item.total ?? 0),
      categories:   Array.isArray(item.categories) ? item.categories : [],
      transactions: Array.isArray(item.transactions) ? item.transactions : [],
    }))
    .filter(item => item.amount > 0)
    .sort((a, b) => a.line - b.line);
  const line37Entry = schedule1Lines.find(item => item.line === 37);
  const otherExpensesList = (line37Entry && line37Entry.categories.length > 0)
    ? line37Entry.categories
        .filter(c => Number(c.amount || 0) > 0)
        .map(c => `${c.category || 'Other'}: ${Number(c.amount || 0).toLocaleString('en-JM', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
        .join('; ')
    : '';
  const sched1TotalExpenses = r.schedule1?.totalExpenses ?? businessExpenses;
  const sched1NetProfit     = r.schedule1?.netProfit ?? (businessGross - sched1TotalExpenses);

  // Step 3 — Sections C, D & E
  const secD = r.sectionD || {};
  const capitalAllowances        = secD.capitalAllowances        ?? ded.capitalAllowances        ?? 0;
  const covenantedDonations      = secD.covenantedDonations      ?? ded.covenantedDonations      ?? 0;
  const seNis                    = secD.seNis                    ?? contrib.nis                  ?? 0;
  const lossApplied              = secD.availableLosses          ?? secD.lossApplied             ?? r.lossRelief?.lossApplied ?? 0;
  const approvedRetirementScheme = secD.approvedRetirementScheme ?? ded.approvedRetirementScheme ?? 0;
  const otherDonations           = secD.otherDonations           ?? ded.otherDonations           ?? 0;
  const statutoryIncomeFinal     = secD.statutoryIncome          ?? r.statutoryIncomeAfterLoss   ?? r.statutoryIncome ?? 0;
  const p24Pension               = p24 ? (p24.pensionDeducted || 0) : 0;
  const p24NisOver               = p24 ? (p24.nisOverpayment  || 0) : 0;

  // Step 4 — Section F (Income Tax)
  const secF = r.sectionF || {};
  const band1Taxable = secF.band1Income ?? secF.band1Taxable ?? Math.max(0, Math.min(statutoryIncomeFinal, band1Max) - threshold);
  const band1Tax     = secF.band1Tax    ?? Math.round(band1Taxable * rate1 * 100) / 100;
  const band2Taxable = secF.band2Income ?? secF.band2Taxable ?? Math.max(0, statutoryIncomeFinal - Math.max(band1Max, threshold));
  const band2Tax     = secF.band2Tax    ?? Math.round(band2Taxable * rate2 * 100) / 100;
  const taxBeforeCredits = secF.totalTaxBeforeCredits ?? secF.taxBeforeCredits ?? tax.totalIncomeTaxLiability ?? Math.round((band1Tax + band2Tax) * 100) / 100;

  const contractorsLevy           = secF.contractorsLevy           ?? 0;
  const otherNonRefundableCredits = secF.otherNonRefundableCredits ?? 0;
  const solarPvCredit             = hasSolarCredit ? (secF.solarPvCredit ?? 0) : 0;
  const totalNonRefundable        = secF.totalNonRefundableCredits ?? Math.round((contractorsLevy + otherNonRefundableCredits + solarPvCredit) * 100) / 100;
  const taxAfterNonRefundable     = secF.taxAfterNonRefundable     ?? Math.max(0, Math.round((taxBeforeCredits - totalNonRefundable) * 100) / 100);

  const payeCredit             = secF.payeDeducted           ?? p24?.payeDeducted ?? 0;
  const interestTaxWithheld    = secF.interestTaxWithheld    ?? 0;
  const specifiedServices3Pct  = secF.specifiedServices3Pct  ?? 0;
  const otherRefundableCredits = secF.otherRefundableCredits ?? 0;
  const totalRefundable        = secF.totalRefundableCredits ?? Math.round((payeCredit + interestTaxWithheld + specifiedServices3Pct + otherRefundableCredits) * 100) / 100;

  const netIncomeTaxPayable    = secF.netTaxPayable    ?? tax.incomeTax           ?? Math.max(0, Math.round((taxAfterNonRefundable - totalRefundable) * 100) / 100);
  const incomeTaxRefundable    = secF.netTaxRefundable ?? tax.incomeTaxRefundable ?? sum.incomeTaxRefundable ?? Math.max(0, Math.round((totalRefundable - taxAfterNonRefundable) * 100) / 100);

  // Step 4 — Section G (Education Tax)
  const secG = r.sectionG || {};
  const edInvestmentExcluded = secG.investmentExcluded ?? investmentIncome;
  const edAssessableEarnings = secG.assessableEarnings ?? Math.max(0, (r.selfEmployedStatutoryIncome ?? Math.max(0, seNetProfit - seNis)) - investmentIncome);
  const edTaxPayable         = secG.seEdTax            ?? secG.edTaxPayable ?? contrib.educationTax ?? 0;
  const edP24Withheld        = secG.p24EdTax           ?? p24?.edTaxDeducted   ?? 0;
  const edNetPayable         = secG.netEdTax           ?? contrib.educationTax ?? 0;
  const edMinWageExempt      = secG.minWageExempt      ?? (edTaxMinWage != null && edAssessableEarnings > 0 && edAssessableEarnings < edTaxMinWage && edNetPayable === 0);

  // Step 5 — Schedule A (NHT) & Schedule B (NIS)
  const nhtAssessable   = r.scheduleA?.assessableEarnings ?? Math.max(0, seNetProfit - investmentIncome);
  const seNht           = contrib.nht ?? 0;
  const nisFloorApplied = r.scheduleB?.nisFloorApplied ?? r.scheduleB?.minFloorApplied ?? (seNis === nisMinContribution && seNetProfit > 0);

  // Step 6 — Section I (Summary & Balance Due)
  const secI = r.sectionI || null;
  const normSecIRow = (entry, fallbackPayable) => {
    if (entry && typeof entry === 'object') {
      const payable       = Number(entry.payable ?? entry.netPayable ?? fallbackPayable ?? 0);
      const estimatedPaid = Number(entry.estimatedPaid ?? entry.s04aPaid ?? 0);
      const balanceDue    = Number(entry.balanceDue ?? Math.max(0, Math.round((payable - estimatedPaid) * 100) / 100));
      return { payable, estimatedPaid, balanceDue };
    }
    const payable = Number(entry ?? fallbackPayable ?? 0);
    return { payable, estimatedPaid: 0, balanceDue: payable };
  };
  const secIIncomeTax = normSecIRow(secI?.incomeTax,    netIncomeTaxPayable);
  const secIEdTax     = normSecIRow(secI?.educationTax, edNetPayable);
  const secINis       = normSecIRow(secI?.nis,          seNis);
  const secINht       = normSecIRow(secI?.nht,          seNht);
  const secITotalPayable       = Number(secI?.totalPayable       ?? Math.round((secIIncomeTax.payable + secIEdTax.payable + secINis.payable + secINht.payable) * 100) / 100);
  const secITotalEstimatedPaid = Number(secI?.totalEstimatedPaid ?? Math.round((secIIncomeTax.estimatedPaid + secIEdTax.estimatedPaid + secINis.estimatedPaid + secINht.estimatedPaid) * 100) / 100);
  const secITotalBalanceDue    = Number(secI?.totalBalanceDue    ?? Math.max(0, Math.round((secITotalPayable - secITotalEstimatedPaid) * 100) / 100));

  // Step 2 (cont.) P24 records & Step 5 Schedule 8 Connected Persons
  const p24Records = Array.isArray(p24?.records) ? p24.records : [];
  const cpObj      = r.connectedPersons || null;
  const connectedPersonsEntries     = Array.isArray(cpObj?.entries) ? cpObj.entries : [];
  const hasRelatedPartyTransactions = Boolean(cpObj?.hasTransactions && connectedPersonsEntries.length > 0);

  return {
    year, params, inc, ded, contrib, tax, sum, p24, p24Records, prof,
    connectedPersonsEntries, hasRelatedPartyTransactions,
    sectionBTotalLine, sectionFNetLine, hasSolarCredit, lossGrossSalesLimit, fsThreshold,
    nisMaxIncome, nisMinContribution, edTaxMinWage, threshold, band1Max, rate1, rate2,
    businessGross, businessExpenses, businessNetProfit, rentalIncome, employmentIncome,
    investmentIncome, foreignIncome, otherIncome, seGross, seNetProfit, sectionBTotal,
    schedule1Lines, otherExpensesList, sched1TotalExpenses, sched1NetProfit,
    capitalAllowances, covenantedDonations, seNis, lossApplied, approvedRetirementScheme,
    otherDonations, statutoryIncomeFinal, p24Pension, p24NisOver,
    band1Taxable, band1Tax, band2Taxable, band2Tax, taxBeforeCredits,
    contractorsLevy, otherNonRefundableCredits, solarPvCredit, totalNonRefundable, taxAfterNonRefundable,
    payeCredit, interestTaxWithheld, specifiedServices3Pct, otherRefundableCredits, totalRefundable,
    netIncomeTaxPayable, incomeTaxRefundable,
    edInvestmentExcluded, edAssessableEarnings, edTaxPayable, edP24Withheld, edNetPayable, edMinWageExempt,
    nhtAssessable, seNht, nisFloorApplied,
    sectionI: {
      incomeTax:          secIIncomeTax,
      educationTax:       secIEdTax,
      nis:                secINis,
      nht:                secINht,
      totalPayable:       secITotalPayable,
      totalEstimatedPaid: secITotalEstimatedPaid,
      totalBalanceDue:    secITotalBalanceDue,
    },
  };
}

/**
 * Build the TAJ S04 field mapping card as a DOM element.
 * Aligned to TAJ e-Services' actual 6-step Form S04 wizard (2021–2027), with
 * year-accurate line numbers and one-click Copy buttons for mytaxes.ads.taj.gov.jm.
 */
function buildFieldMappingCard(report) {
  const f     = v => Number(v || 0).toLocaleString('en-JM', { minimumFractionDigits: 2 });
  const fJMD  = v => `$${f(v)} JMD`;
  const fNum  = v => Number(v || 0).toFixed(2);
  const d     = extractS04GuideData(report);

  const is2021        = d.year <= 2021;
  const bOtherLine    = is2021 ? 'B46' : 'B47';
  const bTotalLabel   = `B${d.sectionBTotalLine}`;
  const fPayeLine     = d.hasSolarCredit ? 'F21' : 'F20';
  const fIntWhtLine   = d.hasSolarCredit ? 'F23' : 'F22';
  const fSpec3Line    = d.hasSolarCredit ? 'F24' : 'F23';
  const fOtherRefLine = d.hasSolarCredit ? 'F29' : 'F28';
  const fNetLineLabel = `F${d.sectionFNetLine}`;
  const p24Nht        = d.p24?.nhtDeducted || 0;
  const p24Nis        = d.p24?.nisDeducted || 0;

  const edMinWageNote = d.edMinWageExempt
    ? ` — Exempt (Sec G Note 3: below $${f(d.edTaxMinWage)} min wage)`
    : (d.edTaxMinWage ? ` (Min wage threshold: $${f(d.edTaxMinWage)})` : '');

  const fmtMillion = n => (n % 1000000 === 0) ? `$${n / 1000000}M` : `$${(n / 1000000).toFixed(2)}M`;
  const lossLimitLabel = fmtMillion(d.lossGrossSalesLimit);
  const fsLimitLabel   = fmtMillion(d.fsThreshold);
  const e04Yes         = report.lossRelief ? !report.lossRelief.capApplied : (d.businessGross < d.lossGrossSalesLimit);
  const hasP24         = Boolean(d.p24 && (d.employmentIncome > 0 || d.payeCredit > 0 || p24Nis > 0 || p24Nht > 0));
  const needsFS        = d.businessGross >= d.fsThreshold;

  // Row builders enforcing the Smart Copy button rule:
  // - Copy button ONLY when editable === true AND non-zero / non-empty
  // - Editable numeric === 0 → muted "Leave 0.00" pill + .zero-row
  // - Read-only / auto-calculated (editable === false) → "Auto" pill, no Copy button
  const numInputRow = (line, label, numVal, cls = '') => {
    const v = Number(numVal || 0);
    const isZero = v <= 0;
    return {
      line, label, value: fJMD(v), cls, rowCls: isZero ? 'zero-row' : '',
      editable: true, isZero, copyVal: isZero ? '' : fNum(v), defaultPill: 'Leave 0.00',
    };
  };
  const textInputRow = (line, label, displayVal, copyVal, cls = '', emptyPill = 'Not set') => {
    const hasVal = Boolean(copyVal && String(copyVal).trim().length > 0);
    return {
      line, label, value: displayVal, cls, rowCls: hasVal ? '' : 'zero-row',
      editable: true, isZero: !hasVal, copyVal: hasVal ? String(copyVal) : '', defaultPill: emptyPill,
    };
  };
  const selectRow = (line, label, value, badgeText) => ({
    line, label, value, cls: '', rowCls: '',
    editable: true, isZero: false, copyVal: '', pill: badgeText, pillCls: 'field-map-default',
  });
  const autoRow = (line, label, value, cls = '') => ({
    line, label, value, cls, rowCls: '',
    editable: false, isZero: false, copyVal: '',
  });
  const subItemRow = (label, numVal) => ({
    line: '↳', label, value: fJMD(numVal), cls: '', rowCls: 'sub-item',
    editable: false, isZero: false, copyVal: '', hideAction: true,
  });

  // Step 1 — General Information (Editable Inputs)
  const step1Rows = is2021 ? [
    textInputRow('NIS',   'NIS Number',                                                d.prof.nisNumber        || '— (set in Settings → Taxpayer Profile)', d.prof.nisNumber || ''),
    textInputRow('BEG',   'Account Period Begins',                                     `01-Jan-${d.year}`, `01-Jan-${d.year}`),
    textInputRow('END',   'Accounting Period Ends',                                    `31-Dec-${d.year}`, `31-Dec-${d.year}`),
    selectRow   ('RES',   'Are you a resident of Jamaica?',                            'Yes', 'Select Yes'),
    selectRow   ('TRD',   'Have you commenced trading?',                               'Yes', 'Select Yes'),
    textInputRow('START', 'Start Date of Trade',                                       d.prof.startDateOfTrade || '— (set in Settings → Taxpayer Profile)', d.prof.startDateOfTrade || ''),
    selectRow   ('GAIN',  'Are you gainfully employed/gainfully occupied in Jamaica?', 'Yes', 'Select Yes'),
  ] : [
    textInputRow('NIS',   'NIS Number',                                                d.prof.nisNumber        || '— (set in Settings → Taxpayer Profile)', d.prof.nisNumber || ''),
    selectRow   ('FIRST', 'Is this your first time filing?',                           'No', 'Select No'),
    textInputRow('PER',   'Indicate the period being filed for',                       `01-Jan-${d.year} to 31-Dec-${d.year}`, `01-Jan-${d.year}`),
    textInputRow('BEG',   'Account Period Begins',                                     `01-Jan-${d.year}`, `01-Jan-${d.year}`),
    textInputRow('END',   'Accounting Period Ends',                                    `31-Dec-${d.year}`, `31-Dec-${d.year}`),
    selectRow   ('RES',   'Are you a resident of Jamaica?',                            'Yes', 'Select Yes'),
    selectRow   ('TRD',   'Have you commenced trading?',                               'Yes', 'Select Yes'),
    textInputRow('START', 'Start Date of Trade',                                       d.prof.startDateOfTrade || '— (set in Settings → Taxpayer Profile)', d.prof.startDateOfTrade || ''),
    selectRow   ('OCC',   'Gainfully occupied / Gainfully employed?',                  d.p24 ? 'Occupied: Yes · Employed: Yes' : 'Occupied: Yes · Employed: No', d.p24 ? 'Yes / Yes' : 'Yes / No'),
    selectRow   ('ACCT',  'Financial Accounts prepared:',                              'Internally', 'Internally'),
    textInputRow('TEL',   'Contact Number',                                            d.prof.contactNumber    || '— (set in Settings → Taxpayer Profile)', d.prof.contactNumber || ''),
  ];

  // Step 2 — Schedule 1 Page 1 (open from Line 01) + Section B direct editable/modal inputs
  const sched1InputRows = [
    numInputRow('S1-01', 'Gross Receipts / Sales / Income  [Open Schedule 1 from Line 01]', d.businessGross),
  ];
  if (d.schedule1Lines.length) {
    const txByCatMap = report.deductions?.transactionsByCategory || {};
    for (const item of d.schedule1Lines) {
      const s1Row = numInputRow(`S1-${String(item.line).padStart(2, '0')}`, item.label, item.amount);
      if (item.transactions && item.transactions.length > 0) {
        s1Row.drilldownSched1Line = item.line;
      }
      sched1InputRows.push(s1Row);
      if (item.line === 37 && item.categories.length > 0) {
        const nonZeroCats = item.categories.filter(c => Number(c.amount || 0) > 0);
        for (const c of nonZeroCats) {
          const sub = subItemRow(c.category || 'Other', c.amount);
          if (c.category && Array.isArray(txByCatMap[c.category]) && txByCatMap[c.category].length > 0) {
            sub.drilldownCat = c.category;
          }
          sched1InputRows.push(sub);
        }
        if (d.otherExpensesList) {
          sched1InputRows.push(
            textInputRow(
              'S1-37L',
              'Other Expenses (List) — paste into TAJ description',
              d.otherExpensesList,
              d.otherExpensesList,
              'text-val'
            )
          );
        }
      }
    }
  } else {
    sched1InputRows.push(
      numInputRow('S1-37', 'Other Expenses (unitemized / legacy report)', d.sched1TotalExpenses)
    );
  }

  const sectionBInputRows = [
    numInputRow('B09',        'Gross Rental Income',                                          d.rentalIncome),
    numInputRow('B12',        'Employment Salary (enter via P24 modal)',                      d.employmentIncome),
    numInputRow('B32',        'Investment Income (Dividends / Interest)',                     d.investmentIncome),
    numInputRow('B38',        'Outside Island Net Business Profits (via Outside Income modal)', d.foreignIncome),
    numInputRow(bOtherLine,   'Other Income',                                                 d.otherIncome),
  ];

  // Step 2 (cont.) — P24 Modal Entries (exact TAJ P24 modal breakdown per employer record)
  const p24ModalSubgroups = d.p24Records.map((rec, idx) => {
    const m = Number(rec.month ?? 0);
    const periodLabel = m === 0
      ? `Full Year ${rec.year || d.year}`
      : `${MONTH_NAMES[(m || 1) - 1] || m} ${rec.year || d.year}`;
    const empLabel = `${rec.employerName || `Employer #${idx + 1}`}${rec.employerTrn ? ` (TRN: ${rec.employerTrn})` : ''} · ${periodLabel}`;
    const isCur = rec.isCurrentEmployment !== false;
    const rows = [
      selectRow  ('CUR', 'Current Employment?',                   isCur ? 'Yes' : 'No', isCur ? 'Select Yes' : 'Select No'),
      numInputRow('1a',  'Previous Employment — Gross Pay',       rec.prevEmpPay),
      numInputRow('1b',  'Previous Employment — Tax Deducted',    rec.prevEmpTax, 'credit'),
      numInputRow('2a',  'Basic Pay (Gross Emoluments)',          rec.grossEmoluments),
      numInputRow('2b',  'Tax Deducted (PAYE)',                   rec.payeDeducted, 'credit'),
    ];
    if (Number(rec.allowancesHouse || 0) > 0)         rows.push(numInputRow('3a', 'Allowance — House',          rec.allowancesHouse));
    if (Number(rec.allowancesEntertainment || 0) > 0) rows.push(numInputRow('3b', 'Allowance — Entertainment',  rec.allowancesEntertainment));
    if (Number(rec.allowancesUtilities || 0) > 0)     rows.push(numInputRow('3c', 'Allowance — Utilities',      rec.allowancesUtilities));
    if (Number(rec.allowancesTravelling || 0) > 0)    rows.push(numInputRow('3d', 'Allowance — Travelling',     rec.allowancesTravelling));
    if (Number(rec.allowancesOther || 0) > 0)         rows.push(numInputRow('3e', 'Allowance — Other',          rec.allowancesOther));
    if (Number(rec.benefitsHouse || 0) > 0)           rows.push(numInputRow('4a', 'Benefit in Kind — House',    rec.benefitsHouse));
    if (Number(rec.benefitsMotorCar || 0) > 0)        rows.push(numInputRow('4b', 'Benefit in Kind — Motor Car', rec.benefitsMotorCar));
    if (Number(rec.benefitsOther || 0) > 0)           rows.push(numInputRow('4c', 'Benefit in Kind — Other',    rec.benefitsOther));
    rows.push(
      numInputRow('6a', 'NIS Deducted',                         rec.nisDeducted, 'credit'),
      numInputRow('6b', 'Superannuation / Approved Pension',    rec.pensionDeducted, 'credit'),
      numInputRow('6c', 'Agreed Expenses',                      rec.agreedExpenses),
    );
    return {
      subhead: `Step 2 (cont.) — P24 Modal Entries: ${empLabel}`,
      rows,
    };
  });

  // Step 5 — Attachments & Schedule 8 Connected Persons
  const attParts = [];
  if (hasP24) attParts.push('P24 Certificate(s) required');
  if (needsFS) attParts.push(`Financial Statements required (gross ≥ ${fsLimitLabel})`);
  else attParts.push(`Financial Statements not required (gross < ${fsLimitLabel})`);

  const copyCellBtn = val => {
    const s = String(val ?? '').trim();
    return s ? `<button class="field-map-copy" data-value="${escAttr(s)}" title="Copy plain value to clipboard">Copy</button>` : '';
  };
  const numCopyCell = val => {
    const n = Number(val || 0);
    if (n <= 0) return `<span style="color:var(--text-muted);">${escHtml(fJMD(0))}</span> <span class="field-map-default" style="min-width:auto;padding:1px 5px;">Leave 0.00</span>`;
    return `${escHtml(fJMD(n))}${copyCellBtn(fNum(n))}`;
  };
  const schedule8ExtraHtml = d.hasRelatedPartyTransactions ? `
    <div class="field-map-subhead">Schedule 8 Part II — Table (a): Connected Persons</div>
    <div class="table-wrap">
      <table class="field-map-sched8-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Relationship</th>
            <th>Country</th>
            <th>Location</th>
            <th>Description</th>
          </tr>
        </thead>
        <tbody>
          ${d.connectedPersonsEntries.map(cp => `
            <tr>
              <td>${escHtml(cp.name || '')}${copyCellBtn(cp.name)}</td>
              <td>${escHtml(cp.relationship || '')}${copyCellBtn(cp.relationship)}</td>
              <td>${escHtml(cp.country || 'Jamaica')}${copyCellBtn(cp.country || 'Jamaica')}</td>
              <td>${escHtml(cp.location || 'Jamaica')}${copyCellBtn(cp.location || 'Jamaica')}</td>
              <td>${escHtml(cp.description || '')}${copyCellBtn(cp.description)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
    <div class="field-map-subhead">Schedule 8 Part II — Table (b): Transactions with Connected Persons</div>
    <div class="table-wrap">
      <table class="field-map-sched8-table">
        <thead>
          <tr>
            <th class="num">Expenditure (JMD)</th>
            <th class="num">Income (JMD)</th>
            <th>Connected Person</th>
          </tr>
        </thead>
        <tbody>
          ${d.connectedPersonsEntries.map(cp => `
            <tr>
              <td class="num">${numCopyCell(cp.expenditure)}</td>
              <td class="num">${numCopyCell(cp.income)}</td>
              <td>${escHtml(cp.name || '')}${copyCellBtn(cp.name)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  ` : '';

  const SECTIONS = [
    {
      title: `Step 1 — General Information (${is2021 ? '2021 layout' : `${d.year} layout`})`,
      rows: step1Rows,
    },
    {
      title: 'Step 2 — Schedule 1 Page 1 & Section B (Editable Inputs Only)',
      subgroups: [
        { subhead: 'Schedule 1 Page 1 (open from Section B Line 01)', rows: sched1InputRows },
        { subhead: 'Section B — Direct Editable / Modal Inputs',      rows: sectionBInputRows },
        ...p24ModalSubgroups,
      ],
    },
    {
      title: 'Step 3 — Sections D & E (Editable Inputs Only)',
      rows: [
        numInputRow('D01', 'Total Capital Allowances',                                            d.capitalAllowances),
        numInputRow('D02', 'Covenanted Donations',                                                d.covenantedDonations),
        numInputRow('D06', d.p24Pension > 0
          ? 'Contributions to Approved Retirement Scheme (ineligible — P24 pension present)'
          : 'Contributions to Approved Retirement Scheme (only if P24 pension is 0)',             d.approvedRetirementScheme),
        numInputRow('D07', 'Other Donations',                                                     d.otherDonations),
        numInputRow('E01', 'Losses brought forward from previous years',                          report.lossRelief?.lossesBroughtForward || 0),
        selectRow  ('E04', `Within first 6 years OR Gross Sales < ${lossLimitLabel}?`,            e04Yes ? 'Yes' : 'No', e04Yes ? 'Select Yes' : 'Select No'),
      ],
    },
    {
      title: `Step 4 — Sections F & G (Editable Inputs Only · ${d.hasSolarCredit ? '2023+ layout' : '2021–2022 layout'})`,
      rows: [
        numInputRow('F13',          "Contractor's Levy",                                          d.contractorsLevy,           'credit'),
        numInputRow('F16',          'Other Non-Refundable Tax Credits',                           d.otherNonRefundableCredits, 'credit'),
        ...(d.hasSolarCredit ? [
          numInputRow('F18',        'Residential Solar PV Credit (2023+)',                        d.solarPvCredit,             'credit'),
        ] : []),
        autoRow    (fPayeLine,      'PAYE Tax Deducted by Employer (Auto from P24)',              fJMD(d.payeCredit),          'credit'),
        numInputRow(fIntWhtLine,    'Tax Deducted from Gross Interest',                           d.interestTaxWithheld,       'credit'),
        numInputRow(fSpec3Line,     '3% Tax Withheld on Specified Services',                      d.specifiedServices3Pct,     'credit'),
        numInputRow(fOtherRefLine,  'Other Refundable Tax Credits',                               d.otherRefundableCredits,    'credit'),
        numInputRow('G05',          'Education Tax deducted/paid by Employer(s) (P24)',           d.edP24Withheld,             'credit'),
      ],
    },
    {
      title: 'Step 5 — Schedule A (NHT), Schedule B (NIS), Schedule 8 & Attachments (Editable Inputs Only)',
      rows: [
        selectRow  ('A-Q9',    'Schedule A — Self-employment income?',                                  'Yes', 'Select Yes'),
        numInputRow('A-C10',   'Schedule A, Sec C Line 10 — NHT Deducted by Employer (P24)',            p24Nht, 'credit'),
        selectRow  ('B-Q7/10', 'Schedule B — Employed during year / Self-employment income?',           d.p24 ? 'Employed: Yes · SE: Yes' : 'Employed: No · SE: Yes', d.p24 ? 'Yes / Yes' : 'No / Yes'),
        numInputRow('B-C09',   'Schedule B, Sec C Line 9 — NIS Deducted by Employer (P24)',             p24Nis, 'credit'),
        selectRow  ('H01',     'Related Party Transactions (Schedule 8)',                               d.hasRelatedPartyTransactions ? 'Yes' : 'No', d.hasRelatedPartyTransactions ? 'Select Yes' : 'Select No'),
        {
          line: 'ATT', label: 'Attachments', value: attParts.join(' · '), cls: 'text-val', rowCls: '',
          editable: false, isZero: false, copyVal: '', pill: (hasP24 || needsFS) ? 'Attach' : 'None', pillCls: 'field-map-default',
        },
      ],
      extraHtml: schedule8ExtraHtml,
    },
    {
      title: 'Step 6 — Final Review & Verification (Cross-Check Against TAJ Summary)',
      rows: [
        autoRow('S1-38',        'Total Allowable Expenses (Schedule 1 Line 38)',                         fJMD(d.sched1TotalExpenses),  'total'),
        autoRow('S1-39',        'Net Profit / (Loss) (Schedule 1 Line 39)',                              fJMD(d.sched1NetProfit),      'total'),
        autoRow(bTotalLabel,    `Total Income (Section B Line ${d.sectionBTotalLine})`,                  fJMD(d.sectionBTotal),        'total'),
        autoRow('D04',          'Self-Employed NIS Contributions (6% SE)',                               fJMD(d.seNis)),
        autoRow('D05',          `Available Losses Claimed (Section E Line 4)${report.lossRelief?.capApplied ? ' — 50% cap applied' : ''}`, fJMD(d.lossApplied)),
        autoRow('D09',          'Statutory Income (Section D Line 9)',                                   fJMD(d.statutoryIncomeFinal), 'total'),
        ...(report.lossRelief ? [
          autoRow('E05',        `Losses Carried Forward to ${d.year + 1} (Section E Line 5)`,            fJMD(report.lossRelief.lossCarriedForward)),
        ] : []),
        autoRow('F02',          'Statutory Income',                                                      fJMD(d.statutoryIncomeFinal)),
        autoRow('F03',          '0% Personal Income Tax Threshold',                                      fJMD(d.threshold)),
        autoRow('F05/06',       `25% Band (${fJMD(d.band1Taxable)} @ 25%)`,                              fJMD(d.band1Tax)),
        autoRow('F07/08',       `30% Band (${fJMD(d.band2Taxable)} @ 30% above $${f(d.band1Max)})`,      fJMD(d.band2Tax)),
        autoRow('F11',          'Total Income Tax Before Credits (Line 11)',                             fJMD(d.taxBeforeCredits),     'total'),
        autoRow(fNetLineLabel,
          d.incomeTaxRefundable > 0
            ? `Net Income Tax Refundable (Section F Line ${d.sectionFNetLine})`
            : `Net Income Tax Payable (Section F Line ${d.sectionFNetLine})`,
          d.incomeTaxRefundable > 0 ? `(${fJMD(d.incomeTaxRefundable)})` : fJMD(d.netIncomeTaxPayable),
          d.incomeTaxRefundable > 0 ? 'credit' : 'total'),
        autoRow('G03',          `Education Tax Assessable Earnings${edMinWageNote}`,                     fJMD(d.edAssessableEarnings)),
        autoRow('G06',          'Net Education Tax Payable (Section G Line 6)',                          fJMD(d.edNetPayable),         'total'),
        autoRow('A-C11',        'Net Self-Employed NHT Payable (3% · Schedule A Sec C Line 11)',         fJMD(d.seNht),                'total'),
        autoRow('B-C10',        `Net Self-Employed NIS Payable (6% · Schedule B Sec C Line 10)${d.nisFloorApplied ? ` — $${f(d.nisMinContribution)} floor` : ''}`, fJMD(d.seNis), 'total'),
        ...(d.p24NisOver > 0 ? [
          autoRow('MLSS',       'P24 Employee NIS Overpayment (claim separately from MLSS/TAJ)',         fJMD(d.p24NisOver),           'credit'),
        ] : []),
      ],
    },
  ];

  const renderRow = row => {
    let actionHtml = '';
    if (row.hideAction) {
      actionHtml = '<span class="field-map-action-spacer"></span>';
    } else if (row.pill) {
      actionHtml = `<span class="${escAttr(row.pillCls || 'field-map-default')}">${escHtml(row.pill)}</span>`;
    } else if (row.editable && !row.isZero && row.copyVal) {
      actionHtml = `<button class="field-map-copy" data-value="${escAttr(row.copyVal)}" title="Copy plain value to clipboard">Copy</button>`;
    } else if (row.editable && row.isZero) {
      actionHtml = `<span class="field-map-default">${escHtml(row.defaultPill || 'Leave 0.00')}</span>`;
    } else {
      actionHtml = '<span class="field-map-auto">Auto</span>';
    }
    const hasDrilldown = Boolean(row.drilldownSched1Line || row.drilldownCat);
    const rowClasses = ['field-map-row', row.rowCls, hasDrilldown ? 'drilldown-clickable' : ''].filter(Boolean).join(' ');
    const valClasses = ['field-map-value', row.cls].filter(Boolean).join(' ');
    const drillAttrs = row.drilldownSched1Line
      ? ` data-drilldown-sched1="${escAttr(row.drilldownSched1Line)}" title="Click to inspect backing transactions"`
      : (row.drilldownCat ? ` data-drilldown-cat="${escAttr(row.drilldownCat)}" title="Click to inspect backing transactions"` : '');
    return `
      <div class="${escAttr(rowClasses)}"${drillAttrs}>
        <span class="field-map-line">${escHtml(row.line)}</span>
        <span class="field-map-label">${escHtml(row.label)}${hasDrilldown ? '<span class="drilldown-hint" aria-hidden="true">🔍</span>' : ''}</span>
        <span class="${escAttr(valClasses)}">${escHtml(row.value)}</span>
        ${actionHtml}
      </div>
    `;
  };

  const card = document.createElement('div');
  card.className = 'card';
  card.style.cssText = 'margin-top:16px;display:none;';  // hidden until toggled

  const sectionsHtml = SECTIONS.map(sec => {
    const bodyHtml = sec.subgroups
      ? sec.subgroups.map(sg => `
          <div class="field-map-subhead">${escHtml(sg.subhead)}</div>
          ${sg.rows.map(renderRow).join('')}
        `).join('')
      : sec.rows.map(renderRow).join('');
    return `
      <div class="field-map-section">
        <div class="field-map-section-title">${escHtml(sec.title)}</div>
        ${bodyHtml}
        ${sec.extraHtml || ''}
      </div>
    `;
  }).join('');

  const secIRows = [
    ['01', 'Income Tax',                            d.sectionI.incomeTax],
    ['02', 'Education Tax',                         d.sectionI.educationTax],
    ['03', 'National Insurance Scheme (NIS)',       d.sectionI.nis],
    ['04', 'National Housing Trust (NHT)',          d.sectionI.nht],
  ];

  const sectionIHtml = `
    <div class="field-map-section">
      <div class="field-map-subhead">Section I — Summary &amp; Balance Due (Lines 01–04 · Auto-calculated by TAJ on Step 6)</div>
      <table class="field-map-sec-i">
        <thead>
          <tr>
            <th style="width:42px;">Line</th>
            <th>Tax Type</th>
            <th class="num">(a) Net Payable</th>
            <th class="num">(b) Est. S04A Paid</th>
            <th class="num">(c) Balance Due</th>
          </tr>
        </thead>
        <tbody>
          ${secIRows.map(([line, label, r]) => `
            <tr>
              <td><span class="field-map-line">${escHtml(line)}</span></td>
              <td>${escHtml(label)}</td>
              <td class="num">${escHtml(fJMD(r.payable))}</td>
              <td class="num" style="color:var(--accent2);">${escHtml(fJMD(r.estimatedPaid))}</td>
              <td class="num" style="font-weight:700;">${escHtml(fJMD(r.balanceDue))}</td>
            </tr>
          `).join('')}
          <tr class="total-row">
            <td><span class="field-map-line">TOT</span></td>
            <td>TOTAL S04 LIABILITY &amp; BALANCE DUE</td>
            <td class="num">${escHtml(fJMD(d.sectionI.totalPayable))}</td>
            <td class="num" style="color:var(--accent2);">${escHtml(fJMD(d.sectionI.totalEstimatedPaid))}</td>
            <td class="num" style="color:var(--warn);">${escHtml(fJMD(d.sectionI.totalBalanceDue))}</td>
          </tr>
        </tbody>
      </table>
    </div>
  `;

  card.innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap;">
      <div style="flex:1;">
        <div style="font-size:15px;font-weight:700;">📋 TAJ e-Services Field Guide (6-Step Form S04)</div>
        <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
          Steps 1–5 show only the editable inputs on
          <a href="#" id="taj-link-in-card" style="color:var(--accent);">TAJ e-Services Form S04</a>
          (Sec B Line ${d.sectionBTotalLine}, Sec F Line ${d.sectionFNetLine}); Step 6 cross-checks all TAJ auto-calculated totals.
        </div>
      </div>
      <span class="badge" style="background:rgba(88,166,255,0.15);color:var(--accent);font-size:10px;">Tax Year ${escHtml(d.year)}</span>
    </div>
    ${sectionsHtml}
    ${sectionIHtml}
    <div style="margin-top:12px;padding:10px;background:var(--surface2);border-radius:6px;font-size:11px;color:var(--text-muted);line-height:1.7;">
      ⚠ These figures are MiTax estimates only. Verify with your actual records before submitting to TAJ.
      All amounts are in JMD. Consult a qualified tax practitioner for official advice.
    </div>
  `;

  // Wire copy buttons
  card.querySelectorAll('.field-map-copy').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      navigator.clipboard.writeText(btn.dataset.value).then(() => {
        btn.textContent = 'Copied!';
        btn.classList.add('copied');
        setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1800);
      });
    });
  });

  // Wire clickable Schedule 1 rows & S1-37 sub-item rows -> drilldown modal
  card.querySelectorAll('.field-map-row.drilldown-clickable').forEach(rowEl => {
    rowEl.addEventListener('click', (e) => {
      if (e.target.closest('.field-map-copy')) return;
      if (rowEl.dataset.drilldownSched1) {
        const lineNum = Number(rowEl.dataset.drilldownSched1);
        const item = d.schedule1Lines.find(l => l.line === lineNum);
        if (!item || !item.transactions.length) return;
        openTxDrilldownModal({
          title: `Schedule 1 Line ${String(lineNum).padStart(2, '0')} — ${item.label}`,
          transactions: item.transactions,
        });
      } else if (rowEl.dataset.drilldownCat) {
        const catName = rowEl.dataset.drilldownCat;
        const txs = report.deductions?.transactionsByCategory?.[catName] || [];
        if (!txs.length) return;
        openTxDrilldownModal({ title: catName, transactions: txs });
      }
    });
  });

  // Wire TAJ portal link inside the card
  const tajLink = card.querySelector('#taj-link-in-card');
  if (tajLink) {
    tajLink.addEventListener('click', e => {
      e.preventDefault();
      window.electronAPI.openExternal('https://mytaxes.ads.taj.gov.jm/_/');
    });
  }

  return card;
}

// ─── PDF Export ───────────────────────────────────────────────────────────────

async function exportS04PDF(report) {
  const btn = document.getElementById('export-pdf-btn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Building PDF…'; }

  const profile  = getProfile();
  const html     = buildPrintHTML(report, profile);
  const filename = `S04-${report.year}-${(profile.fullName || 'taxpayer').replace(/\s+/g, '_')}.pdf`;

  const res = await window.electronAPI.exportS04PDF({ htmlContent: html, filename });

  if (btn) { btn.disabled = false; btn.textContent = '📄 Export PDF'; }

  if (!res.success) {
    if (res.error !== 'Cancelled') toast(`PDF export failed: ${res.error}`, 'error');
    return;
  }
  toast(`PDF saved successfully.`, 'success');
}

/**
 * Build a fully self-contained, print-ready HTML document that mirrors the
 * live 6-step Jamaica TAJ Form S04 layout (2021–2027). All CSS is inlined so
 * Chromium's PDF engine renders it correctly with no external dependencies.
 */
function buildPrintHTML(report, profile = {}) {
  const f     = v => Number(v || 0).toLocaleString('en-JM', { minimumFractionDigits: 2 });
  const fJMD  = v => `$${f(v)}`;
  const today = new Date().toLocaleDateString('en-JM', { year: 'numeric', month: 'long', day: 'numeric' });
  const d     = extractS04GuideData(report, profile);

  const p24Overlaps = d.p24 && Array.isArray(d.p24.overlappingMonths) ? d.p24.overlappingMonths : [];
  const maxEmpNis   = d.nisMaxIncome * (d.params.nisRateEmployee || 0.03);
  const overlapMonthNames = p24Overlaps
    .map(m => MONTH_NAMES[(Number(m) || 1) - 1] || String(m))
    .join(', ');

  const expenseBreakdownEntries = Object.entries(report.deductions?.expenseBreakdown || {})
    .filter(([, amt]) => Number(amt) > 0)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  const txByCategory = report.deductions?.transactionsByCategory || {};
  const expenseBreakdownHtml = expenseBreakdownEntries.length ? `
    <div class="expense-breakdown-wrap">
      <div class="expense-breakdown-header">Allowable Expenses Breakdown — click any category to inspect transactions</div>
      ${expenseBreakdownEntries.map(([catName, amt]) => {
        const catTxs = Array.isArray(txByCategory[catName]) ? txByCategory[catName] : [];
        const clickable = catTxs.length > 0;
        return `
          <div class="expense-breakdown-row${clickable ? ' drilldown-clickable' : ''}"${clickable ? ` data-drilldown-cat="${escAttr(catName)}" title="Click to inspect ${catTxs.length} backing transaction${catTxs.length === 1 ? '' : 's'}"` : ''}>
            <span>
              ${escHtml(catName)}
              ${catTxs.length ? `<span class="expense-breakdown-count">${catTxs.length} txn${catTxs.length === 1 ? '' : 's'}</span><span class="drilldown-hint" aria-hidden="true">🔍</span>` : ''}
            </span>
            <span class="tax-amount" style="font-size:12px;">${fmt(amt)}</span>
          </div>
        `;
      }).join('')}
    </div>` : '';

  const is2021        = d.year <= 2021;
  const bOutsideLine  = is2021 ? 'B38/44' : 'B38/45';
  const bOtherLine    = is2021 ? 'B46'    : 'B47';
  const nrTotalLine   = d.hasSolarCredit ? 'F19' : 'F18';
  const afterNrLine   = d.hasSolarCredit ? 'F20' : 'F19';
  const fPayeLine     = d.hasSolarCredit ? 'F21' : 'F20';
  const fIntWhtLine   = d.hasSolarCredit ? 'F23' : 'F22';
  const fSpec3Line    = d.hasSolarCredit ? 'F24' : 'F23';
  const fOtherRefLine = d.hasSolarCredit ? 'F29' : 'F28';
  const refTotalLine  = d.hasSolarCredit ? 'F30' : 'F29';
  const fNetLineLabel = `F${d.sectionFNetLine}`;
  const bTotalLabel   = `B${d.sectionBTotalLine}`;
  const p24Nht        = d.p24?.nhtDeducted || 0;
  const p24Nis        = d.p24?.nisDeducted || 0;
  const edMinWageNote = d.edMinWageExempt
    ? ` — Exempt (Sec G Note 3: below $${f(d.edTaxMinWage)} min wage)`
    : '';

  const row = (line, label, value, bold = false, indent = false) => `
    <tr class="${bold ? 'total-row' : ''}">
      <td class="line-col">${escHtml(line)}</td>
      <td class="label-col${indent ? ' indent' : ''}">${escHtml(label)}</td>
      <td class="value-col">${escHtml(value)}</td>
    </tr>`;

  const sectionHeader = title => `
    <tr class="section-header"><td colspan="3">${escHtml(title)}</td></tr>`;

  const secIRows = [
    ['01', 'Income Tax',                      d.sectionI.incomeTax],
    ['02', 'Education Tax',                   d.sectionI.educationTax],
    ['03', 'National Insurance Scheme (NIS)', d.sectionI.nis],
    ['04', 'National Housing Trust (NHT)',    d.sectionI.nht],
  ];

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<title>S04 Tax Return — ${escHtml(d.year)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: 'Arial', sans-serif;
    font-size: 9.5pt;
    color: #1a1a1a;
    background: #fff;
    padding: 24px 32px;
  }

  /* ── Header ─────────────────────────────────── */
  .header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 14px; border-bottom: 2.5px solid #1a5276; padding-bottom: 12px; }
  .header-left h1 { font-size: 17pt; font-weight: 900; color: #1a5276; letter-spacing: -0.3px; }
  .header-left h2 { font-size: 9.5pt; font-weight: 400; color: #555; margin-top: 2px; }
  .header-right { text-align: right; font-size: 8.5pt; color: #555; line-height: 1.65; }
  .header-right .tax-year { font-size: 13.5pt; font-weight: 800; color: #1a5276; }
  .estimate-banner {
    background: #fff3cd; border: 1px solid #ffc107; border-radius: 5px;
    padding: 6px 12px; font-size: 8.5pt; color: #856404;
    margin-bottom: 10px; text-align: center; font-weight: 600;
  }
  .alert-banner {
    background: #fdecea; border: 1px solid #e74c3c; border-radius: 5px;
    padding: 7px 12px; font-size: 8.5pt; color: #922b21;
    margin-bottom: 10px; line-height: 1.5;
  }

  /* ── Step 1: Taxpayer Info Box ───────────────── */
  .info-box { border: 1px solid #c8d6e0; border-radius: 5px; padding: 10px 14px; margin-bottom: 14px; background: #f4f8fb; }
  .info-box .info-title { font-size: 8pt; font-weight: 700; color: #1a5276; text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 7px; }
  .info-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px 14px; }
  .info-field label { display: block; font-size: 7pt; color: #666; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 2px; }
  .info-field .info-value { font-size: 9pt; font-weight: 600; border-bottom: 1px solid #c8d6e0; padding-bottom: 2px; min-height: 15px; }
  .info-field .info-value.blank { color: #aaa; font-style: italic; font-weight: 400; }

  /* ── Main Tables ─────────────────────────────── */
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
  .line-col  { width: 54px; font-size: 8pt; font-weight: 700; color: #1a5276; text-align: center; vertical-align: middle; padding: 4px 6px; border: 1px solid #d0dde8; background: #f4f8fb; }
  .label-col { padding: 4px 9px; border: 1px solid #d0dde8; vertical-align: middle; font-size: 9pt; }
  .label-col.indent { padding-left: 20px; }
  .value-col { width: 145px; text-align: right; padding: 4px 10px; border: 1px solid #d0dde8; font-family: 'Courier New', monospace; font-size: 9pt; vertical-align: middle; }
  .section-header td { background: #1a5276; color: #fff; font-size: 8.5pt; font-weight: 700; padding: 5px 10px; letter-spacing: 0.03em; border: 1px solid #1a5276; }
  .total-row .label-col { font-weight: 700; background: #eaf1f8; }
  .total-row .value-col { font-weight: 800; background: #eaf1f8; font-size: 9.5pt; }
  .sec-i-th { background: #eaf1f8; color: #1a5276; font-size: 8pt; font-weight: 700; padding: 5px 8px; border: 1px solid #d0dde8; text-align: left; }
  .sec-i-th.num { text-align: right; }

  /* ── Summary Box ─────────────────────────────── */
  .summary-box {
    border: 2px solid #1a5276; border-radius: 5px;
    padding: 10px 14px; margin-bottom: 14px; background: #f4f8fb;
    display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;
  }
  .summary-box .summary-item { text-align: center; }
  .summary-box .summary-label { font-size: 7.5pt; color: #555; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .summary-box .summary-value { font-size: 12pt; font-weight: 800; margin-top: 2px; }
  .summary-box .summary-value.tax   { color: #c0392b; }
  .summary-box .summary-value.net   { color: #1e8449; }
  .summary-box .summary-value.gross { color: #1a5276; }

  /* ── Notes ───────────────────────────────────── */
  .notes { margin-top: 14px; border-top: 1px solid #c8d6e0; padding-top: 8px; }
  .notes p { font-size: 7.5pt; color: #666; line-height: 1.65; margin-bottom: 2px; }
  .notes p::before { content: '• '; color: #1a5276; }

  /* ── Signature block ─────────────────────────── */
  .sig-block { margin-top: 18px; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 20px; }
  .sig-field { border-bottom: 1px solid #555; padding-bottom: 3px; min-height: 26px; }
  .sig-label { font-size: 7.5pt; color: #888; margin-top: 4px; text-align: center; }

  /* ── Footer ──────────────────────────────────── */
  .footer { margin-top: 12px; font-size: 7.5pt; color: #aaa; text-align: center; border-top: 1px solid #eee; padding-top: 6px; }

  @media print { body { padding: 14px 20px; } }
</style>
</head>
<body>

  <!-- Header -->
  <div class="header">
    <div class="header-left">
      <h1>Form S04 — Self-Employed Annual Return</h1>
      <h2>Tax Administration Jamaica (TAJ) &nbsp;·&nbsp; Income Tax Act (6-Step Layout)</h2>
    </div>
    <div class="header-right">
      <div class="tax-year">Tax Year ${escHtml(d.year)}</div>
      <div>Generated: ${escHtml(today)}</div>
      <div style="font-size:8pt;margin-top:3px;">Accounting Period: January 1 – December 31, ${escHtml(d.year)}</div>
    </div>
  </div>

  <div class="estimate-banner">
    ⚠ ESTIMATE FOR REFERENCE ONLY — Verify all figures before submitting to TAJ. Not a legal filing document.${d.params.provisional ? ` (${escHtml(d.year)} tax parameters are provisional pending TAJ's Technical Advisory.)` : ''}
  </div>

  ${p24Overlaps.length > 0 ? `
  <div class="estimate-banner" style="text-align:left;font-weight:400;">
    <strong>⚠ Overlapping P24 Employers (${escHtml(overlapMonthNames)}):</strong> Multiple employers in the same month may each have applied the monthly threshold (reconciled below) and combined NIS may exceed the $${f(d.nisMaxIncome)} annual ceiling.
  </div>` : ''}

  ${d.p24NisOver > 0 ? `
  <div class="alert-banner">
    <strong>⚠ MLSS / TAJ NIS Overpayment Refund (${fJMD(d.p24NisOver)}):</strong> Employers withheld ${fJMD(d.p24.nisDeducted)} in employee NIS, exceeding the ${fJMD(maxEmpNis)} annual employee maximum. Claim ${fJMD(d.p24NisOver)} separately from MLSS / TAJ (not credited against S04 Income Tax).
  </div>` : ''}

  <!-- Step 1: General Information -->
  <div class="info-box">
    <div class="info-title">Step 1 — General Information</div>
    <div class="info-grid">
      <div class="info-field">
        <label>Full Legal Name</label>
        <div class="info-value ${d.prof.fullName ? '' : 'blank'}">${d.prof.fullName ? escHtml(d.prof.fullName) : '____________________'}</div>
      </div>
      <div class="info-field">
        <label>TRN</label>
        <div class="info-value ${d.prof.trn ? '' : 'blank'}">${d.prof.trn ? escHtml(d.prof.trn) : '___-___-___'}</div>
      </div>
      <div class="info-field">
        <label>NIS Number</label>
        <div class="info-value ${d.prof.nisNumber ? '' : 'blank'}">${d.prof.nisNumber ? escHtml(d.prof.nisNumber) : '__________'}</div>
      </div>
      <div class="info-field">
        <label>Contact Number</label>
        <div class="info-value ${d.prof.contactNumber ? '' : 'blank'}">${d.prof.contactNumber ? escHtml(d.prof.contactNumber) : '(876)-___-____'}</div>
      </div>
      <div class="info-field">
        <label>Business / Trading Name</label>
        <div class="info-value ${d.prof.businessName ? '' : 'blank'}">${d.prof.businessName ? escHtml(d.prof.businessName) : '____________________'}</div>
      </div>
      <div class="info-field">
        <label>Address</label>
        <div class="info-value ${d.prof.address ? '' : 'blank'}">${d.prof.address ? escHtml(d.prof.address) : '____________________'}</div>
      </div>
      <div class="info-field">
        <label>Start Date of Trade</label>
        <div class="info-value ${d.prof.startDateOfTrade ? '' : 'blank'}">${d.prof.startDateOfTrade ? escHtml(d.prof.startDateOfTrade) : 'YYYY-MM-DD'}</div>
      </div>
      <div class="info-field">
        <label>Resident Status / Period</label>
        <div class="info-value">Resident · Jan 1–Dec 31, ${escHtml(d.year)}</div>
      </div>
    </div>
  </div>

  <!-- Top-level Summary -->
  <div class="summary-box">
    <div class="summary-item">
      <div class="summary-label">Total Income (Sec B)</div>
      <div class="summary-value gross">${fJMD(d.sectionBTotal)}</div>
    </div>
    <div class="summary-item">
      <div class="summary-label">Statutory Income (D09)</div>
      <div class="summary-value gross">${fJMD(d.statutoryIncomeFinal)}</div>
    </div>
    <div class="summary-item">
      <div class="summary-label">Total Payable (Sec I)</div>
      <div class="summary-value tax">${fJMD(d.sectionI.totalPayable)}</div>
    </div>
    <div class="summary-item">
      <div class="summary-label">Balance Due (Col c)</div>
      <div class="summary-value tax">${fJMD(d.sectionI.totalBalanceDue)}</div>
    </div>
    ${d.incomeTaxRefundable > 0 ? `
    <div class="summary-item">
      <div class="summary-label">Income Tax Refundable</div>
      <div class="summary-value net">${fJMD(d.incomeTaxRefundable)}</div>
    </div>` : ''}
    <div class="summary-item">
      <div class="summary-label">Net After Tax</div>
      <div class="summary-value net">${fJMD(d.sum.netIncomeAfterTax)}</div>
    </div>
  </div>

  <!-- Step 2: Section B — Summary of Income -->
  <table>
    ${sectionHeader(`STEP 2 — SECTION B: SUMMARY OF INCOME (TOTAL LINE ${d.sectionBTotalLine})`)}
    ${row('B01',    'Gross Receipts / Sales (Business / Profession)',   fJMD(d.businessGross))}
    ${row('B04',    'Allowable Business Expenses (Schedule 1 Line 38)', fJMD(d.businessExpenses))}
    ${row('B07',    'Net Profit from Business / Profession',            fJMD(d.businessNetProfit))}
    ${row('B09/11', 'Rental Income',                                    fJMD(d.rentalIncome))}
    ${row('B12/24', 'Employment Income (P24 Gross Emoluments)',         fJMD(d.employmentIncome))}
    ${row('B32/37', 'Investment Income (Dividends / Interest)',         fJMD(d.investmentIncome))}
    ${row(bOutsideLine, 'Income from Outside the Island (Foreign-Sourced)', fJMD(d.foreignIncome))}
    ${row(bOtherLine,   'Other Income',                                     fJMD(d.otherIncome))}
    ${row(bTotalLabel, `TOTAL INCOME  (Section B Line ${d.sectionBTotalLine})`, fJMD(d.sectionBTotal), true)}
  </table>

  <!-- Step 2 (cont.): Schedule 1 Page 1 -->
  <table>
    ${sectionHeader('STEP 2 (CONT.) — SCHEDULE 1 PAGE 1: ALLOWABLE BUSINESS EXPENSES (LINES 8–37)')}
    ${d.schedule1Lines.length
      ? d.schedule1Lines.map(item => {
          let html = row(`S1-${String(item.line).padStart(2, '0')}`, item.label, fJMD(item.amount));
          if (item.line === 37 && item.categories.length > 0) {
            html += item.categories
              .filter(c => Number(c.amount || 0) > 0)
              .map(c => row('↳', c.category || 'Other', fJMD(c.amount), false, true))
              .join('');
          }
          return html;
        }).join('')
      : row('S1-37', 'Other Expenses (unitemized / legacy report)', fJMD(d.sched1TotalExpenses))}
    ${row('S1-38', 'TOTAL ALLOWABLE EXPENSES  (Schedule 1 Line 38)', fJMD(d.sched1TotalExpenses), true)}
    ${row('S1-39', 'NET PROFIT / (LOSS)  (Schedule 1 Line 39)',      fJMD(d.sched1NetProfit), true)}
  </table>

  <!-- Step 3: Sections C, D & E -->
  <table>
    ${sectionHeader('STEP 3 — SECTIONS C, D & E: DEDUCTIONS, LOSSES & STATUTORY INCOME')}
    ${row('D01', 'Capital Allowances',                                            fJMD(d.capitalAllowances))}
    ${row('D02', 'Covenanted Donations',                                          fJMD(d.covenantedDonations))}
    ${row('D04', 'Self-Employed NIS Contributions (6% SE)',                       fJMD(d.seNis))}
    ${row('D05', `Available Losses Claimed (Section E Line 4)${report.lossRelief?.capApplied ? ' — 50% cap applied' : ''}`, fJMD(d.lossApplied))}
    ${report.lossRelief ? row('E-BF', 'Section E — Losses Brought Forward (from prior S04)', fJMD(report.lossRelief.lossesBroughtForward), false, true) : ''}
    ${report.lossRelief ? row('E-CF', `Section E — Losses Carried Forward to ${d.year + 1}`, fJMD(report.lossRelief.lossCarriedForward), false, true) : ''}
    ${row('D06', 'Approved Retirement Scheme',                                    fJMD(d.approvedRetirementScheme))}
    ${row('D07', 'Other Donations',                                               fJMD(d.otherDonations))}
    ${d.p24Pension > 0 ? row('P24', 'P24 Approved Pension / Superannuation Deducted', fJMD(d.p24Pension), false, true) : ''}
    ${row('D09', 'STATUTORY INCOME  (Section D Line 9)',                          fJMD(d.statutoryIncomeFinal), true)}
  </table>

  <!-- Step 4: Section F — Income Tax -->
  <table>
    ${sectionHeader(`STEP 4 — SECTION F: INCOME TAX (NET LINE ${d.sectionFNetLine})`)}
    ${row('F02',    'Statutory Income',                                           fJMD(d.statutoryIncomeFinal))}
    ${row('F03',    '0% Personal Income Tax Threshold',                           fJMD(d.threshold))}
    ${row('F05/06', `25% Tax Band (${fJMD(d.band1Taxable)} @ 25%)`,               fJMD(d.band1Tax))}
    ${row('F07/08', `30% Tax Band (${fJMD(d.band2Taxable)} @ 30% above $${f(d.band1Max)})`, fJMD(d.band2Tax))}
    ${row('F11',    'TOTAL INCOME TAX BEFORE CREDITS  (Line 11)',                 fJMD(d.taxBeforeCredits), true)}
    ${row('F13',    "Non-Refundable Credit: Contractor's Levy",                   fJMD(d.contractorsLevy), false, true)}
    ${row('F16',    'Non-Refundable Credit: Other Non-Refundable Credits',        fJMD(d.otherNonRefundableCredits), false, true)}
    ${d.hasSolarCredit ? row('F18', 'Non-Refundable Credit: Residential Solar PV Credit (2023+)', fJMD(d.solarPvCredit), false, true) : ''}
    ${row(nrTotalLine, `Total Non-Refundable Credits  (Line ${nrTotalLine.slice(1)})`, fJMD(d.totalNonRefundable))}
    ${row(afterNrLine, `Tax After Non-Refundable Credits  (Line ${afterNrLine.slice(1)})`, fJMD(d.taxAfterNonRefundable))}
    ${row(fPayeLine,     'Refundable Credit: PAYE Income Tax Withheld (P24)',          fJMD(d.payeCredit), false, true)}
    ${row(fIntWhtLine,   'Refundable Credit: Tax Deducted from Gross Interest',        fJMD(d.interestTaxWithheld), false, true)}
    ${row(fSpec3Line,    'Refundable Credit: 3% Tax Withheld on Specified Services',   fJMD(d.specifiedServices3Pct), false, true)}
    ${row(fOtherRefLine, 'Refundable Credit: Other Refundable Credits',                fJMD(d.otherRefundableCredits), false, true)}
    ${row(refTotalLine, 'Total Refundable Credits',                               fJMD(d.totalRefundable))}
    ${row(fNetLineLabel,
      d.incomeTaxRefundable > 0
        ? `NET INCOME TAX REFUNDABLE  (Section F Line ${d.sectionFNetLine})`
        : `NET INCOME TAX PAYABLE  (Section F Line ${d.sectionFNetLine})`,
      d.incomeTaxRefundable > 0 ? `(${fJMD(d.incomeTaxRefundable)})` : fJMD(d.netIncomeTaxPayable), true)}
  </table>

  <!-- Step 4 (cont.): Section G — Education Tax -->
  <table>
    ${sectionHeader('STEP 4 (CONT.) — SECTION G: EDUCATION TAX (2.25% SELF-EMPLOYED)')}
    ${row('G01', 'Investment Income Excluded',                                    fJMD(d.edInvestmentExcluded))}
    ${row('G03', `Assessable Earnings for Education Tax${edMinWageNote}`,         fJMD(d.edAssessableEarnings))}
    ${row('G04', 'Education Tax Payable (2.25%)',                                 fJMD(d.edTaxPayable))}
    ${row('G05', 'P24 Education Tax Withheld (Employment — informational)',       fJMD(d.edP24Withheld))}
    ${row('G06', 'NET EDUCATION TAX PAYABLE ON S04  (Section G Line 6)',          fJMD(d.edNetPayable), true)}
  </table>

  <!-- Step 5: Schedule A (NHT), Schedule B (NIS) & Schedule 8 (Connected Persons) -->
  <table>
    ${sectionHeader('STEP 5 — SCHEDULE A (NHT 3% SE), SCHEDULE B (NIS 6% SE) & SCHEDULE 8')}
    ${row('A-BASE', 'Schedule A — NHT Assessable SE Net Profit (excl. Investment & P24)', fJMD(d.nhtAssessable))}
    ${row('A-C10',  'Schedule A, Sec C Line 10 — NHT Deducted by Employer (P24)',         fJMD(p24Nht), false, true)}
    ${row('A-NHT',  'Schedule A, Sec C Line 11 — Net Self-Employed NHT Payable (3%)',     fJMD(d.seNht), true)}
    ${row('B-CAP',  `Schedule B — NIS Shared Ceiling ($${f(d.nisMaxIncome)}) / Min Floor ($${f(d.nisMinContribution)})`, d.nisFloorApplied ? `Floor applied ($${f(d.nisMinContribution)})` : `$${f(d.nisMaxIncome)} ceiling`)}
    ${row('B-C09',  'Schedule B, Sec C Line 9 — NIS Deducted by Employer (P24)',          fJMD(p24Nis), false, true)}
    ${row('B-NIS',  'Schedule B, Sec C Line 10 — Net Self-Employed NIS Payable (6%)',     fJMD(d.seNis), true)}
    ${d.p24NisOver > 0 ? row('MLSS', 'P24 Employee NIS Overpayment (claim separately from MLSS/TAJ)', fJMD(d.p24NisOver), false, true) : ''}
    ${row('H01',    'Schedule 8 — Related Party Transactions',                            d.hasRelatedPartyTransactions ? 'Yes' : 'No')}
  </table>

  ${d.hasRelatedPartyTransactions ? `
  <!-- Step 5 (cont.): Schedule 8 Part II — Table (a) & Table (b) -->
  <table>
    <tr class="section-header"><td colspan="5">SCHEDULE 8 PART II — TABLE (a): CONNECTED PERSONS</td></tr>
    <tr>
      <th class="sec-i-th">Name</th>
      <th class="sec-i-th">Relationship</th>
      <th class="sec-i-th">Country</th>
      <th class="sec-i-th">Location</th>
      <th class="sec-i-th">Description</th>
    </tr>
    ${d.connectedPersonsEntries.map(cp => `
    <tr>
      <td class="label-col"><strong>${escHtml(cp.name || '')}</strong></td>
      <td class="label-col">${escHtml(cp.relationship || '')}</td>
      <td class="label-col">${escHtml(cp.country || 'Jamaica')}</td>
      <td class="label-col">${escHtml(cp.location || 'Jamaica')}</td>
      <td class="label-col">${escHtml(cp.description || '')}</td>
    </tr>`).join('')}
  </table>
  <table>
    <tr class="section-header"><td colspan="3">SCHEDULE 8 PART II — TABLE (b): TRANSACTIONS WITH CONNECTED PERSONS</td></tr>
    <tr>
      <th class="sec-i-th num" style="width:150px;">Expenditure (JMD)</th>
      <th class="sec-i-th num" style="width:150px;">Income (JMD)</th>
      <th class="sec-i-th">Connected Person</th>
    </tr>
    ${d.connectedPersonsEntries.map(cp => `
    <tr>
      <td class="value-col">${escHtml(fJMD(cp.expenditure))}</td>
      <td class="value-col">${escHtml(fJMD(cp.income))}</td>
      <td class="label-col">${escHtml(cp.name || '')}</td>
    </tr>`).join('')}
  </table>` : ''}

  <!-- Step 6: Section I — Summary & Balance Due -->
  <table>
    <tr class="section-header"><td colspan="5">STEP 6 — SECTION I: SUMMARY &amp; BALANCE DUE (LINES 01–04)</td></tr>
    <tr>
      <th class="sec-i-th" style="width:54px;text-align:center;">Line</th>
      <th class="sec-i-th">Tax Type</th>
      <th class="sec-i-th num" style="width:120px;">(a) Net Payable</th>
      <th class="sec-i-th num" style="width:120px;">(b) Est. S04A Paid</th>
      <th class="sec-i-th num" style="width:120px;">(c) Balance Due</th>
    </tr>
    ${secIRows.map(([line, label, r]) => `
    <tr>
      <td class="line-col">${escHtml(line)}</td>
      <td class="label-col">${escHtml(label)}</td>
      <td class="value-col">${escHtml(fJMD(r.payable))}</td>
      <td class="value-col">${escHtml(fJMD(r.estimatedPaid))}</td>
      <td class="value-col"><strong>${escHtml(fJMD(r.balanceDue))}</strong></td>
    </tr>`).join('')}
    <tr class="total-row">
      <td class="line-col">TOT</td>
      <td class="label-col">TOTAL S04 LIABILITY &amp; BALANCE DUE</td>
      <td class="value-col">${escHtml(fJMD(d.sectionI.totalPayable))}</td>
      <td class="value-col">${escHtml(fJMD(d.sectionI.totalEstimatedPaid))}</td>
      <td class="value-col">${escHtml(fJMD(d.sectionI.totalBalanceDue))}</td>
    </tr>
  </table>

  <!-- Notes -->
  <div class="notes">
    ${(report.notes || []).map(n => `<p>${escHtml(String(n))}</p>`).join('')}
  </div>

  <!-- Signature block -->
  <div class="sig-block">
    <div>
      <div class="sig-field"></div>
      <div class="sig-label">Taxpayer Signature</div>
    </div>
    <div>
      <div class="sig-field"></div>
      <div class="sig-label">Date</div>
    </div>
    <div>
      <div class="sig-field"></div>
      <div class="sig-label">TAJ Reference / Receipt No.</div>
    </div>
  </div>

  <div class="footer">
    Generated by MiTax &nbsp;·&nbsp; ${escHtml(today)} &nbsp;·&nbsp; FOR REFERENCE ONLY — This is not a legal filing document.
    File your official return at mytaxes.ads.taj.gov.jm
  </div>

</body>
</html>`;
}

// ─── Standalone P&L PDF Export ────────────────────────────────────────────────

async function exportPnLPDF(report) {
  const btn = document.getElementById('export-pnl-pdf-btn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Building P&L…'; }

  const profile  = getProfile();
  const html     = buildPnLPrintHTML(report, profile);
  const filename = `PnL-${report.year}.pdf`;

  const res = await window.electronAPI.exportS04PDF({ htmlContent: html, filename });

  if (btn) { btn.disabled = false; btn.textContent = '📊 Export P&L PDF'; }

  if (!res.success) {
    if (res.error !== 'Cancelled') toast(`P&L PDF export failed: ${res.error}`, 'error');
    return;
  }
  toast('P&L PDF saved successfully.', 'success');
}

/**
 * Build a standalone, print-ready Statement of Income & Expenditure (Profit & Loss)
 * HTML document (Gross Receipts, Schedule 1 Expenses Lines 8–37 incl. itemized Line 37,
 * and Net Profit / (Loss)) without the tax-estimate disclaimer banner.
 */
function buildPnLPrintHTML(report, profile = {}) {
  const f      = v => Number(v || 0).toLocaleString('en-JM', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fJMD   = v => {
    const n = Number(v || 0);
    return n < 0 ? `($${f(Math.abs(n))})` : `$${f(n)}`;
  };
  const today  = new Date().toLocaleDateString('en-JM', { year: 'numeric', month: 'long', day: 'numeric' });
  const d      = extractS04GuideData(report, profile);
  const entity = d.prof.businessName || d.prof.fullName || 'Self-Employed Business';

  const expenseRowsHtml = d.schedule1Lines.length
    ? d.schedule1Lines.map(item => {
        let html = `
          <tr>
            <td class="line-col">${escHtml(String(item.line).padStart(2, '0'))}</td>
            <td class="label-col">${escHtml(item.label)}</td>
            <td class="value-col">${escHtml(fJMD(item.amount))}</td>
          </tr>`;
        if (item.line === 37 && item.categories.length > 0) {
          html += item.categories
            .filter(c => Number(c.amount || 0) > 0)
            .map(c => `
              <tr class="sub-row">
                <td class="line-col"></td>
                <td class="label-col indent">↳ ${escHtml(c.category || 'Other')}</td>
                <td class="value-col sub-val">${escHtml(fJMD(c.amount))}</td>
              </tr>`)
            .join('');
        }
        return html;
      }).join('')
    : `
      <tr>
        <td class="line-col">37</td>
        <td class="label-col">Other Operating Expenses</td>
        <td class="value-col">${escHtml(fJMD(d.sched1TotalExpenses))}</td>
      </tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<title>Statement of Income &amp; Expenditure (Profit &amp; Loss) — ${escHtml(d.year)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: 'Arial', sans-serif;
    font-size: 10pt;
    color: #1a1a1a;
    background: #fff;
    padding: 32px 40px;
  }
  .header {
    display: flex; justify-content: space-between; align-items: flex-start;
    border-bottom: 2.5px solid #1a5276; padding-bottom: 14px; margin-bottom: 20px;
  }
  .header-left h1 { font-size: 16pt; font-weight: 800; color: #1a5276; }
  .header-left h2 { font-size: 11pt; font-weight: 600; color: #333; margin-top: 3px; }
  .header-left .meta { font-size: 8.5pt; color: #555; margin-top: 4px; line-height: 1.5; }
  .header-right { text-align: right; font-size: 8.5pt; color: #555; line-height: 1.6; }
  .header-right .period { font-size: 10.5pt; font-weight: 700; color: #1a5276; }

  table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
  .sec-row td {
    background: #1a5276; color: #fff; font-size: 9pt; font-weight: 700;
    padding: 6px 10px; letter-spacing: 0.04em; text-transform: uppercase;
    border: 1px solid #1a5276;
  }
  .line-col {
    width: 48px; text-align: center; font-size: 8.5pt; font-weight: 700;
    color: #1a5276; padding: 6px 6px; border: 1px solid #d5e0ea; background: #f5f9fc;
  }
  .label-col { padding: 6px 10px; border: 1px solid #d5e0ea; font-size: 9.5pt; }
  .label-col.indent { padding-left: 24px; color: #555; font-size: 8.5pt; }
  .value-col {
    width: 160px; text-align: right; padding: 6px 12px;
    border: 1px solid #d5e0ea; font-family: 'Courier New', monospace; font-size: 9.5pt;
  }
  .sub-row td { background: #fbfdff; }
  .sub-val { color: #555; font-size: 8.5pt; }
  .total-row td {
    font-weight: 700; background: #eaf1f8; border-top: 1.5px solid #1a5276;
  }
  .net-row td {
    font-weight: 800; font-size: 10.5pt; background: #e3f2e8;
    border-top: 2px solid #1e8449; border-bottom: 2px solid #1e8449;
  }
  .net-row.loss td {
    background: #fdecea; border-top: 2px solid #c0392b; border-bottom: 2px solid #c0392b;
  }
  .net-row .value-col { color: #1e8449; font-size: 11pt; }
  .net-row.loss .value-col { color: #c0392b; }

  .sig-block { margin-top: 32px; display: grid; grid-template-columns: 1fr 1fr; gap: 36px; }
  .sig-line { border-bottom: 1px solid #555; min-height: 28px; }
  .sig-label { font-size: 8pt; color: #666; margin-top: 4px; }
  .footer {
    margin-top: 24px; border-top: 1px solid #e0e0e0; padding-top: 8px;
    font-size: 8pt; color: #888; text-align: center;
  }
  @media print { body { padding: 18px 24px; } }
</style>
</head>
<body>
  <div class="header">
    <div class="header-left">
      <h1>${escHtml(entity)}</h1>
      <h2>Statement of Income &amp; Expenditure (Profit &amp; Loss)</h2>
      <div class="meta">
        ${d.prof.fullName && d.prof.businessName ? `Proprietor: ${escHtml(d.prof.fullName)}<br/>` : ''}
        ${d.prof.trn ? `TRN: ${escHtml(d.prof.trn)}` : ''}${d.prof.trn && d.prof.address ? ' &nbsp;·&nbsp; ' : ''}${d.prof.address ? escHtml(d.prof.address) : ''}
      </div>
    </div>
    <div class="header-right">
      <div class="period">For the Year Ended December 31, ${escHtml(d.year)}</div>
      <div>Currency: Jamaican Dollars (JMD)</div>
      <div>Prepared: ${escHtml(today)}</div>
    </div>
  </div>

  <table>
    <tr class="sec-row"><td colspan="3">Income</td></tr>
    <tr>
      <td class="line-col">01</td>
      <td class="label-col">Gross Receipts / Sales / Professional Income</td>
      <td class="value-col">${escHtml(fJMD(d.businessGross))}</td>
    </tr>
    <tr class="total-row">
      <td class="line-col"></td>
      <td class="label-col">TOTAL GROSS INCOME</td>
      <td class="value-col">${escHtml(fJMD(d.businessGross))}</td>
    </tr>
  </table>

  <table>
    <tr class="sec-row"><td colspan="3">Operating &amp; Allowable Expenses (Schedule 1, Lines 8–37)</td></tr>
    ${expenseRowsHtml}
    <tr class="total-row">
      <td class="line-col">38</td>
      <td class="label-col">TOTAL OPERATING EXPENSES</td>
      <td class="value-col">${escHtml(fJMD(d.sched1TotalExpenses))}</td>
    </tr>
  </table>

  <table>
    <tr class="net-row${d.sched1NetProfit < 0 ? ' loss' : ''}">
      <td class="line-col">39</td>
      <td class="label-col">${d.sched1NetProfit < 0 ? 'NET LOSS FOR THE YEAR' : 'NET PROFIT FOR THE YEAR'}</td>
      <td class="value-col">${escHtml(fJMD(d.sched1NetProfit))}</td>
    </tr>
  </table>

  <div class="sig-block">
    <div>
      <div class="sig-line"></div>
      <div class="sig-label">Prepared &amp; Signed By${d.prof.fullName ? ` (${escHtml(d.prof.fullName)})` : ''}</div>
    </div>
    <div>
      <div class="sig-line"></div>
      <div class="sig-label">Date</div>
    </div>
  </div>

  <div class="footer">
    Statement of Income &amp; Expenditure · Accounting Period: January 1 – December 31, ${escHtml(d.year)} · Amounts in JMD
  </div>
</body>
</html>`;
}

// ─── Schedule 1 CSV Export ────────────────────────────────────────────────────

function exportSchedule1CSV(report) {
  const d = extractS04GuideData(report);
  const csvEsc = v => {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const fmtAmt = v => Number(v || 0).toFixed(2);

  const rows = [
    ['Line', 'Section', 'Description', 'Amount (JMD)'],
    ['01', 'Income', 'Gross Receipts / Sales / Income', fmtAmt(d.businessGross)],
  ];

  if (d.schedule1Lines.length) {
    for (const item of d.schedule1Lines) {
      const lineStr = String(item.line).padStart(2, '0');
      rows.push([lineStr, 'Expenses', item.label, fmtAmt(item.amount)]);
      if (item.line === 37 && item.categories.length > 0) {
        for (const c of item.categories) {
          if (Number(c.amount || 0) > 0) {
            rows.push(['37 (Item)', 'Other Expenses Detail', c.category || 'Other', fmtAmt(c.amount)]);
          }
        }
      }
    }
  } else {
    rows.push(['37', 'Expenses', 'Other Expenses', fmtAmt(d.sched1TotalExpenses)]);
  }

  rows.push(['38', 'Summary', 'Total Allowable Expenses', fmtAmt(d.sched1TotalExpenses)]);
  rows.push(['39', 'Summary', 'Net Profit / (Loss)', fmtAmt(d.sched1NetProfit)]);

  const csvContent = rows.map(r => r.map(csvEsc).join(',')).join('\r\n') + '\r\n';
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `Schedule1-${d.year}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`Downloaded Schedule1-${d.year}.csv`, 'success');
}
