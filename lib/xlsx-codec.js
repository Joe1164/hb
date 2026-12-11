/**
 * Codec OpenXML (.xlsx) 100% original y sin dependencias externas.
 * Compatible con navegadores modernos (Chrome/Edge) y Node.js 26+.
 */

const textEncoder = new TextEncoder();
const textDecoderUtf8 = new TextDecoder('utf-8', { fatal: false });

const CRC_TABLE = (() => {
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

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function runStreamTransform(stream, inputBytes) {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const writePromise = (async () => {
    try {
      await writer.write(inputBytes);
      await writer.close();
    } catch (err) {
      try {
        await writer.abort(err);
      } catch {
        // Ignorar error secundario al abortar
      }
      throw err;
    }
  })();

  const chunks = [];
  let totalLength = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        totalLength += value.byteLength;
      }
    }
    await writePromise;
  } catch (err) {
    await writePromise.catch(() => {});
    throw err;
  }

  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream !== 'function') {
    return { method: 0, data: bytes };
  }
  try {
    const compressed = await runStreamTransform(new CompressionStream('deflate-raw'), bytes);
    if (compressed.byteLength < bytes.byteLength) {
      return { method: 8, data: compressed };
    }
    return { method: 0, data: bytes };
  } catch {
    return { method: 0, data: bytes };
  }
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('Este entorno no soporta DecompressionStream para descomprimir archivos .xlsx.');
  }
  try {
    return await runStreamTransform(new DecompressionStream('deflate-raw'), bytes);
  } catch (err) {
    throw new Error(`El archivo .xlsx está dañado o contiene datos comprimidos inválidos (${err?.message || 'error deflate'}).`);
  }
}

function getDosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = date.getSeconds();

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime: dosTime >>> 0, dosDate: dosDate >>> 0 };
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXmlEntities(text) {
  if (!text || !text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (full, entity) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return full;
  });
}

function colIndexToLetter(index) {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function colLettersToIndex(letters) {
  let index = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    index = index * 26 + (code - 64);
  }
  return index - 1;
}

function parseCellReference(ref) {
  if (!ref) return null;
  const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!match) return null;
  const col = colLettersToIndex(match[1]);
  const row = parseInt(match[2], 10);
  if (col < 0 || !Number.isFinite(row) || row < 1) return null;
  return { col, row };
}

function sanitizeSheetName(rawName) {
  const cleaned = String(rawName ?? 'Cumpleanos')
    .replace(/[\[\]:*?/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31);
  return cleaned || 'Cumpleanos';
}

function needsXmlSpacePreserve(str) {
  return /^\s|\s$|[\r\n\t]|\s{2,}/.test(str);
}

/**
 * Empaqueta un arreglo de entradas { name, data: Uint8Array } en un ZIP válido.
 */
async function buildZipArchive(entries) {
  const { dosTime, dosDate } = getDosDateTime(new Date());
  const prepared = [];
  let localTotalSize = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    const rawBytes = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const crc = crc32(rawBytes);
    const { method, data: compressedBytes } = await deflateRaw(rawBytes);
    const localHeaderOffset = localTotalSize;
    localTotalSize += 30 + nameBytes.length + compressedBytes.byteLength;

    prepared.push({
      nameBytes,
      rawSize: rawBytes.byteLength,
      compressedBytes,
      compressedSize: compressedBytes.byteLength,
      crc,
      method,
      localHeaderOffset
    });
  }

  let cdSize = 0;
  for (const item of prepared) {
    cdSize += 46 + item.nameBytes.length;
  }

  const totalSize = localTotalSize + cdSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let pos = 0;

  // Local File Headers + payloads
  for (const item of prepared) {
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(pos + 6, 0x0800, true); // Bit 11: UTF-8 filename
    view.setUint16(pos + 8, item.method, true);
    view.setUint16(pos + 10, dosTime, true);
    view.setUint16(pos + 12, dosDate, true);
    view.setUint32(pos + 14, item.crc, true);
    view.setUint32(pos + 18, item.compressedSize, true);
    view.setUint32(pos + 22, item.rawSize, true);
    view.setUint16(pos + 26, item.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);
    pos += 30;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
    out.set(item.compressedBytes, pos);
    pos += item.compressedSize;
  }

  // Central Directory
  const cdOffset = pos;
  for (const item of prepared) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true); // Version made by
    view.setUint16(pos + 6, 20, true); // Version needed
    view.setUint16(pos + 8, 0x0800, true); // UTF-8
    view.setUint16(pos + 10, item.method, true);
    view.setUint16(pos + 12, dosTime, true);
    view.setUint16(pos + 14, dosDate, true);
    view.setUint32(pos + 16, item.crc, true);
    view.setUint32(pos + 20, item.compressedSize, true);
    view.setUint32(pos + 24, item.rawSize, true);
    view.setUint16(pos + 28, item.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true); // Extra length
    view.setUint16(pos + 32, 0, true); // Comment length
    view.setUint16(pos + 34, 0, true); // Disk number start
    view.setUint16(pos + 36, 0, true); // Internal attrs
    view.setUint32(pos + 38, 0, true); // External attrs
    view.setUint32(pos + 42, item.localHeaderOffset, true);
    pos += 46;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
  }

  // End of Central Directory
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, cdSize, true);
  view.setUint32(pos + 16, cdOffset, true);
  view.setUint16(pos + 20, 0, true);

  return out;
}

/**
 * Genera un archivo .xlsx válido en memoria sin dependencias externas.
 * @param {Object} [options]
 * @param {string[]} [options.headers]
 * @param {Array<Array<string|number|null|undefined>>} [options.rows]
 * @param {string} [options.sheetName]
 * @returns {Promise<Uint8Array>}
 */
export async function buildTemplateXlsx({
  headers = ['DNI', 'NOMBRE', 'ESPECIALIDAD'],
  rows = [],
  sheetName = 'Cumpleanos'
} = {}) {
  const safeSheetName = sanitizeSheetName(sheetName);
  const safeHeaders = Array.isArray(headers) && headers.length > 0
    ? headers.map((h) => String(h ?? ''))
    : ['DNI', 'NOMBRE', 'ESPECIALIDAD'];
  const allMatrix = [safeHeaders, ...(Array.isArray(rows) ? rows : [])];

  // Shared strings table
  const sharedStrings = [];
  const stringMap = new Map();
  let totalSharedStringRefs = 0;

  function internString(str) {
    totalSharedStringRefs++;
    if (stringMap.has(str)) {
      return stringMap.get(str);
    }
    const idx = sharedStrings.length;
    sharedStrings.push(str);
    stringMap.set(str, idx);
    return idx;
  }

  const maxCols = allMatrix.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), safeHeaders.length);
  const colWidths = new Array(maxCols).fill(16);
  if (maxCols >= 2) colWidths[1] = 34;
  if (maxCols >= 3) colWidths[2] = 30;

  const sheetRowsXml = [];
  for (let rIdx = 0; rIdx < allMatrix.length; rIdx++) {
    const rowArr = Array.isArray(allMatrix[rIdx]) ? allMatrix[rIdx] : [];
    const excelRowNum = rIdx + 1;
    const cellsXml = [];

    for (let cIdx = 0; cIdx < rowArr.length; cIdx++) {
      const rawVal = rowArr[cIdx];
      if (rawVal === null || rawVal === undefined) continue;
      const ref = `${colIndexToLetter(cIdx)}${excelRowNum}`;
      const styleId = rIdx === 0 ? '1' : cIdx === 0 ? '2' : '0';

      if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rIdx > 0) {
        colWidths[cIdx] = Math.min(60, Math.max(colWidths[cIdx] ?? 12, String(rawVal).length + 4));
        cellsXml.push(`<c r="${ref}" t="n" s="${styleId}"><v>${rawVal}</v></c>`);
      } else {
        const strVal = String(rawVal);
        if (strVal.length === 0 && rIdx > 0) continue;
        colWidths[cIdx] = Math.min(60, Math.max(colWidths[cIdx] ?? 12, strVal.length + 5));
        const sstIndex = internString(strVal);
        cellsXml.push(`<c r="${ref}" t="s" s="${styleId}"><v>${sstIndex}</v></c>`);
      }
    }

    sheetRowsXml.push(`<row r="${excelRowNum}">${cellsXml.join('')}</row>`);
  }

  const colsXml = colWidths
    .map((width, idx) => {
      const styleAttr = idx === 0 ? ' style="2"' : '';
      return `<col min="${idx + 1}" max="${idx + 1}" width="${width}" customWidth="1"${styleAttr}/>`;
    })
    .join('');

  const lastColLetter = colIndexToLetter(Math.max(0, maxCols - 1));
  const dimensionRef = `A1:${lastColLetter}${Math.max(1, allMatrix.length)}`;

  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
    '</Types>';

  const rootRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const workbookXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets>' +
    `<sheet name="${escapeXml(safeSheetName)}" sheetId="1" r:id="rId1"/>` +
    '</sheets>' +
    '</workbook>';

  const workbookRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' +
    '</Relationships>';

  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2">' +
    '<font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><name val="Calibri"/></font>' +
    '</fonts>' +
    '<fills count="2">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '</fills>' +
    '<borders count="1">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>' +
    '</cellStyleXfs>' +
    '<cellXfs count="3">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '</cellXfs>' +
    '<cellStyles count="1">' +
    '<cellStyle name="Normal" xfId="0" builtinId="0"/>' +
    '</cellStyles>' +
    '</styleSheet>';

  const siXml = sharedStrings
    .map((str) => {
      const spaceAttr = needsXmlSpacePreserve(str) ? ' xml:space="preserve"' : '';
      return `<si><t${spaceAttr}>${escapeXml(str)}</t></si>`;
    })
    .join('');

  const sharedStringsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${totalSharedStringRefs}" uniqueCount="${sharedStrings.length}">` +
    siXml +
    '</sst>';

  const sheet1Xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="${dimensionRef}"/>` +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${sheetRowsXml.join('')}</sheetData>` +
    '</worksheet>';

  return buildZipArchive([
    { name: '[Content_Types].xml', data: textEncoder.encode(contentTypesXml) },
    { name: '_rels/.rels', data: textEncoder.encode(rootRelsXml) },
    { name: 'xl/workbook.xml', data: textEncoder.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: textEncoder.encode(workbookRelsXml) },
    { name: 'xl/styles.xml', data: textEncoder.encode(stylesXml) },
    { name: 'xl/sharedStrings.xml', data: textEncoder.encode(sharedStringsXml) },
    { name: 'xl/worksheets/sheet1.xml', data: textEncoder.encode(sheet1Xml) }
  ]);
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new Error('El archivo proporcionado no es un búfer binario válido.');
}

/**
 * Lee las entradas de un ZIP navegando EOCD -> Directorio Central -> Cabecera Local.
 * Soporta entradas con data descriptor (bit 3) y métodos 0 (STORE) y 8 (DEFLATE).
 */
async function readZipEntries(bytes) {
  if (bytes.byteLength < 22) {
    throw new Error('El archivo es demasiado pequeño para ser un archivo .xlsx válido.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minOffset = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;

  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen === bytes.byteLength) {
        eocdOffset = i;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    throw new Error('El archivo no es un archivo .xlsx (ZIP) válido: no se encontró el registro central.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('El archivo .xlsx está corrupto: el directorio central supera los límites del archivo.');
  }

  const entries = new Map();
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > eocdOffset) {
      throw new Error('El archivo .xlsx está truncado en el directorio central.');
    }
    const sig = view.getUint32(cursor, true);
    if (sig !== 0x02014b50) {
      throw new Error('El archivo .xlsx contiene una entrada inválida en el directorio central.');
    }

    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (cursor + 46 + nameLen + extraLen + commentLen > eocdOffset) {
      throw new Error('El archivo .xlsx está truncado al leer metadatos de entrada.');
    }

    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const name = textDecoderUtf8.decode(nameBytes).replace(/\\/g, '/');

    cursor += 46 + nameLen + extraLen + commentLen;

    // Ignorar entradas de directorio
    if (name.endsWith('/')) continue;

    if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`El archivo .xlsx está dañado en la cabecera local de "${name}".`);
    }

    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd > bytes.byteLength) {
      throw new Error(`El archivo .xlsx está truncado en el contenido de "${name}".`);
    }

    entries.set(name, {
      name,
      method,
      compressedSlice: bytes.subarray(dataStart, dataEnd)
    });
  }

  async function extractText(entryName) {
    const entry = entries.get(entryName);
    if (!entry) return null;

    let rawBytes;
    if (entry.method === 0) {
      rawBytes = entry.compressedSlice;
    } else if (entry.method === 8) {
      rawBytes = await inflateRaw(entry.compressedSlice);
    } else {
      throw new Error(`Método de compresión ZIP no soportado (${entry.method}) en "${entryName}".`);
    }
    return textDecoderUtf8.decode(rawBytes);
  }

  return { entries, extractText };
}

/**
 * Parser XML puro JS (sin DOMParser) con soporte para entidades, CDATA,
 * comentarios y espacios preservados en nodos de texto.
 */
function parseXmlTree(xmlText) {
  const root = { name: '#root', localName: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const len = xmlText.length;
  let i = 0;

  function parseAttributes(attrSource) {
    const attrs = {};
    const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = attrRegex.exec(attrSource)) !== null) {
      const fullKey = m[1];
      const rawVal = m[2] !== undefined ? m[2] : m[3];
      const decoded = decodeXmlEntities(rawVal);
      attrs[fullKey] = decoded;
      const colonIdx = fullKey.indexOf(':');
      if (colonIdx !== -1) {
        const localKey = fullKey.slice(colonIdx + 1);
        if (!(localKey in attrs)) {
          attrs[localKey] = decoded;
        }
      }
    }
    return attrs;
  }

  while (i < len) {
    const lt = xmlText.indexOf('<', i);
    if (lt === -1) {
      const tail = decodeXmlEntities(xmlText.slice(i));
      stack[stack.length - 1].text += tail;
      break;
    }

    if (lt > i) {
      const chunk = decodeXmlEntities(xmlText.slice(i, lt));
      stack[stack.length - 1].text += chunk;
    }

    if (xmlText.startsWith('<!--', lt)) {
      const end = xmlText.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    if (xmlText.startsWith('<![CDATA[', lt)) {
      const end = xmlText.indexOf(']]>', lt + 9);
      if (end === -1) {
        stack[stack.length - 1].text += xmlText.slice(lt + 9);
        break;
      }
      stack[stack.length - 1].text += xmlText.slice(lt + 9, end);
      i = end + 3;
      continue;
    }

    if (xmlText.startsWith('<?', lt)) {
      const end = xmlText.indexOf('?>', lt + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }

    if (xmlText.startsWith('<!', lt)) {
      const end = xmlText.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Buscar cierre '>' respetando comillas dentro de atributos
    let gt = -1;
    let quote = null;
    for (let j = lt + 1; j < len; j++) {
      const ch = xmlText[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        gt = j;
        break;
      }
    }

    if (gt === -1) break;

    const tagInner = xmlText.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (!tagInner) continue;

    if (tagInner.startsWith('/')) {
      const closingName = tagInner.slice(1).trim();
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s].name === closingName || stack[s].localName === closingName) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    const selfClosing = tagInner.endsWith('/');
    const cleanInner = selfClosing ? tagInner.slice(0, -1).trim() : tagInner;
    const spaceMatch = /\s/.exec(cleanInner);
    const fullName = spaceMatch ? cleanInner.slice(0, spaceMatch.index) : cleanInner;
    const attrString = spaceMatch ? cleanInner.slice(spaceMatch.index + 1) : '';
    const colonIdx = fullName.indexOf(':');
    const localName = colonIdx !== -1 ? fullName.slice(colonIdx + 1) : fullName;

    const node = {
      name: fullName,
      localName,
      attrs: attrString ? parseAttributes(attrString) : {},
      children: [],
      text: ''
    };

    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root;
}

function findDescendants(node, localName, out = []) {
  for (const child of node.children) {
    if (child.localName === localName) {
      out.push(child);
    }
    findDescendants(child, localName, out);
  }
  return out;
}

function findChild(node, localName) {
  return node.children.find((c) => c.localName === localName) || null;
}

function extractInlineText(containerNode) {
  if (!containerNode) return '';
  const runs = containerNode.children.filter((c) => c.localName === 'r');
  if (runs.length > 0) {
    let combined = '';
    for (const run of runs) {
      const tNodes = findDescendants(run, 't');
      for (const t of tNodes) {
        combined += t.text;
      }
    }
    return combined;
  }

  const tNodes = findDescendants(containerNode, 't');
  if (tNodes.length > 0) {
    return tNodes.map((t) => t.text).join('');
  }
  return containerNode.text || '';
}

function normalizeRelsTarget(target) {
  if (!target) return null;
  const cleaned = target.replace(/\\/g, '/').trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('/')) {
    return cleaned.slice(1);
  }
  const combined = `xl/${cleaned}`;
  const parts = [];
  for (const segment of combined.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.join('/');
}

/**
 * Parsea un archivo .xlsx y devuelve la primera hoja como matriz de cadenas.
 * @param {ArrayBuffer|ArrayBufferView} bufferOrUint8Array
 * @returns {Promise<{ sheetName: string, rows: string[][] }>}
 */
export async function parseXlsx(bufferOrUint8Array) {
  const bytes = toUint8Array(bufferOrUint8Array);
  const { entries, extractText } = await readZipEntries(bytes);

  const workbookXmlText = await extractText('xl/workbook.xml');
  if (!workbookXmlText) {
    throw new Error('El archivo .xlsx no contiene xl/workbook.xml. Verifica que sea un libro de Excel válido.');
  }

  const workbookTree = parseXmlTree(workbookXmlText);
  const sheetNodes = findDescendants(workbookTree, 'sheet');
  if (sheetNodes.length === 0) {
    throw new Error('El archivo .xlsx no contiene ninguna hoja de cálculo.');
  }

  const firstSheet = sheetNodes[0];
  const sheetName = firstSheet.attrs.name || 'Hoja1';
  const sheetRelId = firstSheet.attrs['r:id'] || firstSheet.attrs.id || null;

  let sheetPath = 'xl/worksheets/sheet1.xml';
  const workbookRelsText = await extractText('xl/_rels/workbook.xml.rels');
  if (workbookRelsText && sheetRelId) {
    const relsTree = parseXmlTree(workbookRelsText);
    const relNodes = findDescendants(relsTree, 'Relationship');
    const matchedRel = relNodes.find((r) => r.attrs.Id === sheetRelId);
    if (matchedRel?.attrs?.Target) {
      const normalized = normalizeRelsTarget(matchedRel.attrs.Target);
      if (normalized) {
        sheetPath = normalized;
      }
    }
  }

  if (!entries.has(sheetPath)) {
    // Fallback si la ruta por defecto o relativa difiere levemente en mayúsculas
    const lowerTarget = sheetPath.toLowerCase();
    const matchedKey = [...entries.keys()].find((k) => k.toLowerCase() === lowerTarget);
    if (matchedKey) {
      sheetPath = matchedKey;
    } else {
      throw new Error(`No se encontró la hoja principal (${sheetPath}) dentro del archivo .xlsx.`);
    }
  }

  // Cargar sharedStrings.xml si existe
  const sharedStrings = [];
  const sstKey = [...entries.keys()].find((k) => k.toLowerCase() === 'xl/sharedstrings.xml');
  if (sstKey) {
    const sstText = await extractText(sstKey);
    if (sstText) {
      const sstTree = parseXmlTree(sstText);
      const siNodes = findDescendants(sstTree, 'si');
      for (const si of siNodes) {
        sharedStrings.push(extractInlineText(si));
      }
    }
  }

  const sheetXmlText = await extractText(sheetPath);
  if (!sheetXmlText) {
    throw new Error('No se pudo leer el contenido XML de la hoja de Excel.');
  }

  const sheetTree = parseXmlTree(sheetXmlText);
  const rowNodes = findDescendants(sheetTree, 'row');
  const rows = [];
  let prevRowNum = 0;

  for (const rowNode of rowNodes) {
    const explicitRowNum = rowNode.attrs.r ? parseInt(rowNode.attrs.r, 10) : NaN;
    const rowNum = Number.isFinite(explicitRowNum) && explicitRowNum >= 1 ? explicitRowNum : prevRowNum + 1;
    prevRowNum = rowNum;

    while (rows.length < rowNum - 1) {
      rows.push([]);
    }

    const rowArray = rows[rowNum - 1] || [];
    const cellNodes = rowNode.children.filter((c) => c.localName === 'c');
    let prevColIdx = -1;

    for (const cellNode of cellNodes) {
      const parsedRef = parseCellReference(cellNode.attrs.r);
      const colIdx = parsedRef ? parsedRef.col : prevColIdx + 1;
      prevColIdx = colIdx;

      while (rowArray.length <= colIdx) {
        rowArray.push('');
      }

      const cellType = cellNode.attrs.t || '';
      let value = '';

      if (cellType === 'inlineStr') {
        const isNode = findChild(cellNode, 'is');
        value = extractInlineText(isNode);
      } else {
        const vNode = findChild(cellNode, 'v');
        const rawV = vNode ? vNode.text : '';

        if (cellType === 's') {
          const sstIdx = parseInt(rawV.trim(), 10);
          value = Number.isFinite(sstIdx) && sstIdx >= 0 && sstIdx < sharedStrings.length
            ? sharedStrings[sstIdx]
            : '';
        } else if (cellType === 'b') {
          const trimmed = rawV.trim().toLowerCase();
          value = trimmed === '1' || trimmed === 'true' ? 'TRUE' : trimmed === '0' || trimmed === 'false' ? 'FALSE' : rawV;
        } else {
          // t="str" (fórmula en texto), t="n", t="e", o t omitido (número o fórmula numérica)
          value = rawV;
        }
      }

      rowArray[colIdx] = value;
    }

    rows[rowNum - 1] = rowArray;
  }

  return { sheetName, rows };
}
