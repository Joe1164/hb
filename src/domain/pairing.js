/**
 * Lógica pura de normalización de filas Excel y emparejamiento estricto por DNI con las fotos.
 */

/**
 * Normaliza una cadena numérica de DNI en su forma limpia (conservando ceros a la izquierda)
 * y su clave numérica canónica (sin ceros a la izquierda, para tolerar cuando Excel recorta un 0 inicial).
 * @param {unknown} rawValue
 * @returns {{ rawDni: string, dniKey: string } | null}
 */
export function parseDniIdentifier(rawValue) {
  if (rawValue === null || rawValue === undefined) return null;
  const trimmed = String(rawValue).trim();
  if (!trimmed) return null;

  if (!/^\d+$/.test(trimmed)) {
    return null;
  }

  const strippedZeros = trimmed.replace(/^0+/, '');
  if (!strippedZeros) {
    // Rechazar "0", "00000000", etc.
    return null;
  }

  return {
    rawDni: trimmed,
    dniKey: strippedZeros
  };
}

/**
 * Extrae el DNI a partir del nombre del archivo de foto (el nombre sin extensión debe ser el número de DNI).
 * Ej.: "45678912.jpg" -> { rawDni: "45678912", dniKey: "45678912" },
 *      "07654321.png" -> { rawDni: "07654321", dniKey: "7654321" },
 *      "Foto-01.jpg"  -> null.
 * @param {string} filename
 * @returns {{ rawDni: string, dniKey: string } | null}
 */
export function extractPhotoDni(filename) {
  if (typeof filename !== 'string') return null;
  const trimmed = filename.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  const stem = (dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed).trim();
  if (!stem) return null;
  return parseDniIdentifier(stem);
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

const DNI_HEADER_VARIANTS = new Set([
  'DNI',
  'N DNI',
  'NO DNI',
  'NRO DNI',
  'NUMERO DNI',
  'NUM DNI',
  'NDNI',
  'DOCUMENTO',
  'N DOCUMENTO',
  'NRO DOCUMENTO'
]);

/**
 * Valida y normaliza una matriz de cadenas proveniente de parseXlsx() exigiendo DNI, NOMBRE y (opcional) ESPECIALIDAD.
 * @param {string[][]} matrix
 * @param {{ requireEspecialidad?: boolean }} [options]
 * @returns {{ ok: true, rows: Array<{ rowIndex: number, dni: string, dniKey: string, nombre: string, especialidad: string }> } | { ok: false, error: string }}
 */
export function normalizeExcelMatrix(matrix, options = {}) {
  const { requireEspecialidad = true } = options || {};

  if (!Array.isArray(matrix) || matrix.length === 0) {
    return { ok: false, error: 'El archivo Excel está vacío o no contiene una fila de encabezados.' };
  }

  const headerRow = Array.isArray(matrix[0]) ? matrix[0] : [];
  let dniColIdx = -1;
  let nombreColIdx = -1;
  let especialidadColIdx = -1;

  for (let c = 0; c < headerRow.length; c++) {
    const normalized = normalizeHeaderLabel(headerRow[c]);
    if (!normalized) continue;
    if (dniColIdx === -1 && DNI_HEADER_VARIANTS.has(normalized)) {
      dniColIdx = c;
    } else if (nombreColIdx === -1 && normalized === 'NOMBRE') {
      nombreColIdx = c;
    } else if (especialidadColIdx === -1 && normalized === 'ESPECIALIDAD') {
      especialidadColIdx = c;
    }
  }

  const missingHeaders = [];
  if (dniColIdx === -1) missingHeaders.push('DNI');
  if (nombreColIdx === -1) missingHeaders.push('NOMBRE');
  if (requireEspecialidad && especialidadColIdx === -1) missingHeaders.push('ESPECIALIDAD');

  if (missingHeaders.length > 0) {
    const requiredText = requireEspecialidad
      ? 'Se requieren las columnas DNI, NOMBRE y ESPECIALIDAD.'
      : 'Se requieren las columnas DNI y NOMBRE.';
    return {
      ok: false,
      error: `Faltan columnas obligatorias en el Excel: ${missingHeaders.join(', ')}. ${requiredText}`
    };
  }

  const rows = [];
  for (let i = 1; i < matrix.length; i++) {
    const rawRow = Array.isArray(matrix[i]) ? matrix[i] : [];
    const excelRowIndex = i + 1; // 1-based Excel row index (fila 1 = encabezados)

    const rawDniCell = String(rawRow[dniColIdx] ?? '').trim();
    const nombre = String(rawRow[nombreColIdx] ?? '').trim();
    const especialidad = especialidadColIdx !== -1 ? String(rawRow[especialidadColIdx] ?? '').trim() : '';

    // Saltar filas completamente vacías preservando excelRowIndex para las siguientes
    if (rawDniCell === '' && nombre === '' && especialidad === '') {
      continue;
    }

    if (rawDniCell === '') {
      return {
        ok: false,
        error: `Fila ${excelRowIndex}: la columna "DNI" no puede estar vacía.`
      };
    }

    const parsedDni = parseDniIdentifier(rawDniCell);
    if (!parsedDni) {
      return {
        ok: false,
        error: `Fila ${excelRowIndex}: "DNI" debe contener únicamente el número de DNI válido (valor encontrado: "${rawDniCell}").`
      };
    }

    if (nombre === '') {
      return {
        ok: false,
        error: `Fila ${excelRowIndex}: la columna "NOMBRE" no puede estar vacía.`
      };
    }

    rows.push({
      rowIndex: excelRowIndex,
      dni: parsedDni.rawDni,
      dniKey: parsedDni.dniKey,
      nombre,
      especialidad
    });
  }

  return { ok: true, rows };
}

/**
 * Empareja estrictamente 1 a 1 cada fila del Excel con la foto cuyo nombre de archivo es ese DNI,
 * manteniendo el orden de filas del Excel.
 * @param {Array<{ key?: string, name: string, file?: File, dniInfo?: { rawDni: string, dniKey: string } | null }>} photos
 * @param {Array<{ rowIndex: number, dni: string, dniKey: string, nombre: string, especialidad: string }>} rows
 * @returns {{ isValid: boolean, mode: 'dni'|'empty', pairs: Array<{ index: number, correlative: string, dni: string, photo: any, row: any }>, errors: string[] }}
 */
export function pairPhotosAndRows(photos, rows) {
  const safePhotos = Array.isArray(photos) ? photos : [];
  const safeRows = Array.isArray(rows) ? rows : [];

  const sortedPhotos = [...safePhotos]
    .map((photo) => {
      const dniInfo =
        photo && photo.dniInfo !== undefined
          ? photo.dniInfo
          : extractPhotoDni(photo?.name ?? '');
      return { ...photo, dniInfo };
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
      errors: ['Selecciona una carpeta con fotos (nombradas con DNI) y carga el archivo Excel.']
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

  const errors = [];

  // 1. Detectar DNIs duplicados en Excel
  const rowsByDniKey = new Map();
  for (const row of safeRows) {
    if (!rowsByDniKey.has(row.dniKey)) {
      rowsByDniKey.set(row.dniKey, []);
    }
    rowsByDniKey.get(row.dniKey).push(row);
  }
  for (const [, group] of rowsByDniKey.entries()) {
    if (group.length > 1) {
      errors.push(
        `DNI duplicado en Excel (${group[0].dni}) en las filas ${group.map((r) => r.rowIndex).join(', ')}.`
      );
    }
  }

  // 2. Detectar fotos cuyo nombre no sea un DNI válido y DNIs duplicados en la carpeta de fotos
  const photosByDniKey = new Map();
  for (const photo of sortedPhotos) {
    if (!photo.dniInfo) {
      errors.push(
        `La foto "${photo.name}" no tiene un número de DNI válido como nombre de archivo (ejemplo: "45678912.jpg").`
      );
      continue;
    }
    const key = photo.dniInfo.dniKey;
    if (!photosByDniKey.has(key)) {
      photosByDniKey.set(key, []);
    }
    photosByDniKey.get(key).push(photo);
  }

  for (const [, group] of photosByDniKey.entries()) {
    if (group.length > 1) {
      errors.push(
        `Varias fotos tienen el mismo DNI (${group[0].dniInfo.rawDni}): ${group.map((p) => `"${p.name}"`).join(', ')}.`
      );
    }
  }

  // 3. Emparejar siguiendo el orden de filas del Excel
  const pairs = [];
  for (const row of safeRows) {
    const matchingPhotos = photosByDniKey.get(row.dniKey) || [];
    if (matchingPhotos.length === 0) {
      errors.push(
        `Falta la foto del DNI ${row.dni} para la fila ${row.rowIndex} (${row.nombre}).`
      );
    } else if (matchingPhotos.length === 1 && rowsByDniKey.get(row.dniKey).length === 1) {
      const matchedPhoto = matchingPhotos[0];
      const photoRawDni = matchedPhoto.dniInfo.rawDni;
      // Preservar ceros iniciales si alguno de los dos (foto o Excel) los conserva (ej. "07654321")
      const resolvedDni = photoRawDni.length > row.dni.length ? photoRawDni : row.dni;

      pairs.push({
        index: pairs.length,
        correlative: resolvedDni,
        dni: resolvedDni,
        photo: matchedPhoto,
        row: {
          ...row,
          dni: resolvedDni
        }
      });
    }
  }

  // 4. Detectar fotos sobrantes en la carpeta que no están en el Excel
  for (const photo of sortedPhotos) {
    if (photo.dniInfo && !rowsByDniKey.has(photo.dniInfo.dniKey)) {
      errors.push(
        `Sobra la foto "${photo.name}" (DNI ${photo.dniInfo.rawDni}): no existe ninguna fila con ese DNI en el Excel.`
      );
    }
  }

  const isValid =
    errors.length === 0 &&
    pairs.length === sortedPhotos.length &&
    pairs.length === safeRows.length &&
    pairs.length > 0;

  return {
    isValid,
    mode: 'dni',
    pairs,
    errors
  };
}
