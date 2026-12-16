# MiTax Changelog

All notable changes to MiTax are documented here.

---

## [1.5.5] — 2026-12-16

### Added
- **Clickable S04 Expense Drilldown & Live LunchMoney Category Editor (`src/tax/s04.js`, `main.js`, `preload.js`, `renderer/`):**
  - Attached per-category `deductions.transactionsByCategory` and per-line `schedule1.lines[i].transactions` (sorted largest-first) to every S04 report so users can audit the exact transactions backing any expense figure.
  - Added clickable **Allowable Expenses Breakdown** rows in the S04 report (and expense rows in the Classification Audit table) plus clickable **Schedule 1 (`S1-08..S1-37`)** and `S1-37` sub-item rows in the TAJ Field Guide, opening `#tx-drilldown-modal`.
  - Added inline LunchMoney category editing via new IPC `lm:update-tx-category` (`updateTransaction(apiKey, id, { category_id })`) with live `✓ Saved` feedback, offline read-only guard, and a one-click `↻ Regenerate S04` button once changes are saved.

---

## [1.5.4] — 2026-12-16

### Fixed
- **LunchMoney API v2 category name resolution in S04 & Schedule 1 (`src/tax/s04.js`, `src/tax/classify.js`):**
  - LunchMoney API v2 `/v2/transactions` returns `category_id` without `category_name`; `generateS04` now resolves category labels from `lmCategories` by `category_id` so every business expense category populates its exact name and **Schedule 1 Line (`8–37`)** instead of collapsing into `Uncategorized`.
  - Expanded `DEDUCTIBLE_KEYWORDS` to include `business`, `motor vehicle`, `bank charges`, `travelling`, `repairs`, `maintenance`, and `licenses` so dedicated `Business — ...` sub-categories auto-detect as deductible expenses.
- **Bizpay P24 PDF parser (`src/parsers/p24-pdf.js`):**
  - Fixed multi-line wrapped `(2) / PRESENT / EMPLOYMENT` extraction, 8-column Bizpay rows (`FRC = 52.00` + `WAGEL REL.` + `TOTAL N.I.S.`), and added a fallback to the bottom `PAY (2) - (4)` totals bar so `Gross Emoluments` and `NIS` parse reliably.

---

## [1.5.3] — 2026-12-16

### Added
- **Annual P24, TAJ P24 Modal Breakdown & Bizpay P24 PDF Parser (`src/p24.js`, `src/parsers/p24-pdf.js`, `main.js`, `preload.js`, `renderer/`):**
  - Added **Full Year / Annual P24** (`month = 0`, default) alongside monthly slips, excluded from monthly employer-overlap warnings.
  - Added 12 additive encrypted/schema TAJ P24 breakdown fields (`is_current_employment`, previous employment pay/tax `1a`/`1b`, allowances `3a`–`3e`, benefits `4a`–`4c`, and agreed expenses `6c`) with a collapsible modal section and Step 2 (cont.) TAJ Field Guide entries with Smart Copy.
  - Added `📄 Import P24 PDF` parser (`parseP24Text` / `parseP24Pdf`) for Bizpay / MC Systems `Certificate of Pay and Tax Deducted (P24)` (`P9 - P24 - C7`) PDFs, auto-filling annual P24 fields and saving the extracted NIS # to a blank Taxpayer Profile.
- **Connected Persons / Related-Party Registry — Schedule 8 (`src/tax/s04.js`, `renderer/`):**
  - Added a Settings card to manage Connected Persons (`name`, `keywords`, `relationship`, `country`, `location`, `description`), persisted in `localStorage` and passed into `generateS04`.
  - Tallies exact `income` and net `expenditure` per connected person across active transactions (omitting zero-activity entries) and renders **Step 5 Schedule 8** (`H01` + copy-ready Part II Tables `a` & `b`) in both the TAJ Field Guide and printable PDF.
- **Standalone P&L PDF & Schedule 1 CSV Exports (`renderer/app.js`, `renderer/index.html`):**
  - Added `📊 Export P&L PDF` for a standalone Statement of Income & Expenditure (without tax-estimate disclaimers) and `📑 Schedule 1 CSV` for one-click CSV download of TAJ Schedule 1 expense lines.

### Fixed
- **Draft-first GitHub Release publishing (`.github/workflows/release.yml`):**
  - Release creation now passes `--draft` and publishes via a final `publish` job (`needs: [release, build]`) only after all OS builds finish uploading `latest.yml` and installers, preventing auto-updaters from seeing an empty release mid-build.

---

## [1.5.2] — 2026-12-16

### Improved
- **TAJ e-Services Field Guide UX overhaul across all years (2021–2027):**
  - **Steps 1–5 now display editable TAJ inputs only**, matching the exact boxes shown on TAJ's wizard screens in top-to-bottom order (year-accurate for `2021`, `2022`, and `2023–2027`).
  - **Smart Copy buttons:** `Copy` buttons now appear only on **non-zero editable inputs**; `$0.00` optional fields are dimmed with a `Leave 0.00` badge, and auto-calculated lines show an `Auto` pill with no Copy button.
  - **Itemized `Schedule 1, Line 37 (Other Expenses)`:** Renders per-category sub-rows underneath `S1-37` (in both the Field Guide and exported PDF) plus a one-click `Copy` text list (`S1-37L`) ready to paste into TAJ's `37. Other Expenses (List)` box.
  - **Step 6 Final Review & Verification:** Consolidates all TAJ auto-calculated lines (`S1-38/39`, `B49/50`, `D04/05/09`, `E05`, `F02–F11`, `F30/31`, `G03/06`, `Schedules A & B`, and `Section I`) into one clean read-only cross-check section.

---

## [1.5.1] — 2026-12-16

### Fixed
- **TAJ Field Guide & PDF Export (exact 2021–2026 year-by-year alignment):**
  - Updated **Step 1 (`General Information`)** to render the exact 2021 layout (omitting Contact Number, First Time Filing, and Accounts Prepared / Preparer fields introduced in 2022).
  - Fixed **2021 Section B** shifted lines (`B38/44` Outside Island, `B46` Other Income, `B49` Total Income) and moved **Schedule 1 Page 1** (`Lines 1, 8–39`) ahead of Section B with `[Enter in Schedule 1]` / `[Auto]` hints.
  - Fixed **2021–2022 Section F** shifted Refundable Credit lines (`F20` PAYE, `F22` Interest WHT, `F23` 3% Specified Services, `F28` Other Refundable, `F29` Total Refundable, `F30` Net Tax).
  - Added editable **Step 5** P24 employer credit lines (`Schedule A, Sec C Line 10` NHT and `Schedule B, Sec C Line 9` NIS).
  - Updated Field Guide **Copy** buttons to copy plain numeric values (`1234.56`) instead of formatted `"$1,234.56 JMD"` strings so values paste directly into TAJ numeric boxes.

---

## [1.5.0] — 2026-12-16

### Added
- **Live Jamaica TAJ Form S04 (2021–2027) portal alignment (`src/tax/s04.js`, `src/tax/classify.js`, `src/filings.js`, `main.js`, `renderer/index.html`, `renderer/app.js`, `renderer/styles.css`).**
  - **2021–2027 `TAX_PARAMS`:** Added historical 2021 and 2022 parameters (weighted NIS ceilings `$2,625,000` → `$157,500` and `$4,500,000` → `$270,000`; year-accurate Section B Total Line 49/50 and Section F Net Line 30/31; Solar PV Credit availability gated to 2023+), updated 2025 personal threshold to live TAJ Section F Line 03 (`$1,774,554`), and added year-specific `edTaxMinWage`, `lossGrossSalesLimit` (`$10M` 2021–2024 / `$13.75M` 2025 / `$15M` 2026+), and `nisMinContribution` (`$13,000`).
  - **Schedule 1 Page 1 Expense Lines (Lines 8–37):** Exported all 30 verbatim TAJ Schedule 1 lines (`SCHEDULE1_EXPENSE_LINES`) with automatic word-boundary mapping (`mapExpenseToSchedule1Line`), optional per-category Schedule 1 line override in the Category Mapping UI, and full `report.schedule1` aggregation.
  - **Section D Deductions & Section F Tax Credits:** Added optional inputs and calculations for Capital Allowances (Sec D Line 1), Covenanted Donations (Line 2), Approved Retirement Scheme (Line 6, automatically gated on P24 pension = $0), Other Donations (Line 7), Non-Refundable Credits (Contractor's Levy, Residential Solar PV Credit 2023+, Other Non-Refundable), and Refundable Credits (Interest Tax Withheld, 3% Specified Services, Other Refundable).
  - **Section I Summary & S04A Auto-Credit:** Added `getS04APaidForYear(year)` to sum encrypted S04A quarterly payments from filing history into Section I Column (b), with a manual override input (`tax-s04a-paid`).
  - **Step 1 Taxpayer Profile & 6-Step TAJ Filing Guide / PDF Export:** Added NIS Number, Contact Number, Start Date of Trade, and "Within first 6 years of trading?" fields to Taxpayer Profile, and rebuilt both the on-screen TAJ Filing Guide and printable PDF export to mirror TAJ's 6 wizard steps with year-accurate line numbers and per-line Copy buttons.

### Changed
- **Jamaica S04 statutory levy & loss-relief rules (`src/tax/s04.js`).**
  - Excluded investment income from NIS (6%), NHT (3%), and Education Tax (2.25%) while retaining it in Section B Total Income and Section F Income Tax.
  - Enforced the `$13,000` annual NIS minimum contribution floor (Schedule B) for positive self-employed trade profit.
  - Updated Education Tax (Section G) to assess on post-loss self-employed statutory income (Section D Line 9) and apply the Section G Note 3 minimum-wage exemption (`$0` below `edTaxMinWage`).
  - Updated Section E Line 4 loss relief to allow 100% loss claims when within the first 6 years of trading or when gross business receipts are below the year's `lossGrossSalesLimit` (otherwise capped at 50%).

### Fixed
- **UNFCU dormant zero-activity statements (`src/parsers/unfcu.js`).** Positively recognized UNFCU account sections carrying `"No activity this statement period"` or `"0 Credit(s) This Period"` + `"0 Debit(s) This Period"` and marked them `emptyPeriod: true`, preventing valid zero-activity statements from being misreported as unsupported or scanned-image PDFs.

---

## [1.4.0] — 2026-12-15

### Added
- **Zero-dependency `.xlsx` statement import (`src/parsers/xlsx.js`).** `.xlsx` files accepted by the file picker and drag-and-drop zone now parse natively without external dependencies (avoiding vulnerable SheetJS npm releases). Includes zip-bomb size/entry caps, CRC-32 validation, path-traversal and XXE guards, multi-row bank preamble detection, sparse column handling, and 1900/1904 Excel serial dates.
- **Provisional 2027 Jamaica `TAX_PARAMS` (`src/tax/s04.js`).** Added a provisional 2027 entry (`$1,978,212` weighted threshold reflecting the scheduled April 1, 2027 increase to `$2,003,496`) with `taxParamsStatus()` warning support until TAJ publishes its official 2027 Technical Advisory.
- **P24 Approved Pension & overlapping-employer detection (`src/p24.js`, `renderer/app.js`, `renderer/index.html`).** Added an optional encrypted **Approved Pension / Superannuation** field to P24 records, automatic detection/badging of months with multiple overlapping employers, a separate **MLSS/TAJ NIS Overpayment Refund** warning when P24 employee NIS exceeds `$150,000`, and `incomeTaxRefundable` reporting when PAYE exceeds consolidated Income Tax.
- **Current-year S04 preview.** The S04 Tax Year selector now includes the current year (still defaulting to the prior year) so filers can preview their return before year-end.

### Changed
- **Jamaica TAJ Form S04 tax engine overhaul (`src/tax/s04.js`, `renderer/app.js`).** Aligned calculations with TAJ self-employed Form S04 rules:
  - Removed the non-existent automatic 20% standard deduction; S04, Dashboard, and S04A now use actual classified business expenses only (never deducting from P24 employment salary).
  - Updated self-employed statutory contribution rates from employee PAYE rates (`3%` NIS / `2%` NHT) to self-employed rates (**6% NIS** on remaining headroom under the shared `$5,000,000` annual ceiling; **3% NHT** on net self-employed profit only, excluding P24 emoluments).
  - Updated Education Tax (`2.25%`) to calculate on post-NIS self-employed statutory income.
  - Fixed the 30% Income Tax bracket to trigger at **`$6,000,000` of Statutory Income** rather than Chargeable Income.
  - Updated the TAJ Field Guide and PDF export to include P24 Employment Income in Part A and display the accurate Chargeable Income formula.
- **Migrated LunchMoney client to API v2 (`src/lunchmoney.js`).** Switched from deprecated v1 (`dev.lunchmoney.app/v1`) and `node-fetch` to **API v2** (`api.lunchmoney.dev/v2`) using Node's native `fetch`, including `/v2/manual_accounts`, nested `/v2/categories` flattening, v2 bank-ledger ↔ MiTax sign normalization, and real `DELETE /v2/transactions/:id` (`204 No Content`) for phantom-balance removal.
- **Upgraded EOL runtimes & dependencies (`package.json`, `.github/workflows/`).** Upgraded Electron `41` → `45.7.0`, Node CI/Release workflows `20` → `22` LTS, `better-sqlite3` → `13.2.0`, `pdfjs-dist` → `6.5.438` (with v6 `doc.loadingTask.destroy()` cleanup support), `electron-builder` → `26.18.1`, `electron-updater` → `6.8.11`, and patched `js-yaml` → `4.3.3` (0 runtime `npm audit` vulnerabilities).

### Fixed
- **Foreign-currency duplicate & sign-flip detection (`src/reconcile.js`, `main.js`).** `classifyImportRows()` and `check-duplicates` now compare transactions in their native currency instead of JMD `to_base`, restoring duplicate and sign-flip detection for USD/multi-currency accounts (Wise, PayPal, Stripe, UNFCU).
- **Dashboard Plaid coverage & timezone clamping (`main.js`).** Namespaced manual asset vs. Plaid coverage keys (`asset:` / `plaid:`) so Plaid-synced accounts are no longer falsely flagged as missing every month, and clamped YTD fetches using the user's configured timezone.
- **S04 Monthly Breakdown classification (`src/tax/s04.js`).** `buildMonthlyBreakdown()` now uses the same `classify(tx)` engine (skipping transfers/excluded/unclassified rows and netting refunds) so monthly charts match headline S04 figures.
- **SQLite connection hygiene & updater IPC hardening (`src/db.js`, `src/updater.js`, `main.js`, `preload.js`).** Consolidated four separate SQLite connections into a single WAL/secure-delete singleton (`busy_timeout = 5000`, conditional `VACUUM`), protected all `updater:*` IPC channels with `isTrustedSender`, and removed unused `apiKey` parameter signatures from `preload.js`.

---

## [1.3.16] — 2026-08-04

### Added
- **"Read as…" — import a statement MiTax can't recognize.** Auto-detection
  keys off institution markers in the PDF text, but a statement printed
  from an online-banking activity view often carries none (the branding is
  a logo image), so nothing can route it and the import yielded zero
  transactions. Every queued file now has a **Read as…** button: choose the
  layout, the institution, or both, and MiTax re-reads the file. The
  institution can be picked from those with a dedicated parser or typed
  freely, and it labels the imported transactions. Choosing an institution
  that has its own parser also forces that parser, for a statement whose
  layout is standard but whose markers didn't survive the export.
- **New "Transaction list" layout, for online-banking exports.** Reads the
  two-row-per-transaction table (day/description/amount, then year/type)
  these exports produce. Column positions are derived from the page's own
  Date/Description/Amount header rather than hardcoded, so exports that
  place the table at different offsets both work. Because these files are
  usually scanned or re-rendered, unambiguous OCR damage is repaired —
  stray spaces inside numbers ("$26 , 133.37", "$7 5 ,095.00") and inside
  the day ("Oct1 8"). Letter-for-digit damage ("Mayos" for "May 05") is
  NOT guessed at, since that would book a transaction to an invented date.
  Every transaction prints a type line, so the parser counts those as an
  independent check on its own work and reports any row it could not read,
  quoting the row so it can be added by hand — a short import is never
  silent.

### Fixed
- **An account created from one statement's dropdown now appears in the
  others.** In "Confirm Account Assignment", creating a LunchMoney
  account added it only to the dropdown that opened the create form.
  Every other row in the same batch kept its original option list, so a
  second statement could not be assigned to the account just created
  without closing and reopening the modal. The new account is now added
  to every row's dropdown; rows that already have a selection keep it,
  and only the row that requested the account is auto-selected. The
  option label also now uses the account's display name, matching what
  the list shows after a refresh.

---

## [1.3.15] — 2026-08-04

### Fixed
- **JN Bank statements no longer import as "No transactions extracted".**
  The JN parser identified a transaction row by requiring the first token
  in the date column to be a bare 3-letter month — true of the
  pdfplumber word segmentation the column layout was originally measured
  with, but not of pdfjs, which emits "Jan 01, 2021" as a single text
  item. Every row failed that gate, so every JN statement parsed to zero
  transactions and surfaced the generic "unsupported or scanned-image
  PDF" warning. The date column is now joined before parsing, so both
  tokenizations work (full month names too).
- **JN Bank: large deposits could be booked as withdrawals.** The
  debit/credit/balance columns are right-aligned, but were being
  identified by each amount's *left* edge — which slides left as the
  number grows, leaving only ~4pt between a 7-figure credit and the debit
  column. Amounts are now placed by their right edge, which is fixed per
  column, giving ~35pt of clearance on either side.
- **JN Bank: wrapped transaction types are no longer truncated.** A type
  too long for its column prints on two lines ("Automatic Payment" /
  "Withdrawal"); the second line landed in its own row and was dropped,
  leaving the payee as "Automatic Payment" and mis-categorizing the
  transaction. Continuation lines are now folded back into the row above.
- **A statement period with no activity no longer looks like a failed
  import.** JN issues a statement for a dormant month with the opening
  and closing balance rows and nothing between them. Parsing it correctly
  yields zero transactions, which then tripped the generic "the file may
  be unsupported or a scanned-image PDF" warning — blaming a file that
  had been read perfectly. A parser that positively recognizes a
  statement layout can now report the period as empty, and the import
  says so plainly instead.

### Changed
- **JN Bank money columns are re-derived from each page's own table
  header.** The Debit/Credit/Balance headings are right-aligned with the
  columns they label (within 0.2pt on every statement measured), so the
  boundaries are read off the page rather than trusted from constants,
  and a future JN layout reflow carries the parser with it. The
  hardcoded values remain as a fallback. The summary page prints
  "Debit"/"Credit" headings one column further right with no "Balance";
  requiring all three labels on one row keeps those from being adopted.

Verified against four real JN savings statements — two annual, two
monthly. All 207 transactions extract, and the debit, credit and
per-transaction-type totals reconcile to the cent with the summary page
printed on each statement; the dormant month reports as empty rather
than as a broken file.

---

## [1.3.14] — 2026-07-23

### Changed
- **LunchMoney's settings are now the sole authority on what counts as
  income and what is excluded.** MiTax no longer keyword-guesses income at
  all: a credit counts as income only when its category is flagged as
  income in LunchMoney (or explicitly mapped in the Category Mapping
  panel), and categories excluded from totals / category groups are always
  skipped. Category-name keywords now serve only two narrow purposes:
  picking which S04 income line an income-flagged category belongs to, and
  the deductible-expense fallback for unmapped expense categories
  (LunchMoney has no "deductible" concept). Uncategorized or unflagged
  credits are surfaced as "not counted" in the classification table with
  guidance to flag them in LunchMoney, instead of being silently guessed
  into an income line.

---

## [1.3.13] — 2026-07-23

### Fixed
- **Expenditure-related credits no longer masquerade as taxable income.**
  The old classifier substring-matched income keywords against the raw
  payee/bank text — 'Rent' matched "CURRENT ACCOUNT", 'Interest' matched
  "PINTEREST", and every refund or cashback was counted as Other Income by
  design. Classification is rebuilt (src/tax/classify.js) with a strict
  priority order: your Category Mapping → LunchMoney's own category flags
  (`is_income`, `exclude_from_totals`, `is_group`) → word-boundary keyword
  match against the CATEGORY NAME only (payee/notes are consulted only for
  uncategorized transactions, and flagged as guesses). Refunds in expense
  categories now net against that category's expenses; debits in income
  categories (chargebacks) reduce that income; transfers and excluded
  categories are skipped entirely.
- **Dashboard and S04A YTD income now use the same classifier as the S04
  report** instead of counting every positive transaction — transfers,
  refunds, and unclassifiable credits no longer inflate the headline income
  or the quarterly estimate trend.

### Added
- **"How Your Money Was Classified" audit table on the S04 report** — every
  category with its treatment (income type / deductible / excluded /
  ignored / not counted), the reason (your mapping, LunchMoney flag, or
  keyword guess), and totals. Keyword-guessed income and uncounted credits
  are highlighted and totalled in the report warnings.
- **One-click S04 category pack for LunchMoney.** A "Create S04 Categories
  in LunchMoney" button (Category Mapping panel) creates a tax-ready set in
  your budget via the LunchMoney API — 5 income categories flagged
  `is_income`, 11 deductible business expense categories, and a Transfers
  category flagged `exclude_from_totals` — skipping any that already exist,
  and auto-maps them all to their S04 treatment so categorizing in
  LunchMoney is all a new user ever has to do.

---

## [1.3.12] — 2026-07-23

### Added
- **Loss relief on the S04 (individuals).** A new "Losses Brought Forward"
  input on the tax form takes the user's OFFICIAL brought-forward figure
  (from their prior S04 filings / TAJ records) and applies the S04
  loss-claim rule: claimable in full when gross business receipts are under
  $3,000,000, otherwise capped at 50% of net profit before loss relief
  (S04 form instructions, Lines 41/54). The claim reduces chargeable income
  for income tax only — NIS and NHT stay on gross income, and Education Tax
  is conservatively computed on statutory income before loss relief (prior-
  year loss deductibility against the Ed Tax base is not clearly documented
  for individuals; the report notes state this assumption). The report,
  TAJ field guide, and PDF export all show the brought-forward amount, the
  allowable claim, statutory income after relief, and the balance to carry
  forward to next year.
- **Current-year net losses are now surfaced instead of silently discarded.**
  When allowable expenses exceed gross income, the report shows the net
  loss, explains it cannot reduce this year's figures below zero, and adds
  it to the losses-to-carry-forward figure for next year's return.

---

## [1.3.11] — 2026-07-23

### Added
- **Collapsible Transactions and Payee Cleanup sections on the Account
  Summary view.** Click the section title (or its chevron) to collapse or
  expand it; the choice is remembered per-section across restarts.

### Fixed
- **Credits/debits displayed with flipped signs in the Account Summary
  transaction list, dashboard YTD income, S04 income/expense totals, and
  duplicate-detection matching — despite LunchMoney itself showing the
  correct sign for every one of those transactions.** All four call sites
  computed the displayed amount from `to_base` (LunchMoney's
  primary-currency-converted amount) whenever it was present, but `to_base`
  does not reliably honor the `debit_as_negative=true` request the way
  `amount` does — it can carry an account's native/opposite sign convention
  regardless of what was requested. Fixed with a single shared helper,
  `resolveTxAmount(tx)`: the sign always comes from `amount` (which does
  honor `debit_as_negative`), while `to_base` supplies only the magnitude,
  preserving correct multi-currency conversion. Applied in
  `src/lunchmoney.js`, `main.js` (dashboard YTD, duplicate-check matching,
  S04A YTD), `src/tax/s04.js` (income/expense classification and monthly
  breakdown), `src/reconcile.js` (`classifyImportRows`), and a
  renderer-local copy in `renderer/app.js` (monthly breakdown and the
  per-transaction list).

---

## [1.3.10] — 2026-07-22

### Fixed
- **"Premature close" on GET /transactions now fails DETERMINISTICALLY (all 3
  retries, every time) while GET /assets (a small, fast request) never fails
  — a real problem the v1.3.9 retry logic cannot fix, since retrying an
  identical request gets an identical result.** Three independent,
  low-risk mitigations, applied together rather than guessed one at a time:
  - Requests are now sent uncompressed (`Accept-Encoding: identity`,
    `compress: false`). A gzip stream whose trailer bytes get truncated by a
    network intermediary (proxy/antivirus/CDN) produces exactly this failure
    signature in Node's strict zlib decoder — even though the actual JSON
    payload arrived intact. Uncompressed responses remove that failure mode.
  - `Connection: close` on every request, ruling out a stale pooled
    keep-alive socket (closed server-side, silently reused client-side).
  - Transaction pagination page size reduced from 500 to 100 rows — a
    smaller response is less likely to trip either a size-sensitive network
    intermediary or a slow server-side query on a heavily active account;
    the existing pagination loop makes the extra requests fully transparent.

---

## [1.3.9] — 2026-07-22

### Added
- **General-purpose LunchMoney error classification, applied everywhere.**
  Every API failure — auth, rate limit, server error, network/connection
  problem, or an unexpected response shape — is now classified once, at the
  single `lmRequest()` choke point, into a short actionable hint appended to
  the raw error ("Your LunchMoney API key may be invalid... — reconnect it in
  Settings", "This looks like a network problem... — check your connection",
  etc.). Every consumer (IPC handlers, error banners, toasts) gets this
  automatically with no per-call-site work, so a failure always explains
  itself instead of requiring a debugging session like the one that led here.

### Fixed
- **Two more silent "API failure → looks like empty data" sites, the same
  disease as the $0 transaction views, found by auditing for the pattern:**
  - `getPayees()` swallowed any non-auth error into an empty payee list —
    identical in appearance to "you have no recent transactions to derive
    payees from." It now propagates; a failed fetch shows a toast ("payee-
    matching suggestions will be less accurate") instead of silently
    degrading import quality with no signal.
  - `getAssetMonthCoverage()` swallowed any non-auth error into an
    all-months-empty coverage grid — identical in appearance to "nothing was
    ever uploaded for this account." The Coverage Tracker now shows a
    dedicated "⚠ Error loading coverage" card state instead of a fabricated
    all-missing grid.
  - The intentional fail-open paths in duplicate/sign-correction detection
    (`check-duplicates`, `classify-import` — which must never block an
    upload) now surface a toast when they degrade, so "every row came back
    clean" isn't mistaken for "every row was actually checked."
- **Root cause found (via the v1.3.8 diagnostic): transaction fetches can fail
  with a "Premature close" body-stream error, and it was going completely
  unretried.** The existing retry logic only wraps the initial connection
  (`fetch()`); a response whose BODY stream closes mid-read — a proxy/VPN/
  keep-alive hiccup after headers already arrived — happens later, in
  `res.text()`/`res.json()`, and was never covered. Before v1.3.7 this was
  silently swallowed by `.json().catch(() => ({}))` into a fake empty
  `{transactions: []}`, which is what made real transactions vanish as "no
  data" while balances (a different, smaller endpoint) kept working. Body-read
  failures now retry with the same backoff as connection failures (idempotent
  GETs only — by this point the request was already sent, so a POST is not
  retried to avoid resubmitting) before surfacing an error.

---

## [1.3.8] — 2026-07-22

### Fixed
- **The 200-with-error diagnostic (v1.3.7) itself swallowed the real response
  body.** `.json().catch(() => ({}))` silently turned any non-JSON body — an
  HTML error page, a truncated response, an empty body — into `{}`, so the
  "no transactions array in body" error reported the symptom with no way to
  see the actual cause. The response is now read as text first; a JSON parse
  failure throws with the raw body (truncated) verbatim, and a body that
  parses but still lacks a `transactions` array throws with its actual keys
  and a content snippet.

---

## [1.3.7] — 2026-07-22

### Fixed
- **LunchMoney 200-with-error responses are no longer silently treated as "no
  transactions".** LunchMoney's v1 API can reject a request with HTTP 200 and
  an `error` field in the body; the client only threw on non-2xx, so
  `data.transactions || []` converted such rejections into an empty list —
  every list-based view (account summaries, S04, reconcile, coverage) showed
  $0 while balances (a different endpoint) kept working. Body errors now
  throw with LunchMoney's own message, and a missing `transactions` array is
  treated as a response-shape error rather than an empty ledger, so the UI
  surfaces the real cause instead of confident zeros.

---

## [1.3.6] — 2026-07-22

### Added
- **Empty-year views now say which years DO have data.** When an account
  summary (or the S04 report) finds zero transactions for the selected year,
  the app scans the account's (or budget's) full history and reports where
  transactions actually sit — e.g. "this account is not empty: 2026 (37),
  2025 (12)". An empty target year next to populated other years is the
  signature of statements uploaded with wrong transaction dates (older
  parsers defaulted the year when a statement's period header didn't parse),
  and this makes that visible instead of a bare $0 screen.

### Fixed
- **Reconcile's "on statement but not in LunchMoney" list is no longer a dead
  end.** The list was informational-only, yet the "Apply Selected Fixes"
  button stayed enabled with nothing selectable and could only report
  "Nothing selected". Missing rows now have checkboxes (with select-all) and
  applying uploads the selected rows straight into the account being
  reconciled — recorded in upload history like a normal import — with a
  caution to untick anything already present under a different LunchMoney
  account. On bank-synced (Plaid) accounts the list stays read-only with an
  explanation, and Apply now disables itself whenever nothing on screen is
  actionable.

---

## [1.3.5] — 2026-07-22

### Fixed
- **Scotiabank layout with the DEPOSITS column left of the amount zone now
  parses (user-reported via the v1.3.4 skip warnings).** On these statements
  the deposit amount ("J$ 8,300.00", no +/- marker) sits left of the parser's
  x≥390 amount boundary, was classified as description text, and every
  deposit row was reported as unparseable. Money-shaped tokens now join the
  amount stream from any position right of the date column (in x-order, so
  amount-before-balance is preserved) and are signed by the running-balance
  delta. Date-less "Beginning/Ending Balance" lines — another trait of this
  layout — now seed the balance delta instead of leaking into the previous
  transaction's description.

---

## [1.3.4] — 2026-07-22

### Fixed
- **Cross-parser audit: the remaining silent-drop / credit-mis-sign paths are
  closed.** A shared row resolver (`resolveRowAmount`) now signs statement rows
  by, in order: the running-balance delta (validated against the row's printed
  amounts), debit/credit column interpretation for full rows, then a payee
  keyword guess — and rows that still can't be resolved produce a loud parse
  warning instead of vanishing. Specifically:
  - **NCB**: the all-or-nothing 3-number regex plus fallback-only-when-empty
    meant mixed statements silently dropped every 2-number row — i.e. deposits
    with a blank debit cell. All dated rows now flow through one unified pass.
  - **Scotiabank regex fallback**: `\s*` separators let a 2-number deposit row
    match with the deposit captured in the *withdrawal* slot — every credit
    mis-signed as a debit. Now line-based with the shared resolver.
  - **JMMB fallback**: pushed raw positive amounts, which the boundary sign
    flip turned into across-the-board debits. Now delta/keyword signed.
  - **JN Bank**: a dated row whose amounts sat outside the hardcoded
    debit/credit x-zones was skipped with no trace; such rows are now counted
    and reported in a parse warning.
  - Verified clean: generic (DR/CR → columns → delta → keyword), UNFCU
    (delta-based), Wise/Stripe/PayPal (natively signed), CSV import (non-zero
    column preference + skip warning).
- **Scotiabank parsers no longer silently drop transactions whose amount
  lacks a +/- marker — which disproportionately lost credits/deposits.** The
  savings/chequing parser required a trailing `+`/`-` after the amount; any
  row without one (unmarked deposits, or the sign glyph extracted as a
  separate/displaced PDF item) was skipped with no trace. Amounts without a
  marker are now signed by the running-balance delta (falling balance =
  debit, rising = credit), with the balance seeded from Beginning/Opening
  Balance lines; the credit-card parser gains a loose fallback for `$`/sign
  glyphs split across PDF items. Any row that still can't be parsed is
  surfaced as a loud parse warning naming the rows — never dropped silently.
- **Validate-modal credit/debit controls were inverted.** "Credits only"
  showed debits (and vice versa), and the "N credits · M debits" counts were
  swapped — an artifact of the pre-v1.2.22 sign convention. Anyone curating
  an upload by transaction type was shown the opposite of what the label
  said. Labels, filters, and counts now follow the final convention
  (positive = credit/income).

---

## [1.3.3] — 2026-07-21

### Added
- **Plaid-synced (bank-linked) LunchMoney accounts are now visible.** The app
  previously listed only manually-managed assets and filtered transactions by
  `asset_id`, so accounts synced via Plaid — and any transactions assigned to
  them — were invisible: real balances on the dashboard but $0 monthly
  summaries. The dashboard, account summary view, coverage tracker, and
  Reconcile now include Plaid accounts (tagged "🔄 synced") and query their
  transactions with `plaid_account_id`. Statement imports still target manual
  assets only — the LunchMoney API does not allow inserting transactions into
  synced accounts — so the mapping dropdown and auto-suggestions exclude them.

### Fixed
- **Coverage tracker no longer vouches for transactions that were deleted from
  LunchMoney.** The local "statement uploaded" overlay used to mark a month
  covered even when the upload's transactions no longer exist in LunchMoney.
  The overlay now distinguishes the two cases: a dormant statement month
  (upload recorded zero transactions — still shown covered, blue) versus a
  month whose upload DID insert transactions that LunchMoney no longer has —
  now shown as a dashed amber "uploaded, now empty in LunchMoney" cell,
  counted as missing, and called out in the card's missing list with a
  re-import hint.

---

## [1.3.2] — 2026-07-21

### Added
- **Import-time sign correction.** Re-importing a statement now detects rows
  that match an existing LunchMoney entry with the *opposite* sign (the
  pre-v1.2.22 flipped-sign uploads) and converts them from inserts into
  in-place corrections. The validate modal badges these rows ("⇄ FIXES SIGN"),
  the upload button shows the split ("Upload N new · Fix M signs"), and a
  confirmation summarises what will be corrected. This closes a duplication
  hazard: LunchMoney's `skip_duplicates` matches *signed* amounts, so a plain
  re-upload over flipped data inserted a second copy beside the bad entry.
  Same-sign matches are flagged as duplicates and pre-unchecked, as before.
- **Double-flip protection across features.** When signs are corrected via
  re-import or the Reconcile modal, upload-history records whose transactions
  are fully covered are stamped `signs_fixed_at` (partially covered records get
  an explanatory note), so the History "Fix Signs" action can no longer re-flip
  already-corrected entries.
- **S04 empty-data warning.** The S04 report now carries an explicit banner
  (screen + notes/PDF) when it was generated with no transaction data — not
  connected, fetch failed, or LunchMoney returned zero transactions for the
  year — instead of silently rendering an all-zero return.

### Fixed
- **Upload history no longer stores the whole batch's LunchMoney ids on every
  file's record.** Uploads are now POSTed per source file (previously per
  asset), so each history record holds exactly its own statement's transaction
  ids. Records saved by older versions (e.g. "31 transactions" but 549 ids)
  are surfaced honestly: the detail modal flags the mismatch, "Fix Signs"
  states it will act on the entire batch, and after a batch fix every sibling
  record covered by the flip is automatically marked signs-fixed — previously
  clicking a sibling's "Fix Signs" would flip the same transactions straight
  back. As a backstop, "Fix Signs" now also checks each individual transaction
  id against every signs-fixed record and never re-flips one that is already
  covered, so working up the history list can no longer toggle a batch back
  and forth even after a partial failure.

---

## [1.3.1] — 2026-07-09

Follow-up fix release completing the v1.3.0 audit remediation (see `AUDIT.md`).

### Documentation
- **Authoritative sign convention (correcting the 1.2.17 entry, which is
  ambiguous).** Two conventions exist and must not be confused:
  - *Parser-internal* (before `applySignConvention`): **positive = debit /
    money out**, negative = credit / money in. This is what the 1.2.17 entry's
    "positive = expense/debit" describes.
  - *LunchMoney upload payload and everything downstream* (tax, UI): uploads use
    `debit_as_negative: true`, so **negative = expense/debit, positive =
    income/credit**. `applySignConvention` flips the internal sign exactly once
    at the parser boundary to get here.
- Versions **1.2.18–1.2.25** were released without individual changelog entries;
  see the git history for those commits. This gap is acknowledged rather than
  reconstructed from memory to avoid inaccurate notes.

### Fixed
- **Statement parsers no longer invert or fabricate transaction signs.** The
  Wise, Stripe and PayPal parsers were treating money-in as expenses (and vice
  versa); NCB and the generic fallback mis-signed deposits when a statement row
  had a single amount column. They now negate fintech user-convention amounts
  correctly and infer bank debit/credit from the running-balance delta. The
  generic parser also stops letting an empty debit cell or a DR/CR marker on the
  running balance flip a row's sign.
- **JMMB statements no longer fail to import.** The JMMB parser threw on every
  file (undefined `accountNumber`) and, behind that, used the running balance as
  the transaction amount — both fixed.
- **PayPal dates parse month-first.** PayPal's MM/DD/YYYY dates were read as
  DD/MM, landing transactions in the wrong month (or dropping them); e.g.
  `7/4/2024` is now July 4, not April 7.
- Added golden-file parser tests for JMMB, NCB, Wise, Stripe, PayPal and the
  generic debit/credit-column and balance-marker cases.

### Security
- **LunchMoney API key no longer leaves the main process.** The key was
  encrypted at rest but then decrypted, sent to the renderer, and mirrored in
  plaintext to `localStorage` in the same profile directory — nullifying the
  encryption. Now the main process resolves the active account's key internally
  for every LunchMoney call, the renderer holds only a `connected` flag, and
  any pre-1.3 plaintext key in `localStorage` is migrated into the encrypted
  store and deleted. A stored key that can't be decrypted (e.g. after an OS
  keychain reset) now cleanly reports "not connected" instead of being used as
  a broken key.
- **IPC surface hardened.** Every IPC handler now rejects calls whose sender
  isn't the app's own top-level window; reconcile transaction IDs are validated
  to integers and URL-encoded before hitting the API; the statement-file
  allow-list resolves symlinks (canonical paths) and rejects non-regular files;
  the S04 print window is given a strict CSP so a crafted report can't fetch
  remote resources during PDF export.
- **Fewer ways to leak/duplicate data over the API.** 5xx responses are retried
  only for idempotent GETs (a POST the server may have committed is no longer
  blindly re-sent); `GET /transactions` pins `debit_as_negative=true` so
  reconcile never rides on the account default; requests time out after 30s;
  all remaining plaintext keys are migrated to encrypted at startup with
  `secure_delete` + `VACUUM` scrubbing old pages.
- **Statement-derived text is HTML-escaped** in the two remaining innerHTML
  sinks (import queue + account-mapping) and the S04 report notes.
- **Tax filings and P24 employment income are encrypted at rest.** The money
  figures, the full serialized S04 report, employer tax-registration numbers,
  and notes are now encrypted with the OS keychain (`safeStorage`) — the same
  protection the API key already has. Existing records are migrated in place on
  first launch; if the OS has no keychain the data stays readable (unencrypted)
  rather than failing. (Columns needed for filtering/sorting — dates, year,
  type, institution — remain plaintext; full-database encryption is a possible
  future step.)

### Added
- **S04A falls back to the prior-year base when current-year income data is
  thin.** Previously, sparse year-to-date income (usually because most
  statements weren't uploaded yet) drove the trend adjustment toward $0,
  under-recommending provisional tax. The estimator now trusts the trend only
  when YTD income is at least half of what the prior year predicts for the
  elapsed period; below that it keeps the prior-year base and explains why.
  Higher-than-expected income still adjusts upward as before.

### Fixed
- **S04A provisional-tax estimator corrected.** Quarterly due dates were built
  as malformed strings (`"2026-03 15-15"`), so the "past due" badge never
  appeared and saving a quarter stored an invalid date that filing history
  rendered as "Invalid Date" — now valid ISO dates with timezone-correct
  past-due detection. The months-elapsed figure counted the current partial
  month as a full month (Jan 31 read as 2.0 months, not 1.0), inflating the
  annualized income trend and mis-recommending instalments; it now counts
  `(month-1) + day/daysInMonth`, and past-year estimates use a full 12 months
  with the income window clamped to the selected year. The four instalments are
  now split in integer cents (Q4 carries the remainder) so they sum exactly to
  the annual figure.
- **2024 and 2025 income tax thresholds corrected to TAJ's effective annual
  values.** TAJ pro-rates April-1 threshold increases into a published
  effective annual threshold per year of assessment; MiTax was using the raw
  post-April figures for 2024/2025 (2026 was already correct). 2024:
  $1,700,088 → **$1,650,090**; 2025: $1,799,376 → **$1,774,470**. Above-threshold
  filers' computed tax for those years increases by ~$12,499.50 (2024) and
  ~$6,226.50 (2025). Verified against TAJ/JIS guidance 2026-07-08.
- **Reconcile no longer masks a flipped transaction** when a same-day,
  equal-amount, same-sign transaction exists — an exact payee match now
  outranks sign, and the apply step lists exactly which flips/deletes failed.
- **CSV import edge cases.** A `0.00` in the debit column no longer shadows a
  populated credit column, and a newline inside a quoted field no longer splits
  (and drops) the record.
- **Dashboard quarterly estimate** uses the nearest-earlier defined tax year
  instead of hard-coding 2025 params for unknown years.
- **PDF documents are released after parsing** (no more per-import memory growth
  in the long-running process); password-protected PDFs show a clear message.
- Buttons no longer get stuck on "Uploading…/Saving…/Updating…/Applying…" when
  an operation fails (try/finally around the busy states).
- Refreshed README (installer names, Node version, data-storage paths),
  `build.bat` branding, and the copyright year.
- **Reconcile now flags statement transactions that never made it to
  LunchMoney** (a likely missed upload) and warns when the statement's dates
  don't fall in the selected year — instead of misreporting "all match."
- **API resilience:** a `Retry-After` header is honoured on rate-limit
  responses, and a bad/expired API key surfaces as a connection error instead
  of silently appearing as "no payees / no coverage."
- **Release workflow is signing-ready.** Code-signing variables are now
  sourced from optional, per-OS repo secrets, so signing becomes a drop-in
  change once certificates are available (no unsigned-build behaviour change in
  the meantime). README documents the first-launch SmartScreen/Gatekeeper
  bypass and that macOS auto-update needs a signed build.

### Added
- **Tax-parameter staleness warning.** Thresholds change every April 1; the app
  now shows a persistent banner when its bundled tax parameters haven't been
  re-verified since the most recent April 1 (or the current year has no
  parameters), prompting an app update before generating or filing a return.

---

## [1.3.0] — 2026-07-02

Project-audit remediation: security hardening, correctness fixes, and the
first automated test suite. See `AUDIT.md` for the full findings list.

### Security
- **API keys encrypted at rest.** LunchMoney API keys are now encrypted with
  Electron `safeStorage` (OS keychain/DPAPI) instead of stored in plaintext.
  Legacy plaintext rows are migrated on next access; if no keychain backend is
  available the key stays plaintext and a one-time warning is shown.
- **Replaced `pdf-parse` with `pdfjs-dist`.** `pdf-parse` bundled an old pdfjs
  affected by CVE-2024-4367 (JS execution from a crafted PDF) — reachable since
  the app parses user-supplied statements. Text/coordinate extraction semantics
  are preserved.
- **Upgraded off end-of-life Electron 29 to Electron 41** (plus better-sqlite3
  12 / electron-builder 26). Dropped-file paths now resolve via
  `webUtils.getPathForFile` (Electron 32 removed `File.path`).
- **Renderer hardening:** `sandbox: true`, navigation/`window.open` denied,
  an IPC file-path allow-list (parse only files the user chose), removal of the
  unrestricted `read-file` handler, an allow-listed `open-external` handler, and
  a tightened CSP (`script-src 'self'`, no `'unsafe-inline'`).

### Fixed
- **Account view sign inversion:** the per-transaction list showed income as a
  red debit and vice-versa (it disagreed with the monthly totals and the tax
  engine).
- **CSV imports:** separate debit/credit columns are now signed correctly,
  accounting-parentheses negatives are honored, and a pre-signed amount column
  is no longer double-flipped.
- **Coverage tracker timezone bug:** statement months/years were misattributed
  by one in negative-offset timezones (Jamaica); dates are now parsed without a
  UTC round-trip.
- **Scotiabank dates:** unrecognized month tokens are skipped (with a warning)
  instead of coerced to January; a missing statement-period header warns instead
  of silently defaulting the year.
- **Parser output validation:** transactions with unparseable dates or invalid
  amounts are dropped with a warning, and empty results are surfaced instead of
  failing opaquely at upload.
- **Reconcile:** same-day equal-amount debit/credit pairs are no longer
  false-flagged as sign mismatches, and phantom-balance deletion is scoped to
  balance lines the parser actually saw (others require manual review).
- **Robustness:** integer-cents tax math (no float drift in filed figures),
  main-process uncaught-exception logging, and try/finally around renderer busy
  states (no more stuck spinners).

### Added
- **Automated test suite** (`node --test`, 27 tests) covering parsers, the sign
  convention, CSV handling, date utilities, S04 tax math, PDF reflow, and
  reconciliation — plus a CI workflow running tests on every push and PR.

---

## [1.2.17] — 2026-03-02

### Fixed
- **Debit/credit sign inverted on upload for NCB, UNFCU, Scotiabank, JMMB**
  These parsers were using the opposite sign convention from LunchMoney
  (positive = income, negative = expense), causing every transaction to land
  in LunchMoney as the wrong type — deposits appearing as expenses and
  withdrawals appearing as income.
  Fixed all four parsers to follow the LunchMoney convention:
  **positive = expense/debit, negative = income/credit**.
  - NCB: `credit > 0 ? credit : -debit` → `debit > 0 ? debit : -credit`
  - UNFCU: balance-delta sign flipped; keyword fallback sign flipped
  - Scotiabank (regular): `deposit > 0 ? deposit : -withdrawal` → `withdrawal > 0 ? withdrawal : -deposit`; Pattern B `+` sign inverted
  - JMMB: two-column heuristic sign corrected; fallback type labels corrected
  All four parsers' `categorize()` functions updated accordingly
  (`amount < 0` = income instead of `amount > 0`).

---

## [1.2.16] — 2026-03-02

### Fixed
- **Upload History: times after midnight showing as 24:xx**
  `Intl.DateTimeFormat` with `hour12: false` can return hour `24` for
  midnight instead of `00` (a known spec quirk). Switched to
  `hourCycle: 'h23'` which enforces the 0–23 range consistently.

---

## [1.2.15] — 2026-03-02

### Added
- **Coverage Tracker — exclude/include accounts**
  Each account card in the Coverage Tracker now has an **"− Exclude"** button.
  Excluded accounts are dimmed and their monthly grid is hidden. A bar at the
  bottom of the tracker shows how many accounts are hidden and lets you reveal
  or restore them with **"＋ Track"** without leaving the view.
- Exclusions are persisted in local storage and survive app restarts.
- Dashboard missing-statements widget respects the exclusion list.
  Excluded accounts are silently skipped; a footnote shows the hidden count
  so nothing is lost without explanation.

---

## [1.2.14] — 2026-03-02

### Added
- **Payee Cleanup** — new card in the account detail view
  Surfaces LunchMoney transactions whose payee field still contains raw bank
  export text (all-caps strings, bank prefixes like "Point Of Sale", phone
  numbers, etc.). Each candidate shows the original text alongside a
  suggested clean name in an editable input. Select individual rows or use
  **Select All**, then **Apply Selected** to push the updates to LunchMoney
  in bulk.
- `src/payee-detect.js` — standalone module providing `isRawBankText()`,
  `needsPayeeCleanup()`, and `suggestPayee()` heuristics.
- `updateTransaction()` and `batchUpdatePayees()` added to `src/lunchmoney.js`.

---

## [1.2.13] — 2026-02-28

### Fixed
- **UNFCU 2025 statements detected as NCB**
  `pdf-parse` reflows multi-line ATM descriptions into a single string that
  can contain "NATIONAL COMMERCIAL BANK", triggering a false NCB match.
  Fixed by (1) moving UNFCU and JN Bank before NCB in the detection order
  and (2) requiring "Jamaica" or "Limited" after "Bank" in the NCB regex.

---

## [1.2.12] — 2026-02-27

### Fixed
- **UNFCU multi-account statements — all accounts mapping to Checking**
  All three UNFCU accounts (Membership Share, Savings, Checking) previously
  scored identically on institution + currency + LM asset type, always
  resolving to the first Checking asset. Fixed with keyword scoring:
  parsed `accountName` keywords are matched against LM asset names, plus
  type synonyms (savings ↔ share/membership, chequing ↔ checking/current).

---

## [1.2.11] — 2026-02-26

### Fixed
- **Coverage tracker showing uploaded months as missing**
  The grid only checked LunchMoney's transaction API, so months where a
  statement was uploaded but contained zero transactions appeared red.
  Added a parallel DB coverage query; those months now show as blue
  ("statement uploaded, no transactions recorded") instead of red missing.

---

## [1.2.10] — 2026-02-25

### Fixed
- **Upload History timestamps displaying as UTC**
  SQLite `datetime('now')` stores UTC with no timezone suffix. The
  display layer was slicing the raw string, which rendered UTC times as
  if they were local. Fixed with `fmtUploadTime()` which appends `Z`
  before parsing so `Intl.DateTimeFormat` converts correctly to the
  user's selected timezone.

---

## [1.2.9] — 2026-02-24

### Added
- **Timezone support**
  Users can select a timezone in Upload Preferences (Settings).
  All date calculations — S04A generation, coverage grid, upload
  timestamps — now respect the selected timezone.
- **First-run welcome modal**
  On first launch, a setup modal prompts for timezone and base currency
  before showing the main UI.

---

## [1.2.8] — 2026-02-20

### Added
- **JN Bank parser**
  Parses JN Bank PDF statements into LunchMoney-compatible transactions.

---
