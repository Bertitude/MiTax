'use strict';

const test   = require('node:test');
const assert = require('node:assert/strict');

const {
  generateS04,
  generateS04A,
  getTaxParams,
  taxParamsStatus,
  estimateAnnualTax,
  TAX_PARAMS,
} = require('../src/tax/s04');
const { summarizeP24Rows, migrateSchema } = require('../src/p24');

test('getTaxParams: exact match and fallback selection', () => {
  assert.equal(getTaxParams(2023).fallback, null);
  assert.equal(getTaxParams(2023).params.personalThreshold, 1500096);
  assert.equal(getTaxParams(2027).fallback, null);
  assert.equal(getTaxParams(2027).params.personalThreshold, 1978212);
  assert.equal(getTaxParams(2027).params.provisional, true);

  // Year past the last defined → falls back to the latest defined (2027)
  const future = getTaxParams(2099);
  assert.equal(future.fallback.usedYear, 2027);
  assert.equal(future.fallback.requestedYear, 2099);

  // Year before any defined → also uses newest defined overall
  assert.equal(getTaxParams(2000).fallback.usedYear, 2027);
});

test('generateS04: actual expenses only (no 20% standard deduction), 6% SE NIS, 3% SE NHT, 2.25% post-NIS EdTax (2023)', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    manualData: { businessIncome: 10_000_000 },
  });

  assert.equal(r.income.selfEmployedGrossIncome, 10_000_000);
  assert.equal(r.income.grossIncome, 10_000_000);
  assert.equal(r.deductions.allowableBusinessExpenses, 0);          // NO 20% standard deduction
  assert.equal(r.deductions.actualExpenses, 0);
  assert.equal(r.deductions.methodUsed, 'Actual');
  assert.equal(r.deductions.standardDeduction, undefined);
  assert.equal(r.selfEmployedNetProfit, 10_000_000);
  assert.equal(r.contributions.nis, 300_000);                       // min(10M, 5M) * 6%
  assert.equal(r.contributions.nht, 300_000);                       // 10M * 3%
  assert.equal(r.selfEmployedStatutoryIncome, 9_700_000);           // 10M - 300k SE NIS
  assert.equal(r.statutoryIncome, 9_700_000);
  assert.equal(r.contributions.educationTax, 218_250);              // 9.7M * 2.25% (post-NIS)
  assert.equal(r.chargeableIncome, 8_199_904);                      // 9.7M - 1,500,096
  // 25% on (6M - 1,500,096) = 1,124,976 + 30% on (9.7M - 6M) = 1,110,000
  assert.equal(r.tax.totalIncomeTaxLiability, 2_234_976);
  assert.equal(r.tax.incomeTax, 2_234_976);
  assert.equal(r.tax.incomeTaxRefundable, 0);
  assert.equal(r.totalTaxPayable, 3_053_226);
});

test('generateS04: income below threshold yields zero income tax, SE contributions still apply', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    manualData: { businessIncome: 1_000_000 },
  });

  assert.equal(r.contributions.nis, 60_000);                        // 1M * 6%
  assert.equal(r.contributions.nht, 30_000);                        // 1M * 3%
  assert.equal(r.statutoryIncome, 940_000);                         // 1M - 60k
  assert.equal(r.contributions.educationTax, 21_150);               // 940k * 2.25%
  assert.equal(r.chargeableIncome, 0);
  assert.equal(r.tax.incomeTax, 0);
  assert.equal(r.totalTaxPayable, 111_150);
});

test('generateS04: 30% income tax bracket triggers at JMD 6,000,000 STATUTORY income (exact boundary at 6M and 8M)', async () => {
  // 2026 personalThreshold = 1,876,614; NIS capped at 300k for SE net >= 5M.
  // So businessIncome 6,300,000 → statutory = 6,000,000 exactly (0 at 30%).
  const atSixM = await generateS04({
    year: 2026,
    apiKey: null,
    manualData: { businessIncome: 6_300_000 },
  });
  assert.equal(atSixM.statutoryIncome, 6_000_000);
  assert.equal(atSixM.chargeableIncome, 4_123_386);                 // 6M - 1,876,614
  assert.equal(atSixM.tax.incomeTax, 1_030_846.5);                  // 4,123,386 * 25%

  // $1 over $6M statutory income is taxed at 30%
  const overSixM = await generateS04({
    year: 2026,
    apiKey: null,
    manualData: { businessIncome: 6_300_001 },
  });
  assert.equal(overSixM.statutoryIncome, 6_000_001);
  assert.equal(overSixM.tax.incomeTax, 1_030_846.8);                // +0.30

  // $8M statutory income: $4,123,386 @ 25% + $2,000,000 @ 30%
  const atEightM = await generateS04({
    year: 2026,
    apiKey: null,
    manualData: { businessIncome: 8_300_000 },
  });
  assert.equal(atEightM.statutoryIncome, 8_000_000);
  assert.equal(atEightM.chargeableIncome, 6_123_386);
  assert.equal(atEightM.tax.incomeTax, 1_630_846.5);                // 1,030,846.50 + 600,000
});

test('generateS04: mixed P24 (< $5M) + SE — remaining NIS headroom taxed at 6%, NHT/EdTax on SE only (2024)', async () => {
  const r = await generateS04({
    year: 2024,
    apiKey: null,
    manualData: { businessIncome: 4_000_000, additionalExpenses: 500_000 },
    p24Totals: {
      grossEmoluments: 3_000_000, nisDeducted: 90_000, nhtDeducted: 60_000,
      edTaxDeducted: 65_475, payeDeducted: 315_000, entryCount: 12, employerCount: 1, overlappingMonths: [],
    },
  });

  assert.equal(r.income.selfEmployedGrossIncome, 4_000_000);
  assert.equal(r.income.employmentIncome, 3_000_000);
  assert.equal(r.income.grossIncome, 7_000_000);
  assert.equal(r.selfEmployedNetProfit, 3_500_000);
  // Shared $5M NIS ceiling: P24 used $3M → $2M headroom left → 6% = $120,000
  assert.equal(r.contributions.nis, 120_000);
  // NHT: 3% on SE net profit only (P24 excluded)
  assert.equal(r.contributions.nht, 105_000);
  // SE Statutory: 3.5M - 120k = 3,380,000; EdTax: 2.25% = 76,050
  assert.equal(r.selfEmployedStatutoryIncome, 3_380_000);
  assert.equal(r.contributions.educationTax, 76_050);
  // P24 Statutory: 3M - 90k = 2,910,000; Combined: 6,290,000
  assert.equal(r.statutoryIncome, 6_290_000);
  assert.equal(r.chargeableIncome, 4_639_910);                      // 6,290,000 - 1,650,090
  // Income Tax: (6M - 1,650,090)*25% + 290k*30% = 1,087,477.50 + 87,000 = 1,174,477.50
  assert.equal(r.tax.totalIncomeTaxLiability, 1_174_477.5);
  assert.equal(r.tax.incomeTax, 859_477.5);                         // 1,174,477.50 - 315,000 PAYE
  assert.equal(r.tax.incomeTaxRefundable, 0);
  assert.equal(r.totalTaxPayable, 1_160_527.5);                     // 859,477.50 + 120k + 105k + 76,050
  assert.equal(r.p24.effectiveNisDeducted, 90_000);
  assert.equal(r.p24.nisOverpayment, 0);
});

test('generateS04: overlapping P24s (>= $5M) — zero SE NIS, NIS overpayment > $150k flagged (not credited), overlapping warning', async () => {
  // Worked example from TAJ S04 spec (2026, T = 1,876,614)
  const r = await generateS04({
    year: 2026,
    apiKey: null,
    manualData: { businessIncome: 2_000_000, additionalExpenses: 500_000 },
    p24Totals: {
      grossEmoluments: 6_000_000,
      nisDeducted: 180_000,          // $30,000 over $150,000 employee max!
      nhtDeducted: 120_000,
      edTaxDeducted: 130_950,
      payeDeducted: 550_000,         // under-withheld due to overlapping thresholds
      entryCount: 24,
      employerCount: 2,
      overlappingMonths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    },
  });

  assert.equal(r.contributions.nis, 0);                             // P24 exhausted $5M ceiling
  assert.equal(r.p24.effectiveNisDeducted, 150_000);
  assert.equal(r.p24.nisOverpayment, 30_000);                       // MLSS/TAJ refund, NOT Income Tax credit
  assert.equal(r.p24.employerCount, 2);
  assert.deepEqual(r.p24.overlappingMonths, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(r.contributions.nht, 45_000);                        // 1.5M * 3%
  assert.equal(r.contributions.educationTax, 33_750);               // 1.5M * 2.25%
  // Combined statutory: (6M - 150k effective NIS) + 1.5M = 7,350,000
  assert.equal(r.statutoryIncome, 7_350_000);
  // Income Tax: (6M - 1,876,614)*25% + 1,350,000*30% = 1,030,846.50 + 405,000 = 1,435,846.50
  assert.equal(r.tax.totalIncomeTaxLiability, 1_435_846.5);
  assert.equal(r.tax.incomeTax, 885_846.5);                         // 1,435,846.50 - 550,000 (NO $30k NIS credit!)
  assert.equal(r.totalTaxPayable, 964_596.5);
  assert.ok(r.notes.some(n => /Overlapping P24 employers/i.test(n)));
  assert.ok(r.notes.some(n => /NIS Overpayment/i.test(n) && /MLSS/i.test(n)));
});

test('generateS04: P24 Approved Pension reduces P24 statutory income and Income Tax', async () => {
  const baseP24 = {
    grossEmoluments: 4_000_000, nisDeducted: 120_000, nhtDeducted: 80_000,
    edTaxDeducted: 87_300, payeDeducted: 500_000, entryCount: 12,
  };
  const withoutPension = await generateS04({
    year: 2026, apiKey: null, manualData: {}, p24Totals: baseP24,
  });
  const withPension = await generateS04({
    year: 2026, apiKey: null, manualData: {},
    p24Totals: { ...baseP24, pensionDeducted: 200_000 },
  });

  assert.equal(withPension.p24.pensionDeducted, 200_000);
  assert.equal(withoutPension.statutoryIncome - withPension.statutoryIncome, 200_000);
  assert.equal(withoutPension.chargeableIncome - withPension.chargeableIncome, 200_000);
  assert.equal(
    Math.round((withoutPension.tax.totalIncomeTaxLiability - withPension.tax.totalIncomeTaxLiability) * 100) / 100,
    50_000,                                                         // 200k * 25%
  );
});

test('generateS04: PAYE overpayment surfaces incomeTaxRefundable and updates netIncomeAfterTax', async () => {
  // 2026 T = 1,876,614; P24 gross 2.5M, NIS 75k → statutory 2,425,000 → chargeable 548,386
  // Total Income Tax = 548,386 * 25% = 137,096.50; PAYE withheld = 300,000 → refund = 162,903.50
  const r = await generateS04({
    year: 2026,
    apiKey: null,
    manualData: {},
    p24Totals: {
      grossEmoluments: 2_500_000, nisDeducted: 75_000, nhtDeducted: 50_000,
      edTaxDeducted: 54_562.5, payeDeducted: 300_000, entryCount: 12,
    },
  });

  assert.equal(r.tax.totalIncomeTaxLiability, 137_096.5);
  assert.equal(r.tax.incomeTax, 0);
  assert.equal(r.tax.incomeTaxRefundable, 162_903.5);
  assert.equal(r.p24.incomeTaxRefundable, 162_903.5);
  assert.equal(r.summary.incomeTaxRefundable, 162_903.5);
  assert.equal(r.totalTaxPayable, 0);
  // netIncomeAfterTax = 2,500,000 - 0 - 479,562.50 + 162,903.50 = 2,183,341.00
  assert.equal(r.summary.netIncomeAfterTax, 2_183_341);
  assert.equal(r.tax.effectiveRate, '5.48%');
  assert.ok(r.notes.some(n => /Refundable/i.test(n)));
});

// ─── Loss relief (individuals, S04 loss-claim rule) ─────────────────────────

test('generateS04: no losses entered → lossRelief is null and nothing changes', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    manualData: { businessIncome: 10_000_000 },
  });
  assert.equal(r.lossRelief, null);
  assert.equal(r.statutoryIncomeAfterLoss, r.statutoryIncome);
});

test('generateS04: gross receipts under year lossGrossSalesLimit → losses claimable in full, down to zero SE statutory income and $0 post-loss EdTax', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    manualData: { businessIncome: 2_000_000, lossesBroughtForward: 5_000_000 },
  });

  // SE net = 2M, SE NIS = 120k (6%), SE statutory pre-loss = 1,880,000
  assert.equal(r.statutoryIncome, 1_880_000);
  assert.equal(r.lossRelief.capApplied, false);                     // gross receipts < $10M (2023 limit)
  assert.equal(r.lossRelief.grossSalesLimit, 10_000_000);
  assert.equal(r.lossRelief.lossApplied, 1_880_000);                // full claim, limited by SE statutory
  assert.equal(r.statutoryIncomeAfterLoss, 0);
  assert.equal(r.lossRelief.lossCarriedForward, 3_120_000);         // 5M - 1.88M
  assert.equal(r.chargeableIncome, 0);
  assert.equal(r.tax.incomeTax, 0);
  // NIS/NHT stay on SE trade net; EdTax is on post-loss SE statutory (Section D Line 9 = 0 → exempt)
  assert.equal(r.contributions.nis, 120_000);                       // 2M * 6%
  assert.equal(r.contributions.nht, 60_000);                        // 2M * 3%
  assert.equal(r.contributions.educationTax, 0);                    // post-loss assessable = 0 (< min wage)
  assert.equal(r.sectionG.minWageExempt, true);
  assert.equal(r.totalTaxPayable, 180_000);                         // 120k + 60k
});

test('generateS04: gross receipts >= year lossGrossSalesLimit → claim capped at 50% of SE statutory income, EdTax on post-loss base', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    manualData: { businessIncome: 10_000_000, lossesBroughtForward: 5_000_000 },
  });

  assert.equal(r.statutoryIncome, 9_700_000);
  assert.equal(r.lossRelief.capApplied, true);
  assert.equal(r.lossRelief.lossApplied, 4_850_000);                // 50% of 9.7M < 5M available
  assert.equal(r.statutoryIncomeAfterLoss, 4_850_000);
  assert.equal(r.lossRelief.lossCarriedForward, 150_000);
  assert.equal(r.chargeableIncome, 3_349_904);                      // 4.85M - 1,500,096
  assert.equal(r.tax.incomeTax, 837_476);                           // all in 25% band (statutory <= 6M)
  assert.equal(r.contributions.educationTax, 109_125);              // 4.85M * 2.25% (post-loss)
  assert.equal(r.totalTaxPayable, 1_546_601);                       // 837,476 + 300k + 300k + 109,125
});

test('generateS04: capped claim smaller than the cap → only the available loss is used', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    manualData: { businessIncome: 10_000_000, lossesBroughtForward: 100_000 },
  });
  assert.equal(r.lossRelief.lossApplied, 100_000);                  // min(available, 50% cap)
  assert.equal(r.lossRelief.lossCarriedForward, 0);
});

test('generateS04: current-year net loss carries forward and notes ITA s. 13(1)(h) when P24 is present', async () => {
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    manualData: { businessIncome: 1_000_000, additionalExpenses: 1_500_000, lossesBroughtForward: 200_000 },
  });

  assert.equal(r.selfEmployedNetProfit, 0);
  assert.equal(r.statutoryIncome, 0);
  assert.equal(r.lossRelief.currentYearLoss, 500_000);
  assert.equal(r.lossRelief.lossApplied, 0);
  assert.equal(r.lossRelief.lossCarriedForward, 700_000);           // 200k unused + 500k new
  assert.equal(r.chargeableIncome, 0);
  assert.equal(r.tax.incomeTax, 0);

  // With P24 employment income: SE floors at 0 conservatively and surfaces ITA s. 13(1)(h) note
  const mixed = await generateS04({
    year: 2026,
    apiKey: null,
    manualData: { businessIncome: 400_000, additionalExpenses: 700_000 },
    p24Totals: {
      grossEmoluments: 3_000_000, nisDeducted: 90_000, nhtDeducted: 60_000,
      edTaxDeducted: 65_475, payeDeducted: 258_346.5, entryCount: 12,
    },
  });
  assert.equal(mixed.selfEmployedNetProfit, 0);
  assert.equal(mixed.lossRelief.currentYearLoss, 300_000);
  assert.equal(mixed.statutoryIncome, 2_910_000);                   // P24 statutory untouched
  assert.ok(mixed.notes.some(n => /13\(1\)\(h\)/.test(n)));
});

test('estimateAnnualTax: matches generateS04 core with actual expenses (no 20% deduction)', async () => {
  const { params } = getTaxParams(2023);
  const est = estimateAnnualTax(10_000_000, params, 2_000_000);
  const r = await generateS04({
    year: 2023,
    apiKey: null,
    manualData: { businessIncome: 10_000_000, additionalExpenses: 2_000_000 },
  });

  assert.equal(est.nis, r.contributions.nis);                       // 300,000
  assert.equal(est.nht, r.contributions.nht);                       // 240,000 (8M * 3%)
  assert.equal(est.edTax, r.contributions.educationTax);            // 173,250 (7.7M * 2.25%)
  assert.equal(est.incomeTax, r.tax.incomeTax);                     // 1,634,976
  assert.equal(est.total, r.totalTaxPayable);                       // 2,348,226
});

test('generateS04A: quarterly instalments from a prior filing', () => {
  const r = generateS04A({
    currentYear: 2025,
    priorYearFiling: { tax_payable: 800_000, gross_income: 5_000_000 },
    currentYtdIncome: 0,
    todayStr: '2025-02-01',
  });

  assert.equal(r.priorYear, 2024);
  assert.equal(r.hasPriorFiling, true);
  assert.equal(r.baseQuarterly, 200_000);                           // 800k / 4
  assert.equal(r.quarters.length, 4);
});

test('generateS04A: no-prior-filing branch uses currentYear params and annualizes currentYtdExpenses', () => {
  const r = generateS04A({
    currentYear: 2026,
    priorYearFiling: null,
    currentYtdIncome: 3_000_000,
    currentYtdExpenses: 600_000,
    todayStr: '2027-01-15',                                         // past year → 12 months elapsed
  });

  const expected = estimateAnnualTax(3_000_000, getTaxParams(2026).params, 600_000);
  const sum = Math.round(r.quarters.reduce((a, q) => a + q.recommendedAmount, 0) * 100) / 100;
  assert.equal(r.hasPriorFiling, false);
  assert.equal(r.currentYtdExpenses, 600_000);
  assert.equal(r.annualTrendExpenses, 600_000);
  assert.equal(sum, expected.total);
});

test('generateS04A: due dates are valid ISO and lexicographically past-checked', () => {
  const r = generateS04A({
    currentYear: 2025,
    priorYearFiling: { tax_payable: 800_000, gross_income: 5_000_000 },
    currentYtdIncome: 0,
    todayStr: '2025-07-08',
  });

  assert.deepEqual(r.quarters.map(q => q.dueDate),
    ['2025-03-15', '2025-06-15', '2025-09-15', '2025-12-15']);
  assert.equal(r.quarters[0].dueDateFormatted, 'Mar 15 2025');
  assert.ok(!Number.isNaN(new Date(r.quarters[0].dueDate).getTime()));
  assert.deepEqual(r.quarters.map(q => q.isPast), [true, true, false, false]);
});

test('generateS04A: monthsElapsed counts the partial current month correctly', () => {
  const mid = generateS04A({
    currentYear: 2025, priorYearFiling: null, currentYtdIncome: 0, todayStr: '2025-07-08',
  });
  assert.equal(mid.monthsElapsed, 6.26);                            // 6 + 8/31

  const early = generateS04A({
    currentYear: 2025, priorYearFiling: null, currentYtdIncome: 0, todayStr: '2025-02-01',
  });
  assert.equal(early.monthsElapsed, 1.04);                          // 1 + 1/28
});

test('generateS04A: past year uses a full 12 months elapsed', () => {
  const r = generateS04A({
    currentYear: 2024,
    priorYearFiling: { tax_payable: 800_000, gross_income: 5_000_000 },
    currentYtdIncome: 6_000_000,
    todayStr: '2026-07-08',
  });
  assert.equal(r.monthsElapsed, 12);
  assert.equal(r.annualTrendIncome, 6_000_000);
});

test('generateS04A: falls back to prior-year base when income signal is thin', () => {
  const r = generateS04A({
    currentYear: 2025,
    priorYearFiling: { tax_payable: 800_000, gross_income: 6_000_000 },
    currentYtdIncome: 500_000,
    todayStr: '2025-07-08',
  });

  assert.equal(r.insufficientSignal, true);
  assert.equal(r.useAdjusted, false);
  assert.equal(r.recommendedQuarterly, r.baseQuarterly);
  assert.equal(r.recommendedQuarterly, 200_000);
  assert.ok(r.notes.some(n => /prior-year base/.test(n)));
});

test('generateS04A: trend still applies once income signal is sufficient', () => {
  const r = generateS04A({
    currentYear: 2025,
    priorYearFiling: { tax_payable: 800_000, gross_income: 6_000_000 },
    currentYtdIncome: 6_000_000,
    todayStr: '2025-07-08',
  });

  assert.equal(r.insufficientSignal, false);
  assert.equal(r.useAdjusted, true);
  assert.ok(r.trendRatio > 1);
  assert.ok(r.recommendedQuarterly > r.baseQuarterly);
});

test('generateS04A: four instalments sum exactly to the annual figure', () => {
  const r = generateS04A({
    currentYear: 2026,
    priorYearFiling: { tax_payable: 100_000.10, gross_income: 5_000_000 },
    currentYtdIncome: 0,
    todayStr: '2026-02-01',
  });
  const recSum  = r.quarters.reduce((a, q) => a + q.recommendedAmount, 0);
  const baseSum = r.quarters.reduce((a, q) => a + q.baseAmount, 0);
  assert.equal(Math.round(recSum  * 100) / 100, 100_000.10);
  assert.equal(Math.round(baseSum * 100) / 100, 100_000.10);
  assert.equal(r.quarters[3].recommendedAmount, 25_000.04);
});

test('TAX_PARAMS: thresholds are TAJ effective-annual values (including 2021–2027) and rates are split SE/employee', () => {
  assert.equal(TAX_PARAMS[2021].personalThreshold, 1_500_096);
  assert.equal(TAX_PARAMS[2022].personalThreshold, 1_500_096);
  assert.equal(TAX_PARAMS[2023].personalThreshold, 1_500_096);
  assert.equal(TAX_PARAMS[2024].personalThreshold, 1_650_090);
  assert.equal(TAX_PARAMS[2025].personalThreshold, 1_774_554);
  assert.equal(TAX_PARAMS[2026].personalThreshold, 1_876_614);
  assert.equal(TAX_PARAMS[2027].personalThreshold, 1_978_212);
  assert.equal(TAX_PARAMS[2027].provisional, true);

  // NIS ceilings, line numbers, loss limits, and Solar PV Credit availability
  assert.equal(TAX_PARAMS[2021].nisMaxIncome, 2_625_000);
  assert.equal(TAX_PARAMS[2021].sectionBTotalLine, 49);
  assert.equal(TAX_PARAMS[2021].sectionFNetLine, 30);
  assert.equal(TAX_PARAMS[2021].hasSolarCredit, false);
  assert.equal(TAX_PARAMS[2021].lossGrossSalesLimit, 10_000_000);

  assert.equal(TAX_PARAMS[2022].nisMaxIncome, 4_500_000);
  assert.equal(TAX_PARAMS[2022].sectionBTotalLine, 50);
  assert.equal(TAX_PARAMS[2022].sectionFNetLine, 30);
  assert.equal(TAX_PARAMS[2022].hasSolarCredit, false);
  assert.equal(TAX_PARAMS[2022].lossGrossSalesLimit, 10_000_000);

  for (const yr of [2023, 2024, 2025, 2026, 2027]) {
    assert.equal(TAX_PARAMS[yr].nisMaxIncome, 5_000_000, `${yr} nisMaxIncome`);
    assert.equal(TAX_PARAMS[yr].sectionBTotalLine, 50, `${yr} sectionBTotalLine`);
    assert.equal(TAX_PARAMS[yr].sectionFNetLine, 31, `${yr} sectionFNetLine`);
    assert.equal(TAX_PARAMS[yr].hasSolarCredit, true, `${yr} hasSolarCredit`);
  }
  assert.equal(TAX_PARAMS[2024].lossGrossSalesLimit, 10_000_000);
  assert.equal(TAX_PARAMS[2025].lossGrossSalesLimit, 13_750_000);
  assert.equal(TAX_PARAMS[2026].lossGrossSalesLimit, 15_000_000);
  assert.equal(TAX_PARAMS[2027].lossGrossSalesLimit, 15_000_000);

  for (const [yr, p] of Object.entries(TAX_PARAMS)) {
    assert.equal(p.nisRateSelfEmployed, 0.06, `${yr} nisRateSelfEmployed`);
    assert.equal(p.nisRateEmployee, 0.03, `${yr} nisRateEmployee`);
    assert.equal(p.nisMinContribution, 13_000, `${yr} nisMinContribution`);
    assert.equal(p.nhtRateSelfEmployed, 0.03, `${yr} nhtRateSelfEmployed`);
    assert.equal(p.nhtRateEmployee, 0.02, `${yr} nhtRateEmployee`);
    assert.equal(p.standardDeductionRate, undefined, `${yr} must not define standardDeductionRate`);
  }
});

test('taxParamsStatus: fresh in Dec 2026, provisional-stale in Jan 2027', () => {
  assert.deepEqual(taxParamsStatus('2026-12-15'), { stale: false, reason: null });
  assert.deepEqual(taxParamsStatus('2026-07-08'), { stale: false, reason: null });
  assert.equal(taxParamsStatus('2026-04-01').stale, false);

  const p2027 = taxParamsStatus('2027-01-15');
  assert.equal(p2027.stale, true);
  assert.match(p2027.reason, /provisional/i);
  assert.match(p2027.reason, /Technical Advisory/i);
});

test('generateS04: 2027 provisional params surface provisional warning note', async () => {
  const r = await generateS04({
    year: 2027,
    apiKey: null,
    manualData: { businessIncome: 3_000_000 },
  });
  assert.equal(r.taxParamsFallback, null);
  assert.equal(r.personalThresholdApplied, 1_978_212);
  assert.ok(r.notes.some(n => /PROVISIONAL/i.test(n) && /Technical Advisory/i.test(n)));
});

test('taxParamsStatus: stale when the current year has no entry', () => {
  const r = taxParamsStatus('2099-06-15');
  assert.equal(r.stale, true);
  assert.match(r.reason, /2099/);
});

test('taxParamsStatus: stale when nothing was verified since the latest April 1', () => {
  const saved = Object.values(TAX_PARAMS).map(p => p.verifiedAt);
  try {
    Object.values(TAX_PARAMS).forEach(p => { p.verifiedAt = '2026-03-01'; });

    const r = taxParamsStatus('2026-06-15');
    assert.equal(r.stale, true);
    assert.match(r.reason, /verified/);

    assert.equal(taxParamsStatus('2026-03-15').stale, false);
  } finally {
    Object.values(TAX_PARAMS).forEach((p, i) => { p.verifiedAt = saved[i]; });
  }
});

test('generateS04: no API key sets a dataWarning and surfaces it in the notes', async () => {
  const r = await generateS04({
    year: 2024,
    apiKey: null,
    manualData: { businessIncome: 1_000_000 },
  });

  assert.ok(r.dataWarning, 'dataWarning should be set when not connected');
  assert.match(r.dataWarning, /Not connected/i);
  assert.ok(r.notes.some(n => n.includes(r.dataWarning)), 'warning should appear in report notes');
  assert.equal(r.income.grossIncome, 1_000_000);
});

// ─── P24 aggregation & migration ────────────────────────────────────────────

test('p24.summarizeP24Rows: aggregates pension, normalizes employer names, detects overlapping months', () => {
  const totals = summarizeP24Rows([
    { month: 1, employer_name: '  Acme Corp ', gross_emoluments: 300_000, pension_deducted: 15_000, nis_deducted: 9_000, nht_deducted: 6_000, ed_tax_deducted: 6_210, paye_deducted: 30_000, net_pay: 233_790 },
    // Second pay slip same normalized employer in month 1 → NOT overlapping
    { month: 1, employer_name: 'acme corp',    gross_emoluments: 50_000,  pension_deducted: 0,      nis_deducted: 1_500, nht_deducted: 1_000, ed_tax_deducted: 1_091.25, paye_deducted: 5_000, net_pay: 41_408.75 },
    // Different employer in month 5 + month 2 (unsorted input) → overlappingMonths = [2, 5]
    { month: 5, employer_name: 'Acme Corp',    gross_emoluments: 300_000, pension_deducted: 15_000, nis_deducted: 9_000, nht_deducted: 6_000, ed_tax_deducted: 6_210, paye_deducted: 30_000, net_pay: 233_790 },
    { month: 5, employer_name: 'Beta Ltd',     gross_emoluments: 200_000, pension_deducted: 10_000, nis_deducted: 6_000, nht_deducted: 4_000, ed_tax_deducted: 4_140, paye_deducted: 10_000, net_pay: 165_860 },
    { month: 2, employer_name: 'ACME CORP',    gross_emoluments: 300_000, pension_deducted: 15_000, nis_deducted: 9_000, nht_deducted: 6_000, ed_tax_deducted: 6_210, paye_deducted: 30_000, net_pay: 233_790 },
    { month: 2, employer_name: ' beta ltd ',   gross_emoluments: 200_000, pension_deducted: 10_000, nis_deducted: 6_000, nht_deducted: 4_000, ed_tax_deducted: 4_140, paye_deducted: 10_000, net_pay: 165_860 },
  ]);

  assert.equal(totals.entryCount, 6);
  assert.equal(totals.employerCount, 2);
  assert.deepEqual(totals.overlappingMonths, [2, 5]);
  assert.equal(totals.grossEmoluments, 1_350_000);
  assert.equal(totals.pensionDeducted, 65_000);
  assert.equal(totals.nisDeducted, 40_500);
  assert.equal(totals.payeDeducted, 115_000);
});

test('p24.migrateSchema: idempotently adds all 13 additive columns only when missing', () => {
  const cols = [{ name: 'id' }, { name: 'gross_emoluments' }];
  const executed = [];
  const mockDb = {
    prepare: () => ({ all: () => cols }),
    exec: (sql) => {
      executed.push(sql);
      const m = sql.match(/ADD COLUMN (\w+)/i);
      if (m) cols.push({ name: m[1] });
    },
  };

  migrateSchema(mockDb);
  assert.equal(executed.length, 13);
  const expectedCols = [
    'pension_deducted',
    'is_current_employment',
    'prev_emp_pay',
    'prev_emp_tax',
    'allowances_house',
    'allowances_entertainment',
    'allowances_utilities',
    'allowances_travelling',
    'allowances_other',
    'benefits_house',
    'benefits_motor_car',
    'benefits_other',
    'agreed_expenses',
  ];
  for (const col of expectedCols) {
    assert.ok(
      executed.some(sql => new RegExp(`ALTER TABLE p24_entries ADD COLUMN ${col}\\b`, 'i').test(sql)),
      `expected ALTER TABLE for ${col}`,
    );
  }
  assert.match(executed[0], /ALTER TABLE p24_entries ADD COLUMN pension_deducted REAL DEFAULT 0/i);
  assert.match(executed[1], /ALTER TABLE p24_entries ADD COLUMN is_current_employment INTEGER DEFAULT 1/i);

  // Second run is a no-op
  migrateSchema(mockDb);
  assert.equal(executed.length, 13);
});

test('p24.summarizeP24Rows: month = 0 (Annual P24) excluded from overlappingMonths and populates normalized records', () => {
  const totals = summarizeP24Rows([
    {
      id: 10,
      year: 2025,
      month: 0,
      employer_name: 'FuzionWorks Ltd',
      employer_trn: '112949045',
      is_current_employment: 1,
      prev_emp_pay: 400_000,
      prev_emp_tax: 30_000,
      gross_emoluments: 2_400_000,
      allowances_house: 120_000,
      allowances_entertainment: 25_000,
      allowances_utilities: 18_000,
      allowances_travelling: 60_000,
      allowances_other: 12_000,
      benefits_house: 50_000,
      benefits_motor_car: 80_000,
      benefits_other: 15_000,
      pension_deducted: 100_000,
      agreed_expenses: 40_000,
      nis_deducted: 72_000,
      nht_deducted: 48_000,
      ed_tax_deducted: 50_130,
      paye_deducted: 206_976,
      net_pay: 1_922_894,
    },
    {
      id: 11,
      year: 2025,
      month: 0,
      employer_name: 'Beta Holdings',
      employer_trn: '998877665',
      is_current_employment: 0,
      gross_emoluments: 600_000,
      nis_deducted: 18_000,
      nht_deducted: 12_000,
      ed_tax_deducted: 13_095,
      paye_deducted: 50_000,
      net_pay: 506_905,
    },
  ]);

  assert.equal(totals.entryCount, 2);
  assert.equal(totals.employerCount, 2);
  assert.deepEqual(totals.overlappingMonths, []);
  assert.equal(totals.grossEmoluments, 3_000_000);
  assert.equal(totals.prevEmpPay, 400_000);
  assert.equal(totals.prevEmpTax, 30_000);
  assert.equal(totals.allowancesHouse, 120_000);
  assert.equal(totals.allowancesEntertainment, 25_000);
  assert.equal(totals.allowancesUtilities, 18_000);
  assert.equal(totals.allowancesTravelling, 60_000);
  assert.equal(totals.allowancesOther, 12_000);
  assert.equal(totals.benefitsHouse, 50_000);
  assert.equal(totals.benefitsMotorCar, 80_000);
  assert.equal(totals.benefitsOther, 15_000);
  assert.equal(totals.agreedExpenses, 40_000);

  assert.equal(totals.records.length, 2);
  assert.deepEqual(totals.records[0], {
    id: 10,
    year: 2025,
    month: 0,
    employerName: 'FuzionWorks Ltd',
    employerTrn: '112949045',
    isCurrentEmployment: true,
    prevEmpPay: 400_000,
    prevEmpTax: 30_000,
    grossEmoluments: 2_400_000,
    allowancesHouse: 120_000,
    allowancesEntertainment: 25_000,
    allowancesUtilities: 18_000,
    allowancesTravelling: 60_000,
    allowancesOther: 12_000,
    benefitsHouse: 50_000,
    benefitsMotorCar: 80_000,
    benefitsOther: 15_000,
    pensionDeducted: 100_000,
    agreedExpenses: 40_000,
    nisDeducted: 72_000,
    nhtDeducted: 48_000,
    edTaxDeducted: 50_130,
    payeDeducted: 206_976,
    netPay: 1_922_894,
  });
  assert.equal(totals.records[1].month, 0);
  assert.equal(totals.records[1].isCurrentEmployment, false);
});

// ─── Live TAJ Form S04 (2021–2027) Portal Alignment Tests ───────────────────

test('generateS04: 2021, 2022, and 2023–2027 NIS ceilings, line numbers, and 2025 threshold', async () => {
  const r2021 = await generateS04({
    year: 2021,
    apiKey: null,
    manualData: { businessIncome: 6_000_000 },
  });
  assert.equal(r2021.contributions.nis, 157_500);                   // 2,625,000 * 6%
  assert.equal(r2021.taxParams.sectionBTotalLine, 49);
  assert.equal(r2021.sectionF.netLineNumber, 30);

  const r2022 = await generateS04({
    year: 2022,
    apiKey: null,
    manualData: { businessIncome: 6_000_000 },
  });
  assert.equal(r2022.contributions.nis, 270_000);                   // 4,500,000 * 6%
  assert.equal(r2022.taxParams.sectionBTotalLine, 50);
  assert.equal(r2022.sectionF.netLineNumber, 30);

  const r2025 = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 6_000_000 },
  });
  assert.equal(r2025.contributions.nis, 300_000);                   // 5,000,000 * 6%
  assert.equal(r2025.personalThresholdApplied, 1_774_554);
  assert.equal(r2025.sectionF.netLineNumber, 31);
  assert.equal(r2025.chargeableIncome, 3_925_446);                  // (6M - 300k) - 1,774,554
});

test('generateS04: NIS $13,000 minimum floor applies to low positive SE trade profit, not zero/P24-covered', async () => {
  // Low SE trade profit ($100,000 -> 6% = $6,000 < $13,000 floor)
  const low = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 100_000 },
  });
  assert.equal(low.contributions.nis, 13_000);
  assert.equal(low.scheduleB.nisFloorApplied, true);

  // Zero SE trade profit -> $0 NIS, floor does not apply
  const zero = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 0 },
  });
  assert.equal(zero.contributions.nis, 0);
  assert.equal(zero.scheduleB.nisFloorApplied, false);

  // P24 already covered >= $13,000 NIS -> no extra SE floor added
  const withP24 = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 100_000 },
    p24Totals: {
      grossEmoluments: 1_000_000, nisDeducted: 30_000, nhtDeducted: 20_000,
      edTaxDeducted: 21_825, payeDeducted: 0, entryCount: 12,
    },
  });
  assert.equal(withP24.contributions.nis, 6_000);                   // 100k * 6%, no floor boost
  assert.equal(withP24.scheduleB.nisFloorApplied, false);
});

test('generateS04: Education Tax Section G Note 3 minimum-wage exemption and post-loss base', async () => {
  // 2025 edTaxMinWage = 811,000. Business income 800k -> NIS 48k -> assessable 752k < 811k -> exempt ($0)
  const exempt = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 800_000 },
  });
  assert.equal(exempt.sectionG.assessableEarnings, 752_000);
  assert.equal(exempt.sectionG.minWageThreshold, 811_000);
  assert.equal(exempt.sectionG.minWageExempt, true);
  assert.equal(exempt.contributions.educationTax, 0);

  // Business income 900k -> NIS 54k -> assessable 846k >= 811k -> 2.25% = 19,035
  const taxable = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 900_000 },
  });
  assert.equal(taxable.sectionG.assessableEarnings, 846_000);
  assert.equal(taxable.sectionG.minWageExempt, false);
  assert.equal(taxable.contributions.educationTax, 19_035);

  // Post-loss base: loss reduces assessable earnings below min wage -> $0 EdTax
  const postLossExempt = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 1_500_000, lossesBroughtForward: 1_000_000 },
  });
  // NIS = 90k -> pre-loss statutory = 1,410,000 -> post-loss = 410,000 < 811,000
  assert.equal(postLossExempt.sectionG.assessableEarnings, 410_000);
  assert.equal(postLossExempt.sectionG.minWageExempt, true);
  assert.equal(postLossExempt.contributions.educationTax, 0);
});

test('generateS04: investment income excluded from NIS, NHT, and EdTax but included in Section F Income Tax', async () => {
  const mixed = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 2_000_000, investmentIncome: 3_000_000 },
  });
  // Levies on 2M trade income only
  assert.equal(mixed.contributions.nis, 120_000);                   // 2M * 6%
  assert.equal(mixed.contributions.nht, 60_000);                    // 2M * 3%
  assert.equal(mixed.sectionG.investmentExcluded, 3_000_000);
  assert.equal(mixed.sectionG.assessableEarnings, 1_880_000);       // 2M - 120k
  assert.equal(mixed.contributions.educationTax, 42_300);           // 1.88M * 2.25%
  // Section F Income Tax includes investment income: (5M - 120k) = 4,880,000
  assert.equal(mixed.statutoryIncome, 4_880_000);
  assert.equal(mixed.chargeableIncome, 3_105_446);                  // 4,880,000 - 1,774,554
  assert.equal(mixed.tax.incomeTax, 776_361.5);                     // 3,105,446 * 25%

  // Pure investment income only -> $0 NIS (no floor), $0 NHT, $0 EdTax, Income Tax still applies
  const invOnly = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { investmentIncome: 3_000_000 },
  });
  assert.equal(invOnly.contributions.nis, 0);
  assert.equal(invOnly.scheduleB.nisFloorApplied, false);
  assert.equal(invOnly.contributions.nht, 0);
  assert.equal(invOnly.contributions.educationTax, 0);
  assert.equal(invOnly.chargeableIncome, 1_225_446);                // 3M - 1,774,554
  assert.equal(invOnly.tax.incomeTax, 306_361.5);
});

test('generateS04: loss relief respects year-specific lossGrossSalesLimit (10M/13.75M/15M) and withinFirst6Years', async () => {
  // 2025 limit is 13.75M: 12M gross receipts -> 100% claim (no cap)
  const under2025 = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 12_000_000, lossesBroughtForward: 10_000_000 },
  });
  assert.equal(under2025.lossRelief.grossSalesLimit, 13_750_000);
  assert.equal(under2025.lossRelief.capApplied, false);
  assert.equal(under2025.lossRelief.lossApplied, 10_000_000);

  // 2025 limit is 13.75M: 14M gross receipts -> 50% cap applies
  const over2025 = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 14_000_000, lossesBroughtForward: 10_000_000 },
  });
  assert.equal(over2025.lossRelief.capApplied, true);
  assert.equal(over2025.lossRelief.lossApplied, 6_850_000);         // 50% of (14M - 300k)

  // 2026 limit is 15M: 14M gross receipts -> 100% claim (no cap)
  const under2026 = await generateS04({
    year: 2026,
    apiKey: null,
    manualData: { businessIncome: 14_000_000, lossesBroughtForward: 10_000_000 },
  });
  assert.equal(under2026.lossRelief.grossSalesLimit, 15_000_000);
  assert.equal(under2026.lossRelief.capApplied, false);
  assert.equal(under2026.lossRelief.lossApplied, 10_000_000);

  // withinFirst6Years = true allows 100% claim even above 15M limit
  const first6 = await generateS04({
    year: 2026,
    apiKey: null,
    manualData: { businessIncome: 20_000_000, lossesBroughtForward: 15_000_000, withinFirst6Years: true },
  });
  assert.equal(first6.lossRelief.withinFirst6Years, true);
  assert.equal(first6.lossRelief.capApplied, false);
  assert.equal(first6.lossRelief.lossApplied, 15_000_000);
});

test('generateS04: Section D deductions (capitalAllowances, covenantedDonations, approvedRetirementScheme gated on P24 pension, otherDonations)', async () => {
  // Without P24 pension -> all Section D deductions apply
  const r = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: {
      businessIncome: 5_000_000,
      capitalAllowances: 200_000,
      covenantedDonations: 100_000,
      approvedRetirementScheme: 300_000,
      otherDonations: 50_000,
    },
  });
  // NIS = 300k; Pre-loss statutory = 5M - 200k - 100k - 300k = 4,400,000
  // After D6 (300k) & D7 (50k) -> statutoryIncomeAfterLoss = 4,050,000
  assert.equal(r.sectionD.capitalAllowances, 200_000);
  assert.equal(r.sectionD.covenantedDonations, 100_000);
  assert.equal(r.sectionD.seNis, 300_000);
  assert.equal(r.sectionD.approvedRetirementScheme, 300_000);
  assert.equal(r.sectionD.approvedRetirementIgnored, false);
  assert.equal(r.sectionD.otherDonations, 50_000);
  assert.equal(r.sectionD.statutoryIncome, 4_050_000);
  assert.equal(r.statutoryIncomeAfterLoss, 4_050_000);
  assert.equal(r.sectionG.assessableEarnings, 4_050_000);

  // With P24 pension > 0 -> approvedRetirementScheme (Line 6) is ignored and noted
  const gated = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: {
      businessIncome: 2_000_000,
      approvedRetirementScheme: 250_000,
    },
    p24Totals: {
      grossEmoluments: 2_000_000, pensionDeducted: 100_000, nisDeducted: 60_000,
      nhtDeducted: 40_000, edTaxDeducted: 41_400, payeDeducted: 0, entryCount: 12,
    },
  });
  assert.equal(gated.sectionD.approvedRetirementScheme, 0);
  assert.equal(gated.sectionD.approvedRetirementIgnored, true);
  assert.ok(gated.notes.some(n => /Approved Retirement Scheme.*ignored/i.test(n)));
});

test('generateS04: Section F non-refundable credits (incl. Solar PV gated on 2023+) and refundable credits', async () => {
  // 2025 (hasSolarCredit = true): non-refundable reduces tax to floor 0, refundable can generate refund
  const r2025 = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: {
      businessIncome: 4_000_000,
      contractorsLevy: 50_000,
      solarPvCredit: 100_000,
      otherNonRefundableCredits: 25_000,
      interestTaxWithheld: 40_000,
      specifiedServices3Pct: 60_000,
      otherRefundableCredits: 20_000,
    },
  });
  // NIS = 240k -> statutory = 3,760,000 -> chargeable = 3,760,000 - 1,774,554 = 1,985,446
  // Total tax before credits = 1,985,446 * 25% = 496,361.50
  assert.equal(r2025.sectionF.totalTaxBeforeCredits, 496_361.5);
  assert.equal(r2025.sectionF.contractorsLevy, 50_000);
  assert.equal(r2025.sectionF.solarPvCredit, 100_000);
  assert.equal(r2025.sectionF.otherNonRefundableCredits, 25_000);
  assert.equal(r2025.sectionF.totalNonRefundableCredits, 175_000);
  assert.equal(r2025.sectionF.taxAfterNonRefundable, 321_361.5);
  assert.equal(r2025.sectionF.interestTaxWithheld, 40_000);
  assert.equal(r2025.sectionF.specifiedServices3Pct, 60_000);
  assert.equal(r2025.sectionF.otherRefundableCredits, 20_000);
  assert.equal(r2025.sectionF.totalRefundableCredits, 120_000);
  assert.equal(r2025.sectionF.netTaxPayable, 201_361.5);
  assert.equal(r2025.sectionF.netTaxRefundable, 0);

  // Non-refundable credits alone cannot create a refund; refundable credits can
  const refundCase = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: {
      businessIncome: 2_500_000,
      solarPvCredit: 500_000,                                       // exceeds tax before credits
      interestTaxWithheld: 30_000,                                  // refundable -> creates $30k refund
    },
  });
  assert.equal(refundCase.sectionF.taxAfterNonRefundable, 0);
  assert.equal(refundCase.sectionF.netTaxPayable, 0);
  assert.equal(refundCase.sectionF.netTaxRefundable, 30_000);
  assert.equal(refundCase.tax.incomeTaxRefundable, 30_000);

  // 2022 (hasSolarCredit = false): solarPvCredit is ignored and noted
  const r2022 = await generateS04({
    year: 2022,
    apiKey: null,
    manualData: { businessIncome: 4_000_000, solarPvCredit: 100_000 },
  });
  assert.equal(r2022.sectionF.solarPvCredit, 0);
  assert.equal(r2022.sectionF.totalNonRefundableCredits, 0);
  assert.ok(r2022.notes.some(n => /Residential Solar PV Credit.*not available for tax year 2022/i.test(n)));
});

test('generateS04: Section I summary applies s04aPaid and manualData.estimatedTaxPaid override', async () => {
  const auto = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 4_000_000 },
    s04aPaid: 300_000,
  });
  assert.equal(auto.sectionI.s04aAutoPaid, 300_000);
  assert.equal(auto.sectionI.totalEstimatedPaid, 300_000);
  assert.equal(
    Math.round((auto.sectionI.totalPayable - 300_000) * 100) / 100,
    auto.sectionI.totalBalanceDue,
  );

  // manualData.estimatedTaxPaid overrides s04aPaid
  const override = await generateS04({
    year: 2025,
    apiKey: null,
    manualData: { businessIncome: 4_000_000, estimatedTaxPaid: 450_000 },
    s04aPaid: 300_000,
  });
  assert.equal(override.sectionI.s04aAutoPaid, 300_000);
  assert.equal(override.sectionI.totalEstimatedPaid, 450_000);
  assert.equal(
    Math.round((override.sectionI.totalPayable - 450_000) * 100) / 100,
    override.sectionI.totalBalanceDue,
  );
});

test('generateS04: connectedPersons tallies exact income & net expenditure, sets hasTransactions, omits zero-activity persons', async () => {
  const categories = [
    { id: 1, name: 'Client Income', is_income: true,  exclude_from_totals: false },
    { id: 2, name: 'Subcontractor', is_income: false, exclude_from_totals: false },
  ];

  const transactions = [
    // Connected Person A: income + expenditure + partial expense refund
    { date: '2025-02-10', payee: 'FuzionWorks US LLC', notes: 'Retainer',      amount: '500000.00',  to_base: 500000,  category_id: 1, category_name: 'Client Income' },
    { date: '2025-03-15', payee: 'FuzionWorks Hosting', notes: 'Cloud bill',   amount: '-120000.00', to_base: -120000, category_id: 2, category_name: 'Subcontractor' },
    { date: '2025-03-20', payee: 'FuzionWorks Hosting', notes: 'Credit note',  amount: '20000.00',   to_base: 20000,   category_id: 2, category_name: 'Subcontractor' },
    // Connected Person B: expenditure only (matched via notes)
    { date: '2025-05-01', payee: 'Wire Transfer',       notes: 'Jane Sibling', amount: '-75500.50',  to_base: -75500.5, category_id: 2, category_name: 'Subcontractor' },
    // Unrelated transaction
    { date: '2025-06-01', payee: 'Unrelated Client',    notes: 'Web design',   amount: '300000.00',  to_base: 300000,  category_id: 1, category_name: 'Client Income' },
  ];

  const connectedPersons = [
    {
      name: 'FuzionWorks US LLC',
      keywords: ['fuzionworks'],
      relationship: 'Controlled Company',
      country: 'United States',
      location: 'Delaware',
      description: 'Software consulting & hosting',
    },
    {
      name: 'Jane Doe',
      keywords: 'jane sibling',
      relationship: 'Relative',
      country: 'Jamaica',
      location: 'Kingston',
      description: 'Design assistance',
    },
    {
      name: 'Dormant Affiliate Ltd',
      keywords: ['dormant affiliate'],
      relationship: 'Associate',
      country: 'Jamaica',
      location: 'Montego Bay',
      description: 'No activity this year',
    },
  ];

  const userCategoryMappings = {
    1: { incomeType: 'business' },
    2: { isDeductible: true },
  };

  const r = await generateS04({
    year: 2025,
    apiKey: null,
    transactions,
    categories,
    userCategoryMappings,
    connectedPersons,
  });

  assert.equal(r.connectedPersons.hasTransactions, true);
  assert.equal(r.connectedPersons.entries.length, 2);
  assert.deepEqual(r.connectedPersons.entries[0], {
    name: 'FuzionWorks US LLC',
    relationship: 'Controlled Company',
    country: 'United States',
    location: 'Delaware',
    description: 'Software consulting & hosting',
    income: 500_000,
    expenditure: 100_000,
  });
  assert.deepEqual(r.connectedPersons.entries[1], {
    name: 'Jane Doe',
    relationship: 'Relative',
    country: 'Jamaica',
    location: 'Kingston',
    description: 'Design assistance',
    income: 0,
    expenditure: 75_500.5,
  });

  // Zero-activity connectedPersons -> hasTransactions: false, entries: []
  const noActivity = await generateS04({
    year: 2025,
    apiKey: null,
    transactions,
    categories,
    connectedPersons: [
      { name: 'Dormant Affiliate Ltd', keywords: ['dormant affiliate'], relationship: 'Associate', country: 'Jamaica', location: 'Kingston', description: '' },
    ],
  });
  assert.equal(noActivity.connectedPersons.hasTransactions, false);
  assert.deepEqual(noActivity.connectedPersons.entries, []);
});

test('v1.5.5: deductions.transactionsByCategory and schedule1.lines[i].transactions populate sorted largest-first', async () => {
  const categories = [
    { id: 10, name: 'Client Income', is_income: true, exclude_from_totals: false },
    { id: 20, name: 'Business — Software & Licenses', is_income: false, exclude_from_totals: false },
    { id: 21, name: 'Business — Advertising & Marketing', is_income: false, exclude_from_totals: false },
    { id: 22, name: 'Business — Misc Operations', is_income: false, exclude_from_totals: false },
    { id: 23, name: 'Business — General Supplies', is_income: false, exclude_from_totals: false },
  ];

  const transactions = [
    { id: 1, date: '2025-01-10', payee: 'Client A', amount: 2_000_000, category_id: 10 },
    // Software & Licenses (Schedule 1 Line 33)
    { id: 101, date: '2025-02-01', payee: 'Figma', notes: 'Design seat', amount: -12_000, currency: 'USD', original_amount: -75, category_id: 20, account_name: 'Wise USD' },
    { id: 102, date: '2025-03-15', payee: 'JetBrains', notes: 'Annual IDE', amount: -85_000, currency: 'JMD', category_id: 20, asset_name: 'NCB Visa' },
    { id: 103, date: '2025-04-05', payee: 'JetBrains Refund', notes: 'Partial refund', amount: 5_000, currency: 'JMD', category_id: 20, asset_name: 'NCB Visa' },
    // Advertising & Marketing (Schedule 1 Line 23)
    { id: 201, date: '2025-05-01', payee: 'Meta Ads', amount: -15_000, category_id: 21 },
    { id: 202, date: '2025-06-01', payee: 'Google Ads', amount: -42_500.5, category_id: 21 },
    // Two categories that both land on Schedule 1 Line 37 (Other Expenses)
    { id: 301, date: '2025-07-01', payee: 'Cloudflare', amount: -30_000, category_id: 22 },
    { id: 302, date: '2025-08-01', payee: 'Stationery Co', amount: -8_500, category_id: 23 },
  ];

  const r = await generateS04({
    year: 2025,
    apiKey: null,
    transactions,
    categories,
    userCategoryMappings: {
      22: { isDeductible: true },
      23: { isDeductible: true },
    },
  });

  // 1. deductions.transactionsByCategory
  assert.ok(r.deductions.transactionsByCategory);
  const swTxs = r.deductions.transactionsByCategory['Business — Software & Licenses'];
  assert.equal(swTxs.length, 3);
  assert.deepEqual(swTxs.map(t => t.id), [102, 101, 103]);
  assert.deepEqual(swTxs.map(t => t.amount), [85_000, 12_000, 5_000]);
  assert.deepEqual(swTxs[0], {
    id: 102,
    date: '2025-03-15',
    payee: 'JetBrains',
    notes: 'Annual IDE',
    amount: 85_000,
    isRefund: false,
    currency: 'JMD',
    originalAmount: null,
    category_id: 20,
    category: 'Business — Software & Licenses',
    account: 'NCB Visa',
  });
  assert.equal(swTxs[1].originalAmount, -75);
  assert.equal(swTxs[1].currency, 'USD');
  assert.equal(swTxs[1].account, 'Wise USD');
  assert.equal(swTxs[2].isRefund, true);

  const adTxs = r.deductions.transactionsByCategory['Business — Advertising & Marketing'];
  assert.deepEqual(adTxs.map(t => t.id), [202, 201]);
  assert.deepEqual(adTxs.map(t => t.amount), [42_500.5, 15_000]);

  // 2. schedule1.lines[i].transactions sorted largest-first across all categories on that line
  const line23 = r.schedule1.lines.find(l => l.line === 23);
  assert.ok(line23, 'Schedule 1 Line 23 (Advertising) should be populated');
  assert.deepEqual(line23.transactions.map(t => t.id), [202, 201]);
  assert.deepEqual(line23.transactions.map(t => t.amount), [42_500.5, 15_000]);

  const line33 = r.schedule1.lines.find(l => l.line === 33);
  assert.ok(line33, 'Schedule 1 Line 33 (Software & Licenses) should be populated');
  assert.deepEqual(line33.transactions.map(t => t.id), [102, 101, 103]);
  assert.deepEqual(line33.transactions.map(t => t.amount), [85_000, 12_000, 5_000]);

  const line37 = r.schedule1.lines.find(l => l.line === 37);
  assert.ok(line37, 'Schedule 1 Line 37 (Other Expenses) should combine Misc Operations & General Supplies');
  assert.deepEqual(line37.transactions.map(t => t.id), [301, 302]);
  assert.deepEqual(line37.transactions.map(t => t.amount), [30_000, 8_500]);
});
