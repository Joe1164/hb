/**
 * Lógica pura de normalización de filas Excel y emparejamiento estricto con fotos.
 */

/**
 * Extrae el número final del nombre base de un archivo (antes de su extensión).
 * Ej.: "1.jpg" -> 1, "Foto-01.jpg" -> 1, "Cumpleaños 2-12.png" -> 12, "sin_num.jpg" -> null.
 * @param {string} filename
 * @returns {number|null}
 */
export function extractTrailingPhotoNumber(filename) {
  if (typeof filename !== 'string') return null;
  const stem = filename.trim().replace(/\.[^.]+$/, '').trimEnd();
  if (!stem) return null;
  const match = /(\d+)$/.exec(stem);
  if (!match) return null;
  const parsed = parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function normalizeHeaderLabel(value) {
  return String(value ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u00B0\u00BA]/g, ' ')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toUpperCase();
}

const PHOTO_NUMBER_HEADER_VARIANTS = new Set([
  'N FOTO',
  'NO FOTO',
  'NRO FOTO',
  'NUMERO FOTO',
  'NFOTO'
]);

/**
 * Valida y normaliza una matriz de cadenas proveniente de parseXlsx().
 * @param {string[][]} matrix
 * @param {{ requireEspecialidad?: boolean }} [options]
 * @returns {{ ok: true, rows: Array<{ rowIndex: number, photoNumber: number|null, rawPhotoNumber: string, nombre: string, especialidad: string }> } | { ok: false, error: string }}
 */
export function normalizeExcelMatrix(matrix, options = {}) {
  const { requireEspecialidad = true } = options || {};

  if (!Array.isArray(matrix) || matrix.length === 0) {
    return { ok: false, error: 'El archivo Excel está vacío o no contiene una fila de encabezados.' };
  }

  const headerRow = Array.isArray(matrix[0]) ? matrix[0] : [];
  let photoColIdx = -1;
  let nombreColIdx = -1;
  let especialidadColIdx = -1;

  for (let c = 0; c < headerRow.length; c++) {
    const normalized = normalizeHeaderLabel(headerRow[c]);
    if (!normalized) continue;
    if (photoColIdx === -1 && PHOTO_NUMBER_HEADER_VARIANTS.has(normalized)) {
      photoColIdx = c;
    } else if (nombreColIdx === -1 && normalized === 'NOMBRE') {
      nombreColIdx = c;
    } else if (especialidadColIdx === -1 && normalized === 'ESPECIALIDAD') {
      especialidadColIdx = c;
    }
  }

  const missingHeaders = [];
  if (photoColIdx === -1) missingHeaders.push('N° FOTO');
  if (nombreColIdx === -1) missingHeaders.push('NOMBRE');
  if (requireEspecialidad && especialidadColIdx === -1) missingHeaders.push('ESPECIALIDAD');

  if (missingHeaders.length > 0) {
    const requiredText = requireEspecialidad
      ? 'Se requieren N° FOTO, NOMBRE y ESPECIALIDAD.'
      : 'Se requieren N° FOTO y NOMBRE.';
    return {
      ok: false,
      error: `Faltan columnas obligatorias en el Excel: ${missingHeaders.join(', ')}. ${requiredText}`
    };
  }

  const rows = [];
  for (let i = 1; i < matrix.length; i++) {
    const rawRow = Array.isArray(matrix[i]) ? matrix[i] : [];
    const excelRowIndex = i + 1; // 1-based Excel row index (fila 1 = encabezados)

    const rawPhotoNumber = String(rawRow[photoColIdx] ?? '').trim();
    const nombre = String(rawRow[nombreColIdx] ?? '').trim();
    const especialidad = especialidadColIdx !== -1 ? String(rawRow[especialidadColIdx] ?? '').trim() : '';

    // Saltar filas completamente vacías preservando excelRowIndex para las siguientes
    if (rawPhotoNumber === '' && nombre === '' && especialidad === '') {
      continue;
    }

    let photoNumber = null;
    if (rawPhotoNumber !== '') {
      if (!/^\d+$/.test(rawPhotoNumber)) {
        return {
          ok: false,
          error: `Fila ${excelRowIndex}: "N° FOTO" debe ser un número entero positivo (valor encontrado: "${rawPhotoNumber}").`
        };
      }
      const parsed = parseInt(rawPhotoNumber, 10);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        return {
          ok: false,
          error: `Fila ${excelRowIndex}: "N° FOTO" debe ser mayor o igual a 1 (valor encontrado: "${rawPhotoNumber}").`
        };
      }
      photoNumber = parsed;
    }

    if (nombre === '') {
      return {
        ok: false,
        error: `Fila ${excelRowIndex}: la columna "NOMBRE" no puede estar vacía.`
      };
    }

    rows.push({
      rowIndex: excelRowIndex,
      photoNumber,
      rawPhotoNumber,
      nombre,
      especialidad
    });
  }

  return { ok: true, rows };
}

/**
 * Empareja fotos con filas normalizadas del Excel en modo 'number' u 'order'.
 * @param {Array<{ key?: string, name: string, file?: File, trailingNumber?: number|null }>} photos
 * @param {Array<{ rowIndex: number, photoNumber: number|null, rawPhotoNumber: string, nombre: string, especialidad: string }>} rows
 * @returns {{ isValid: boolean, mode: 'number'|'order'|'mixed'|'empty', pairs: Array<{ index: number, correlative: string, photo: any, row: any }>, errors: string[] }}
 */
export function pairPhotosAndRows(photos, rows) {
  const safePhotos = Array.isArray(photos) ? photos : [];
  const safeRows = Array.isArray(rows) ? rows : [];

  const sortedPhotos = [...safePhotos]
    .map((photo) => {
      const trailingNumber =
        photo && (typeof photo.trailingNumber === 'number' || photo.trailingNumber === null)
          ? photo.trailingNumber
          : extractTrailingPhotoNumber(photo?.name ?? '');
      return { ...photo, trailingNumber };
    })
    .sort((a, b) =>
      String(a.name ?? '').localeCompare(String(b.name ?? ''), 'es', {
        numeric: true,
        sensitivity: 'base'
      })
    );

  if (sortedPhotos.length === 0 && safeRows.length === 0) {
    return {
      isValid: false,
      mode: 'empty',
      pairs: [],
      errors: ['Selecciona una carpeta con fotos y carga un archivo Excel con datos.']
    };
  }

  if (sortedPhotos.length === 0) {
    return {
      isValid: false,
      mode: 'empty',
      pairs: [],
      errors: ['No hay fotos válidas en la carpeta seleccionada.']
    };
  }

  if (safeRows.length === 0) {
    return {
      isValid: false,
      mode: 'empty',
      pairs: [],
      errors: ['El archivo Excel no contiene filas de datos.']
    };
  }

  const numberedRowsCount = safeRows.filter((r) => r.photoNumber !== null).length;

  if (numberedRowsCount > 0 && numberedRowsCount < safeRows.length) {
    return {
      isValid: false,
      mode: 'mixed',
      pairs: [],
      errors: [
        'La columna "N° FOTO" tiene filas con número y filas vacías. Completa todos los números o deja toda la columna vacía para emparejar por orden.'
      ]
    };
  }

  if (numberedRowsCount === safeRows.length) {
    const errors = [];

    // Detectar duplicados en Excel
    const rowsByNumber = new Map();
    for (const row of safeRows) {
      if (!rowsByNumber.has(row.photoNumber)) {
        rowsByNumber.set(row.photoNumber, []);
      }
      rowsByNumber.get(row.photoNumber).push(row);
    }
    for (const [num, group] of rowsByNumber.entries()) {
      if (group.length > 1) {
        errors.push(
          `Número duplicado en Excel (N° FOTO ${num}) en las filas ${group.map((r) => r.rowIndex).join(', ')}.`
        );
      }
    }

    // Detectar fotos sin número y números duplicados en fotos
    const photosByNumber = new Map();
    for (const photo of sortedPhotos) {
      if (photo.trailingNumber === null) {
        errors.push(
          `La foto "${photo.name}" no termina en número y no puede emparejarse con "N° FOTO".`
        );
        continue;
      }
      if (!photosByNumber.has(photo.trailingNumber)) {
        photosByNumber.set(photo.trailingNumber, []);
      }
      photosByNumber.get(photo.trailingNumber).push(photo);
    }

    for (const [num, group] of photosByNumber.entries()) {
      if (group.length > 1) {
        errors.push(
          `Varias fotos terminan con el número ${num}: ${group.map((p) => `"${p.name}"`).join(', ')}.`
        );
      }
    }

    const sortedRows = [...safeRows].sort((a, b) => a.photoNumber - b.photoNumber || a.rowIndex - b.rowIndex);
    const maxNum = sortedRows.reduce((max, r) => Math.max(max, r.photoNumber), sortedRows.length);
    const padWidth = Math.max(2, String(maxNum).length);

    const pairs = [];
    const matchedPhotoNumbers = new Set();

    for (const row of sortedRows) {
      const matchingPhotos = photosByNumber.get(row.photoNumber) || [];
      if (matchingPhotos.length === 0) {
        errors.push(
          `Falta foto con número ${row.photoNumber} para la fila ${row.rowIndex} (${row.nombre}).`
        );
      } else if (matchingPhotos.length === 1 && rowsByNumber.get(row.photoNumber).length === 1) {
        matchedPhotoNumbers.add(row.photoNumber);
        pairs.push({
          index: pairs.length,
          correlative: String(row.photoNumber).padStart(padWidth, '0'),
          photo: matchingPhotos[0],
          row
        });
      } else {
        // Igual marcar el número como referenciado para no reportarlo además como "foto sobrante"
        matchedPhotoNumbers.add(row.photoNumber);
      }
    }

    for (const photo of sortedPhotos) {
      if (photo.trailingNumber !== null && !rowsByNumber.has(photo.trailingNumber)) {
        errors.push(
          `Sobra la foto "${photo.name}" (número ${photo.trailingNumber}): no existe ninguna fila con ese N° FOTO en el Excel.`
        );
      }
    }

    const isValid =
      errors.length === 0 &&
      pairs.length === sortedPhotos.length &&
      pairs.length === safeRows.length &&
      pairs.length > 0;

    return { isValid, mode: 'number', pairs, errors };
  }

  // Modo 'order' (N° FOTO vacío en todas las filas)
  const errors = [];
  const padWidth = Math.max(2, String(Math.max(safeRows.length, sortedPhotos.length)).length);
  const pairCount = Math.min(sortedPhotos.length, safeRows.length);
  const pairs = [];

  for (let i = 0; i < pairCount; i++) {
    pairs.push({
      index: i,
      correlative: String(i + 1).padStart(padWidth, '0'),
      photo: sortedPhotos[i],
      row: safeRows[i]
    });
  }

  if (sortedPhotos.length < safeRows.length) {
    for (let i = sortedPhotos.length; i < safeRows.length; i++) {
      errors.push(
        `Falta foto para la posición ${i + 1} (fila ${safeRows[i].rowIndex}: ${safeRows[i].nombre}).`
      );
    }
  } else if (sortedPhotos.length > safeRows.length) {
    for (let i = safeRows.length; i < sortedPhotos.length; i++) {
      errors.push(
        `Sobra la foto "${sortedPhotos[i].name}" (posición ${i + 1}): no hay fila correspondiente en el Excel.`
      );
    }
  }

  const isValid =
    errors.length === 0 &&
    pairs.length === sortedPhotos.length &&
    pairs.length === safeRows.length &&
    pairs.length > 0;

  return { isValid, mode: 'order', pairs, errors };
}
