'use strict';

// Data-only reader. Never extract archive paths or hand uploaded files to a
// format auto-detector. Only the first worksheet is used, as in the old imports.
const { fromBufferPromise } = require('yauzl');
const { SaxesParser } = require('saxes');
const { crc32 } = require('node:zlib');
const { parse } = require('csv-parse/sync');

const MB = 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const invalid = () => { throw new Error('Invalid spreadsheet'); };
const clean = value => {
  if (value.length > 32767 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) invalid();
  return value.trim();
};

function readCsv(buffer) {
  const text = utf8.decode(buffer);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) invalid();
  const header = text.split(/\r?\n/, 1)[0];
  const delimiter = !header.includes(',') && header.includes(';') ? ';' : ',';
  return parse(text, {
    delimiter, trim: true, skip_empty_lines: true, relax_column_count_less: true,
    max_record_size: 128 * 1024,
    on_record(row, info) {
      if (row.length > 128 || info.records > 250000) invalid();
      return row.map(clean);
    },
  });
}

async function readWorkbook(buffer) {
  if (buffer.readUInt32LE(0) !== 0x04034b50) invalid();
  const zip = await fromBufferPromise(buffer, { strictFileNames: true, validateEntrySizes: true });
  const parts = new Map();
  let size = 0;
  try {
    if (!zip.entryCount || zip.entryCount > 1024) invalid();
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      size += entry.uncompressedSize;
      if (size > 128 * MB || entry.uncompressedSize > 96 * MB || entry.isEncrypted() ||
          ![0, 8].includes(entry.compressionMethod) || parts.has(name) || /[.]bin$/i.test(name) ||
          /(?:^|\/)(?:vbaProject|activeX|embeddings|macrosheets|externalLinks)(?:[./]|$)/i.test(name)) invalid();
      parts.set(name, entry);
    }

    async function xml(name, root, open, close = () => {}, text = () => {}) {
      const part = parts.get(name);
      if (!part) invalid();
      const parser = new SaxesParser();
      let depth = 0;
      parser.on('doctype', invalid);
      parser.on('opentag', tag => {
        const key = tag.name.split(':').pop();
        if (++depth > 64 || (depth === 1 && key !== root)) invalid();
        open(key, tag.attributes);
      });
      parser.on('closetag', tag => { close(tag.name.split(':').pop()); depth--; });
      parser.on('text', text);
      parser.on('cdata', text);
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let bytes = 0, crc = 0;
      for await (const chunk of await zip.openReadStreamPromise(part)) {
        bytes += chunk.length;
        if (bytes > part.uncompressedSize) invalid();
        crc = crc32(chunk, crc);
        parser.write(decoder.decode(chunk, { stream: true }));
      }
      parser.write(decoder.decode()).close();
      if (bytes !== part.uncompressedSize || crc !== part.crc32) invalid();
    }

    let workbook = false, sheetId, sheet;
    await xml('[Content_Types].xml', 'Types', (name, a) => {
      if (name === 'Override' && /macroEnabled|vbaProject/i.test(a.ContentType)) invalid();
      if (a.PartName === '/xl/workbook.xml' &&
          a.ContentType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml') {
        workbook = true;
      }
    });
    if (!workbook) invalid();
    await xml('xl/workbook.xml', 'workbook', (name, a) => {
      if (name === 'sheet' && !sheetId) sheetId = a['r:id'];
    });
    if (!sheetId) invalid();
    await xml('xl/_rels/workbook.xml.rels', 'Relationships', (name, a) => {
      if (name === 'Relationship' && a.Id === sheetId) {
        if (a.TargetMode === 'External' || !/\/worksheet$/.test(a.Type)) invalid();
        sheet = a.Target.startsWith('/') ? a.Target.slice(1) : 'xl/' + a.Target;
      }
    });
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(sheet)) invalid();

    const strings = [];
    let value = '', reading = false;
    function collect(chunk) {
      if (reading) {
        value += chunk;
        if (value.length > 32767) invalid();
      }
    }
    if (parts.has('xl/sharedStrings.xml')) {
      await xml('xl/sharedStrings.xml', 'sst', name => {
        if (name === 'si') value = '';
        if (name === 't') reading = true;
      }, name => {
        if (name === 't') reading = false;
        if (name === 'si') {
          if (strings.length >= 1000000) invalid();
          strings.push(clean(value));
        }
      }, collect);
    }
    const rows = [];
    let row, col, type, cells = 0, chars = 0;
    await xml(sheet, 'worksheet', (name, a) => {
      if (name === 'f') invalid();
      if (name === 'row') { row = []; col = -1; }
      if (name === 'c') {
        if (!row || ++cells > 2000000) invalid();
        const ref = a.r?.match(/^([A-Z]{1,3})[1-9]\d*$/);
        if (a.r && !ref) invalid();
        const index = ref ? [...ref[1]].reduce((n, c) => 26 * n + c.charCodeAt(0) - 64, 0) - 1 : col + 1;
        if (index <= col || index >= 128) invalid();
        col = index;
        type = a.t;
        value = '';
      }
      if (name === 'v' || name === 't') reading = true;
    }, name => {
      if (name === 't' || name === 'v') reading = false;
      if (name === 'c') {
        if (type === 's') {
          if (!/^\d+$/.test(value) || Number(value) >= strings.length) invalid();
          value = strings[Number(value)];
        }
        if (type === 'e' || (chars += value.length) > 32 * MB) invalid();
        if (value) row[col] = clean(value);
      }
      if (name === 'row') {
        if (rows.length >= 250000) invalid();
        if (row.some(Boolean)) rows.push(Array.from(row, field => field || ''));
        row = null;
      }
    }, collect);
    return rows;
  } finally {
    zip.close();
  }
}

module.exports = { readCsv, readWorkbook };
