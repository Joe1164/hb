/**
 * Gestión de fuentes estándar de Windows, detección local vía `window.queryLocalFonts()`
 * y filtrado insensible a mayúsculas/acentos.
 */

export const WINDOWS_STANDARD_FONTS = [
  'Arial',
  'Bahnschrift',
  'Calibri',
  'Cambria',
  'Candara',
  'Century Gothic',
  'Comic Sans MS',
  'Consolas',
  'Constantia',
  'Corbel',
  'Courier New',
  'Ebrima',
  'Franklin Gothic Medium',
  'Gabriola',
  'Georgia',
  'Impact',
  'Ink Free',
  'Lucida Console',
  'Lucida Sans Unicode',
  'Microsoft Sans Serif',
  'Palatino Linotype',
  'Segoe Print',
  'Segoe Script',
  'Segoe UI',
  'Sitka Text',
  'Sylfaen',
  'Tahoma',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana'
];

function normalizeForSearch(value) {
  return String(value ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function mergeAndDeduplicateFonts(standardFonts, detectedFamilies) {
  const byLower = new Map();

  for (const family of standardFonts) {
    const clean = String(family ?? '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!byLower.has(key)) {
      byLower.set(key, clean);
    }
  }

  for (const family of detectedFamilies) {
    const clean = String(family ?? '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!byLower.has(key)) {
      byLower.set(key, clean);
    }
  }

  return Array.from(byLower.values()).sort((a, b) =>
    a.localeCompare(b, 'es', { sensitivity: 'base' })
  );
}

/**
 * Indica si la API Local Font Access (`window.queryLocalFonts`) está disponible.
 * @returns {boolean}
 */
export function isLocalFontAccessSupported() {
  return typeof window !== 'undefined' && typeof window.queryLocalFonts === 'function';
}

/**
 * Detecta las fuentes instaladas en Windows usando `window.queryLocalFonts()`
 * y las combina sin duplicados con `WINDOWS_STANDARD_FONTS`.
 * Ante permiso denegado o API no disponible, devuelve un mensaje no bloqueante en español.
 * @returns {Promise<{ ok: boolean, fonts: string[], detectedCount?: number, message: string }>}
 */
export async function detectLocalFonts() {
  if (!isLocalFontAccessSupported()) {
    return {
      ok: false,
      fonts: [...WINDOWS_STANDARD_FONTS],
      message:
        'Tu navegador no permite listar fuentes locales automáticamente; puedes elegir de la lista estándar o escribir cualquier fuente instalada.'
    };
  }

  try {
    const localFontData = await window.queryLocalFonts();
    const detectedSet = new Set();

    if (localFontData && typeof localFontData[Symbol.iterator] === 'function') {
      for (const fontFace of localFontData) {
        const family = String(fontFace?.family ?? '').trim();
        if (family) {
          detectedSet.add(family);
        }
      }
    }

    const detectedFamilies = Array.from(detectedSet);
    const merged = mergeAndDeduplicateFonts(WINDOWS_STANDARD_FONTS, detectedFamilies);

    return {
      ok: true,
      fonts: merged,
      detectedCount: detectedFamilies.length,
      message:
        detectedFamilies.length > 0
          ? `Se detectaron ${detectedFamilies.length} fuentes instaladas en Windows.`
          : 'No se devolvieron fuentes adicionales; se muestran las fuentes estándar de Windows.'
    };
  } catch (err) {
    const isDenied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
    return {
      ok: false,
      fonts: [...WINDOWS_STANDARD_FONTS],
      message: isDenied
        ? 'Permiso de fuentes locales denegado; puedes seguir usando las fuentes estándar o escribir manualmente el nombre de cualquier fuente.'
        : 'No se pudieron detectar fuentes locales; se mantienen las fuentes estándar y la entrada manual.'
    };
  }
}

/**
 * Filtra una lista de nombres de fuente por subcadena sin distinguir mayúsculas ni acentos.
 * @param {string[]} fonts
 * @param {string} query
 * @returns {string[]}
 */
export function filterFonts(fonts, query) {
  const list = Array.isArray(fonts) ? fonts : WINDOWS_STANDARD_FONTS;
  const normalizedQuery = normalizeForSearch(query);
  if (!normalizedQuery) {
    return [...list];
  }
  return list.filter((font) => normalizeForSearch(font).includes(normalizedQuery));
}
