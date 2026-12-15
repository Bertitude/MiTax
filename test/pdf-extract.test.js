'use strict';

const test   = require('node:test');
const assert = require('node:assert/strict');

const { reflowItems, extractText, extractPageItems, destroyDocument } = require('../src/pdf/extract');

// Build a minimal valid single-page PDF containing `text` (no external deps).
function buildMinimalPdf(text) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += obj;
  }
  const xrefPos = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}

// Locks the reflow algorithm to pdf-parse's render_page behavior: same-Y items
// concatenate; a change in transform[5] inserts a newline. Item shape mirrors
// pdfjs getTextContent items (transform[5] is the baseline Y).
const item = (str, y) => ({ str, transform: [1, 0, 0, 1, 0, y] });

test('reflowItems: same Y concatenates, Y change inserts newline', () => {
  const items = [
    item('07DEC', 700), item(' ', 700), item('HI-LO', 700),
    item('03JAN', 680), item(' SALARY', 680),
  ];
  assert.equal(reflowItems(items), '07DEC HI-LO\n03JAN SALARY');
});

test('reflowItems: first item never gets a leading newline', () => {
  assert.equal(reflowItems([item('A', 500), item('B', 400)]), 'A\nB');
});

test('reflowItems: undefined str items are skipped', () => {
  const items = [item('X', 100), { transform: [1, 0, 0, 1, 0, 100] }, item('Y', 100)];
  assert.equal(reflowItems(items), 'XY');
});

test('destroyDocument: supports both v4/v5 doc.destroy() and v6 doc.loadingTask.destroy()', async () => {
  let called = '';
  await destroyDocument({ destroy: async () => { called = 'doc'; } });
  assert.equal(called, 'doc');

  called = '';
  await destroyDocument({ loadingTask: { destroy: async () => { called = 'loadingTask'; } } });
  assert.equal(called, 'loadingTask');

  // Never throws even on null or rejecting destroy
  await destroyDocument(null);
  await destroyDocument({ loadingTask: { destroy: async () => { throw new Error('boom'); } } });
});

test('extractText & extractPageItems: end-to-end against installed pdfjs-dist', async (t) => {
  try {
    require.resolve('pdfjs-dist/legacy/build/pdf.mjs');
  } catch {
    t.skip('pdfjs-dist not installed in node_modules');
    return;
  }
  const pdf = buildMinimalPdf('MiTax PDF Smoke Test');
  const text = await extractText(pdf);
  assert.match(text, /MiTax PDF Smoke Test/);

  const pages = await extractPageItems(pdf);
  assert.equal(pages.length, 1);
  assert.ok(pages[0].some(i => i.str.includes('MiTax PDF Smoke Test')));
});
