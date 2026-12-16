/**
 * Jamaica P24 PDF Parser — Bizpay / MC Systems "Certificate of Pay and Tax Deducted (P24)"
 * (Form P9 - P24 - C7).
 *
 * Extracts taxpayer metadata and annual Present / Previous Employment figures
 * so users can auto-fill an Annual P24 entry (month = 0) directly from their
 * employer's P24 PDF.
 */

'use strict';

const fs = require('fs');
const { extractText } = require('../pdf/extract');

// Matches JMD monetary tokens with 2 decimal places (e.g. "4,500,000.00", "0.00", ".00")
// while excluding date fragments like "31.12" inside "31.12.2025".
const MONEY_RE = /(?<!\d\.)(?:\b\d{1,3}(?:,\d{3})*\.\d{2}|\b\d+\.\d{2}|\.\d{2})(?!\.\d)/g;

const ROW_STOP_RE = /\b(?:TOTAL(?:\s+FOR\s+YEAR)?|PREV(?:IOUS|\.)?\s+EMPLOYMENT|PRESENT\s+EMPLOYMENT|CURRENT\s+EMPLOYMENT|EMPLOYER(?:'S)?|SIGNATURE|CERTIFIED|DECLARATION|PARTICULARS)\b/i;

function parseMoneyToken(tok) {
  const cleaned = String(tok || '').replace(/,/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function extractMoneyFromLine(line) {
  const matches = String(line || '').match(MONEY_RE);
  return matches ? matches.map(parseMoneyToken) : [];
}

/**
 * Find a table row by label regex (including labels wrapped across two lines,
 * e.g. "PRESENT\nEMPLOYMENT") and collect up to `maxValues` monetary tokens
 * from that line, an immediately preceding "(2)" baseline if present, and
 * following lines until another row/section header is reached.
 */
function extractRowNumbers(lines, rowLabelRe, maxValues = 8) {
  let idx = lines.findIndex(l => rowLabelRe.test(l));
  let spanEnd = idx;

  // Handle labels wrapped across two adjacent lines (e.g. "PRESENT" / "EMPLOYMENT")
  if (idx === -1) {
    for (let i = 0; i < lines.length - 1; i++) {
      if (rowLabelRe.test(`${lines[i]} ${lines[i + 1]}`)) {
        idx = i;
        spanEnd = i + 1;
        break;
      }
    }
  }
  if (idx === -1) return [];

  const nums = [];
  if (spanEnd === idx) {
    const firstMatch = lines[idx].match(rowLabelRe);
    const afterLabel = firstMatch
      ? lines[idx].slice(firstMatch.index + firstMatch[0].length)
      : '';
    nums.push(...extractMoneyFromLine(afterLabel));
  } else {
    nums.push(...extractMoneyFromLine(lines[idx]));
    nums.push(...extractMoneyFromLine(lines[spanEnd]));
  }

  // Some PDFs place the row's monetary baseline slightly above "PRESENT EMPLOYMENT"
  // (on the "(2)" line right above it). If no numbers landed on the label line,
  // check the immediately preceding line when it starts with "(1)"/"(2)" or "$".
  if (nums.length === 0 && idx > 0) {
    const prev = lines[idx - 1].trim();
    if (!ROW_STOP_RE.test(prev) && (/^\(\d\)|\$/.test(prev))) {
      nums.push(...extractMoneyFromLine(prev));
    }
  }

  for (let i = spanEnd + 1; i < lines.length && nums.length < maxValues && i <= spanEnd + 8; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (ROW_STOP_RE.test(line)) break;
    const found = extractMoneyFromLine(line);
    if (found.length) {
      nums.push(...found);
    } else if (nums.length > 0) {
      // Non-numeric text after we already collected some row numbers -> end of row
      break;
    }
  }

  return nums.slice(0, maxValues);
}

function extractTaxYear(text) {
  // 1. "for the year ended 31.12.2025" / "year ended 31/12/2025" / "year ended December 31, 2025"
  const endedMatch = text.match(/year\s+ended\s+(?:\d{1,2}[./-]\d{1,2}[./-]|[A-Za-z]+\s+\d{1,2},?\s+)((?:19|20)\d{2})\b/i);
  if (endedMatch) return parseInt(endedMatch[1], 10);

  // 2. "TAX YEAR: 2025" or "TAX YEAR\n2025"
  const taxYearMatch = text.match(/TAX\s*YEAR\s*[:#-]?\s*(?:\n\s*)?((?:19|20)\d{2})\b/i);
  if (taxYearMatch) return parseInt(taxYearMatch[1], 10);

  return null;
}

function extractNisNumber(text) {
  // Jamaica NIS number: 1 letter + 6 digits (e.g. G850786)
  const labeled = text.match(/N\.?\s*I\.?\s*S\.?\s*(?:NO\.?|NUMBER|#)?\s*[:#-]?\s*(?:\n\s*)?([A-Z]\s*-?\s*\d{6})\b/i);
  if (labeled) return labeled[1].replace(/[\s-]+/g, '').toUpperCase();
  return null;
}

function extractTrn(text) {
  // Jamaica TRN: 9 digits (optionally formatted as 123-456-789 or 123 456 789)
  const labeled = text.match(/\b(?:T\.?\s*R\.?\s*N\.?|TAX\s+REGISTRATION\s+(?:NO\.?|NUMBER))\s*[:#-]?\s*(?:\n\s*)?(\d{3}[-\s]?\d{3}[-\s]?\d{3})\b/i);
  if (labeled) return labeled[1].replace(/[-\s]+/g, '');
  return null;
}

function cleanEmployeeName(raw) {
  if (!raw) return null;
  // Strip any trailing column/field labels that landed on the same reflowed line
  let s = raw.split(/\b(?:T\.?\s*R\.?\s*N\.?|N\.?\s*I\.?\s*S\.?|TAX\s+YEAR|TAX\s+REG|ADDRESS|EMP(?:LOYEE)?\s*(?:NO|ID|#)|PAYROLL|DEPT|DEPARTMENT)\b/i)[0];
  s = s.replace(/^[:#\-\s]+|[:#\-\s]+$/g, '').replace(/\s+/g, ' ').trim();
  return s || null;
}

function extractEmployeeName(lines, text) {
  const labelRe = /\b(?:EMPLOYEE(?:'S)?\s+NAME|NAME\s+OF\s+EMPLOYEE)\b\s*[:#-]?\s*/i;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(labelRe);
    if (!m) continue;
    const sameLine = cleanEmployeeName(lines[i].slice(m.index + m[0].length));
    if (sameLine) return sameLine;
    // Reflowed onto the next non-empty line
    for (let j = i + 1; j < lines.length && j <= i + 2; j++) {
      const nextLine = cleanEmployeeName(lines[j]);
      if (nextLine && !/^\d+$/.test(nextLine)) return nextLine;
    }
  }

  // Fallback: SURNAME + FIRST NAME
  const surnameMatch = text.match(/\bSURNAME\s*[:#-]?\s*([A-Za-z' -]+)/i);
  const firstMatch = text.match(/\bFIRST\s+NAME\s*[:#-]?\s*([A-Za-z' -]+)/i);
  if (surnameMatch && firstMatch) {
    const first = cleanEmployeeName(firstMatch[1]);
    const surname = cleanEmployeeName(surnameMatch[1]);
    if (first && surname) return `${first} ${surname}`;
  }

  return null;
}

function extractLabeledAmount(text, labelRe) {
  const m = text.match(new RegExp(labelRe.source + '\\s*[:#-]?\\s*(?:J?\\$)?\\s*(\\d{1,3}(?:,\\d{3})*\\.\\d{2}|\\d+\\.\\d{2})', 'i'));
  return m ? parseMoneyToken(m[1]) : 0;
}

/**
 * Parse extracted text from a Bizpay / MC Systems P24 PDF
 * ("Certificate of Pay and Tax Deducted (P24)", Form P9 - P24 - C7).
 */
function parseP24Text(text) {
  const rawText = String(text || '');
  const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  const taxYear      = extractTaxYear(rawText);
  const nisNumber    = extractNisNumber(rawText);
  const trn          = extractTrn(rawText);
  const employeeName = extractEmployeeName(lines, rawText);

  // Previous Employment row (GROSS PAY, INCOME TAX)
  const prevNums = extractRowNumbers(lines, /\bPREV(?:IOUS|\.)?\s+EMPLOYMENT\b/i, 8);
  const prevEmpPay = prevNums[0] || 0;
  const prevEmpTax = prevNums[1] || 0;

  // Present Employment row:
  // Bizpay P9-P24-C7 has 8 numeric columns:
  //   0: GROSS PAY | 1: INCOME TAX | 2: COMPANY SUPERANNUATION | 3: NHT |
  //   4: EDUCATION TAX | 5: FRC (e.g. 52.00) | 6: WAGEL REL. | 7: TOTAL N.I.S.
  // Compact 6-column layouts omit FRC & WAGEL REL. (so index 5 is TOTAL N.I.S.).
  const presNums = extractRowNumbers(lines, /\b(?:PRESENT|CURRENT|THIS)\s+EMPLOYMENT\b/i, 8);

  let grossEmoluments = 0;
  let payeDeducted    = 0;
  let pensionDeducted = 0;
  let nhtDeducted     = 0;
  let edTaxDeducted   = 0;
  let nisDeducted     = 0;

  if (presNums.length > 0) {
    grossEmoluments = presNums[0] || 0;
    payeDeducted    = presNums[1] || 0;
    pensionDeducted = presNums[2] || 0;
    nhtDeducted     = presNums[3] || 0;
    edTaxDeducted   = presNums[4] || 0;
    if (presNums.length >= 8) {
      nisDeducted = presNums[7] || presNums[6] || 0;
    } else if (presNums.length === 7) {
      nisDeducted = presNums[6] || presNums[5] || 0;
    } else {
      nisDeducted = presNums[5] || 0;
    }
  } else {
    // Fallback for labeled layouts where no "Present Employment" row marker appears
    grossEmoluments = extractLabeledAmount(rawText, /\bGROSS\s+PAY\.?\b/);
    payeDeducted    = extractLabeledAmount(rawText, /\bINCOME\s+TAX\b/);
    pensionDeducted = extractLabeledAmount(rawText, /\b(?:COMPANY\s+)?SUPERANNUATION\b/);
    nhtDeducted     = extractLabeledAmount(rawText, /\bN\.?H\.?T\.?\b/);
    edTaxDeducted   = extractLabeledAmount(rawText, /\bEDUCATION\s+TAX\b/);
    nisDeducted     = extractLabeledAmount(rawText, /\bTOTAL\s+N\.?\s*I\.?\s*S\.?\b/);
  }

  // Secondary fallback from the Bizpay TOTALS bar ("PAY (2) - (4)", "DEDUCTIONS", "TAX DEDUCTED")
  if (!grossEmoluments) {
    const totalsPay = extractRowNumbers(lines, /\bPAY\s*\(\s*2\s*\)\s*[-–]\s*\(\s*4\s*\)/i, 4);
    if (totalsPay.length) {
      grossEmoluments = totalsPay[0] || 0;
      if (!nisDeducted && totalsPay[1]) nisDeducted = totalsPay[1];
      if (!payeDeducted && totalsPay[3]) payeDeducted = totalsPay[3];
    }
  }

  return {
    format: 'bizpay-p24',
    taxYear,
    nisNumber,
    trn,
    employeeName,
    prevEmpPay,
    prevEmpTax,
    grossEmoluments,
    payeDeducted,
    pensionDeducted,
    nhtDeducted,
    edTaxDeducted,
    nisDeducted,
  };
}

/**
 * Read a P24 PDF file from disk, extract its text via pdfjs-dist, and parse it.
 */
async function parseP24Pdf(filePath) {
  const buffer = await fs.promises.readFile(filePath);
  const text = await extractText(buffer);
  return parseP24Text(text);
}

module.exports = { parseP24Text, parseP24Pdf };
