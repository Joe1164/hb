/**
 * Shared schemas, defaults, and config validation for Cumple CIP.
 * Pure ES module with zero DOM dependencies.
 */

export const CONFIG_VERSION = 1;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5.0;
export const DEFAULT_PHOTO_BG_COLOR = '#FFFFFF';

const VALID_HOLE_SHAPES = new Set(['rect', 'rounded', 'circle']);
const VALID_FONT_WEIGHTS = new Set(['normal', 'bold']);
const VALID_FONT_STYLES = new Set(['normal', 'italic']);
export const VALID_TEXT_CASES = new Set(['title', 'upper', 'lower', 'raw']);
const FORBIDDEN_ADJUSTMENT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const FORBIDDEN_PAYLOAD_KEYS = new Set([
  'templateasset',
  'templatepng',
  'pngdata',
  'imagedata',
  'base64',
  'blob',
  'dataurl',
  'templateblob',
  'templateimage',
]);

/**
 * @typedef {Object} HoleConfig
 * @property {number} x
 * @property {number} y
 * @property {number} width
 * @property {number} height
 * @property {'rect'|'rounded'|'circle'} shape
 * @property {number} borderRadius
 *
 * @typedef {'nombre'|'especialidad'|'fecha'} TextLayerId
 *
 * @typedef {Object} TextLayerConfig
 * @property {number} x
 * @property {number} y
 * @property {string} fontFamily
 * @property {number} fontSize
 * @property {'normal'|'bold'} fontWeight
 * @property {'normal'|'italic'} fontStyle
 * @property {string} color
 * @property {number} maxWidth
 * @property {1|2} maxLines
 *
 * @typedef {Object} PhotoAdjustment
 * @property {number} panX
 * @property {number} panY
 * @property {number} zoom
 * @property {string} bgColor
 *
 * @typedef {Object} ConfigJSON
 * @property {1} version
 * @property {HoleConfig} hole
 * @property {{ nombre: TextLayerConfig, especialidad: TextLayerConfig, fecha: TextLayerConfig }} texts
 * @property {string} fechaIso
 * @property {string} fechaText
 * @property {boolean} forceAllCaps
 * @property {'title'|'upper'|'lower'|'raw'} nombreCase
 * @property {'title'|'upper'|'lower'|'raw'} especialidadCase
 * @property {boolean} showEspecialidad
 * @property {Record<string, PhotoAdjustment>} adjustments
 */

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function normalizeFiniteNumber(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return clamp(value, min, max);
}

function normalizeHexColor(value, fallback) {
  if (typeof value !== 'string') {
    return fallback;
  }
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return fallback;
}

function containsEmbeddedImagePayload(root) {
  const visited = new Set();
  const stack = [root];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || current === undefined) {
      continue;
    }

    if (typeof current === 'string') {
      const trimmed = current.trim();
      if (
        /^data:image\//i.test(trimmed) ||
        /^data:application\/octet-stream;base64,/i.test(trimmed) ||
        (trimmed.length > 64 && /^(?:iVBORw0KGgo|\/9j\/)/i.test(trimmed))
      ) {
        return true;
      }
      continue;
    }

    if (typeof current !== 'object') {
      continue;
    }

    if (
      current instanceof ArrayBuffer ||
      ArrayBuffer.isView(current) ||
      (typeof Blob !== 'undefined' && current instanceof Blob)
    ) {
      return true;
    }

    if (visited.has(current)) {
      continue;
    }
    visited.add(current);

    if (Array.isArray(current)) {
      for (const item of current) {
        stack.push(item);
      }
      continue;
    }

    for (const key of Object.keys(current)) {
      if (FORBIDDEN_PAYLOAD_KEYS.has(key.toLowerCase())) {
        return true;
      }
      stack.push(current[key]);
    }
  }

  return false;
}

/**
 * Normalizes a photo background color to `#RRGGBB` uppercase (default `#FFFFFF`).
 * @param {unknown} value
 * @returns {string}
 */
export function normalizePhotoBgColor(value) {
  return normalizeHexColor(value, DEFAULT_PHOTO_BG_COLOR);
}

/**
 * Creates a fresh default photo adjustment.
 * @returns {PhotoAdjustment}
 */
export function createDefaultAdjustment() {
  return { panX: 0, panY: 0, zoom: 1, bgColor: DEFAULT_PHOTO_BG_COLOR };
}

/**
 * Normalizes a photo filename into a lookup key.
 * @param {string} filename
 * @returns {string}
 */
export function normalizePhotoKey(filename) {
  return String(filename ?? '').trim().toLowerCase();
}

/**
 * Creates a fresh default configuration for 1:1 templates.
 * @returns {ConfigJSON}
 */
export function createDefaultConfig() {
  return {
    version: CONFIG_VERSION,
    hole: {
      x: 0.15,
      y: 0.15,
      width: 0.7,
      height: 0.5,
      shape: 'rect',
      borderRadius: 0.08,
    },
    texts: {
      nombre: {
        x: 0.5,
        y: 0.72,
        fontFamily: 'Segoe UI',
        fontSize: 0.044,
        fontWeight: 'bold',
        fontStyle: 'normal',
        color: '#1A365D',
        maxWidth: 0.8,
        maxLines: 1,
      },
      especialidad: {
        x: 0.5,
        y: 0.8,
        fontFamily: 'Segoe UI',
        fontSize: 0.03,
        fontWeight: 'normal',
        fontStyle: 'normal',
        color: '#334155',
        maxWidth: 0.8,
        maxLines: 1,
      },
      fecha: {
        x: 0.5,
        y: 0.88,
        fontFamily: 'Segoe UI',
        fontSize: 0.028,
        fontWeight: 'bold',
        fontStyle: 'normal',
        color: '#B45309',
        maxWidth: 0.8,
        maxLines: 1,
      },
    },
    fechaIso: '',
    fechaText: '10 DE DICIEMBRE',
    forceAllCaps: false,
    nombreCase: 'title',
    especialidadCase: 'upper',
    showEspecialidad: true,
    adjustments: {},
  };
}

function validateTextLayer(rawLayer, defaultLayer) {
  if (!isPlainObject(rawLayer)) {
    return { ...defaultLayer };
  }

  const fontFamily =
    typeof rawLayer.fontFamily === 'string' && rawLayer.fontFamily.trim().length > 0
      ? rawLayer.fontFamily.trim()
      : defaultLayer.fontFamily;

  const fontSize =
    typeof rawLayer.fontSize === 'number' &&
    Number.isFinite(rawLayer.fontSize) &&
    rawLayer.fontSize > 0
      ? clamp(rawLayer.fontSize, 0.005, 0.5)
      : defaultLayer.fontSize;

  const fontWeight = VALID_FONT_WEIGHTS.has(rawLayer.fontWeight)
    ? rawLayer.fontWeight
    : defaultLayer.fontWeight;

  const fontStyle = VALID_FONT_STYLES.has(rawLayer.fontStyle)
    ? rawLayer.fontStyle
    : defaultLayer.fontStyle;

  const maxLines = rawLayer.maxLines === 2 ? 2 : 1;

  return {
    x: normalizeFiniteNumber(rawLayer.x, defaultLayer.x, 0, 1),
    y: normalizeFiniteNumber(rawLayer.y, defaultLayer.y, 0, 1),
    fontFamily,
    fontSize,
    fontWeight,
    fontStyle,
    color: normalizeHexColor(rawLayer.color, defaultLayer.color),
    maxWidth: normalizeFiniteNumber(rawLayer.maxWidth, defaultLayer.maxWidth, 0.05, 1.0),
    maxLines,
  };
}

/**
 * Validates and migrates a raw configuration object into a safe ConfigJSON.
 * @param {unknown} raw
 * @returns {{ ok: true, config: ConfigJSON } | { ok: false, error: string }}
 */
export function validateAndMigrateConfig(raw) {
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      error: 'El archivo de configuración debe ser un objeto JSON válido.',
    };
  }

  if (containsEmbeddedImagePayload(raw)) {
    return {
      ok: false,
      error:
        'La configuración no debe incluir imágenes PNG ni datos binarios o base64 embebidos.',
    };
  }

  if (raw.version !== undefined) {
    if (
      typeof raw.version !== 'number' ||
      !Number.isInteger(raw.version) ||
      raw.version < 1 ||
      raw.version > CONFIG_VERSION
    ) {
      return {
        ok: false,
        error: `Versión de configuración no compatible: ${String(raw.version)}.`,
      };
    }
  }

  const defaults = createDefaultConfig();

  const rawHole = isPlainObject(raw.hole) ? raw.hole : {};
  const holeShape = VALID_HOLE_SHAPES.has(rawHole.shape)
    ? rawHole.shape
    : defaults.hole.shape;

  const hole = {
    x: normalizeFiniteNumber(rawHole.x, defaults.hole.x, 0, 1),
    y: normalizeFiniteNumber(rawHole.y, defaults.hole.y, 0, 1),
    width: normalizeFiniteNumber(rawHole.width, defaults.hole.width, 0.01, 1),
    height: normalizeFiniteNumber(rawHole.height, defaults.hole.height, 0.01, 1),
    shape: holeShape,
    borderRadius: normalizeFiniteNumber(
      rawHole.borderRadius,
      defaults.hole.borderRadius,
      0,
      0.5
    ),
  };

  const rawTexts = isPlainObject(raw.texts) ? raw.texts : {};
  const texts = {
    nombre: validateTextLayer(rawTexts.nombre, defaults.texts.nombre),
    especialidad: validateTextLayer(rawTexts.especialidad, defaults.texts.especialidad),
    fecha: validateTextLayer(rawTexts.fecha, defaults.texts.fecha),
  };

  const fechaIso =
    typeof raw.fechaIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.fechaIso.trim())
      ? raw.fechaIso.trim()
      : '';

  const fechaText =
    typeof raw.fechaText === 'string'
      ? raw.fechaText.trim().toLocaleUpperCase('es-PE')
      : defaults.fechaText;

  const legacyForceAllCaps = Boolean(raw.forceAllCaps);
  const nombreCase = VALID_TEXT_CASES.has(raw.nombreCase)
    ? raw.nombreCase
    : legacyForceAllCaps
      ? 'upper'
      : defaults.nombreCase;
  const especialidadCase = VALID_TEXT_CASES.has(raw.especialidadCase)
    ? raw.especialidadCase
    : defaults.especialidadCase;
  const forceAllCaps = nombreCase === 'upper' && especialidadCase === 'upper';
  const showEspecialidad =
    raw.showEspecialidad === undefined
      ? defaults.showEspecialidad
      : Boolean(raw.showEspecialidad);

  const adjustments = {};
  if (isPlainObject(raw.adjustments)) {
    for (const rawKey of Object.keys(raw.adjustments)) {
      if (!Object.hasOwn(raw.adjustments, rawKey)) {
        continue;
      }
      if (FORBIDDEN_ADJUSTMENT_KEYS.has(rawKey)) {
        continue;
      }

      const normalizedKey = normalizePhotoKey(rawKey);
      if (!normalizedKey || FORBIDDEN_ADJUSTMENT_KEYS.has(normalizedKey)) {
        continue;
      }

      const entry = raw.adjustments[rawKey];
      if (!isPlainObject(entry)) {
        continue;
      }

      const panX = entry.panX === undefined ? 0 : entry.panX;
      const panY = entry.panY === undefined ? 0 : entry.panY;
      const zoom = entry.zoom === undefined ? 1 : entry.zoom;

      if (
        typeof panX !== 'number' ||
        !Number.isFinite(panX) ||
        typeof panY !== 'number' ||
        !Number.isFinite(panY) ||
        typeof zoom !== 'number' ||
        !Number.isFinite(zoom)
      ) {
        continue;
      }

      Object.defineProperty(adjustments, normalizedKey, {
        value: {
          panX,
          panY,
          zoom: clamp(zoom, MIN_ZOOM, MAX_ZOOM),
          bgColor: normalizeHexColor(entry.bgColor, DEFAULT_PHOTO_BG_COLOR),
        },
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }

  return {
    ok: true,
    config: {
      version: CONFIG_VERSION,
      hole,
      texts,
      fechaIso,
      fechaText,
      forceAllCaps,
      nombreCase,
      especialidadCase,
      showEspecialidad,
      adjustments,
    },
  };
}
