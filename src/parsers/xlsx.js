'use strict';

/**
 * Zero-dependency, security-hardened .xlsx (OOXML SpreadsheetML) reader.
 *
 * Uses Node's built-in `zlib` to read standard ZIP entries directly:
 *   - xl/workbook.xml
 *   - xl/_rels/workbook.xml.rels
 *   - xl/sharedStrings.xml  (optional)
 *   - xl/styles.xml         (optional)
 *   - first visible worksheet XML
 *
 * Security invariants:
 *   - Hard caps on compressed size, entry count, per-entry uncompressed size
 *     (enforced both from ZIP metadata AND via zlib's `maxOutputLength`), and
 *     cumulative uncompressed bytes to defeat zip bombs.
 *   - CRC-32 verification on every extracted entry.
 *   - No `eval`, no external XML entity resolution, and explicit rejection of
 *     `<!ENTITY` declarations.
 *   - Single-pass O(N) XML scanning to avoid ReDoS.
 */

const fs   = require('fs');
const path = require('path');
const zlib = require('zlib');

// ─── Safety Limits ───────────────────────────────────────────────────────────

const DEFAULT_LIMITS = Object.freeze({
  maxZipBytes:               50 * 1024 * 1024, // 50 MB compressed archive
  maxEntries:                500,              // max ZIP directory entries
  maxEntryUncompressedBytes: 20 * 1024 * 1024, // 20 MB per decompressed XML entry
  maxTotalUncompressedBytes: 50 * 1024 * 1024, // 50 MB total decompressed bytes
  maxCols:                   512,              // max column index per row
  maxRows:                   200000,           // max rows parsed per sheet
});

const HEADER_SCAN_LIMIT = 25;

// Magic byte signatures
const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const UTF16_ENCRYPTED_PACKAGE = Buffer.from('EncryptedPackage', 'utf16le');
const UTF16_ENCRYPTION_INFO   = Buffer.from('EncryptionInfo', 'utf16le');

const SIG_EOCD       = 0x06054b50;
const SIG_CENTRAL_FH = 0x02014b50;
const SIG_LOCAL_FH   = 0x04034b50;

// ─── IEEE 802.3 CRC-32 ───────────────────────────────────────────────────────

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

// ─── ZIP Reader ──────────────────────────────────────────────────────────────

function findEOCD(buf) {
  if (buf.length < 22) return -1;
  const minPos = Math.max(0, buf.length - 22 - 0xffff);
  for (let pos = buf.length - 22; pos >= minPos; pos--) {
    if (buf.readUInt32LE(pos) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        return pos;
      }
    }
  }
  return -1;
}

function normalizeZipPath(rawPath) {
  const replaced = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = replaced.split('/');
  if (parts.some(p => p === '..')) {
    throw new Error('Invalid .xlsx file: archive contains unsafe path traversal.');
  }
  return path.posix.normalize(replaced);
}

/**
 * Validate buffer magic and index Central Directory entries without decompressing.
 */
function openZip(buf, userLimits = {}) {
  const limits = { ...DEFAULT_LIMITS, ...userLimits };

  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new Error('Invalid or empty .xlsx file.');
  }
  if (buf.length > limits.maxZipBytes) {
    throw new Error(
      `Excel file exceeds maximum supported size (${Math.round(limits.maxZipBytes / (1024 * 1024))} MB).`
    );
  }

  // Detect OLE2 Compound Binary format (legacy .xls OR password-protected .xlsx)
  if (buf.length >= 8 && buf.subarray(0, 8).equals(OLE2_MAGIC)) {
    const isEncryptedOOXML =
      buf.indexOf(UTF16_ENCRYPTED_PACKAGE) !== -1 ||
      buf.indexOf(UTF16_ENCRYPTION_INFO) !== -1;
    if (isEncryptedOOXML) {
      throw new Error(
        'This Excel file is password-protected. Please remove the password in Excel and save an unprotected .xlsx file.'
      );
    }
    throw new Error(
      'Legacy .xls or encrypted Excel files are not supported. Please save the file as an unprotected .xlsx or .csv file and try again.'
    );
  }

  const eocdOffset = findEOCD(buf);
  if (eocdOffset === -1) {
    throw new Error(
      'Invalid or corrupt .xlsx file: not a valid ZIP archive. If this is a legacy .xls file, save it as .xlsx or .csv first.'
    );
  }

  const diskNum      = buf.readUInt16LE(eocdOffset + 4);
  const cdDisk       = buf.readUInt16LE(eocdOffset + 6);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize       = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset     = buf.readUInt32LE(eocdOffset + 16);

  if (diskNum !== 0 || cdDisk !== 0) {
    throw new Error('Invalid .xlsx file: multi-disk ZIP archives are not supported.');
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('Unsupported .xlsx file: ZIP64 archives exceed supported spreadsheet limits.');
  }
  if (totalEntries > limits.maxEntries) {
    throw new Error(`Invalid .xlsx file: archive contains too many entries (limit ${limits.maxEntries}).`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('Corrupt .xlsx file: ZIP central directory extends past end of archive.');
  }

  const entries = new Map();
  const entriesLower = new Map();
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new Error('Corrupt .xlsx file: truncated ZIP central directory entry.');
    }
    if (buf.readUInt32LE(cursor) !== SIG_CENTRAL_FH) {
      throw new Error('Corrupt .xlsx file: invalid ZIP central directory header.');
    }

    const flags            = buf.readUInt16LE(cursor + 8);
    const method           = buf.readUInt16LE(cursor + 10);
    const entryCrc         = buf.readUInt32LE(cursor + 16);
    const compressedSize   = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen          = buf.readUInt16LE(cursor + 28);
    const extraLen         = buf.readUInt16LE(cursor + 30);
    const commentLen       = buf.readUInt16LE(cursor + 32);
    const localHeaderOff   = buf.readUInt32LE(cursor + 42);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      throw new Error('Corrupt .xlsx file: ZIP entry metadata out of bounds.');
    }

    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor = recordEnd;

    if (!rawName || rawName.endsWith('/')) continue; // skip directory entries

    const normName = normalizeZipPath(rawName);
    const meta = {
      name: normName,
      flags,
      method,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset: localHeaderOff,
    };
    entries.set(normName, meta);
    entriesLower.set(normName.toLowerCase(), meta);
  }

  let totalDecompressed = 0;

  function findEntry(entryName) {
    const norm = normalizeZipPath(entryName);
    return entries.get(norm) || entriesLower.get(norm.toLowerCase()) || null;
  }

  function readEntryBuffer(entryName) {
    const entry = findEntry(entryName);
    if (!entry) return null;

    if (entry.flags & 0x0001) {
      throw new Error(
        'This Excel file is password-protected. Please remove the password in Excel and save an unprotected .xlsx file.'
      );
    }
    if (entry.uncompressedSize > limits.maxEntryUncompressedBytes) {
      throw new Error(
        `Excel file entry "${entry.name}" exceeds maximum allowed uncompressed size (${Math.round(limits.maxEntryUncompressedBytes / (1024 * 1024))} MB).`
      );
    }
    if (totalDecompressed + entry.uncompressedSize > limits.maxTotalUncompressedBytes) {
      throw new Error('Excel file exceeds maximum allowed total uncompressed size.');
    }

    const lfh = entry.localHeaderOffset;
    if (lfh + 30 > buf.length || buf.readUInt32LE(lfh) !== SIG_LOCAL_FH) {
      throw new Error(`Corrupt .xlsx file: invalid local header for "${entry.name}".`);
    }
    const localFlags    = buf.readUInt16LE(lfh + 6);
    const localNameLen  = buf.readUInt16LE(lfh + 26);
    const localExtraLen = buf.readUInt16LE(lfh + 28);
    if (localFlags & 0x0001) {
      throw new Error(
        'This Excel file is password-protected. Please remove the password in Excel and save an unprotected .xlsx file.'
      );
    }

    const dataStart = lfh + 30 + localNameLen + localExtraLen;
    const dataEnd   = dataStart + entry.compressedSize;
    if (dataStart < 0 || dataEnd > buf.length) {
      throw new Error(`Corrupt .xlsx file: entry "${entry.name}" data is truncated.`);
    }

    const rawSlice = buf.subarray(dataStart, dataEnd);
    let out;

    if (entry.method === 0) {
      // Stored (uncompressed)
      if (rawSlice.length > limits.maxEntryUncompressedBytes) {
        throw new Error(`Excel file entry "${entry.name}" exceeds maximum allowed uncompressed size.`);
      }
      out = rawSlice;
    } else if (entry.method === 8) {
      // Deflate — enforce hard maxOutputLength to stop zip bombs with forged headers
      const remainingTotal = Math.max(0, limits.maxTotalUncompressedBytes - totalDecompressed);
      const entryBudget = Math.min(limits.maxEntryUncompressedBytes, remainingTotal);
      try {
        out = zlib.inflateRawSync(rawSlice, { maxOutputLength: entryBudget });
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || /larger than/i.test(err.message))) {
          throw new Error(
            `Excel file entry "${entry.name}" exceeds maximum allowed uncompressed size (${Math.round(limits.maxEntryUncompressedBytes / (1024 * 1024))} MB).`
          );
        }
        throw new Error(`Corrupt .xlsx file: failed to decompress "${entry.name}".`);
      }
    } else {
      throw new Error(`Unsupported .xlsx compression method (${entry.method}) for "${entry.name}".`);
    }

    totalDecompressed += out.length;
    if (totalDecompressed > limits.maxTotalUncompressedBytes) {
      throw new Error('Excel file exceeds maximum allowed total uncompressed size.');
    }

    if (crc32(out) !== entry.crc32) {
      throw new Error(`Corrupt .xlsx file: checksum mismatch in "${entry.name}".`);
    }

    return out;
  }

  function readEntryText(entryName) {
    const out = readEntryBuffer(entryName);
    if (!out) return null;
    // Strip UTF-8 BOM if present
    const str = out.toString('utf8');
    return str.charCodeAt(0) === 0xfeff ? str.slice(1) : str;
  }

  function listEntries() {
    return Array.from(entries.keys());
  }

  return { findEntry, readEntryBuffer, readEntryText, listEntries };
}

// ─── Safe XML Utilities ──────────────────────────────────────────────────────

function assertSafeXml(xml) {
  if (/<!ENTITY\b/i.test(xml)) {
    throw new Error('Invalid .xlsx file: XML entity declarations are not permitted.');
  }
}

/**
 * Safe single-pass XML entity unescaping (avoids double-unescaping `&amp;lt;`).
 * Also decodes OpenXML control-whitespace escapes `_x000A_`, `_x000D_`, `_x0009_`.
 */
function decodeXmlEntities(str) {
  if (!str) return '';
  let out = str;
  if (out.includes('&')) {
    out = out.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|quot|apos|amp);/g, (match, ent) => {
      if (ent === 'lt')   return '<';
      if (ent === 'gt')   return '>';
      if (ent === 'quot') return '"';
      if (ent === 'apos') return "'";
      if (ent === 'amp')  return '&';
      if (ent[0] === '#') {
        const code = (ent[1] === 'x' || ent[1] === 'X')
          ? parseInt(ent.slice(2), 16)
          : parseInt(ent.slice(1), 10);
        if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
      }
      return match;
    });
  }
  if (out.includes('_x000')) {
    out = out.replace(/_x000([9AaDd])_/g, (_, hex) => {
      const h = hex.toUpperCase();
      if (h === 'A') return '\n';
      if (h === 'D') return '';
      if (h === '9') return '\t';
      return _;
    });
  }
  return out;
}

function stripPrefix(name) {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

function parseAttributes(attrStr) {
  const attrs = Object.create(null);
  if (!attrStr) return attrs;
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    const val = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
    attrs[m[1]] = val;
  }
  return attrs;
}

/**
 * Single-pass O(N) XML scanner supporting namespaces, comments, CDATA,
 * processing instructions, self-closing tags, and quoted `>` in attributes.
 */
function scanXml(xml, { onOpen, onClose, onText }) {
  assertSafeXml(xml);
  let i = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      if (onText && i < len) onText(xml.slice(i), false);
      break;
    }
    if (lt > i && onText) {
      onText(xml.slice(i, lt), false);
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) break;
      if (onText) onText(xml.slice(lt + 9, end), true);
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }

    let gt = lt + 1;
    let quote = '';
    while (gt < len) {
      const ch = xml[gt];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }
    if (gt >= len) break;

    const inner = xml.slice(lt + 1, gt);
    i = gt + 1;

    if (inner.startsWith('/')) {
      const rawName = inner.slice(1).trim();
      if (onClose && rawName) onClose(stripPrefix(rawName), rawName);
    } else {
      const selfClosing = inner.endsWith('/');
      const body = selfClosing ? inner.slice(0, -1) : inner;
      const sp = body.search(/[\s\r\n\t]/);
      const rawName = (sp === -1 ? body : body.slice(0, sp)).trim();
      if (!rawName) continue;
      const localName = stripPrefix(rawName);
      const attrStr = sp === -1 ? '' : body.slice(sp + 1);
      if (onOpen) onOpen(localName, attrStr, selfClosing, rawName);
      if (selfClosing && onClose) onClose(localName, rawName);
    }
  }
}

// ─── Excel Date & Column Helpers ─────────────────────────────────────────────

/**
 * Convert an Excel column reference (e.g. "A1", "C12", "AA5") to a 0-based
 * column index (A=0, Z=25, AA=26). Returns -1 if unparseable.
 */
function colLettersToIndex(ref) {
  if (!ref) return -1;
  let col = 0;
  let found = false;
  for (let i = 0; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    let val = -1;
    if (code >= 65 && code <= 90) val = code - 64;       // A-Z
    else if (code >= 97 && code <= 122) val = code - 96; // a-z
    else break;
    found = true;
    col = col * 26 + val;
  }
  return found ? col - 1 : -1;
}

/**
 * Convert an Excel serial date number to "YYYY-MM-DD".
 *
 * - 1900 system (default): serial 1 = 1900-01-01, serial 59 = 1900-02-28,
 *   serial 60 = non-existent Lotus 1-2-3 1900-02-29 (returns ''),
 *   serial 61 = 1900-03-01, serial 45292 = 2024-01-01.
 * - 1904 system (`date1904 = true`, legacy Mac Excel): serial 0 = 1904-01-01,
 *   serial 43830 = 2024-01-01.
 */
function excelSerialToISO(serial, date1904 = false) {
  if (typeof serial !== 'number' || !Number.isFinite(serial)) return '';
  // Small epsilon corrects IEEE-754 float drift like 45291.99999999999 -> 45292
  const days = Math.floor(serial + 1e-9);

  if (date1904) {
    if (days < 0 || days > 2957003) return ''; // 1904-01-01 .. 9999-12-31
    const dt = new Date(Date.UTC(1904, 0, 1) + days * 86400000);
    return formatUTCDate(dt);
  }

  // 1900 date system with Lotus 1-2-3 leap-year quirk
  if (days < 1 || days > 2958465) return ''; // 1900-01-01 .. 9999-12-31
  if (days === 60) return ''; // 1900-02-29 does not exist on the calendar

  const epoch = days < 60
    ? Date.UTC(1899, 11, 31) // serial 1 => 1900-01-01, serial 59 => 1900-02-28
    : Date.UTC(1899, 11, 30); // serial 61 => 1900-03-01
  const dt = new Date(epoch + days * 86400000);
  return formatUTCDate(dt);
}

function formatUTCDate(dt) {
  if (Number.isNaN(dt.getTime())) return '';
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Determine if an Excel custom number format code represents a date/datetime.
 */
function isDateFormatCode(formatCode) {
  if (!formatCode || typeof formatCode !== 'string') return false;
  // Inspect only the first (positive) section of multi-section formats
  const firstSection = formatCode.split(';')[0];
  // Strip quoted literals, escaped chars, bracketed locale/color/currency tags,
  // and non-date keywords that contain 'd'/'m'/'y' (like General, AM/PM).
  const cleaned = firstSection
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\b(?:general|am\/pm|a\/p)\b/gi, '');

  // Date tokens: year (y) or day (d), or month (m) when not part of a time-only h:mm:ss format
  if (/[yd]/i.test(cleaned)) return true;
  if (/m/i.test(cleaned) && !/[hs]/i.test(cleaned)) return true;
  return false;
}

function isBuiltInDateNumFmtId(numFmtId) {
  // ECMA-376 built-in date/time formats: 14–22, plus locale date formats 27–36, 50–58
  return (
    (numFmtId >= 14 && numFmtId <= 22) ||
    (numFmtId >= 27 && numFmtId <= 36) ||
    (numFmtId >= 50 && numFmtId <= 58)
  );
}

/**
 * Clean IEEE-754 float noise that Excel writes into `<v>` (e.g. `19.989999999999998` -> `'19.99'`)
 * without mangling integer strings.
 */
function formatNumericCell(rawStr, num) {
  if (!/[.eE]/.test(rawStr)) return rawStr;
  const cleaned = Number(num.toPrecision(15));
  return String(cleaned);
}

// ─── OOXML Part Parsers ──────────────────────────────────────────────────────

function parseWorkbook(xml) {
  let date1904 = false;
  const sheets = [];

  scanXml(xml, {
    onOpen(name, attrStr) {
      if (name === 'workbookPr') {
        const attrs = parseAttributes(attrStr);
        const val = (attrs.date1904 || '').toLowerCase();
        if (val === '1' || val === 'true') date1904 = true;
      } else if (name === 'sheet') {
        const attrs = parseAttributes(attrStr);
        const prefixedIdKey = Object.keys(attrs).find(k => k.endsWith(':id'));
        sheets.push({
          name:  attrs.name || '',
          rId:   attrs['r:id'] || (prefixedIdKey ? attrs[prefixedIdKey] : '') || attrs.id || '',
          state: (attrs.state || 'visible').toLowerCase(),
        });
      }
    },
  });

  const target = sheets.find(s => s.state !== 'hidden' && s.state !== 'veryhidden') || sheets[0] || null;
  return {
    date1904,
    sheetName: target ? target.name : '',
    sheetRId:  target ? target.rId : '',
  };
}

function parseWorkbookRels(xml) {
  const rels = new Map();
  scanXml(xml, {
    onOpen(name, attrStr) {
      if (name === 'Relationship') {
        const attrs = parseAttributes(attrStr);
        const id = attrs.Id || attrs.id;
        const target = attrs.Target || attrs.target;
        if (id && target) {
          const clean = target.replace(/\\/g, '/');
          let resolved;
          if (clean.startsWith('/')) {
            resolved = path.posix.normalize(clean.slice(1));
          } else if (clean.startsWith('xl/')) {
            resolved = path.posix.normalize(clean);
          } else {
            resolved = path.posix.normalize('xl/' + clean);
          }
          if (!resolved.startsWith('..')) {
            rels.set(id, resolved);
          }
        }
      }
    },
  });
  return rels;
}

function parseSharedStrings(xml) {
  const strings = [];
  let inSi = false;
  let inRPh = 0;
  let inT = false;
  let buf = '';

  scanXml(xml, {
    onOpen(name) {
      if (name === 'si') {
        inSi = true;
        inRPh = 0;
        inT = false;
        buf = '';
      } else if (inSi && name === 'rPh') {
        inRPh++;
      } else if (inSi && inRPh === 0 && name === 't') {
        inT = true;
      }
    },
    onText(text, isCdata) {
      if (inT) buf += isCdata ? text : decodeXmlEntities(text);
    },
    onClose(name) {
      if (name === 't') {
        inT = false;
      } else if (name === 'rPh' && inRPh > 0) {
        inRPh--;
      } else if (name === 'si' && inSi) {
        strings.push(buf);
        inSi = false;
        inT = false;
        inRPh = 0;
      }
    },
  });

  return strings;
}

function parseStyles(xml) {
  const numFmts = new Map();
  const cellXfs = [];
  let inNumFmts = false;
  let inCellXfs = false;

  scanXml(xml, {
    onOpen(name, attrStr) {
      if (name === 'numFmts') {
        inNumFmts = true;
      } else if (name === 'cellXfs') {
        inCellXfs = true;
      } else if (inNumFmts && name === 'numFmt') {
        const attrs = parseAttributes(attrStr);
        const id = Number(attrs.numFmtId);
        if (Number.isFinite(id)) {
          numFmts.set(id, attrs.formatCode || '');
        }
      } else if (inCellXfs && name === 'xf') {
        const attrs = parseAttributes(attrStr);
        const id = Number(attrs.numFmtId || 0);
        cellXfs.push(Number.isFinite(id) ? id : 0);
      }
    },
    onClose(name) {
      if (name === 'numFmts') inNumFmts = false;
      else if (name === 'cellXfs') inCellXfs = false;
    },
  });

  function isDateStyle(styleIdx) {
    if (styleIdx < 0 || styleIdx >= cellXfs.length) return false;
    const numFmtId = cellXfs[styleIdx];
    if (numFmts.has(numFmtId)) {
      return isDateFormatCode(numFmts.get(numFmtId));
    }
    return isBuiltInDateNumFmtId(numFmtId);
  }

  return { numFmts, cellXfs, isDateStyle };
}

function parseWorksheet(xml, { sharedStrings, isDateStyle, date1904, maxCols, maxRows }) {
  const rows = [];
  const numericFlags = [];

  let inSheetData = false;
  let inRow = false;
  let inCell = false;
  let inV = false;
  let inIs = false;
  let inRPh = 0;
  let inT = false;

  let curValues = [];
  let curNumeric = [];
  let nextCol = 0;

  let cellCol = 0;
  let cellType = '';
  let cellStyle = -1;
  let vBuf = '';
  let hasV = false;
  let isBuf = '';

  scanXml(xml, {
    onOpen(name, attrStr) {
      if (name === 'sheetData') {
        inSheetData = true;
      } else if (inSheetData && name === 'row') {
        if (rows.length >= maxRows) return;
        inRow = true;
        curValues = [];
        curNumeric = [];
        nextCol = 0;
      } else if (inRow && name === 'c') {
        inCell = true;
        const attrs = parseAttributes(attrStr);
        const parsedCol = attrs.r ? colLettersToIndex(attrs.r) : -1;
        cellCol = parsedCol >= 0 ? parsedCol : nextCol;
        nextCol = cellCol + 1;
        cellType = attrs.t || '';
        cellStyle = attrs.s !== undefined && attrs.s !== '' ? Number(attrs.s) : -1;
        vBuf = '';
        hasV = false;
        isBuf = '';
        inV = false;
        inIs = false;
        inRPh = 0;
        inT = false;
      } else if (inCell && name === 'v') {
        inV = true;
        hasV = true;
      } else if (inCell && name === 'is') {
        inIs = true;
        inRPh = 0;
      } else if (inIs && name === 'rPh') {
        inRPh++;
      } else if (inIs && inRPh === 0 && name === 't') {
        inT = true;
      }
    },

    onText(text, isCdata) {
      if (inV) {
        vBuf += isCdata ? text : decodeXmlEntities(text);
      } else if (inT) {
        isBuf += isCdata ? text : decodeXmlEntities(text);
      }
    },

    onClose(name) {
      if (name === 'v') {
        inV = false;
      } else if (name === 't') {
        inT = false;
      } else if (name === 'rPh' && inRPh > 0) {
        inRPh--;
      } else if (name === 'is') {
        inIs = false;
      } else if (name === 'c' && inCell) {
        let value = '';
        let isNumeric = false;

        if (cellType === 's') {
          const idx = parseInt(vBuf.trim(), 10);
          value = (Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length)
            ? sharedStrings[idx]
            : '';
        } else if (cellType === 'inlineStr') {
          value = isBuf;
        } else if (cellType === 'str') {
          value = vBuf;
        } else if (cellType === 'b') {
          const trimmed = vBuf.trim();
          value = trimmed === '1' ? 'TRUE' : trimmed === '0' ? 'FALSE' : '';
        } else if (cellType === 'e') {
          value = '';
        } else if (cellType === 'd') {
          value = vBuf.trim();
        } else {
          // Numeric (t="n" or omitted) — also covers cached numeric formula results
          const trimmed = vBuf.trim();
          if (hasV && trimmed !== '') {
            const num = Number(trimmed);
            if (Number.isFinite(num)) {
              if (cellStyle >= 0 && isDateStyle(cellStyle)) {
                const iso = excelSerialToISO(num, date1904);
                if (iso) {
                  value = iso;
                } else {
                  value = formatNumericCell(trimmed, num);
                  isNumeric = true;
                }
              } else {
                value = formatNumericCell(trimmed, num);
                isNumeric = true;
              }
            } else {
              value = trimmed;
            }
          }
        }

        if (cellCol >= 0 && cellCol < maxCols && value !== '') {
          while (curValues.length < cellCol) {
            curValues.push('');
            curNumeric.push(false);
          }
          curValues[cellCol] = value;
          curNumeric[cellCol] = isNumeric;
        }

        inCell = false;
      } else if (name === 'row' && inRow) {
        rows.push(curValues);
        numericFlags.push(curNumeric);
        inRow = false;
      } else if (name === 'sheetData') {
        inSheetData = false;
      }
    },
  });

  return { rows, numericFlags };
}

// ─── High-Level Sheet Reader ─────────────────────────────────────────────────

/**
 * Read the first visible worksheet from an .xlsx Buffer.
 * Returns { rows, numericFlags, sheetName, date1904 }.
 */
function readXlsxBuffer(buffer, userLimits = {}) {
  const limits = { ...DEFAULT_LIMITS, ...userLimits };
  const zip = openZip(buffer, limits);

  // 1. Workbook metadata (date system + first sheet)
  let date1904 = false;
  let sheetName = '';
  let sheetPath = '';

  const workbookXml = zip.readEntryText('xl/workbook.xml');
  if (workbookXml) {
    const wb = parseWorkbook(workbookXml);
    date1904 = wb.date1904;
    sheetName = wb.sheetName;

    const relsXml = zip.readEntryText('xl/_rels/workbook.xml.rels');
    if (relsXml && wb.sheetRId) {
      const rels = parseWorkbookRels(relsXml);
      sheetPath = rels.get(wb.sheetRId) || '';
    }
  }

  // Fallback to standard first sheet path if rels lookup didn't resolve
  if (!sheetPath || !zip.findEntry(sheetPath)) {
    if (zip.findEntry('xl/worksheets/sheet1.xml')) {
      sheetPath = 'xl/worksheets/sheet1.xml';
    } else {
      const fallback = zip.listEntries().find(e => /^xl\/worksheets\/[^/]+\.xml$/i.test(e));
      if (!fallback) {
        throw new Error('Invalid .xlsx file: no worksheet found in archive.');
      }
      sheetPath = fallback;
    }
  }

  // 2. Shared strings (optional)
  const sstXml = zip.readEntryText('xl/sharedStrings.xml');
  const sharedStrings = sstXml ? parseSharedStrings(sstXml) : [];

  // 3. Styles for date number-format detection (optional)
  const stylesXml = zip.readEntryText('xl/styles.xml');
  const { isDateStyle } = stylesXml ? parseStyles(stylesXml) : { isDateStyle: () => false };

  // 4. First worksheet XML
  const sheetXml = zip.readEntryText(sheetPath);
  if (!sheetXml) {
    throw new Error(`Invalid .xlsx file: unable to read worksheet "${sheetPath}".`);
  }

  const { rows, numericFlags } = parseWorksheet(sheetXml, {
    sharedStrings,
    isDateStyle,
    date1904,
    maxCols: limits.maxCols,
    maxRows: limits.maxRows,
  });

  return { rows, numericFlags, sheetName, date1904 };
}

function readXlsxFile(filePath, userLimits = {}) {
  const buffer = fs.readFileSync(filePath);
  return readXlsxBuffer(buffer, userLimits);
}

// ─── Header Detection & Preamble Extraction ──────────────────────────────────

const DATE_HEADER_PATTERNS = [
  /^date$/,
  /^(?:transaction|trans\.?|txn|value|posting|post|posted|effective|entry|settlement|created)\s+date$/,
  /^date\s+(?:posted|of\s+transaction)$/,
];

const DEBIT_HEADER_PATTERNS = [
  /^debits?$/,
  /^debit\s+amount$/,
  /^withdrawals?$/,
  /^(?:money|paid|cash)\s+out$/,
  /^dr$/,
];

const CREDIT_HEADER_PATTERNS = [
  /^credits?$/,
  /^credit\s+amount$/,
  /^deposits?$/,
  /^(?:money|paid|cash)\s+in$/,
  /^cr$/,
];

const AMOUNT_HEADER_PATTERNS = [
  /^amount$/,
  /^value$/,
  /^net(?:\s+amount)?$/,
  /^(?:transaction|trans\.?|txn)\s+amount$/,
];

const DESCRIPTION_HEADER_PATTERNS = [
  /^(?:payee|description|merchant|narration|particulars|details|counterparty|name)$/,
  /^(?:transaction|trans\.?|txn)\s+(?:details|description)$/,
];

const NOTES_HEADER_PATTERNS = [
  /^(?:notes?|memo|reference|ref\.?(?:\s*no\.?|\s*number)?|cheque\s*no\.?|check\s*no\.?)$/,
];

const CURRENCY_HEADER_PATTERNS = [
  /^(?:currency|ccy|curr\.?)$/,
];

const CATEGORY_HEADER_PATTERNS = [
  /^category$/,
];

const KNOWN_CURRENCIES = new Set(['JMD', 'USD', 'CAD', 'GBP', 'EUR', 'TTD', 'BBD', 'KYD', 'BSD', 'XCD']);

/**
 * Classify a single header cell string into a canonical role and optional
 * parenthesized currency tag (e.g. "Debit (USD)" -> { role: 'debit', currency: 'USD' }).
 */
function classifyHeader(rawHeader) {
  const norm = String(rawHeader || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!norm || norm.length > 60) return { role: null, currency: null, normalized: norm };

  let currency = null;
  let base = norm;
  const ccyMatch = norm.match(/\(([a-z]{3})\)\s*$/);
  if (ccyMatch && KNOWN_CURRENCIES.has(ccyMatch[1].toUpperCase())) {
    currency = ccyMatch[1].toUpperCase();
    base = norm.slice(0, ccyMatch.index).trim();
  }

  if (DATE_HEADER_PATTERNS.some(re => re.test(base)))        return { role: 'date',        currency, normalized: norm };
  if (DEBIT_HEADER_PATTERNS.some(re => re.test(base)))       return { role: 'debit',       currency, normalized: norm };
  if (CREDIT_HEADER_PATTERNS.some(re => re.test(base)))      return { role: 'credit',      currency, normalized: norm };
  if (AMOUNT_HEADER_PATTERNS.some(re => re.test(base)))      return { role: 'amount',      currency, normalized: norm };
  if (DESCRIPTION_HEADER_PATTERNS.some(re => re.test(base))) return { role: 'description', currency, normalized: norm };
  if (NOTES_HEADER_PATTERNS.some(re => re.test(base)))       return { role: 'notes',       currency, normalized: norm };
  if (CURRENCY_HEADER_PATTERNS.some(re => re.test(base)))    return { role: 'currency',    currency, normalized: norm };
  if (CATEGORY_HEADER_PATTERNS.some(re => re.test(base)))    return { role: 'category',    currency, normalized: norm };

  return { role: null, currency, normalized: norm };
}

function isRowEmpty(row) {
  if (!row || row.length === 0) return true;
  for (let i = 0; i < row.length; i++) {
    if (String(row[i] || '').trim() !== '') return false;
  }
  return true;
}

/**
 * Scan the first `maxNonEmptyRows` (default 25) non-empty rows to locate the
 * transaction table header row containing both a date column and an
 * amount/debit/credit column.
 */
function findHeaderRow(rows, maxNonEmptyRows = HEADER_SCAN_LIMIT) {
  let nonEmptySeen = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (isRowEmpty(row)) continue;
    nonEmptySeen++;

    const classified = row.map(classifyHeader);
    const hasDate   = classified.some(c => c.role === 'date');
    const hasMoney  = classified.some(c => c.role === 'debit' || c.role === 'credit' || c.role === 'amount');

    if (hasDate && hasMoney) {
      const headers = classified.map(c => c.normalized);
      const roles   = classified.map(c => c.role);
      const dateColIndices = [];
      let detectedCurrency = null;

      for (let col = 0; col < classified.length; col++) {
        if (classified[col].role === 'date') dateColIndices.push(col);
        if (!detectedCurrency && classified[col].currency) {
          detectedCurrency = classified[col].currency;
        }
      }

      return { headerIndex: i, headers, roles, dateColIndices, detectedCurrency };
    }

    if (nonEmptySeen >= maxNonEmptyRows) break;
  }
  return null;
}

/**
 * Extract statement-level hints (preamble text, currency, account name) from
 * metadata rows appearing above the header row.
 */
function extractPreambleMetadata(preambleRows) {
  const lines = [];
  let currency = null;
  let accountName = null;

  for (const row of preambleRows) {
    if (isRowEmpty(row)) continue;
    const nonEmpty = row.map(c => String(c || '').trim()).filter(Boolean);
    const line = nonEmpty.join(' ');
    lines.push(line);

    if (!currency) {
      const ccyMatch = line.match(/\bcurrency\s*[:\-]?\s*([A-Z]{3})\b/i);
      if (ccyMatch && KNOWN_CURRENCIES.has(ccyMatch[1].toUpperCase())) {
        currency = ccyMatch[1].toUpperCase();
      }
    }
    if (!accountName) {
      const acctMatch = line.match(/\baccount(?:\s+name)?\s*[:\-]\s*(.+)$/i);
      if (acctMatch) {
        const cleaned = acctMatch[1].trim();
        if (cleaned && !/^\d+$/.test(cleaned)) accountName = cleaned;
      }
    }
  }

  return { preambleText: lines.join('\n'), currency, accountName };
}

/**
 * Build a key-value row object compatible with `normalizeCSVRow`, applying
 * header-context Excel serial date conversion for unstyled numeric date cells.
 */
function buildNormalizedRow(values, rowNumericFlags, headerInfo, date1904) {
  const row = {};
  const { headers, roles } = headerInfo;

  for (let col = 0; col < headers.length; col++) {
    const header = headers[col];
    const role   = roles[col];
    if (!header && !role) continue;

    let val = col < values.length ? String(values[col] || '').trim() : '';
    const isNum = !!(rowNumericFlags && rowNumericFlags[col]);

    // Header-context serial date fallback: unstyled numeric value in a Date column
    // (10000..73050 covers 1927–2099 in both 1900 & 1904 date systems without
    // misinterpreting 4-digit years like 2024 or YYYYMMDD integers like 20240115).
    if (role === 'date' && isNum && val !== '') {
      const serial = Number(val);
      if (Number.isFinite(serial) && serial >= 10000 && serial <= 73050) {
        const iso = excelSerialToISO(serial, date1904);
        if (iso) val = iso;
      }
    }

    if (header && !row[header]) {
      row[header] = val;
    }
    if (role && !row[role]) {
      row[role] = val;
    }
  }

  return row;
}

module.exports = {
  DEFAULT_LIMITS,
  crc32,
  openZip,
  decodeXmlEntities,
  colLettersToIndex,
  excelSerialToISO,
  isDateFormatCode,
  readXlsxBuffer,
  readXlsxFile,
  classifyHeader,
  findHeaderRow,
  extractPreambleMetadata,
  buildNormalizedRow,
  isRowEmpty,
};
