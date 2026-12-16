/**
 * Jamaica S04 Annual Return — Self Employed Income Tax
 * Based on Tax Administration Jamaica (TAJ) S04 form structure.
 *
 * Per-year tax parameters are defined in TAX_PARAMS below. Each entry carries
 * a `source` URL and `verifiedAt` ISO date so reviewers can spot stale
 * figures. TAJ's Technical Advisory is the authoritative source — verify
 * against the portal before filing season.
 */

const { getTransactions, getTransactionYearSummary, getCategories, resolveTxAmount } = require('../lunchmoney');
const { buildClassifier, mapExpenseToSchedule1Line, SCHEDULE1_EXPENSE_LINES } = require('./classify');

// ─── Tax Rates & Thresholds ─────────────────────────────────────────────────
//
// Sources cross-referenced: live Jamaica TAJ Form S04 (2021–2027), TAJ
// Technical Advisories, MOFPS budget summaries, JIS threshold announcements,
// PwC Jamaica tax summaries, MLSS NIS rate sheets. NIS ceiling history:
// $1.5M through Mar 2021, $3M Apr 2021–Mar 2022 (2021 weighted $2.625M),
// $5M from Apr 2022 onward (2022 weighted $4.5M).

const TAX_PARAMS = {
  2021: {
    personalThreshold: 1500096,
    nisRateSelfEmployed: 0.06,
    nisRateEmployee: 0.03,
    nisMaxIncome: 2625000,         // weighted 3mo $1.5M + 9mo $3M -> 6% = $157,500
    nisMinContribution: 13000,
    nhtRateSelfEmployed: 0.03,
    nhtRateEmployee: 0.02,
    edTaxRate: 0.0225,
    edTaxMinWage: 364000,
    incomeTaxRate1: 0.25,
    incomeTaxRate2: 0.30,
    incomeTaxBand1Max: 6000000,
    lossGrossSalesLimit: 10000000,
    fsThreshold: 10000000,
    hasSolarCredit: false,
    sectionBTotalLine: 49,
    sectionFNetLine: 30,
    source: 'https://mytaxes.ads.taj.gov.jm/',
    verifiedAt: '2026-12-16',
  },
  2022: {
    personalThreshold: 1500096,
    nisRateSelfEmployed: 0.06,
    nisRateEmployee: 0.03,
    nisMaxIncome: 4500000,         // weighted 3mo $3M + 9mo $5M -> 6% = $270,000
    nisMinContribution: 13000,
    nhtRateSelfEmployed: 0.03,
    nhtRateEmployee: 0.02,
    edTaxRate: 0.0225,
    edTaxMinWage: 442000,
    incomeTaxRate1: 0.25,
    incomeTaxRate2: 0.30,
    incomeTaxBand1Max: 6000000,
    lossGrossSalesLimit: 10000000,
    fsThreshold: 10000000,
    hasSolarCredit: false,
    sectionBTotalLine: 50,
    sectionFNetLine: 30,
    source: 'https://mytaxes.ads.taj.gov.jm/',
    verifiedAt: '2026-12-16',
  },
  2023: {
    personalThreshold: 1500096,
    nisRateSelfEmployed: 0.06,
    nisRateEmployee: 0.03,
    nisMaxIncome: 5000000,         // $5M since April 2022
    nisMinContribution: 13000,
    nhtRateSelfEmployed: 0.03,
    nhtRateEmployee: 0.02,
    edTaxRate: 0.0225,
    edTaxMinWage: 588000,
    incomeTaxRate1: 0.25,
    incomeTaxRate2: 0.30,
    incomeTaxBand1Max: 6000000,
    lossGrossSalesLimit: 10000000,
    fsThreshold: 10000000,
    hasSolarCredit: true,
    sectionBTotalLine: 50,
    sectionFNetLine: 31,
    source: 'https://mytaxes.ads.taj.gov.jm/',
    verifiedAt: '2026-12-16',
  },
  2024: {
    // Threshold bumped from $1,500,096 to $1,700,088 effective Apr 1, 2024.
    // TAJ publishes the weighted full-year-effective value of $1,650,090 for
    // tax-year 2024 returns — that's what individuals actually use when filing.
    personalThreshold: 1650090,
    nisRateSelfEmployed: 0.06,
    nisRateEmployee: 0.03,
    nisMaxIncome: 5000000,
    nisMinContribution: 13000,
    nhtRateSelfEmployed: 0.03,
    nhtRateEmployee: 0.02,
    edTaxRate: 0.0225,
    edTaxMinWage: 736000,
    incomeTaxRate1: 0.25,
    incomeTaxRate2: 0.30,
    incomeTaxBand1Max: 6000000,
    lossGrossSalesLimit: 10000000,
    fsThreshold: 10000000,
    hasSolarCredit: true,
    sectionBTotalLine: 50,
    sectionFNetLine: 31,
    source: 'https://mytaxes.ads.taj.gov.jm/',
    verifiedAt: '2026-12-16',
  },
  2025: {
    // First tranche of the 2025/2026 budget's 3-step rise to $2M: $1,700,088
    // to $1,799,376 effective Apr 1, 2025. Live TAJ S04 Section F Line 03
    // applies $1,774,554 for tax-year 2025 returns.
    personalThreshold: 1774554,
    nisRateSelfEmployed: 0.06,
    nisRateEmployee: 0.03,
    nisMaxIncome: 5000000,
    nisMinContribution: 13000,
    nhtRateSelfEmployed: 0.03,
    nhtRateEmployee: 0.02,
    edTaxRate: 0.0225,
    edTaxMinWage: 811000,
    incomeTaxRate1: 0.25,
    incomeTaxRate2: 0.30,
    incomeTaxBand1Max: 6000000,
    lossGrossSalesLimit: 13750000,
    fsThreshold: 13750000,
    hasSolarCredit: true,
    sectionBTotalLine: 50,
    sectionFNetLine: 31,
    source: 'https://mytaxes.ads.taj.gov.jm/',
    verifiedAt: '2026-12-16',
  },
  2026: {
    // Threshold bumped from $1,799,376 to $1,902,360 effective Apr 1, 2026.
    // TAJ publishes the weighted full-year-effective value of $1,876,614 for
    // tax-year 2026 returns — that's what individuals actually use when filing.
    personalThreshold: 1876614,
    nisRateSelfEmployed: 0.06,
    nisRateEmployee: 0.03,
    nisMaxIncome: 5000000,
    nisMinContribution: 13000,
    nhtRateSelfEmployed: 0.03,
    nhtRateEmployee: 0.02,
    edTaxRate: 0.0225,
    edTaxMinWage: 858000,
    incomeTaxRate1: 0.25,
    incomeTaxRate2: 0.30,
    incomeTaxBand1Max: 6000000,
    lossGrossSalesLimit: 15000000,
    fsThreshold: 15000000,
    hasSolarCredit: true,
    sectionBTotalLine: 50,
    sectionFNetLine: 31,
    source: 'https://mytaxes.ads.taj.gov.jm/',
    verifiedAt: '2026-12-16',
  },
  2027: {
    // Scheduled Apr 1, 2027 increase from $1,902,360 to $2,003,496 (final tranche
    // of MOFPS FY 2025/26 3-step rise to $2M). Weighted provisional calendar-year
    // threshold: 0.25 * 1,902,360 + 0.75 * 2,003,496 = $1,978,212.
    // Provisional pending TAJ's official 2027 Technical Advisory.
    personalThreshold: 1978212,
    nisRateSelfEmployed: 0.06,
    nisRateEmployee: 0.03,
    nisMaxIncome: 5000000,
    nisMinContribution: 13000,
    nhtRateSelfEmployed: 0.03,
    nhtRateEmployee: 0.02,
    edTaxRate: 0.0225,
    edTaxMinWage: 858000,
    incomeTaxRate1: 0.25,
    incomeTaxRate2: 0.30,
    incomeTaxBand1Max: 6000000,
    lossGrossSalesLimit: 15000000,
    fsThreshold: 15000000,
    hasSolarCredit: true,
    sectionBTotalLine: 50,
    sectionFNetLine: 31,
    provisional: true,
    source: 'https://www.mof.gov.jm',
    verifiedAt: '2026-12-16',
  },
};

// ─── Loss relief (individuals) ──────────────────────────────────────────────
// Per TAJ Form S04 Section E Line 4: losses brought forward from prior years
// are claimable IN FULL when the taxpayer is within their first 6 years of
// trading OR gross sales/receipts (Section B Line 01) are below the year's
// statutory limit (params.lossGrossSalesLimit: $10M 2021–2024, $13.75M 2025,
// $15M 2026+); otherwise the claim is capped at 50% of statutory income before
// loss relief. Exported constant retained for legacy references (2025 value).
const LOSS_CLAIM_GROSS_SALES_LIMIT = 13750000;

/**
 * Return the tax parameters for a given year, plus a flag indicating whether
 * those are an exact match or a fallback to the most recent defined year.
 *
 * Returns { params, fallback: { usedYear, requestedYear } | null }.
 */
function getTaxParams(year) {
  if (TAX_PARAMS[year]) return { params: TAX_PARAMS[year], fallback: null };

  // Fall back to the latest defined year <= requested year; if none, use the
  // newest defined year overall.
  const definedYears = Object.keys(TAX_PARAMS).map(Number).sort((a, b) => a - b);
  const earlier = definedYears.filter(y => y <= year);
  const usedYear = earlier.length ? earlier[earlier.length - 1] : definedYears[definedYears.length - 1];
  return {
    params:   TAX_PARAMS[usedYear],
    fallback: { usedYear, requestedYear: year },
  };
}

/**
 * Report whether TAX_PARAMS may be stale. Jamaica's threshold changes take
 * effect every April 1 (announced in the March budget), so the params are
 * considered stale when no entry has been re-verified on or after the most
 * recent April 1, or when the current year has no entry at all.
 *
 * Pure: `todayStr` is an ISO date (YYYY-MM-DD) resolved to the user's
 * timezone by the caller.
 *
 * Returns { stale, reason }.
 */
function taxParamsStatus(todayStr) {
  const year  = parseInt(todayStr.slice(0, 4), 10);
  const monthDay = todayStr.slice(5); // 'MM-DD'
  const latestAprilFirst = monthDay >= '04-01' ? `${year}-04-01` : `${year - 1}-04-01`;

  if (!TAX_PARAMS[year]) {
    return { stale: true, reason: `No tax parameters defined for ${year}.` };
  }

  if (TAX_PARAMS[year].provisional) {
    return {
      stale:  true,
      reason: `Tax parameters for ${year} are provisional pending TAJ's official Technical Advisory.`,
    };
  }

  const newestVerifiedAt = Object.values(TAX_PARAMS)
    .map(p => p.verifiedAt || '')
    .sort()
    .pop();
  if (!newestVerifiedAt || newestVerifiedAt < latestAprilFirst) {
    return {
      stale:  true,
      reason: `Tax parameters were last verified ${newestVerifiedAt || 'never'}, before the ${latestAprilFirst} threshold change window.`,
    };
  }

  return { stale: false, reason: null };
}

// ─── Main generator ─────────────────────────────────────────────────────────

async function generateS04({ year, apiKey, manualData = {}, userCategoryMappings = {}, p24Totals = null, transactions = null, categories = null, s04aPaid = 0, connectedPersons = [] }) {
  const { params, fallback } = getTaxParams(year);

  let allTransactions = Array.isArray(transactions) ? transactions : [];
  let lmCategories    = Array.isArray(categories)   ? categories   : [];
  let categoriesWarning = null;

  // A tax report silently rendered from zero transactions looks identical to a
  // correct one — record WHY the data is empty so the report can say so.
  let dataWarning = null;

  // Fetch from LunchMoney if API key provided (`transactions`/`categories`
  // params inject data directly — used by tests and offline callers).
  if (apiKey && !Array.isArray(transactions)) {
    try {
      const startDate = `${year}-01-01`;
      const endDate = `${year}-12-31`;
      allTransactions = await getTransactions(apiKey, { startDate, endDate });
      if (!allTransactions.length) {
        dataWarning = `LunchMoney returned no transactions for ${year} — every income and expense figure below is $0. If you expect data, check that the connected budget is the right one and that this year's statements were uploaded.`;
        // Which years DO have data? An empty target year next to populated
        // other years is the signature of statements uploaded with wrong
        // transaction dates (old parsers defaulted the year when a statement's
        // period header didn't parse).
        try {
          const byYear = await getTransactionYearSummary(apiKey, {});
          const entries = Object.entries(byYear).sort((a, b) => b[0].localeCompare(a[0]));
          if (entries.length) {
            dataWarning += ` NOTE: this budget is not empty — it has transactions in ${entries.map(([y, n]) => `${y} (${n})`).join(', ')}. If those should belong to ${year}, the statements were uploaded with wrong transaction dates; re-import them to correct it.`;
          }
        } catch (_) { /* diagnostic only */ }
      }
    } catch (err) {
      console.warn('Could not fetch from LunchMoney:', err.message);
      dataWarning = `Could not fetch transactions from LunchMoney (${err.message}) — this report was generated WITHOUT transaction data and every figure derived from it is $0.`;
    }
  } else if (!apiKey && !Array.isArray(transactions)) {
    dataWarning = 'Not connected to LunchMoney — this report was generated WITHOUT transaction data.';
  }

  // Category metadata (is_income / exclude_from_totals flags) drives the
  // primary classification. A fetch failure here degrades to keyword
  // fallback — noted in the report rather than silently.
  if (apiKey && !Array.isArray(categories)) {
    try {
      lmCategories = await getCategories(apiKey);
    } catch (err) {
      categoriesWarning = `Could not load LunchMoney categories (${err.message}) — classification fell back to keyword matching for this report; income/expense typing may be less accurate.`;
    }
  }

  // ─── Categorize transactions ─────────────────────────────────────────────
  // Priority: user mapping → LunchMoney category flags (is_income /
  // exclude_from_totals / is_group) → word-boundary keywords. See classify.js.

  const classify = buildClassifier({ categories: lmCategories, userCategoryMappings });

  const income = {
    business: 0,
    foreign: 0,
    investment: 0,
    rental: 0,
    other: 0,
  };

  const expenses = { total: 0, breakdown: {} };
  const expenseCategoryMapping = {};
  const expenseTransactionsByCategory = {};

  // Track how many transactions used converted vs original amounts
  let convertedCount = 0;
  let unconvertedCount = 0;

  // Classification transparency: per-category aggregation so the report can
  // show WHAT was counted as what, and WHY. Uncategorized transactions can
  // classify differently per transaction (payee-based), so their rows are
  // split by resulting bucket.
  const catRows = new Map();
  let excludedTotal = 0, ignoredTotal = 0;
  let unclassifiedCredits = 0, unclassifiedDebits = 0;

  // Connected Persons (TAJ S04 Section B / Related-Party Disclosures):
  // normalize user-supplied connected persons and their keyword matchers.
  const cpTrackers = (Array.isArray(connectedPersons) ? connectedPersons : [])
    .filter(cp => cp && typeof cp === 'object')
    .map(cp => {
      const name = String(cp.name || '').trim();
      let keywords = [];
      if (Array.isArray(cp.keywords)) {
        keywords = cp.keywords.map(k => String(k || '').trim().toLowerCase()).filter(Boolean);
      } else if (typeof cp.keywords === 'string' && cp.keywords.trim()) {
        keywords = cp.keywords.split(',').map(k => k.trim().toLowerCase()).filter(Boolean);
      }
      if (!keywords.length && name) keywords = [name.toLowerCase()];
      return {
        name,
        keywords,
        relationship:     String(cp.relationship || '').trim(),
        country:          String(cp.country      || '').trim(),
        location:         String(cp.location     || '').trim(),
        description:      String(cp.description  || '').trim(),
        incomeCents:      0,
        expenditureCents: 0,
      };
    })
    .filter(t => t.keywords.length > 0);

  const catNameById = new Map(
    (lmCategories || [])
      .filter(c => c && c.id != null && c.name)
      .map(c => [String(c.id), c.name])
  );

  for (const tx of allTransactions) {
    // resolveTxAmount: sign from `amount` (honors debit_as_negative), magnitude
    // from `to_base` when present (correct multi-currency conversion) — see
    // its definition in lunchmoney.js for why to_base alone isn't sign-safe.
    const hasConversion = tx.to_base !== undefined && tx.to_base !== null;
    const amount = resolveTxAmount(tx);
    if (hasConversion) convertedCount++; else unconvertedCount++;
    if (!amount) continue;

    const { bucket, source } = classify(tx);
    const categoryLabel =
      (tx.category_id != null && catNameById.get(String(tx.category_id))) ||
      tx.category_name ||
      tx.category ||
      'Uncategorized';

    const rowKey = tx.category_id != null ? String(tx.category_id) : `(uncategorized)|${bucket}`;
    let row = catRows.get(rowKey);
    if (!row) {
      row = { category: categoryLabel, bucket, source, credits: 0, debits: 0, count: 0 };
      catRows.set(rowKey, row);
    }
    row.count++;
    if (amount > 0) row.credits += amount; else row.debits += Math.abs(amount);

    if (bucket === 'ignored')  { ignoredTotal  += Math.abs(amount); continue; }
    if (bucket === 'excluded') { excludedTotal += Math.abs(amount); continue; }
    if (bucket === 'unclassified') {
      if (amount > 0) unclassifiedCredits += amount; else unclassifiedDebits += Math.abs(amount);
      continue;
    }

    // Connected Persons matching on active income:* and expense transactions
    if (cpTrackers.length > 0) {
      const cpHaystack = `${tx.payee || ''} ${tx.notes || ''}`.toLowerCase();
      for (const tracker of cpTrackers) {
        if (!tracker.keywords.some(kw => cpHaystack.includes(kw))) continue;
        if (bucket.startsWith('income:')) {
          if (amount > 0) tracker.incomeCents += toCents(amount);
        } else {
          // expense bucket: debits accumulate expenditure; credits are refunds
          if (amount < 0) tracker.expenditureCents += toCents(Math.abs(amount));
          else tracker.expenditureCents -= toCents(amount);
        }
      }
    }

    if (bucket.startsWith('income:')) {
      // Credits add; debits in an income category are income reversals
      // (e.g. a refunded client payment) and net against that income type.
      const type = bucket.slice('income:'.length);
      if (income[type] !== undefined) income[type] += amount;
      continue;
    }

    // 'expense': debits accumulate as deductible expenses; credits are
    // REFUNDS of expenses and net against the category — they are NOT income.
    if (tx.category_id != null && userCategoryMappings[String(tx.category_id)]) {
      expenseCategoryMapping[categoryLabel] = userCategoryMappings[String(tx.category_id)];
    }
    if (!expenseTransactionsByCategory[categoryLabel]) {
      expenseTransactionsByCategory[categoryLabel] = [];
    }
    expenseTransactionsByCategory[categoryLabel].push({
      id:             tx.id,
      date:           tx.date,
      payee:          tx.payee || '',
      notes:          tx.notes || '',
      amount:         roundJMD(Math.abs(amount)),
      isRefund:       amount > 0,
      currency:       tx.currency || 'JMD',
      originalAmount: tx.original_amount ?? null,
      category_id:    tx.category_id ?? null,
      category:       categoryLabel,
      account:        tx.account_name || tx.asset_name || '',
    });
    if (amount < 0) {
      expenses.breakdown[categoryLabel] = (expenses.breakdown[categoryLabel] || 0) + Math.abs(amount);
    } else {
      expenses.breakdown[categoryLabel] = (expenses.breakdown[categoryLabel] || 0) - amount;
    }
  }

  for (const k of Object.keys(expenseTransactionsByCategory)) {
    expenseTransactionsByCategory[k].sort((a, b) => b.amount - a.amount);
  }

  // Finalize Connected Persons summary (floor at 0, keep only entries with activity)
  const cpEntries = cpTrackers
    .map(t => ({
      name:        t.name,
      relationship: t.relationship,
      country:     t.country,
      location:    t.location,
      description: t.description,
      income:      fromCents(Math.max(0, t.incomeCents)),
      expenditure: fromCents(Math.max(0, t.expenditureCents)),
    }))
    .filter(e => e.income > 0 || e.expenditure > 0);
  const connectedPersonsReport = {
    hasTransactions: cpEntries.length > 0,
    entries:         cpEntries,
  };

  // Floors: refunds can't drive a category (or an income type) below zero on
  // the return — the remainder is simply not deductible/taxable.
  for (const k of Object.keys(expenses.breakdown)) {
    if (expenses.breakdown[k] < 0) expenses.breakdown[k] = 0;
  }
  expenses.total = Object.values(expenses.breakdown).reduce((s, v) => s + v, 0);
  for (const k of Object.keys(income)) {
    if (income[k] < 0) income[k] = 0;
  }

  // Classification summary for the report (sorted by money involved).
  // Income can only come from user mappings or LunchMoney's is_income flag —
  // never keyword guesses — so there is no "guessed income" to total.
  const classificationRows = [...catRows.values()]
    .map(r => ({ ...r, credits: roundJMD(r.credits), debits: roundJMD(r.debits) }))
    .sort((a, b) => (b.credits + b.debits) - (a.credits + a.debits));

  // Apply manual data overrides/additions
  if (manualData.businessIncome) income.business += manualData.businessIncome;
  if (manualData.foreignIncome) income.foreign += manualData.foreignIncome;
  if (manualData.investmentIncome) income.investment += manualData.investmentIncome;
  if (manualData.rentalIncome) income.rental += manualData.rentalIncome;
  if (manualData.additionalExpenses) expenses.total += manualData.additionalExpenses;

  // ─── Schedule 1 Page 1 Breakdown (Lines 8–37) ────────────────────────────
  const schedule1ByLine = new Map(
    SCHEDULE1_EXPENSE_LINES.map(({ line, label }) => [line, { line, label, amountCents: 0, categories: [], transactions: [] }])
  );
  for (const [categoryLabel, rawAmount] of Object.entries(expenses.breakdown)) {
    const amtCents = toCents(rawAmount);
    if (amtCents <= 0) continue;
    const lineNum = mapExpenseToSchedule1Line(categoryLabel, expenseCategoryMapping[categoryLabel]);
    const entry = schedule1ByLine.get(lineNum) || schedule1ByLine.get(37);
    entry.amountCents += amtCents;
    entry.categories.push({ category: categoryLabel, amount: fromCents(amtCents) });
    if (expenseTransactionsByCategory[categoryLabel]) {
      entry.transactions.push(...expenseTransactionsByCategory[categoryLabel]);
    }
  }
  if (manualData.additionalExpenses && toCents(manualData.additionalExpenses) > 0) {
    const addCents = toCents(manualData.additionalExpenses);
    const otherEntry = schedule1ByLine.get(37);
    otherEntry.amountCents += addCents;
    otherEntry.categories.push({ category: 'Additional Expenses (Manual)', amount: fromCents(addCents) });
  }
  const schedule1AllLines = [...schedule1ByLine.values()].map(({ line, label, amountCents, categories: cats, transactions: txs }) => ({
    line,
    label,
    amount: fromCents(amountCents),
    categories: cats,
    transactions: [...txs].sort((a, b) => b.amount - a.amount),
  }));
  const schedule1PopulatedLines = schedule1AllLines.filter(l => l.amount > 0);
  const schedule1TotalCents = [...schedule1ByLine.values()].reduce((s, l) => s + l.amountCents, 0);
  const schedule1 = {
    lines:         schedule1PopulatedLines,
    allLines:      schedule1AllLines,
    tradingTotal:  fromCents(schedule1TotalCents),
    rentalTotal:   0,
    totalExpenses: fromCents(schedule1TotalCents),
  };

  // ─── P24 Employment Income ───────────────────────────────────────────────

  const overlappingMonths = Array.isArray(p24Totals?.overlappingMonths)
    ? [...p24Totals.overlappingMonths]
        .map(Number)
        .filter(m => Number.isInteger(m) && m >= 1 && m <= 12)
        .sort((a, b) => a - b)
    : [];

  const p24 = {
    grossEmoluments:   roundJMD(p24Totals?.grossEmoluments || 0),
    pensionDeducted:   roundJMD(p24Totals?.pensionDeducted || 0),
    nisDeducted:       roundJMD(p24Totals?.nisDeducted     || 0),
    nhtDeducted:       roundJMD(p24Totals?.nhtDeducted     || 0),
    edTaxDeducted:     roundJMD(p24Totals?.edTaxDeducted   || 0),
    payeDeducted:      roundJMD(p24Totals?.payeDeducted    || 0),
    entryCount:        p24Totals?.entryCount || 0,
    employerCount:     p24Totals?.employerCount != null
                         ? p24Totals.employerCount
                         : (p24Totals?.entryCount > 0 ? 1 : 0),
    overlappingMonths,
    records:           Array.isArray(p24Totals?.records) ? p24Totals.records : null,
  };
  p24.totalWithheld = roundJMD(p24.nisDeducted + p24.nhtDeducted + p24.edTaxDeducted + p24.payeDeducted);

  // Separate Self-Employed and P24 Employment streams cleanly
  const seGrossIncome = income.business + income.foreign + income.investment + income.rental + income.other;
  income.employment = p24.grossEmoluments;
  const grossIncome = seGrossIncome + income.employment;

  // ─── S04 Calculations ────────────────────────────────────────────────────
  // All tax math below is in integer cents (converted back to JMD at the end).

  const seGrossCents       = toCents(seGrossIncome);
  const investmentCents    = toCents(income.investment);
  const seTradeGrossCents  = Math.max(0, seGrossCents - investmentCents);
  const p24GrossCents      = toCents(p24.grossEmoluments);
  const grossCents         = seGrossCents + p24GrossCents;
  const actualExpenses     = expenses.total;
  const seExpCents         = toCents(actualExpenses);

  // Jamaica TAJ S04 uses actual allowable business expenses only (ITA s. 13) —
  // there is no statutory 20% standard deduction.
  // Investment income is included in Section B total income and Section F Income
  // Tax, but excluded from NIS (6%), NHT (3%), and Education Tax (2.25%) bases.
  const seNetBeforeNisCents      = Math.max(0, seGrossCents - seExpCents);
  const seTradeNetBeforeNisCents = Math.max(0, seTradeGrossCents - seExpCents);
  const currentYearLossCents     = Math.max(0, seExpCents - seGrossCents);

  // ── NIS (Schedule B: shared annual insurable ceiling + $13,000 floor) ────
  // P24 employment (3% employee + 3% employer) consumes the ceiling first.
  // Self-employed trade income (excluding investment income) is assessed at 6%
  // up to remaining headroom. When seTradeNetBeforeNisCents > 0, enforce the
  // Schedule B minimum floor (params.nisMinContribution = $13,000) across total
  // NIS, capped at the remaining ceiling.
  const nisMaxCents              = toCents(params.nisMaxIncome);
  const maxEmpNisCents           = Math.round(nisMaxCents * params.nisRateEmployee);
  const p24NisCents              = toCents(p24.nisDeducted);
  const effectiveP24NisCents     = Math.min(p24NisCents, maxEmpNisCents);
  const p24NisOverpaymentCents   = Math.max(0, p24NisCents - maxEmpNisCents);
  const remainingNisCeilingCents = Math.max(0, nisMaxCents - p24GrossCents);
  const seNisableCents           = Math.min(seTradeNetBeforeNisCents, remainingNisCeilingCents);
  const maxRemainingSeNisCents   = Math.round(remainingNisCeilingCents * params.nisRateSelfEmployed);
  let seNisCents                 = Math.round(seNisableCents * params.nisRateSelfEmployed);
  const minFloorCents            = toCents(params.nisMinContribution || 0);
  let nisFloorApplied            = false;
  if (seTradeNetBeforeNisCents > 0 && minFloorCents > 0) {
    const minSeNisCents = Math.min(
      Math.max(0, minFloorCents - effectiveP24NisCents),
      maxRemainingSeNisCents
    );
    if (seNisCents < minSeNisCents) {
      seNisCents = minSeNisCents;
      nisFloorApplied = true;
    }
  }

  // ── NHT (Schedule A: self-employed trade profit only — investment & P24 excluded)
  // 3% of net SE trade profit, no ceiling, NOT deductible for Income Tax.
  const seNhtCents = Math.round(seTradeNetBeforeNisCents * params.nhtRateSelfEmployed);

  // ── Section D Deductions & Section E Loss Relief ─────────────────────────
  // Deduct in Section D order:
  //   Line 1: Capital Allowances
  //   Line 2: Covenanted Donations
  //   Line 4: SE NIS (full 6% deductible)
  //   Line 5 / Section E Line 4: Available Losses
  //   Line 6: Approved Retirement Scheme (only when p24.pensionDeducted === 0)
  //   Line 7: Other Donations
  //   Line 9: Statutory Income
  const capitalAllowancesCents         = Math.max(0, toCents(manualData.capitalAllowances || 0));
  const covenantedDonationsCents       = Math.max(0, toCents(manualData.covenantedDonations || 0));
  const approvedRetirementRawCents     = Math.max(0, toCents(manualData.approvedRetirementScheme || 0));
  const approvedRetirementAppliedCents = p24.pensionDeducted === 0 ? approvedRetirementRawCents : 0;
  const otherDonationsCents            = Math.max(0, toCents(manualData.otherDonations || 0));

  const seAfterD1D2Cents        = Math.max(0, seNetBeforeNisCents - capitalAllowancesCents - covenantedDonationsCents);
  const seStatutoryPreLossCents = Math.max(0, seAfterD1D2Cents - seNisCents);

  // ── Loss relief (Section E Line 4) ───────────────────────────────────────
  const lossBfCents         = Math.max(0, toCents(manualData.lossesBroughtForward || 0));
  const lossGrossSalesLimit = params.lossGrossSalesLimit || LOSS_CLAIM_GROSS_SALES_LIMIT;
  const withinFirst6Years   = manualData.withinFirst6Years === true;
  // Full 100% claim if within first 6 years OR gross business sales < year's limit; else 50% cap.
  const lossCapApplies = !withinFirst6Years && toCents(income.business) >= toCents(lossGrossSalesLimit);
  const lossAppliedCents = lossCapApplies
    ? Math.min(lossBfCents, Math.round(seStatutoryPreLossCents * 0.5))
    : Math.min(lossBfCents, seStatutoryPreLossCents);
  const seAfterLossBeforeD6D7Cents = seStatutoryPreLossCents - lossAppliedCents;
  const seStatutoryAfterLossCents  = Math.max(0, seAfterLossBeforeD6D7Cents - approvedRetirementAppliedCents - otherDonationsCents);
  const lossCarriedForwardCents    = lossBfCents - lossAppliedCents + currentYearLossCents;

  // ── Section G: Education Tax ─────────────────────────────────────────────
  // 2.25% on post-loss SE statutory income excluding investment income.
  // Section G Note 3: exempt ($0) if assessable earnings < params.edTaxMinWage.
  const seTradeAfterD1D2Cents     = Math.max(0, seTradeNetBeforeNisCents - capitalAllowancesCents - covenantedDonationsCents);
  const seTradePreLossCents       = Math.max(0, seTradeAfterD1D2Cents - seNisCents);
  const seTradeAfterLossCents     = Math.max(0, seTradePreLossCents - lossAppliedCents);
  const edTaxAssessableCents      = Math.max(0, seTradeAfterLossCents - approvedRetirementAppliedCents - otherDonationsCents);
  const edTaxMinWageCents         = toCents(params.edTaxMinWage || 0);
  const edTaxMinWageExempt        = edTaxAssessableCents < edTaxMinWageCents;
  const seEdTaxCents              = edTaxMinWageExempt ? 0 : Math.round(edTaxAssessableCents * params.edTaxRate);

  // ── P24 Statutory Income & Section F Combined Income Tax ─────────────────
  const p24PensionCents                 = Math.max(0, toCents(p24.pensionDeducted));
  const p24StatutoryCents               = Math.max(0, p24GrossCents - effectiveP24NisCents - p24PensionCents);
  const combinedStatutoryPreLossCents   = p24StatutoryCents + seStatutoryPreLossCents;
  const combinedStatutoryAfterLossCents = Math.max(
    0,
    p24StatutoryCents + seAfterLossBeforeD6D7Cents - approvedRetirementAppliedCents - otherDonationsCents
  );

  // Single annual personal threshold across combined statutory income; 30%
  // bracket triggers at JMD 6,000,000 of STATUTORY INCOME (not chargeable).
  const thresholdCents           = toCents(params.personalThreshold);
  const band1CeilingCents        = toCents(params.incomeTaxBand1Max);
  const chargeableCents          = Math.max(0, combinedStatutoryAfterLossCents - thresholdCents);
  const band1IncomeCents         = combinedStatutoryAfterLossCents > thresholdCents
    ? Math.max(0, Math.min(combinedStatutoryAfterLossCents, band1CeilingCents) - thresholdCents)
    : 0;
  const band2IncomeCents         = combinedStatutoryAfterLossCents > Math.max(band1CeilingCents, thresholdCents)
    ? Math.max(0, combinedStatutoryAfterLossCents - Math.max(band1CeilingCents, thresholdCents))
    : 0;
  const band1TaxCents            = Math.round(band1IncomeCents * params.incomeTaxRate1);
  const band2TaxCents            = Math.round(band2IncomeCents * params.incomeTaxRate2);
  const totalIncomeTaxCents      = incomeTaxCents(combinedStatutoryAfterLossCents, params);

  // Section F Non-Refundable Credits (reduce tax, floored at 0)
  const contractorsLevyCents       = Math.max(0, toCents(manualData.contractorsLevy || 0));
  const solarPvCreditRawCents      = Math.max(0, toCents(manualData.solarPvCredit || 0));
  const solarPvCreditCents         = params.hasSolarCredit ? solarPvCreditRawCents : 0;
  const otherNonRefundableCents    = Math.max(0, toCents(manualData.otherNonRefundableCredits || 0));
  const totalNonRefundableCents    = contractorsLevyCents + solarPvCreditCents + otherNonRefundableCents;
  const taxAfterNonRefundableCents = Math.max(0, totalIncomeTaxCents - totalNonRefundableCents);

  // Section F Refundable Credits (can generate a refund)
  const p24PayeCents               = toCents(p24.payeDeducted);
  const manualPayeCents            = Math.max(0, toCents(manualData.payeDeducted || 0));
  const payeCreditCents            = p24PayeCents + manualPayeCents;
  const interestWhtCents           = Math.max(0, toCents(manualData.interestTaxWithheld || 0));
  const specifiedServices3PctCents = Math.max(0, toCents(manualData.specifiedServices3Pct || 0));
  const otherRefundableCents       = Math.max(0, toCents(manualData.otherRefundableCredits || 0));
  const totalRefundableCents       = payeCreditCents + interestWhtCents + specifiedServices3PctCents + otherRefundableCents;

  const additionalIncomeTaxCents = Math.max(0, taxAfterNonRefundableCents - totalRefundableCents);
  const incomeTaxRefundableCents = Math.max(0, totalRefundableCents - taxAfterNonRefundableCents);

  // ── Section I Summary & S04A Estimated Tax Paid ──────────────────────────
  const totalTaxPayableCents     = additionalIncomeTaxCents + seNisCents + seNhtCents + seEdTaxCents;
  const s04aAutoPaidCents        = Math.max(0, toCents(s04aPaid || 0));
  const manualEstimatedPaidCents = Math.max(0, toCents(manualData.estimatedTaxPaid || 0));
  const totalEstimatedPaidCents  = manualEstimatedPaidCents > 0 ? manualEstimatedPaidCents : s04aAutoPaidCents;
  const totalBalanceDueCents     = totalTaxPayableCents - totalEstimatedPaidCents;

  const p24TotalWithheldCents    = toCents(p24.totalWithheld);
  const netIncomeAfterTaxCents   = grossCents - totalTaxPayableCents - p24TotalWithheldCents + incomeTaxRefundableCents;

  // Convert back to JMD for the report/consumers.
  const allowableExpenses         = fromCents(seExpCents);
  const selfEmployedNetProfit     = fromCents(seNetBeforeNisCents);
  const selfEmployedStatutory     = fromCents(seStatutoryPreLossCents);
  const statutoryIncome           = fromCents(combinedStatutoryPreLossCents);
  const statutoryIncomeAfterLoss  = fromCents(combinedStatutoryAfterLossCents);
  const nisContribution           = fromCents(seNisCents);
  const nhtContribution           = fromCents(seNhtCents);
  const edTaxContribution         = fromCents(seEdTaxCents);
  const totalContributions        = fromCents(seNisCents + seNhtCents + seEdTaxCents);
  const chargeableIncome          = fromCents(chargeableCents);
  const totalIncomeTaxLiability   = fromCents(totalIncomeTaxCents);
  const incomeTax                 = fromCents(additionalIncomeTaxCents);
  const incomeTaxRefundable       = fromCents(incomeTaxRefundableCents);
  const totalTaxPayable           = fromCents(totalTaxPayableCents);
  const effectiveP24Nis           = fromCents(effectiveP24NisCents);
  const p24NisOverpayment         = fromCents(p24NisOverpaymentCents);
  const netIncomeAfterTax         = fromCents(netIncomeAfterTaxCents);

  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const overlapMonthLabels = p24.overlappingMonths.map(m => MONTH_NAMES[m - 1] || String(m)).join(', ');

  // ─── S04 Form Structure ──────────────────────────────────────────────────

  const report = {
    year,
    generatedAt: new Date().toISOString(),
    taxParams: params,
    taxParamsFallback: fallback,   // non-null when requested year has no exact match
    dataWarning,                   // non-null when the report was built without/with empty transaction data

    // Part A: Income
    income: {
      businessProfessionalIncome: roundJMD(income.business),
      foreignSourcedIncome:       roundJMD(income.foreign),
      investmentIncome:           roundJMD(income.investment),
      rentalIncome:               roundJMD(income.rental),
      otherIncome:                roundJMD(income.other),
      selfEmployedGrossIncome:    roundJMD(seGrossIncome),
      employmentIncome:           roundJMD(income.employment),  // from P24
      grossIncome:                roundJMD(grossIncome),
    },

    // P24 Employment Withholdings (PAYE already deducted by employer)
    p24: p24.entryCount > 0 ? {
      entryCount:              p24.entryCount,
      employerCount:           p24.employerCount,
      overlappingMonths:       p24.overlappingMonths,
      grossEmoluments:         p24.grossEmoluments,
      pensionDeducted:         p24.pensionDeducted,
      nisDeducted:             p24.nisDeducted,
      effectiveNisDeducted:    effectiveP24Nis,
      nisOverpayment:          p24NisOverpayment,
      nhtDeducted:             p24.nhtDeducted,
      edTaxDeducted:           p24.edTaxDeducted,
      payeDeducted:            p24.payeDeducted,
      totalWithheld:           p24.totalWithheld,
      totalIncomeTaxLiability: totalIncomeTaxLiability,
      incomeTaxRefundable:     incomeTaxRefundable,
      ...(Array.isArray(p24.records) ? { records: p24.records } : {}),
    } : null,

    // Connected Persons (related-party transactions matched by keyword)
    connectedPersons: connectedPersonsReport,

    // Part B: Deductions (actual allowable expenses only — no standard deduction)
    deductions: {
      allowableBusinessExpenses: allowableExpenses,
      expenseBreakdown: Object.fromEntries(
        Object.entries(expenses.breakdown).map(([k, v]) => [k, roundJMD(v)])
      ),
      transactionsByCategory: expenseTransactionsByCategory,
      actualExpenses: allowableExpenses,
      methodUsed: 'Actual',
    },

    // Part C: Statutory Income
    selfEmployedNetProfit,
    selfEmployedStatutoryIncome: selfEmployedStatutory,
    statutoryIncome,
    statutoryIncomeAfterLoss,

    // Loss relief (individuals) — null when no losses are in play. The
    // brought-forward figure is user-entered (official, from prior S04
    // filings); MiTax computes only the allowable claim and the balance.
    lossRelief: (lossBfCents > 0 || currentYearLossCents > 0) ? {
      lossesBroughtForward: fromCents(lossBfCents),
      lossApplied:          fromCents(lossAppliedCents),
      capApplied:           lossCapApplies,
      grossSalesLimit:      lossGrossSalesLimit,
      withinFirst6Years,
      currentYearLoss:      fromCents(currentYearLossCents),
      lossCarriedForward:   fromCents(lossCarriedForwardCents),
    } : null,

    // Schedule 1 Page 1 Expense Breakdown (Lines 8–37)
    schedule1,

    // Section D: Statutory Income Deductions
    sectionD: {
      capitalAllowances:         fromCents(capitalAllowancesCents),
      covenantedDonations:       fromCents(covenantedDonationsCents),
      seNis:                     nisContribution,
      availableLosses:           fromCents(lossAppliedCents),
      approvedRetirementScheme:  fromCents(approvedRetirementAppliedCents),
      approvedRetirementIgnored: p24.pensionDeducted > 0 && approvedRetirementRawCents > 0,
      otherDonations:            fromCents(otherDonationsCents),
      statutoryIncome:           statutoryIncomeAfterLoss,
    },

    // Section F: Income Tax & Credits
    sectionF: {
      statutoryIncome:           statutoryIncomeAfterLoss,
      personalThreshold:         roundJMD(params.personalThreshold),
      chargeableIncome,
      band1Income:               fromCents(band1IncomeCents),
      band1Tax:                  fromCents(band1TaxCents),
      band2Income:               fromCents(band2IncomeCents),
      band2Tax:                  fromCents(band2TaxCents),
      totalTaxBeforeCredits:     totalIncomeTaxLiability,
      contractorsLevy:           fromCents(contractorsLevyCents),
      otherNonRefundableCredits: fromCents(otherNonRefundableCents),
      solarPvCredit:             fromCents(solarPvCreditCents),
      totalNonRefundableCredits: fromCents(totalNonRefundableCents),
      taxAfterNonRefundable:     fromCents(taxAfterNonRefundableCents),
      payeDeducted:              fromCents(payeCreditCents),
      interestTaxWithheld:       fromCents(interestWhtCents),
      specifiedServices3Pct:     fromCents(specifiedServices3PctCents),
      otherRefundableCredits:    fromCents(otherRefundableCents),
      totalRefundableCredits:    fromCents(totalRefundableCents),
      netTaxPayable:             incomeTax,
      netTaxRefundable:          incomeTaxRefundable,
      netLineNumber:             params.sectionFNetLine || 31,
    },

    // Section G: Education Tax
    sectionG: {
      investmentExcluded: roundJMD(income.investment),
      assessableEarnings: fromCents(edTaxAssessableCents),
      minWageThreshold:   params.edTaxMinWage || 0,
      minWageExempt:      edTaxMinWageExempt,
      edTaxRate:          params.edTaxRate,
      seEdTax:            edTaxContribution,
      p24EdTax:           p24.edTaxDeducted,
      netEdTax:           edTaxContribution,
    },

    // Schedule B: NIS Breakdown
    scheduleB: {
      seNisableIncome:     fromCents(seNisableCents),
      nisRate:             params.nisRateSelfEmployed,
      nisMaxIncome:        params.nisMaxIncome,
      nisMinContribution:  params.nisMinContribution || 0,
      nisFloorApplied,
      remainingNisCeiling: fromCents(remainingNisCeilingCents),
      seNis:               nisContribution,
      effectiveP24Nis,
    },

    // Section I: Summary & Balance Due
    sectionI: {
      incomeTax,
      educationTax:       edTaxContribution,
      nis:                nisContribution,
      nht:                nhtContribution,
      totalPayable:       totalTaxPayable,
      totalEstimatedPaid: fromCents(totalEstimatedPaidCents),
      totalBalanceDue:    fromCents(totalBalanceDueCents),
      s04aAutoPaid:       fromCents(s04aAutoPaidCents),
    },

    // Part D: Self-Employed Contributions payable on S04
    contributions: {
      nis:                nisContribution,
      nht:                nhtContribution,
      educationTax:       edTaxContribution,
      totalContributions: totalContributions,
    },

    // Part E: Chargeable Income & Tax
    chargeableIncome,
    personalThresholdApplied: roundJMD(params.personalThreshold),

    tax: {
      totalIncomeTaxLiability,
      incomeTax,
      incomeTaxRefundable,
      effectiveRate: grossIncome > 0
        ? `${((totalIncomeTaxLiability / grossIncome) * 100).toFixed(2)}%`
        : '0%',
    },

    totalTaxPayable,

    // Summary for display
    summary: {
      grossIncome:          roundJMD(grossIncome),
      employmentIncome:     roundJMD(income.employment),
      totalDeductions:      allowableExpenses,
      statutoryIncome,
      nisNhtEdTax:          totalContributions,
      chargeableIncome,
      incomeTax,
      incomeTaxRefundable,
      p24TotalWithheld:     p24.totalWithheld,
      totalTaxPayable,
      netIncomeAfterTax,
    },

    // Classification transparency — how every category's money was treated
    // and why (mapping / LunchMoney flag / keyword guess / unclassified).
    classification: {
      rows: classificationRows,
      unclassifiedCredits: roundJMD(unclassifiedCredits),
      unclassifiedDebits:  roundJMD(unclassifiedDebits),
      excludedTotal:       roundJMD(excludedTotal),
      ignoredTotal:        roundJMD(ignoredTotal),
      categoriesLoaded:    lmCategories.length > 0,
    },

    // Monthly breakdown (classified with refund/reversal netting)
    monthlyBreakdown: buildMonthlyBreakdown(allTransactions, year, classify),

    // Notes / Disclaimers
    notes: [
      ...(dataWarning ? [`⚠ ${dataWarning}`] : []),
      ...(categoriesWarning ? [`⚠ ${categoriesWarning}`] : []),
      ...(unclassifiedCredits > 0 ? [
        `⚠ $${roundJMD(unclassifiedCredits).toLocaleString('en-JM', { minimumFractionDigits: 2 })} in credits was NOT counted as income because its categories are not flagged as income in LunchMoney (and are not mapped here). MiTax counts income strictly from LunchMoney's own income setting — if any of this is taxable income, mark its category as income in LunchMoney (or map it in the Category Mapping panel) and regenerate.`,
      ] : []),
      `Tax year: January 1 – December 31, ${year}`,
      ...(fallback ? [
        `⚠ WARNING: No tax parameters are defined for ${fallback.requestedYear}. Using ${fallback.usedYear} values as a fallback. File src/tax/s04.js::TAX_PARAMS needs an entry for ${fallback.requestedYear} before this return is filed.`,
      ] : []),
      ...(params.provisional ? [
        `⚠ PROVISIONAL TAX PARAMETERS: The ${year} tax parameters (threshold $${params.personalThreshold.toLocaleString()} JMD) are provisional pending TAJ's official Technical Advisory. Verify against TAJ before filing.`,
      ] : []),
      ...(p24.entryCount > 0 ? [
        `P24 employment income: $${p24.grossEmoluments.toLocaleString()} JMD from ${p24.entryCount} payroll record(s)${p24.employerCount > 1 ? ` across ${p24.employerCount} employers` : ''}. PAYE withheld: NIS $${p24.nisDeducted.toLocaleString()}, NHT $${p24.nhtDeducted.toLocaleString()}, Ed Tax $${p24.edTaxDeducted.toLocaleString()}, Income Tax $${p24.payeDeducted.toLocaleString()}${p24.pensionDeducted > 0 ? `, Approved Pension $${p24.pensionDeducted.toLocaleString()}` : ''}.`,
      ] : []),
      ...(p24.overlappingMonths.length > 0 ? [
        `⚠ Overlapping P24 employers detected in ${overlapMonthLabels}: both employers may have applied the monthly personal threshold (causing PAYE under-withholding that is reconciled on this S04 return), and combined NIS deductions may exceed the JMD ${params.nisMaxIncome.toLocaleString()} annual insurable ceiling.`,
      ] : []),
      ...(p24NisOverpaymentCents > 0 ? [
        `⚠ P24 NIS Overpayment: Employee NIS withheld ($${p24.nisDeducted.toLocaleString('en-JM', { minimumFractionDigits: 2 })}) exceeds the JMD ${fromCents(maxEmpNisCents).toLocaleString()} annual employee maximum by $${p24NisOverpayment.toLocaleString('en-JM', { minimumFractionDigits: 2 })}. This overpayment is NOT credited against S04 Income Tax — claim it separately from MLSS/TAJ.`,
      ] : []),
      ...(incomeTaxRefundableCents > 0 ? [
        `PAYE Income Tax Refundable: $${incomeTaxRefundable.toLocaleString('en-JM', { minimumFractionDigits: 2 })} — P24 PAYE withheld ($${p24.payeDeducted.toLocaleString('en-JM', { minimumFractionDigits: 2 })}) exceeds your combined Income Tax liability ($${totalIncomeTaxLiability.toLocaleString('en-JM', { minimumFractionDigits: 2 })}).`,
      ] : []),
      `All amounts in your LunchMoney primary currency (JMD). Foreign-currency transactions converted using LunchMoney's historic exchange rates (to_base field) — consistent with how LunchMoney displays amounts in your dashboard.`,
      `${convertedCount} transaction(s) used LunchMoney's converted primary-currency amount; ${unconvertedCount} used original amount (no conversion needed).`,
      ...(lossBfCents > 0 ? [
        lossCapApplies
          ? `Loss relief: $${fromCents(lossAppliedCents).toLocaleString('en-JM', { minimumFractionDigits: 2 })} of your $${fromCents(lossBfCents).toLocaleString('en-JM', { minimumFractionDigits: 2 })} losses brought forward was claimed — capped at 50% of SE statutory income before loss relief because gross business receipts are $${lossGrossSalesLimit.toLocaleString()} or more (S04 Section E Line 4 rule).`
          : `Loss relief: $${fromCents(lossAppliedCents).toLocaleString('en-JM', { minimumFractionDigits: 2 })} of your $${fromCents(lossBfCents).toLocaleString('en-JM', { minimumFractionDigits: 2 })} losses brought forward was claimed in full (${withinFirst6Years ? 'within first 6 years of trading' : `gross business receipts below $${lossGrossSalesLimit.toLocaleString()}`}, so the 50% cap does not apply).`,
      ] : []),
      ...(currentYearLossCents > 0 ? [
        `⚠ This year shows a self-employed NET LOSS of $${fromCents(currentYearLossCents).toLocaleString('en-JM', { minimumFractionDigits: 2 })} (allowable expenses exceed self-employed gross income). Self-employed profit is floored at $0 and the loss adds to your losses available to carry forward.`,
      ] : []),
      ...(currentYearLossCents > 0 && p24GrossCents > 0 ? [
        `Current-year loss with P24 employment income: MiTax conservatively floors self-employed profit at $0 and carries the full loss forward. Under Income Tax Act s. 13(1)(h), a current-year trade loss may be eligible for set-off against employment income — consult TAJ or a qualified accountant before filing.`,
      ] : []),
      ...(lossBfCents > 0 || currentYearLossCents > 0 ? [
        `Losses to carry forward to ${year + 1}: $${fromCents(lossCarriedForwardCents).toLocaleString('en-JM', { minimumFractionDigits: 2 })} — enter this as "Losses Brought Forward" next year, but confirm the official balance against your TAJ records before filing.`,
      ] : []),
      ...(p24.pensionDeducted > 0 && approvedRetirementRawCents > 0 ? [
        `Section D Line 6 (Approved Retirement Scheme): ignored because P24 employment pension ($${p24.pensionDeducted.toLocaleString('en-JM', { minimumFractionDigits: 2 })}) is already deducted.`,
      ] : []),
      ...(solarPvCreditRawCents > 0 && !params.hasSolarCredit ? [
        `Section F Line 18 (Residential Solar PV Credit): not available for tax year ${year} (introduced in 2023).`,
      ] : []),
      `Personal threshold applied: $${params.personalThreshold.toLocaleString()} JMD (25% up to $${params.incomeTaxBand1Max.toLocaleString()} statutory income; 30% above)`,
      `NIS rate: ${params.nisRateSelfEmployed * 100}% self-employed (${params.nisRateEmployee * 100}% employee via P24; shared max insurable income: $${params.nisMaxIncome.toLocaleString()}; minimum annual contribution: $${(params.nisMinContribution || 13000).toLocaleString()}). Note: TAJ Schedule B Line 7 prints a static $157,500 cap label from the 2021 weighted ceiling while the statutory 6% cap on the $5,000,000 ceiling is $300,000.`,
      `NHT rate: ${params.nhtRateSelfEmployed * 100}% self-employed on net self-employed trade profit (investment income and P24 emoluments excluded)`,
      `Education Tax rate: ${params.edTaxRate * 100}% on post-loss self-employed statutory income excluding investment income (Section G Note 3 minimum-wage exemption: below $${(params.edTaxMinWage || 0).toLocaleString()} JMD)`,
      ...(params.source ? [`Tax parameters source: ${params.source} (verified ${params.verifiedAt || 'n/a'})`] : []),
      'DISCLAIMER: This report is for informational purposes only. Consult a qualified tax professional or TAJ for official filing.',
    ],
  };

  return report;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function roundJMD(amount) {
  return Math.round((amount || 0) * 100) / 100;
}

// ─── Integer-cents money helpers ─────────────────────────────────────────────
// Tax math is done in integer cents so accumulation carries no binary-float
// drift and band-edge comparisons are exact; values are converted back to JMD
// (2dp) only at the boundary.
const toCents   = (v) => Math.round((v || 0) * 100);
const fromCents = (c) => c / 100;

/**
 * Progressive Jamaica Income Tax (in cents) on STATUTORY income (in cents).
 * Per ITA Amendment 2016: 0% up to personalThreshold, 25% on statutory income
 * between personalThreshold and $6,000,000, and 30% on statutory income above
 * $6,000,000.
 */
function incomeTaxCents(statutoryCents, params) {
  const thresholdCents    = toCents(params.personalThreshold);
  const band1CeilingCents = toCents(params.incomeTaxBand1Max);
  if (statutoryCents <= thresholdCents) return 0;
  const band1Taxable = Math.max(0, Math.min(statutoryCents, band1CeilingCents) - thresholdCents);
  const band2Taxable = Math.max(0, statutoryCents - Math.max(band1CeilingCents, thresholdCents));
  return Math.round(band1Taxable * params.incomeTaxRate1) +
         Math.round(band2Taxable * params.incomeTaxRate2);
}

/**
 * Estimate the full-year self-employed tax liability for a given annual income
 * and actual expenses under `params` (no standard deduction).
 * Shared by the S04A provisional estimate and the dashboard quarterly estimate.
 * Returns JMD (2dp) component amounts.
 */
function estimateAnnualTax(annualIncome, params, annualExpenses = 0) {
  const incCents       = Math.max(0, toCents(annualIncome));
  const expCents       = Math.max(0, toCents(annualExpenses));
  const seNetCents     = Math.max(0, incCents - expCents);
  const nisCents       = Math.round(Math.min(seNetCents, toCents(params.nisMaxIncome)) * params.nisRateSelfEmployed);
  const nhtCents       = Math.round(seNetCents * params.nhtRateSelfEmployed);
  const statutoryCents = Math.max(0, seNetCents - nisCents);
  const edTaxCents     = Math.round(statutoryCents * params.edTaxRate);
  const itaxCents      = incomeTaxCents(statutoryCents, params);
  const totalCents     = nisCents + nhtCents + edTaxCents + itaxCents;
  return {
    nis:       fromCents(nisCents),
    nht:       fromCents(nhtCents),
    edTax:     fromCents(edTaxCents),
    incomeTax: fromCents(itaxCents),
    total:     fromCents(totalCents),
  };
}

function buildMonthlyBreakdown(transactions, year, classify) {
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    label: new Date(year, i, 1).toLocaleString('default', { month: 'long' }),
    income: 0,
    expenses: 0,
    net: 0,
  }));

  const classifier = typeof classify === 'function'
    ? classify
    : buildClassifier({ categories: [], userCategoryMappings: {} });

  for (const tx of transactions) {
    if (!tx.date) continue;
    const parts = tx.date.split('-');
    const txYear = parseInt(parts[0], 10);
    if (txYear !== year) continue;
    const txMonth = parseInt(parts[1], 10) - 1;
    if (txMonth < 0 || txMonth > 11) continue;

    // resolveTxAmount + classify for exact consistency with generateS04
    const amount = resolveTxAmount(tx);
    if (!amount) continue;

    const { bucket } = classifier(tx);
    if (bucket === 'ignored' || bucket === 'excluded' || bucket === 'unclassified') continue;

    if (bucket.startsWith('income:')) {
      months[txMonth].income += amount;
    } else if (bucket === 'expense') {
      if (amount < 0) months[txMonth].expenses += Math.abs(amount);
      else months[txMonth].expenses -= amount;
    }
  }

  months.forEach(m => {
    m.income   = roundJMD(Math.max(0, m.income));
    m.expenses = roundJMD(Math.max(0, m.expenses));
    m.net      = roundJMD(m.income - m.expenses);
  });
  return months;
}

// ─── S04A Provisional Tax Estimate ──────────────────────────────────────────
//
// Under the Income Tax Act (Jamaica), self-employed individuals must pay
// provisional tax in four equal instalments (S04A) based on the PRIOR year's
// total tax liability.  TAJ due dates: Q1=Mar 15, Q2=Jun 15, Q3=Sep 15, Q4=Dec 15.
//
// If current-year income is tracking ≥10% higher or lower than the prior year,
// the recommended amounts are adjusted upward/downward proportionally.

const S04A_DUE_DATES = [
  { q: 1, label: 'Q1 (Jan–Mar)', month: '03', day: '15', dueLabel: 'Mar 15' },
  { q: 2, label: 'Q2 (Apr–Jun)', month: '06', day: '15', dueLabel: 'Jun 15' },
  { q: 3, label: 'Q3 (Jul–Sep)', month: '09', day: '15', dueLabel: 'Sep 15' },
  { q: 4, label: 'Q4 (Oct–Dec)', month: '12', day: '15', dueLabel: 'Dec 15' },
];

// Split a total (in integer cents) into four instalments that sum EXACTLY to
// the total: three equal quarters plus the remainder on Q4. Avoids the float
// drift where 4 × round(total/4) ≠ total.
function splitInstalments(totalCents) {
  const q = Math.floor(totalCents / 4);
  return [q, q, q, totalCents - 3 * q];
}

// Minimum share of the prior-year-predicted YTD income required before the
// current-year trend is trusted; below it, S04A keeps the prior-year base.
const INCOME_SIGNAL_FLOOR = 0.5;

function generateS04A({ currentYear, priorYearFiling, currentYtdIncome, currentYtdExpenses = 0, todayStr }) {
  const r2 = v => Math.round((v || 0) * 100) / 100;

  const priorTaxPayable  = priorYearFiling ? (priorYearFiling.tax_payable  || 0) : 0;
  const priorGrossIncome = priorYearFiling ? (priorYearFiling.gross_income || 0) : 0;

  // Base quarterly instalment: 25% of prior year's total tax
  const baseQuarterly = r2(priorTaxPayable / 4);

  // Current-year trend: extrapolate YTD income to full-year estimate.
  // todayStr is YYYY-MM-DD already resolved to the user's timezone; parse it by
  // string-slicing (no Date round-trip, no UTC shift). monthsElapsed counts
  // fully-elapsed months plus the fraction of the current month:
  //   getMonth() is 0-based, so completed months = (m - 1); add day/daysInMonth.
  const today     = todayStr || `${new Date().getFullYear()}-01-01`;
  const todayYear = parseInt(today.slice(0, 4), 10);
  const tMonth    = parseInt(today.slice(5, 7), 10);   // 1-based
  const tDay      = parseInt(today.slice(8, 10), 10);
  const daysInMonth = new Date(todayYear, tMonth, 0).getDate();

  let monthsElapsed;
  if (currentYear < todayYear)       monthsElapsed = 12;    // year fully elapsed
  else if (currentYear > todayYear)  monthsElapsed = 0.5;   // not started (safety)
  else monthsElapsed = Math.max(0.5, (tMonth - 1) + (tDay / daysInMonth));

  const annualTrend        = r2((currentYtdIncome / monthsElapsed) * 12);
  const annualExpenseTrend = r2(((currentYtdExpenses || 0) / monthsElapsed) * 12);

  // Adjustment ratio (only meaningful after ≥3 months AND enough income signal).
  // Sparse YTD income — usually because most statements aren't uploaded yet —
  // would otherwise drive trendRatio toward 0 and ratchet the provisional
  // recommendation down to nothing. Under-recommending provisional tax risks
  // TAJ penalties (surplus is credited at year-end), so require actual YTD to
  // be at least INCOME_SIGNAL_FLOOR of what the prior year predicts for the
  // elapsed fraction before trusting the trend; otherwise keep the prior-year
  // base. The floor only gates the downward side — higher-than-expected income
  // (coverage ≥ 1) always passes and still adjusts upward.
  const hasHistory     = priorGrossIncome > 0;
  const expectedYtd    = priorGrossIncome * (monthsElapsed / 12);
  const coverageRatio  = expectedYtd > 0 ? currentYtdIncome / expectedYtd : 0;
  const enoughSignal   = monthsElapsed >= 3 && coverageRatio >= INCOME_SIGNAL_FLOOR;
  const trendRatio     = hasHistory && enoughSignal
    ? annualTrend / priorGrossIncome
    : 1;
  const useAdjusted    = Math.abs(trendRatio - 1) >= 0.10 && enoughSignal;
  const insufficientSignal = hasHistory && monthsElapsed >= 3 && !enoughSignal;

  // If no prior filing exists, estimate from current YTD using currentYear params
  let recommendedAnnualTax = priorTaxPayable;
  if (!hasHistory && annualTrend > 0) {
    const { params } = getTaxParams(currentYear);
    recommendedAnnualTax = estimateAnnualTax(annualTrend, params, annualExpenseTrend).total;
  } else if (useAdjusted) {
    recommendedAnnualTax = priorTaxPayable * trendRatio;
  }

  const recommendedQuarterly = r2(recommendedAnnualTax / 4);

  // Cents-exact per-quarter instalments (Q1–Q3 equal, Q4 carries the remainder)
  // so the four amounts sum precisely to the annual figure.
  const baseInstalments = splitInstalments(Math.round(priorTaxPayable * 100));
  const recInstalments  = splitInstalments(Math.round(recommendedAnnualTax * 100));

  const quarters = S04A_DUE_DATES.map(({ q, label, month, day, dueLabel }, i) => {
    const dueDate = `${currentYear}-${month}-${day}`;
    const isPast  = today > dueDate;   // lexicographic ISO compare, timezone-safe
    return {
      quarter:           q,
      label,
      dueDate,
      dueDateFormatted:  `${dueLabel} ${currentYear}`,
      baseAmount:        baseInstalments[i] / 100,
      recommendedAmount: recInstalments[i] / 100,
      isPast,
    };
  });

  const notes = [];
  if (hasHistory) {
    notes.push(`Based on ${currentYear - 1} S04 filing: total tax $${priorTaxPayable.toLocaleString('en-JM', { minimumFractionDigits: 2 })} JMD.`);
  } else {
    notes.push(`No prior-year S04 filing found. Estimates derived from current-year LunchMoney trends.`);
  }
  if (enoughSignal) {
    const pct = Math.round((trendRatio - 1) * 100);
    notes.push(`Current year income (${monthsElapsed.toFixed(1)} months): $${annualTrend.toLocaleString('en-JM', { minimumFractionDigits: 2 })} JMD annualised — ${pct >= 0 ? '+' : ''}${pct}% vs prior year.`);
  } else if (insufficientSignal) {
    notes.push(`Current-year income so far ($${r2(currentYtdIncome).toLocaleString('en-JM', { minimumFractionDigits: 2 })} over ${monthsElapsed.toFixed(1)} months) is well below the prior-year pace — likely incomplete statement uploads — so the prior-year base is used. Upload more statements for a trend-adjusted estimate.`);
  }
  if (useAdjusted) {
    notes.push(`Recommended amounts adjusted ${trendRatio > 1 ? 'upward' : 'downward'} to reflect current-year income trend.`);
  }
  notes.push('S04A payments are provisional tax instalments. Surplus is credited at year-end filing.');
  notes.push('Consult TAJ or a qualified tax practitioner for your actual liability.');

  return {
    currentYear,
    priorYear:             currentYear - 1,
    hasPriorFiling:        hasHistory,
    priorYearTaxPayable:   r2(priorTaxPayable),
    priorYearGrossIncome:  r2(priorGrossIncome),
    currentYtdIncome:      r2(currentYtdIncome),
    currentYtdExpenses:    r2(currentYtdExpenses || 0),
    annualTrendIncome:     annualTrend,
    annualTrendExpenses:   annualExpenseTrend,
    monthsElapsed:         r2(monthsElapsed),
    trendRatio:            r2(trendRatio),
    coverageRatio:         r2(coverageRatio),
    useAdjusted,
    insufficientSignal,
    baseQuarterly,
    recommendedQuarterly,
    quarters,
    notes,
  };
}

module.exports = { generateS04, generateS04A, TAX_PARAMS, getTaxParams, taxParamsStatus, estimateAnnualTax, buildMonthlyBreakdown, LOSS_CLAIM_GROSS_SALES_LIMIT };
