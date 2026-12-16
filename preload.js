const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // PDF / CSV Parsing.
  // Pass a path to auto-detect, or { filePath, institution, format } to tell
  // MiTax how to read a statement whose layout it can't recognize.
  parsePDF: (arg) => ipcRenderer.invoke('parse-pdf', arg),
  // Institution / format choices for the import-time override picker.
  getParseOptions: () => ipcRenderer.invoke('parse-options'),

  // LunchMoney Assets
  // The active account's API key is resolved in the main process, never passed
  // from the renderer — these take no key argument.
  getLMAssets:   ()          => ipcRenderer.invoke('get-lm-assets'),
  createLMAsset: (assetData) => ipcRenderer.invoke('create-lm-asset', { assetData }),

  // LunchMoney Payees
  getLMPayees:   ()                                 => ipcRenderer.invoke('get-lm-payees'),
  processPayees: ({ transactions, existingPayees }) => ipcRenderer.invoke('process-payees', { transactions, existingPayees }),

  // LunchMoney Categories
  getLMCategories:  ()        => ipcRenderer.invoke('get-lm-categories'),
  updateTxCategory: (payload) => ipcRenderer.invoke('lm:update-tx-category', payload),

  // Upload Transactions
  uploadTransactions: (payload) => ipcRenderer.invoke('upload-transactions', payload),

  // Coverage from LunchMoney
  getAssetCoverage:   ({ assetId, plaidAccountId, year } = {}) => ipcRenderer.invoke('get-asset-coverage', { assetId, plaidAccountId, year }),
  // Coverage from local DB (months with an uploaded statement, regardless of tx count)
  getDbCoverage:      ({ lmAssetId, year })       => ipcRenderer.invoke('tracker-get-db-coverage',  { lmAssetId, year }),
  // Payee batch update
  updatePayeeBatch:   ({ updates } = {})          => ipcRenderer.invoke('payee-update-batch',       { updates }),

  // CSV Export
  exportCSV: (payload) => ipcRenderer.invoke('export-csv', payload),

  // Local Upload Tracker
  getUploads:       ()          => ipcRenderer.invoke('tracker-get-uploads'),
  saveUpload:       (record)    => ipcRenderer.invoke('tracker-save-upload', record),
  getMissingMonths: (accountId) => ipcRenderer.invoke('tracker-get-missing-months', accountId),
  getAllAccounts:   ()          => ipcRenderer.invoke('tracker-get-all-accounts'),

  // Fix flipped signs (pre-v1.2.18 recovery)
  fixFlippedSigns: ({ uploadId } = {}) => ipcRenderer.invoke('fix-flipped-signs', { uploadId }),
  onFixFlippedProgress: (callback) => {
    const sub = (_, data) => callback(data);
    ipcRenderer.on('fix-flipped-signs:progress', sub);
    return () => ipcRenderer.removeListener('fix-flipped-signs:progress', sub);
  },

  // Per-transaction sign flip (account view)
  flipSingleTransaction: ({ txId } = {}) => ipcRenderer.invoke('flip-single-transaction', { txId }),

  // Reconcile — parse statement and compare against LM transactions
  reconcileStatement: (payload) => ipcRenderer.invoke('reconcile-statement', payload),
  applyReconciliation: (payload) => ipcRenderer.invoke('apply-reconciliation', payload),

  // LunchMoney multi-account management
  lmAccounts: {
    list:      ()              => ipcRenderer.invoke('lm-accounts:list'),
    getActive: ()              => ipcRenderer.invoke('lm-accounts:get-active'),
    add:       (payload)       => ipcRenderer.invoke('lm-accounts:add',     payload),
    switch:    (id)            => ipcRenderer.invoke('lm-accounts:switch',  id),
    remove:    (id)            => ipcRenderer.invoke('lm-accounts:remove',  id),
    migrate:   (payload)       => ipcRenderer.invoke('lm-accounts:migrate', payload),
  },

  // Dashboard
  getDashboardData: (payload) => ipcRenderer.invoke('get-dashboard-data', payload),

  // Account summary view
  getAccountTransactions: (payload) => ipcRenderer.invoke('get-account-transactions', payload),
  getOldestUploadYear:    ()        => ipcRenderer.invoke('get-oldest-upload-year'),

  // Duplicate detection (pre-upload check)
  checkDuplicates: (payload) => ipcRenderer.invoke('check-duplicates', payload),
  // Duplicate + sign-correction classification (supersedes checkDuplicates in
  // the validate modal; see classify-import in main.js)
  classifyImport: (payload) => ipcRenderer.invoke('classify-import', payload),

  // S04 Tax
  generateS04:  (payload) => ipcRenderer.invoke('generate-s04',  payload),
  setupTaxCategories: () => ipcRenderer.invoke('setup-tax-categories'),
  generateS04A: (payload) => ipcRenderer.invoke('generate-s04a', payload),
  exportS04PDF: (payload) => ipcRenderer.invoke('export-s04-pdf', payload),
  taxParamsStatus: (payload) => ipcRenderer.invoke('tax-params:status', payload),

  // Filing history
  saveFilingRecord:   (payload) => ipcRenderer.invoke('save-filing',   payload),
  getFilingRecords:   ()        => ipcRenderer.invoke('get-filings'),
  updateFilingRecord: (payload) => ipcRenderer.invoke('update-filing', payload),
  deleteFilingRecord: (id)      => ipcRenderer.invoke('delete-filing', id),

  // P24 employment income entries
  p24: {
    save:       (payload) => ipcRenderer.invoke('p24:save',         payload),
    getForYear: (year)    => ipcRenderer.invoke('p24:get-for-year', year),
    delete:     (id)      => ipcRenderer.invoke('p24:delete',       id),
  },
  parseP24Pdf: (filePath) => ipcRenderer.invoke('p24:parse-pdf', filePath),

  // File system
  openFileDialog:        ()         => ipcRenderer.invoke('open-file-dialog'),
  // Authorize a drag-and-dropped file for parsing (dialog paths are auto-authorized).
  registerStatementFile: (filePath) => ipcRenderer.invoke('register-statement-file', filePath),
  // Resolve a dropped File's absolute path (File.path was removed in Electron 32).
  getPathForFile:        (file)     => webUtils.getPathForFile(file),

  // Open an allow-listed external URL in the system browser
  openExternal: (url) => ipcRenderer.invoke('open-external', url),

  // ─── Auto-updater ────────────────────────────────────────────────────────
  updater: {
    check:      ()  => ipcRenderer.invoke('updater:check'),
    download:   ()  => ipcRenderer.invoke('updater:download'),
    install:    ()  => ipcRenderer.invoke('updater:install'),
    getVersion: ()  => ipcRenderer.invoke('updater:get-version'),

    // Subscribe to updater events pushed from main process
    on: (channel, callback) => {
      const valid = ['updater:checking', 'updater:available', 'updater:not-available',
                     'updater:progress', 'updater:downloaded', 'updater:error'];
      if (!valid.includes(channel)) return;
      const sub = (_, data) => callback(data);
      ipcRenderer.on(channel, sub);
      // Return unsubscribe function
      return () => ipcRenderer.removeListener(channel, sub);
    },
  },
});
