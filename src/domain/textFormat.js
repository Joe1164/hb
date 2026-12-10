/**
 * Utilidades puras de formato de texto, fechas en español y saneamiento de nombres Windows.
 */

const KNOWN_PREFIXES = new Map([
  ['ing.', 'Ing.'],
  ['ing', 'Ing'],
  ['dr.', 'Dr.'],
  ['dr', 'Dr'],
  ['dra.', 'Dra.'],
  ['dra', 'Dra'],
  ['mg.', 'Mg.'],
  ['mg', 'Mg'],
  ['msc.', 'MSc.'],
  ['msc', 'MSc'],
  ['lic.', 'Lic.'],
  ['lic', 'Lic'],
  ['arq.', 'Arq.'],
  ['arq', 'Arq'],
  ['abg.', 'Abg.'],
  ['abg', 'Abg'],
  ['sr.', 'Sr.'],
  ['sr', 'Sr'],
  ['sra.', 'Sra.'],
  ['sra', 'Sra'],
  ['srta.', 'Srta.'],
  ['srta', 'Srta'],
  ['prof.', 'Prof.'],
  ['prof', 'Prof'],
  ['tec.', 'Tec.'],
  ['tec', 'Tec'],
  ['bach.', 'Bach.'],
  ['bach', 'Bach'],
  ['phd', 'PhD'],
  ['phd.', 'PhD.'],
  ['cpc', 'CPC'],
  ['cpc.', 'CPC.'],
  ['cpcc', 'CPCC'],
  ['cpcc.', 'CPCC.']
]);

const SPANISH_MONTHS_UPPER = [
  'ENERO',
  'FEBRERO',
  'MARZO',
  'ABRIL',
  'MAYO',
  'JUNIO',
  'JULIO',
  'AGOSTO',
  'SEPTIEMBRE',
  'OCTUBRE',
  'NOVIEMBRE',
  'DICIEMBRE'
];

function isMixedCase(token) {
  const lower = token.toLocaleLowerCase('es-PE');
  const upper = token.toLocaleUpperCase('es-PE');
  return token !== lower && token !== upper;
}

function titleCaseSegment(segment) {
  if (!segment) return '';
  const chars = [...segment];
  const first = chars[0].toLocaleUpperCase('es-PE');
  const rest = chars.slice(1).join('').toLocaleLowerCase('es-PE');
  return first + rest;
}

function formatNameToken(token) {
  if (!token) return '';
  const lowerKey = token.toLocaleLowerCase('es-PE');
  const canonicalPrefix = KNOWN_PREFIXES.get(lowerKey);
  if (canonicalPrefix) {
    // Si el Excel ya trae mayúsculas/minúsculas mixtas (ej. "Ing.", "MSc.", "PhD"), conservarlas;
    // si viene todo en mayúsculas o todo en minúsculas (ej. "ING.", "ing."), normalizar a su forma canónica.
    return isMixedCase(token) ? token : canonicalPrefix;
  }

  if (token.includes('-')) {
    return token
      .split('-')
      .map((part) => titleCaseSegment(part))
      .join('-');
  }

  return titleCaseSegment(token);
}

const SPANISH_LOWER_CONNECTORS = new Set([
  'de',
  'del',
  'la',
  'las',
  'el',
  'los',
  'y',
  'e',
  'o',
  'u',
  'en',
  'a',
  'al',
  'con',
  'por',
  'para'
]);

/**
 * Formatea un nombre según el modo elegido ('title' | 'upper' | 'lower' | 'raw', o booleano legacy forceAllCaps).
 * @param {string} rawNombre
 * @param {boolean|'title'|'upper'|'lower'|'raw'} [caseMode='title']
 * @returns {string}
 */
export function formatNombre(rawNombre, caseMode = 'title') {
  const collapsed = String(rawNombre ?? '').trim().replace(/\s+/g, ' ');
  if (!collapsed) return '';

  const mode =
    typeof caseMode === 'boolean'
      ? caseMode
        ? 'upper'
        : 'title'
      : caseMode || 'title';

  if (mode === 'upper') {
    return collapsed.toLocaleUpperCase('es-PE');
  }
  if (mode === 'lower') {
    return collapsed.toLocaleLowerCase('es-PE');
  }
  if (mode === 'raw') {
    return collapsed;
  }

  return collapsed
    .split(' ')
    .map((token) => formatNameToken(token))
    .join(' ');
}

/**
 * Formatea la especialidad según el modo elegido ('upper' por defecto, 'title', 'lower' o 'raw').
 * @param {string} rawEspecialidad
 * @param {'upper'|'title'|'lower'|'raw'} [caseMode='upper']
 * @returns {string}
 */
export function formatEspecialidad(rawEspecialidad, caseMode = 'upper') {
  const collapsed = String(rawEspecialidad ?? '').trim().replace(/\s+/g, ' ');
  if (!collapsed) return '';

  const mode = caseMode || 'upper';
  if (mode === 'lower') {
    return collapsed.toLocaleLowerCase('es-PE');
  }
  if (mode === 'raw') {
    return collapsed;
  }
  if (mode === 'title') {
    return collapsed
      .split(' ')
      .map((token, idx) => {
        const lower = token.toLocaleLowerCase('es-PE');
        if (idx > 0 && SPANISH_LOWER_CONNECTORS.has(lower)) {
          return lower;
        }
        if (token.includes('-')) {
          return token
            .split('-')
            .map((part) => titleCaseSegment(part))
            .join('-');
        }
        return titleCaseSegment(token);
      })
      .join(' ');
  }

  return collapsed.toLocaleUpperCase('es-PE');
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function getDaysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

/**
 * Convierte una fecha ISO "YYYY-MM-DD" a "D DE MES" en MAYÚSCULAS sin usar new Date()
 * (evita desplazamientos por zona horaria).
 * @param {string} isoDate
 * @returns {string}
 */
export function formatFechaFromIso(isoDate) {
  if (typeof isoDate !== 'string') return '';
  const trimmed = isoDate.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return '';

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);

  if (year < 1 || month < 1 || month > 12) return '';
  const maxDay = getDaysInMonth(year, month);
  if (day < 1 || day > maxDay) return '';

  return `${day} DE ${SPANISH_MONTHS_UPPER[month - 1]}`;
}

/**
 * Normaliza un texto de fecha manual a MAYÚSCULAS.
 * @param {string} rawText
 * @returns {string}
 */
export function formatFechaText(rawText) {
  return String(rawText ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleUpperCase('es-PE');
}

/**
 * Sanea una parte de nombre de archivo para Windows removiendo caracteres inválidos.
 * @param {string} name
 * @returns {string}
 */
export function sanitizeWindowsFilenamePart(name) {
  const cleaned = String(name ?? '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.\s]+$/g, '');

  return cleaned || 'Sin_Nombre';
}

/**
 * Construye el nombre final del archivo .jpg de salida.
 * @param {string} correlative
 * @param {string} formattedNombre
 * @returns {string}
 */
export function buildOutputFilename(correlative, formattedNombre) {
  const safeCorrelative = sanitizeWindowsFilenamePart(String(correlative ?? '').trim() || '00');
  const safeName = sanitizeWindowsFilenamePart(formattedNombre);
  return `${safeCorrelative} - ${safeName}.jpg`;
}
