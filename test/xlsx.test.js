'use strict';

const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const zlib   = require('zlib');

const { parseStatement, detectFileType } = require('../src/parsers/index');
const xlsx = require('../src/parsers/xlsx');

// ─── Minimal Spec-Compliant ZIP / XLSX Builder for Tests ─────────────────────

function buildZip(entries, opts = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const method  = entry.method !== undefined ? entry.method : 8; // default DEFLATE
    const flags   = entry.flags  !== undefined ? entry.flags  : 0;
    const compBuf = method === 8
      ? (entry.rawCompressed || zlib.deflateRawSync(dataBuf))
      : dataBuf;
    const entryCrc = entry.crc32 !== undefined ? entry.crc32 : xlsx.crc32(dataBuf);
    const declaredUncomp = entry.declaredUncompressedSize !== undefined
      ? entry.declaredUncompressedSize
      : dataBuf.length;

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);              // version needed
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);              // mod time
    lfh.writeUInt16LE(0, 12);              // mod date
    lfh.writeUInt32LE(entryCrc >>> 0, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(declaredUncomp, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);              // extra len

    localParts.push(lfh, nameBuf, compBuf);

    // Central Directory Header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);              // version made by
    cdh.writeUInt16LE(20, 6);              // version needed
    cdh.writeUInt16LE(flags, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(entryCrc >>> 0, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(declaredUncomp, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);              // extra len
    cdh.writeUInt16LE(0, 32);              // comment len
    cdh.writeUInt16LE(0, 34);              // disk start
    cdh.writeUInt16LE(0, 36);              // internal attrs
    cdh.writeUInt32LE(0, 38);              // external attrs
    cdh.writeUInt32LE(offset, 42);         // local header offset

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  const count = opts.declaredEntryCount !== undefined ? opts.declaredEntryCount : entries.length;
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildXlsx({
  sheetXml,
  sharedStringsXml = null,
  stylesXml = null,
  workbookXml = null,
  relsXml = null,
  sheetPath = 'xl/worksheets/sheet1.xml',
  date1904 = false,
  sheetName = 'Sheet1',
  method = 8,
}) {
  const wb = workbookXml || `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <workbookPr${date1904 ? ' date1904="1"' : ''}/>
  <sheets>
    <sheet name="${sheetName}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const rels = relsXml || `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${sheetPath.replace(/^xl\//, '')}"/>
</Relationships>`;

  const entries = [
    { name: 'xl/workbook.xml', data: wb, method },
    { name: 'xl/_rels/workbook.xml.rels', data: rels, method },
    { name: sheetPath, data: sheetXml, method },
  ];
  if (sharedStringsXml) entries.push({ name: 'xl/sharedStrings.xml', data: sharedStringsXml, method });
  if (stylesXml) entries.push({ name: 'xl/styles.xml', data: stylesXml, method });

  return buildZip(entries);
}

let tmpCounter = 0;
async function parseTempFile(buffer, ext = '.xlsx', options = {}) {
  const p = path.join(os.tmpdir(), `mitax-xlsx-test-${process.pid}-${++tmpCounter}${ext}`);
  fs.writeFileSync(p, buffer);
  try {
    return await parseStatement(p, options);
  } finally {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
}

// ─── Unit Tests: File Type Detection ─────────────────────────────────────────

test('detectFileType recognizes .xlsx, .csv, .xls, and .pdf case-insensitively', () => {
  assert.equal(detectFileType('/tmp/statement.xlsx'), 'xlsx');
  assert.equal(detectFileType('/tmp/STATEMENT.XLSX'), 'xlsx');
  assert.equal(detectFileType('/tmp/export.csv'),     'csv');
  assert.equal(detectFileType('/tmp/legacy.xls'),     'xls');
  assert.equal(detectFileType('/tmp/bank.pdf'),       'pdf');
});

// ─── Unit Tests: Serial Dates, Column Refs, Format Codes, XML Entities ───────

test('excelSerialToISO handles 1900 date system (incl. Lotus 1-2-3 leap-year quirk) and 1904 system', () => {
  // 1900 date system
  assert.equal(xlsx.excelSerialToISO(1, false),     '1900-01-01');
  assert.equal(xlsx.excelSerialToISO(59, false),    '1900-02-28');
  assert.equal(xlsx.excelSerialToISO(60, false),    ''); // non-existent 1900-02-29
  assert.equal(xlsx.excelSerialToISO(61, false),    '1900-03-01');
  assert.equal(xlsx.excelSerialToISO(45292, false), '2024-01-01');
  assert.equal(xlsx.excelSerialToISO(45731.75, false), '2025-03-15');

  // 1904 date system (Mac Excel)
  assert.equal(xlsx.excelSerialToISO(0, true),      '1904-01-01');
  assert.equal(xlsx.excelSerialToISO(43830, true),  '2024-01-01');

  // Invalid / out-of-range
  assert.equal(xlsx.excelSerialToISO(0, false),     '');
  assert.equal(xlsx.excelSerialToISO(-5, false),    '');
  assert.equal(xlsx.excelSerialToISO(NaN, false),   '');
});

test('colLettersToIndex parses single and multi-letter column references', () => {
  assert.equal(xlsx.colLettersToIndex('A1'),    0);
  assert.equal(xlsx.colLettersToIndex('C10'),   2);
  assert.equal(xlsx.colLettersToIndex('Z99'),   25);
  assert.equal(xlsx.colLettersToIndex('AA1'),   26);
  assert.equal(xlsx.colLettersToIndex('AB2'),   27);
  assert.equal(xlsx.colLettersToIndex('AZ1'),   51);
  assert.equal(xlsx.colLettersToIndex('BA1'),   52);
  assert.equal(xlsx.colLettersToIndex('XFD1'),  16383);
  assert.equal(xlsx.colLettersToIndex('123'),   -1);
});

test('isDateFormatCode distinguishes date formats from numeric/currency/time formats', () => {
  assert.equal(xlsx.isDateFormatCode('yyyy-mm-dd'), true);
  assert.equal(xlsx.isDateFormatCode('dd/mm/yyyy'), true);
  assert.equal(xlsx.isDateFormatCode('[$-409]d-mmm-yy;@'), true);
  assert.equal(xlsx.isDateFormatCode('m/d/yyyy h:mm AM/PM'), true);

  assert.equal(xlsx.isDateFormatCode('General'), false);
  assert.equal(xlsx.isDateFormatCode('#,##0.00'), false);
  assert.equal(xlsx.isDateFormatCode('[Red](#,##0.00)'), false);
  assert.equal(xlsx.isDateFormatCode('[$JMD] #,##0.00'), false);
  assert.equal(xlsx.isDateFormatCode('#,##0.00 "USD"'), false);
  assert.equal(xlsx.isDateFormatCode('h:mm:ss'), false);
});

test('decodeXmlEntities safely unescapes entities in a single pass without double-unescaping', () => {
  assert.equal(xlsx.decodeXmlEntities('A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;'), 'A & B <C> "D" \'E\'');
  assert.equal(xlsx.decodeXmlEntities('&amp;lt;script&amp;gt;'), '&lt;script&gt;');
  assert.equal(xlsx.decodeXmlEntities('Line1&#10;Line2&#x20;OK'), 'Line1\nLine2 OK');
});

// ─── End-to-End & Feature Tests ──────────────────────────────────────────────

test('XLSX: separate Debit/Credit columns with sharedStrings, inlineStr, and Excel serial dates', async () => {
  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Date</t></si>
  <si><t>Description</t></si>
  <si><t>Debit</t></si>
  <si><t>Credit</t></si>
  <si><r><t>HI-LO </t></r><r><t>FOOD &amp; STORES</t></r><rPh sb="0" eb="1"><t>IGNORED</t></rPh></si>
  <si><t>CLIENT WIRE</t></si>
</sst>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>
  </numFmts>
  <cellXfs count="3">
    <xf numFmtId="0"/>
    <xf numFmtId="14"/>
    <xf numFmtId="164"/>
  </cellXfs>
</styleSheet>`;

  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="C1" t="s"><v>2</v></c>
      <c r="D1" t="s"><v>3</v></c>
    </row>
    <row r="2">
      <c r="A2" s="1"><v>45292</v></c>
      <c r="B2" t="s"><v>4</v></c>
      <c r="C2"><v>5420.5</v></c>
    </row>
    <row r="3">
      <c r="A3" s="2"><v>45306</v></c>
      <c r="B3" t="s"><v>5</v></c>
      <c r="C3"><v>0</v></c>
      <c r="D3"><v>25000</v></c>
    </row>
    <row r="4">
      <c r="A4" t="inlineStr"><is><t>20/01/2024</t></is></c>
      <c r="B4" t="inlineStr"><is><r><t>CAFE </t></r><r><t>BLUE</t></r></is></c>
      <c r="C4"><f>10+9.99</f><v>19.989999999999998</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const buf = buildXlsx({ sheetXml, sharedStringsXml, stylesXml });
  const res = await parseTempFile(buf);

  assert.equal(res.institution, 'XLSX Import');
  assert.equal(res.accountType, 'xlsx-import');
  assert.equal(res.currency, 'JMD');
  assert.equal(res.transactions.length, 3);
  assert.deepEqual(res.period, { start: '2024-01-01', end: '2024-01-20', year: 2024, month: 1 });

  const [t1, t2, t3] = res.transactions;
  assert.equal(t1.date, '2024-01-01');
  assert.equal(t1.payee, 'HI-LO FOOD & STORES');
  assert.equal(t1.amount, -5420.5);
  assert.equal(t1.type, 'debit');

  // 0 in debit column must not shadow credit
  assert.equal(t2.date, '2024-01-15');
  assert.equal(t2.payee, 'CLIENT WIRE');
  assert.equal(t2.amount, 25000);
  assert.equal(t2.type, 'credit');

  // Inline string + formula cached float value cleaned of IEEE-754 drift
  assert.equal(t3.date, '2024-01-20');
  assert.equal(t3.payee, 'CAFE BLUE');
  assert.equal(t3.amount, -19.99);
  assert.equal(t3.type, 'debit');
});

test('XLSX: signed Amount column with accounting parens, negatives, and 1904 date system', async () => {
  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cellXfs count="2">
    <xf numFmtId="0"/>
    <xf numFmtId="14"/>
  </cellXfs>
</styleSheet>`;

  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>Date</t></is></c>
      <c r="B1" t="inlineStr"><is><t>Payee</t></is></c>
      <c r="C1" t="inlineStr"><is><t>Amount</t></is></c>
      <c r="D1" t="inlineStr"><is><t>Notes</t></is></c>
    </row>
    <row r="2">
      <c r="A2" s="1"><v>43830</v></c>
      <c r="B2" t="inlineStr"><is><t>SALARY</t></is></c>
      <c r="C2"><v>150000</v></c>
      <c r="D2" t="str"><f>"PAY-"&amp;"JAN"</f><v>PAY-JAN</v></c>
    </row>
    <row r="3">
      <c r="A3" t="d"><v>2024-01-05</v></c>
      <c r="B3" t="inlineStr"><is><t>OFFICE RENT</t></is></c>
      <c r="C3" t="inlineStr"><is><t>(50,000.00)</t></is></c>
      <c r="D3" t="b"><v>1</v></c>
    </row>
    <row r="4">
      <c r="A4" t="inlineStr"><is><t>2024-01-08</t></is></c>
      <c r="B4" t="inlineStr"><is><t>SOFTWARE</t></is></c>
      <c r="C4"><v>-125.75</v></c>
      <c r="D4" t="e"><v>#N/A</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const buf = buildXlsx({ sheetXml, stylesXml, date1904: true, method: 0 }); // also tests STORE method 0
  const res = await parseTempFile(buf);

  assert.equal(res.transactions.length, 3);
  const [salary, rent, sw] = res.transactions;

  assert.equal(salary.date, '2024-01-01');
  assert.equal(salary.amount, 150000);
  assert.equal(salary.type, 'credit');
  assert.equal(salary.notes, 'PAY-JAN');

  assert.equal(rent.date, '2024-01-05');
  assert.equal(rent.amount, -50000);
  assert.equal(rent.type, 'debit');
  assert.equal(rent.notes, 'TRUE');

  assert.equal(sw.date, '2024-01-08');
  assert.equal(sw.amount, -125.75);
  assert.equal(sw.type, 'debit');
  assert.equal(sw.notes, '');
});

test('XLSX: sparse column references (A1, C1, AA1) fill skipped cells with empty string', () => {
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <x:sheetData>
    <x:row r="1">
      <x:c r="A1" t="inlineStr"><x:is><x:t>COL_A</x:t></x:is></x:c>
      <x:c r="C1" t="inlineStr"><x:is><x:t>COL_C</x:t></x:is></x:c>
      <x:c r="AA1" t="inlineStr"><x:is><x:t>COL_AA</x:t></x:is></x:c>
    </x:row>
  </x:sheetData>
</x:worksheet>`;

  const buf = buildXlsx({ sheetXml });
  const { rows } = xlsx.readXlsxBuffer(buf);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].length, 27);
  assert.equal(rows[0][0], 'COL_A');
  assert.equal(rows[0][1], '');
  assert.equal(rows[0][2], 'COL_C');
  for (let i = 3; i < 26; i++) {
    assert.equal(rows[0][i], '', `expected empty string at col ${i}`);
  }
  assert.equal(rows[0][26], 'COL_AA');
});

test('XLSX: multi-row preamble metadata before header row (row 6), unstyled serial dates, and trailing Total row', async () => {
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>National Commercial Bank Jamaica Limited</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>Account Name: Business Chequing</t></is></c></row>
    <row r="3"><c r="A3" t="inlineStr"><is><t>Currency: USD</t></is></c></row>
    <row r="4"><c r="A4" t="inlineStr"><is><t>Statement Period: 01/02/2024 to 29/02/2024</t></is></c></row>
    <row r="5"/>
    <row r="6">
      <c r="A6" t="inlineStr"><is><t>Transaction Date</t></is></c>
      <c r="B6" t="inlineStr"><is><t>Particulars</t></is></c>
      <c r="C6" t="inlineStr"><is><t>Ref No</t></is></c>
      <c r="D6" t="inlineStr"><is><t>Withdrawal</t></is></c>
      <c r="E6" t="inlineStr"><is><t>Deposit</t></is></c>
    </row>
    <row r="7">
      <c r="A7"><v>45324</v></c>
      <c r="B7" t="inlineStr"><is><t>AWS CLOUD</t></is></c>
      <c r="C7" t="inlineStr"><is><t>TXN-101</t></is></c>
      <c r="D7"><v>142.50</v></c>
    </row>
    <row r="8">
      <c r="A8"><v>45340</v></c>
      <c r="B8" t="inlineStr"><is><t>INVOICE #42</t></is></c>
      <c r="C8" t="inlineStr"><is><t>TXN-102</t></is></c>
      <c r="E8"><v>3500.00</v></c>
    </row>
    <row r="9"/>
    <row r="10">
      <c r="A10" t="inlineStr"><is><t>Total</t></is></c>
      <c r="D10"><v>142.50</v></c>
      <c r="E10"><v>3500.00</v></c>
    </row>
  </sheetData>
</worksheet>`;

  // Note: NO styles.xml — tests header-context fallback for unstyled serial dates!
  const buf = buildXlsx({ sheetXml });
  const res = await parseTempFile(buf);

  assert.equal(res.institution, 'NCB');
  assert.equal(res.accountName, 'Business Chequing');
  assert.equal(res.currency, 'USD');
  assert.equal(res.transactions.length, 2);

  // Period must NOT be corrupted by trailing "Total" row
  assert.deepEqual(res.period, { start: '2024-02-02', end: '2024-02-18', year: 2024, month: 2 });

  assert.equal(res.transactions[0].date, '2024-02-02');
  assert.equal(res.transactions[0].payee, 'AWS CLOUD');
  assert.equal(res.transactions[0].amount, -142.5);
  assert.equal(res.transactions[0].currency, 'USD');
  assert.equal(res.transactions[0].notes, 'TXN-101');

  assert.equal(res.transactions[1].date, '2024-02-18');
  assert.equal(res.transactions[1].payee, 'INVOICE #42');
  assert.equal(res.transactions[1].amount, 3500);
  assert.equal(res.transactions[1].currency, 'USD');

  assert.ok(res.warnings.some(w => /Total/.test(w)));
});

test('XLSX: skips hidden first sheet and resolves visible worksheet via workbook.xml.rels', async () => {
  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="HiddenMeta" sheetId="1" state="hidden" r:id="rId1"/>
    <sheet name="MainAccount" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/hidden.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/transactions.xml"/>
</Relationships>`;

  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>Date</t></is></c>
      <c r="B1" t="inlineStr"><is><t>Description</t></is></c>
      <c r="C1" t="inlineStr"><is><t>Amount (CAD)</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>2024-06-10</t></is></c>
      <c r="B2" t="inlineStr"><is><t>MAPLE STORE</t></is></c>
      <c r="C2"><v>-88.25</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const buf = buildXlsx({
    workbookXml,
    relsXml,
    sheetXml,
    sheetPath: 'xl/worksheets/transactions.xml',
  });

  const res = await parseTempFile(buf);
  assert.equal(res.accountName, 'MainAccount');
  assert.equal(res.currency, 'CAD');
  assert.equal(res.transactions.length, 1);
  assert.equal(res.transactions[0].amount, -88.25);
  assert.equal(res.transactions[0].currency, 'CAD');
});

test('XLSX: missing recognizable header row returns clear warning without crashing', async () => {
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Random Sheet</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>Foo</t></is></c><c r="B2"><v>42</v></c></row>
  </sheetData>
</worksheet>`;

  const buf = buildXlsx({ sheetXml });
  const res = await parseTempFile(buf);

  assert.equal(res.transactions.length, 0);
  assert.ok(res.warnings.some(w => /header row/i.test(w)));
});

// ─── Security & Corrupt File Error Handling Tests ────────────────────────────

test('XLSX errors: corrupt/non-ZIP, bad CRC, legacy .xls, and password-protected files produce clear errors', async () => {
  // 1. Plain text / non-ZIP masquerading as .xlsx
  await assert.rejects(
    () => parseTempFile(Buffer.from('not a zip file at all')),
    /not a valid ZIP archive/i
  );

  // 2. Empty file
  await assert.rejects(
    () => parseTempFile(Buffer.alloc(0)),
    /invalid or empty/i
  );

  // 3. Legacy .xls extension rejected directly
  await assert.rejects(
    () => parseTempFile(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), '.xls'),
    /legacy \.xls/i
  );

  // 4. Legacy .xls OLE2 bytes renamed to .xlsx
  await assert.rejects(
    () => parseTempFile(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), '.xlsx'),
    /legacy \.xls|encrypted/i
  );

  // 5. Password-protected OOXML (OLE2 container with EncryptedPackage marker)
  const encBuf = Buffer.concat([
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    Buffer.alloc(32),
    Buffer.from('EncryptedPackage', 'utf16le'),
  ]);
  await assert.rejects(
    () => parseTempFile(encBuf, '.xlsx'),
    /password-protected/i
  );

  // 6. Encrypted ZIP entry (general purpose bit flag bit 0 set)
  const encZip = buildZip([
    { name: 'xl/workbook.xml', data: '<workbook/>', flags: 0x0001 },
  ]);
  await assert.rejects(
    () => parseTempFile(encZip, '.xlsx'),
    /password-protected/i
  );

  // 7. Corrupt CRC-32 checksum
  const badCrcZip = buildZip([
    { name: 'xl/workbook.xml', data: '<workbook/>', crc32: 0xdeadbeef },
  ]);
  await assert.rejects(
    () => parseTempFile(badCrcZip, '.xlsx'),
    /checksum mismatch/i
  );

  // 8. Corrupt deflate stream
  const badDeflateZip = buildZip([
    { name: 'xl/workbook.xml', data: '<workbook/>', rawCompressed: Buffer.from([0xff, 0xff, 0xff, 0xff]) },
  ]);
  await assert.rejects(
    () => parseTempFile(badDeflateZip, '.xlsx'),
    /failed to decompress/i
  );
});

test('XLSX security: zip bomb (forged uncompressedSize), entry count cap, path traversal, and XXE rejected', () => {
  // 1. Zip bomb with forged header uncompressedSize=0, actual decompressed > limit
  const bombPayload = Buffer.alloc(64 * 1024, 0x41); // 64 KB of 'A' compresses tiny
  const bombZip = buildZip([
    {
      name: 'xl/worksheets/sheet1.xml',
      data: bombPayload,
      declaredUncompressedSize: 0, // lie in ZIP metadata!
    },
  ]);
  assert.throws(
    () => xlsx.readXlsxBuffer(bombZip, { maxEntryUncompressedBytes: 4096 }),
    /exceeds maximum allowed uncompressed size/i
  );

  // 2. Entry count cap
  const manyEntries = Array.from({ length: 10 }, (_, i) => ({
    name: `xl/entry${i}.xml`,
    data: '<x/>',
  }));
  const manyZip = buildZip(manyEntries);
  assert.throws(
    () => xlsx.readXlsxBuffer(manyZip, { maxEntries: 5 }),
    /too many entries/i
  );

  // 3. Path traversal in ZIP entry name
  const traversalZip = buildZip([
    { name: '../etc/passwd', data: 'root:x:0:0' },
  ]);
  assert.throws(
    () => xlsx.readXlsxBuffer(traversalZip),
    /path traversal/i
  );

  // 4. XML entity declaration (XXE / billion laughs) rejected
  const xxeXml = `<?xml version="1.0"?>
<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>&xxe;</t></is></c></row></sheetData></worksheet>`;
  const xxeZip = buildXlsx({ sheetXml: xxeXml });
  assert.throws(
    () => xlsx.readXlsxBuffer(xxeZip),
    /entity declarations are not permitted/i
  );
});
