/**
 * Persistencia local resiliente en IndexedDB (plantilla PNG), localStorage (ConfigJSON)
 * y serialización/importación portable en .json (sin datos de imagen).
 */

import { createDefaultConfig, validateAndMigrateConfig } from './schema.js';

export const DB_NAME = 'cumple_cip_db';
export const DB_VERSION = 1;
export const ASSET_STORE = 'assets';
export const TEMPLATE_KEY = 'templatePng';
export const CONFIG_STORAGE_KEY = 'cumple_cip_config_v1';

function getLocalStorageSafely() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function getIndexedDbSafely() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.indexedDB) {
      return globalThis.indexedDB;
    }
  } catch {
    return null;
  }
  return null;
}

function formatStorageWarning(action, err) {
  const name = err?.name ? ` (${err.name})` : '';
  const detail = err?.message ? `: ${err.message}` : '';
  return `No se pudo ${action} en el almacenamiento local${name}${detail}.`;
}

function openAssetsDb() {
  return new Promise((resolve, reject) => {
    const idb = getIndexedDbSafely();
    if (!idb || typeof idb.open !== 'function') {
      reject(new Error('IndexedDB no está disponible en este entorno.'));
      return;
    }

    let request;
    try {
      request = idb.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }

    request.onupgradeneeded = () => {
      try {
        const db = request.result;
        if (!db.objectStoreNames.contains(ASSET_STORE)) {
          db.createObjectStore(ASSET_STORE);
        }
      } catch (err) {
        reject(err);
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      reject(request.error || new Error('Error al abrir IndexedDB.'));
    };

    request.onblocked = () => {
      reject(new Error('La base de datos IndexedDB está bloqueada.'));
    };
  });
}

function runIdbTransaction(mode, operation) {
  return openAssetsDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, value) => {
          if (settled) return;
          settled = true;
          try {
            db.close();
          } catch {
            // Ignorar errores al cerrar la conexión
          }
          fn(value);
        };

        try {
          const tx = db.transaction(ASSET_STORE, mode);
          const store = tx.objectStore(ASSET_STORE);
          const req = operation(store);
          let resultValue;

          req.onsuccess = () => {
            resultValue = req.result;
          };
          req.onerror = () => {
            finish(reject, req.error || new Error('Error en operación de IndexedDB.'));
          };

          tx.oncomplete = () => {
            finish(resolve, resultValue);
          };
          tx.onerror = () => {
            finish(reject, tx.error || new Error('Error en transacción de IndexedDB.'));
          };
          tx.onabort = () => {
            finish(reject, tx.error || new Error('Transacción de IndexedDB abortada.'));
          };
        } catch (err) {
          finish(reject, err);
        }
      })
  );
}

/**
 * Guarda la plantilla PNG en IndexedDB (`cumple_cip_db` -> `assets` -> `templatePng`).
 * @param {{ blob: Blob, name: string, width: number, height: number }} asset
 * @returns {Promise<{ ok: true } | { ok: false, warning: string }>}
 */
export async function saveTemplateAsset(asset) {
  try {
    if (
      !asset ||
      !asset.blob ||
      typeof asset.width !== 'number' ||
      typeof asset.height !== 'number'
    ) {
      return {
        ok: false,
        warning: 'Datos inválidos de plantilla PNG; no se guardaron en IndexedDB.'
      };
    }

    const record = {
      blob: asset.blob,
      name: String(asset.name ?? 'plantilla.png'),
      width: asset.width,
      height: asset.height,
      savedAt: Date.now()
    };

    await runIdbTransaction('readwrite', (store) => store.put(record, TEMPLATE_KEY));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      warning: formatStorageWarning('guardar la plantilla PNG', err)
    };
  }
}

/**
 * Carga la última plantilla PNG desde IndexedDB. Devuelve null si no existe o falla el almacenamiento.
 * @returns {Promise<{ blob: Blob, name: string, width: number, height: number } | null>}
 */
export async function loadTemplateAsset() {
  try {
    const record = await runIdbTransaction('readonly', (store) => store.get(TEMPLATE_KEY));
    if (!record || typeof record !== 'object' || !record.blob) {
      return null;
    }
    const width = Number(record.width);
    const height = Number(record.height);
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
      return null;
    }

    return {
      blob: record.blob,
      name: String(record.name ?? 'plantilla.png'),
      width,
      height
    };
  } catch {
    return null;
  }
}

/**
 * Elimina la plantilla PNG guardada en IndexedDB.
 * @returns {Promise<{ ok: true } | { ok: false, warning: string }>}
 */
export async function clearTemplateAsset() {
  try {
    await runIdbTransaction('readwrite', (store) => store.delete(TEMPLATE_KEY));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      warning: formatStorageWarning('limpiar la plantilla PNG', err)
    };
  }
}

/**
 * Guarda la configuración en localStorage (`cumple_cip_config_v1`) sin imágenes embebidas.
 * @param {import('./schema.js').ConfigJSON} config
 * @returns {{ ok: true } | { ok: false, warning: string }}
 */
export function saveConfig(config) {
  try {
    const validation = validateAndMigrateConfig(config);
    if (!validation.ok) {
      return {
        ok: false,
        warning: validation.error
      };
    }

    const storage = getLocalStorageSafely();
    if (!storage || typeof storage.setItem !== 'function') {
      return {
        ok: false,
        warning: 'localStorage no está disponible; la configuración no se guardó en este navegador.'
      };
    }

    storage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(validation.config));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      warning: formatStorageWarning('guardar la configuración', err)
    };
  }
}

/**
 * Carga la configuración desde localStorage con validación/migración y respaldo seguro.
 * @returns {import('./schema.js').ConfigJSON}
 */
export function loadConfig() {
  try {
    const storage = getLocalStorageSafely();
    if (!storage || typeof storage.getItem !== 'function') {
      return createDefaultConfig();
    }

    const rawText = storage.getItem(CONFIG_STORAGE_KEY);
    if (!rawText || typeof rawText !== 'string') {
      return createDefaultConfig();
    }

    const parsed = JSON.parse(rawText);
    const validation = validateAndMigrateConfig(parsed);
    if (!validation.ok) {
      return createDefaultConfig();
    }

    return validation.config;
  } catch {
    return createDefaultConfig();
  }
}

/**
 * Elimina la configuración guardada en localStorage.
 * @returns {{ ok: true } | { ok: false, warning: string }}
 */
export function clearConfig() {
  try {
    const storage = getLocalStorageSafely();
    if (!storage || typeof storage.removeItem !== 'function') {
      return {
        ok: false,
        warning: 'localStorage no está disponible.'
      };
    }
    storage.removeItem(CONFIG_STORAGE_KEY);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      warning: formatStorageWarning('limpiar la configuración', err)
    };
  }
}

/**
 * Serializa ConfigJSON como cadena JSON legible y portable (sin datos de imagen PNG).
 * @param {import('./schema.js').ConfigJSON} config
 * @returns {string}
 */
export function serializePortableConfig(config) {
  const validation = validateAndMigrateConfig(config);
  if (!validation.ok) {
    throw new Error(validation.error);
  }
  return JSON.stringify(validation.config, null, 2);
}

/**
 * Analiza y valida un archivo de configuración portable `.json`.
 * @param {string} jsonText
 * @returns {{ ok: true, config: import('./schema.js').ConfigJSON } | { ok: false, error: string }}
 */
export function parsePortableConfig(jsonText) {
  if (typeof jsonText !== 'string' || jsonText.trim().length === 0) {
    return {
      ok: false,
      error: 'El archivo .json está vacío.'
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return {
      ok: false,
      error: 'El archivo no tiene formato JSON válido.'
    };
  }

  return validateAndMigrateConfig(parsed);
}
