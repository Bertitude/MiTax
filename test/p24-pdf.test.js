'use strict';

const test   = require('node:test');
const assert = require('node:assert/strict');

const { parseP24Text } = require('../src/parsers/p24-pdf');

test('parseP24Text: extracts all fields from Bizpay / MC Systems P9 - P24 - C7 fixture', () => {
  const fixture = `
    JAMAICA - TAX ADMINISTRATION JAMAICA
    CERTIFICATE OF PAY AND TAX DEDUCTED (P24)
    Form P9 - P24 - C7
    for the year ended 31.12.2023

    EMPLOYER'S NAME: FUZIONWORKS JAMAICA LTD
    EMPLOYEE'S NAME: JANE MARIE DOE          T.R.N.: 112-949-045
    N.I.S. NO.: G850786                      TAX YEAR: 2023

    PARTICULARS OF EMOLUMENTS AND DEDUCTIONS
    GROSS PAY   INCOME TAX   COMPANY SUPERANNUATION   NHT   EDUCATION TAX   TOTAL N.I.S.
    PREVIOUS EMPLOYMENT   0.00   0.00
    PRESENT EMPLOYMENT    2,400,000.00   206,976.00   0.00   48,000.00   52,380.00   72,000.00
    TOTAL FOR YEAR        2,400,000.00   206,976.00   0.00   48,000.00   52,380.00   72,000.00
  `;

  const parsed = parseP24Text(fixture);

  assert.equal(parsed.format, 'bizpay-p24');
  assert.equal(parsed.taxYear, 2023);
  assert.equal(parsed.nisNumber, 'G850786');
  assert.equal(parsed.trn, '112949045');
  assert.equal(parsed.employeeName, 'JANE MARIE DOE');
  assert.equal(parsed.prevEmpPay, 0);
  assert.equal(parsed.prevEmpTax, 0);
  assert.equal(parsed.grossEmoluments, 2_400_000);
  assert.equal(parsed.payeDeducted, 206_976);
  assert.equal(parsed.pensionDeducted, 0);
  assert.equal(parsed.nhtDeducted, 48_000);
  assert.equal(parsed.edTaxDeducted, 52_380);
  assert.equal(parsed.nisDeducted, 72_000);
});

test('parseP24Text: handles reflowed multi-line rows and non-zero previous employment', () => {
  const reflowed = `
    CERTIFICATE OF PAY AND TAX DEDUCTED (P24)
    P9 - P24 - C7
    TAX YEAR: 2025
    EMPLOYEE NAME:
    JOHN PAUL SMITH
    TRN: 123456789
    NIS NUMBER: A-123456

    PREV. EMPLOYMENT
    600,000.00
    45,000.00
    PRESENT EMPLOYMENT
    3,600,000.00   410,500.00   180,000.00
    72,000.00      76,950.00    108,000.00
    TOTAL FOR YEAR 4,200,000.00 455,500.00
  `;

  const parsed = parseP24Text(reflowed);

  assert.equal(parsed.format, 'bizpay-p24');
  assert.equal(parsed.taxYear, 2025);
  assert.equal(parsed.nisNumber, 'A123456');
  assert.equal(parsed.trn, '123456789');
  assert.equal(parsed.employeeName, 'JOHN PAUL SMITH');
  assert.equal(parsed.prevEmpPay, 600_000);
  assert.equal(parsed.prevEmpTax, 45_000);
  assert.equal(parsed.grossEmoluments, 3_600_000);
  assert.equal(parsed.payeDeducted, 410_500);
  assert.equal(parsed.pensionDeducted, 180_000);
  assert.equal(parsed.nhtDeducted, 72_000);
  assert.equal(parsed.edTaxDeducted, 76_950);
  assert.equal(parsed.nisDeducted, 108_000);
});

test('parseP24Text: handles 8-column Bizpay row (FRC + WAGEL REL. + TOTAL N.I.S.) and wrapped PRESENT EMPLOYMENT', () => {
  const realBizpay = `
    Certificate of Pay and Tax Deducted (P24)
    P9 - P24 - C7
    EMPLOYEE NAME  N.I.S. NUMBER  TAX REGISTRATION NO.  TAX YEAR
    Eytle, Kaiel   G850786        112949045             2023
    GROSS PAY. INCOME TAX COMPANY SUPERANNUATION NATIONAL HOUSING TRUST EDUCATION TAX FRC WAGEL REL. TOTAL N.I.S.
    (1)
    PREVIOUS EMPLOYMENT $0.00 $0.00 $0.00 $0.00 $0.00 $0.00 $0.00
    (2) $2,400,000.00 $206,976.00 $0.00 $48,000.00 $52,380.00 52.00 $72,000.00 $72,000.00
    PRESENT
    EMPLOYMENT
    TOTALS
    PAY (2) - (4) $2,400,000.00 DEDUCTIONS $72,000.00 TAXABLE PAY $2,328,000.00 TAX DEDUCTED $206,976.00
    year ended 31.12.2023
  `;

  const parsed = parseP24Text(realBizpay);

  assert.equal(parsed.taxYear, 2023);
  assert.equal(parsed.grossEmoluments, 2_400_000);
  assert.equal(parsed.payeDeducted, 206_976);
  assert.equal(parsed.pensionDeducted, 0);
  assert.equal(parsed.nhtDeducted, 48_000);
  assert.equal(parsed.edTaxDeducted, 52_380);
  assert.equal(parsed.nisDeducted, 72_000);
});
