/**
 * Adaptador de File System Access API para seleccionar carpetas de fotos,
 * validar permisos de lectura/escritura y generar tarjetas .jpg en `Generados/`.
 */

import { createDefaultAdjustment, normalizePhotoKey } from '../state/schema.js';
import { extractTrailingPhotoNumber } from '../domain/pairing.js';
import {
  formatNombre,
  formatEspecialidad,
  buildOutputFilename
} from '../domain/textFormat.js';
import { renderCardToCanvas, canvasToJpegBlob } from '../render/cardRenderer.js';

const SUPPORTED_IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|bmp)$/i;

/**
 * Indica si File System Access API (o el seam de pruebas) está disponible en un contexto seguro.
 * @returns {boolean}
 */
export function isFileSystemAccessSupported() {
  return (
    typeof window !== 'undefined' &&
    (typeof window.__cumpleCipTestDirectoryPicker === 'function' ||
      (typeof window.showDirectoryPicker === 'function' && Boolean(window.isSecureContext)))
  );
}

async function* iterateDirectoryEntries(directoryHandle) {
  if (typeof directoryHandle.entries === 'function') {
    for await (const [name, handle] of directoryHandle.entries()) {
      yield { name, handle };
    }
    return;
  }
  if (typeof directoryHandle.values === 'function') {
    for await (const handle of directoryHandle.values()) {
      yield { name: handle?.name || '', handle };
    }
    return;
  }
  if (typeof directoryHandle[Symbol.asyncIterator] === 'function') {
    for await (const entry of directoryHandle) {
      if (Array.isArray(entry)) {
        yield { name: entry[0], handle: entry[1] };
      } else {
        yield { name: entry?.name || '', handle: entry };
      }
    }
  }
}

/**
 * Abre el selector de carpetas y escanea únicamente archivos de imagen de primer nivel
 * (ignorando subcarpetas como `Generados/`).
 * @returns {Promise<{ directoryHandle: FileSystemDirectoryHandle, photos: Array<import('../domain/pairing.js')> } | null>}
 */
export async function pickPhotoDirectory() {
  let directoryHandle;
  try {
    if (typeof window !== 'undefined' && typeof window.__cumpleCipTestDirectoryPicker === 'function') {
      directoryHandle = await window.__cumpleCipTestDirectoryPicker({ mode: 'readwrite' });
    } else {
      if (!isFileSystemAccessSupported()) {
        throw new Error(
          'Tu navegador no permite acceso directo a carpetas aquí. Abre la aplicación con "Iniciar Cumple CIP.bat" en Chrome o Edge.'
        );
      }
      directoryHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    }
  } catch (err) {
    if (err?.name === 'AbortError') {
      return null;
    }
    if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
      throw new Error(
        'No se otorgó permiso para acceder a la carpeta seleccionada. Intenta nuevamente y acepta el permiso.'
      );
    }
    if (err?.name === 'TypeMismatchError') {
      throw new Error('La ubicación seleccionada no es una carpeta válida.');
    }
    throw new Error(
      err?.message || 'Ocurrió un error al seleccionar la carpeta de fotos.'
    );
  }

  if (!directoryHandle) {
    return null;
  }

  const photos = [];
  for await (const { name, handle } of iterateDirectoryEntries(directoryHandle)) {
    if (!handle || handle.kind !== 'file') {
      // Ignorar explícitamente subdirectorios (ej. Generados/)
      continue;
    }
    const entryName = handle.name || name;
    if (!SUPPORTED_IMAGE_EXT_RE.test(entryName)) {
      continue;
    }

    const file = await handle.getFile();
    const fileName = file?.name || entryName;
    photos.push({
      key: normalizePhotoKey(fileName),
      name: fileName,
      file,
      trailingNumber: extractTrailingPhotoNumber(fileName)
    });
  }

  photos.sort((a, b) =>
    a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' })
  );

  return { directoryHandle, photos };
}

/**
 * Verifica y solicita permiso `readwrite` sobre el directorio seleccionado.
 * @param {FileSystemDirectoryHandle} directoryHandle
 * @returns {Promise<boolean>}
 */
export async function ensureReadWritePermission(directoryHandle) {
  if (!directoryHandle) {
    throw new Error('No hay una carpeta de fotos seleccionada.');
  }

  if (typeof directoryHandle.queryPermission === 'function') {
    let state = await directoryHandle.queryPermission({ mode: 'readwrite' });
    if (state === 'granted') {
      return true;
    }
    if (typeof directoryHandle.requestPermission === 'function') {
      state = await directoryHandle.requestPermission({ mode: 'readwrite' });
    }
    if (state !== 'granted') {
      throw new Error(
        'Se requiere permiso de escritura en la carpeta seleccionada para guardar las tarjetas en "Generados".'
      );
    }
  }

  return true;
}

function createExportCanvas(templateSize) {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = templateSize;
    canvas.height = templateSize;
    return canvas;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(templateSize, templateSize);
  }
  throw new Error('No se encontró soporte de Canvas en este navegador.');
}

/**
 * Genera todas las tarjetas emparejadas en formato .jpg máxima calidad dentro de `Generados/`.
 * @param {{
 *   directoryHandle: FileSystemDirectoryHandle,
 *   templateAsset: { blob: Blob, name: string, width: number, height: number },
 *   pairs: Array<{ index: number, correlative: string, photo: any, row: any }>,
 *   config: import('../state/schema.js').ConfigJSON,
 *   onProgress?: (progress: { current: number, total: number, filename: string }) => void,
 *   renderCardFn?: typeof renderCardToCanvas
 * }} params
 * @returns {Promise<{ count: number, outputFolderName: string, files: string[] }>}
 */
export async function generateBatchJpgs({
  directoryHandle,
  templateAsset,
  pairs,
  config,
  onProgress,
  renderCardFn = renderCardToCanvas
}) {
  if (!directoryHandle) {
    throw new Error('Selecciona una carpeta de fotos antes de generar.');
  }
  if (!templateAsset || !templateAsset.blob || !templateAsset.width || !templateAsset.height) {
    throw new Error('Carga una plantilla PNG 1:1 válida antes de generar.');
  }
  if (!Array.isArray(pairs) || pairs.length === 0) {
    throw new Error('No hay tarjetas válidas para generar.');
  }

  await ensureReadWritePermission(directoryHandle);

  const generadosDir = await directoryHandle.getDirectoryHandle('Generados', { create: true });
  const templateSize = templateAsset.width;
  const canvas = createExportCanvas(templateSize);
  const templateImage = await createImageBitmap(templateAsset.blob);
  const writtenFiles = [];

  try {
    for (let i = 0; i < pairs.length; i++) {
      const pair = pairs[i];
      let photoImage = null;

      try {
        photoImage = await createImageBitmap(pair.photo.file, {
          imageOrientation: 'from-image'
        });

        const showEspecialidad = config?.showEspecialidad !== false;
        const nombreCase = config?.nombreCase || (config?.forceAllCaps ? 'upper' : 'title');
        const especialidadCase = config?.especialidadCase || 'upper';
        const formattedNombre = formatNombre(pair.row.nombre, nombreCase);
        const formattedEspecialidad = showEspecialidad
          ? formatEspecialidad(pair.row.especialidad, especialidadCase)
          : '';
        const formattedFecha = String(config?.fechaText ?? '')
          .trim()
          .toLocaleUpperCase('es-PE');

        const photoKey = pair.photo.key || normalizePhotoKey(pair.photo.name);
        const adjustment =
          (config?.adjustments && Object.hasOwn(config.adjustments, photoKey)
            ? config.adjustments[photoKey]
            : null) || createDefaultAdjustment();

        renderCardFn(
          canvas,
          templateSize,
          { photoImage, templateImage },
          {
            hole: config.hole,
            texts: config.texts,
            adjustment,
            showEspecialidad,
            formattedTexts: {
              nombre: formattedNombre,
              especialidad: formattedEspecialidad,
              fecha: formattedFecha
            }
          },
          { showGuides: false }
        );

        const jpgBlob = await canvasToJpegBlob(canvas, 1.0);
        const filename = buildOutputFilename(pair.correlative, formattedNombre);

        const fileHandle = await generadosDir.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        try {
          await writable.write(jpgBlob);
          await writable.close();
        } catch (writeErr) {
          try {
            await writable.abort();
          } catch {
            // Ignorar error secundario de abort
          }
          throw writeErr;
        }

        writtenFiles.push(filename);
        if (typeof onProgress === 'function') {
          onProgress({
            current: i + 1,
            total: pairs.length,
            filename
          });
        }
      } finally {
        if (photoImage && typeof photoImage.close === 'function') {
          photoImage.close();
        }
      }
    }
  } finally {
    if (templateImage && typeof templateImage.close === 'function') {
      templateImage.close();
    }
  }

  return {
    count: writtenFiles.length,
    outputFolderName: 'Generados',
    files: writtenFiles
  };
}
