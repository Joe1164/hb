/**
 * Punto de entrada principal de Cumple CIP.
 * Coordina estado, persistencia local, validación Excel/fotos, vista previa 1:1 y exportación .jpg.
 */

import {
  MIN_ZOOM,
  MAX_ZOOM,
  DEFAULT_PHOTO_BG_COLOR,
  VALID_TEXT_CASES,
  createDefaultAdjustment,
  createDefaultConfig,
  normalizePhotoBgColor,
  normalizePhotoKey
} from '../state/schema.js';
import {
  loadConfig,
  saveConfig,
  loadTemplateAsset,
  saveTemplateAsset,
  serializePortableConfig,
  parsePortableConfig
} from '../state/storage.js';
import { buildTemplateXlsx, parseXlsx } from '../../lib/xlsx-codec.js';
import { normalizeExcelMatrix, pairPhotosAndRows } from '../domain/pairing.js';
import {
  formatNombre,
  formatEspecialidad,
  formatFechaFromIso,
  formatFechaText
} from '../domain/textFormat.js';
import { clampPanForHole, normalizedHoleToPx } from '../domain/geometry.js';
import { renderCardToCanvas } from '../render/cardRenderer.js';
import { pickPhotoDirectory, generateBatchJpgs } from '../io/fsAccess.js';
import {
  WINDOWS_STANDARD_FONTS,
  detectLocalFonts,
  filterFonts
} from '../io/fontManager.js';
import { createPreviewController } from './previewController.js';

const PNG_MAGIC_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const DEFAULT_PREVIEW_SIZE = 1080;

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (min > max) return min;
  return Math.min(max, Math.max(min, value));
}

function getLocalIsoDateOffset(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const yyyy = String(d.getFullYear()).padStart(4, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

async function hasPngMagicBytes(blob) {
  const headerBuf = await blob.slice(0, 8).arrayBuffer();
  const bytes = new Uint8Array(headerBuf);
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_MAGIC_BYTES[i]) {
      return false;
    }
  }
  return true;
}

function detectPngTransparency(bitmap) {
  const width = bitmap.width;
  const height = bitmap.height;
  if (width <= 0 || height <= 0) return false;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return true;

  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;

  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 255) {
      return true;
    }
  }
  return false;
}

function createPlaceholderTemplateBitmap(size = DEFAULT_PREVIEW_SIZE) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 4;
  ctx.strokeRect(24, 24, size - 48, size - 48);

  ctx.fillStyle = '#475569';
  ctx.font = 'bold 34px "Segoe UI", Tahoma, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Carga una plantilla PNG 1:1', size / 2, size * 0.46);

  ctx.font = '22px "Segoe UI", Tahoma, sans-serif';
  ctx.fillStyle = '#64748b';
  ctx.fillText('Con hueco transparente para la foto', size / 2, size * 0.52);

  return canvas;
}

function initApp() {
  const dom = {
    startupModal: document.getElementById('startup-modal'),
    btnOpenStartup: document.getElementById('btn-open-startup'),
    btnStartupDismiss: document.getElementById('btn-startup-dismiss'),
    btnStartupSkip: document.getElementById('btn-startup-skip'),
    btnStartupContinue: document.getElementById('btn-startup-continue'),
    startupFechaPicker: document.getElementById('startup-fecha-picker'),
    startupFechaText: document.getElementById('startup-fecha-text'),
    startupFechaPreviewPill: document.getElementById('startup-fecha-preview-pill'),
    btnStartupFechaHoy: document.getElementById('btn-startup-fecha-hoy'),
    btnStartupFechaManana: document.getElementById('btn-startup-fecha-manana'),
    startupFechaNotice: document.getElementById('startup-fecha-notice'),
    btnStartupPickFolder: document.getElementById('btn-startup-pick-folder'),
    startupFolderStatus: document.getElementById('startup-folder-status'),
    btnStartupUploadExcel: document.getElementById('btn-startup-upload-excel'),
    btnStartupDownloadExcel: document.getElementById('btn-startup-download-excel'),
    startupExcelStatus: document.getElementById('startup-excel-status'),
    startupValidationBox: document.getElementById('startup-validation-box'),
    startupTemplateHint: document.getElementById('startup-template-hint'),

    btnExportConfig: document.getElementById('btn-export-config'),
    btnImportConfig: document.getElementById('btn-import-config'),
    inputImportConfig: document.getElementById('input-import-config'),
    btnGenerate: document.getElementById('btn-generate'),
    globalNotice: document.getElementById('global-notice'),

    btnLoadTemplate: document.getElementById('btn-load-template'),
    inputTemplatePng: document.getElementById('input-template-png'),
    templateStatus: document.getElementById('template-status'),
    templateAlphaWarning: document.getElementById('template-alpha-warning'),

    btnPickFolder: document.getElementById('btn-pick-folder'),
    folderStatus: document.getElementById('folder-status'),

    btnDownloadExcel: document.getElementById('btn-download-excel'),
    btnUploadExcel: document.getElementById('btn-upload-excel'),
    inputExcelFile: document.getElementById('input-excel-file'),
    excelStatus: document.getElementById('excel-status'),
    validationPanel: document.getElementById('validation-panel'),

    toggleAdjustHole: document.getElementById('toggle-adjust-hole'),
    holeShape: document.getElementById('hole-shape'),
    holeX: document.getElementById('hole-x'),
    holeY: document.getElementById('hole-y'),
    holeWidth: document.getElementById('hole-width'),
    holeHeight: document.getElementById('hole-height'),
    holeRadiusGroup: document.getElementById('hole-radius-group'),
    holeRadiusRange: document.getElementById('hole-radius-range'),
    holeRadius: document.getElementById('hole-radius'),

    activePhotoName: document.getElementById('active-photo-name'),
    photoZoom: document.getElementById('photo-zoom'),
    photoZoomValue: document.getElementById('photo-zoom-value'),
    photoBgColor: document.getElementById('photo-bg-color'),
    photoBgColorHex: document.getElementById('photo-bg-color-hex'),
    btnPhotoEyedropper: document.getElementById('btn-photo-eyedropper'),
    btnPhotoBgWhite: document.getElementById('btn-photo-bg-white'),
    eyedropperHint: document.getElementById('eyedropper-hint'),
    btnResetPhotoAdj: document.getElementById('btn-reset-photo-adj'),

    fechaDatePicker: document.getElementById('fecha-date-picker'),
    fechaTextInput: document.getElementById('fecha-text-input'),
    nombreCaseSelect: document.getElementById('nombre-case-select'),
    especialidadCaseSelect: document.getElementById('especialidad-case-select'),
    especialidadCaseGroup: document.getElementById('especialidad-case-group'),
    toggleShowEspecialidad: document.getElementById('toggle-show-especialidad'),
    especialidadHiddenHint: document.getElementById('especialidad-hidden-hint'),
    textTabButtons: Array.from(document.querySelectorAll('[data-text-tab]')),
    textX: document.getElementById('text-x'),
    textY: document.getElementById('text-y'),
    textFontInput: document.getElementById('text-font-input'),
    btnDetectFonts: document.getElementById('btn-detect-fonts'),
    fontSearchInput: document.getElementById('font-search-input'),
    fontSelectList: document.getElementById('font-select-list'),
    fontStatus: document.getElementById('font-status'),
    textFontSize: document.getElementById('text-font-size'),
    textColor: document.getElementById('text-color'),
    textColorHex: document.getElementById('text-color-hex'),
    textBold: document.getElementById('text-bold'),
    textItalic: document.getElementById('text-italic'),
    textMaxWidth: document.getElementById('text-max-width'),
    textMaxLinesGroup: document.getElementById('text-max-lines-group'),
    textMaxLines: document.getElementById('text-max-lines'),

    modeButtons: Array.from(document.querySelectorAll('[data-mode]')),
    toggleGuides: document.getElementById('toggle-guides'),
    previewCanvas: document.getElementById('preview-canvas'),
    btnPrevPhoto: document.getElementById('btn-prev-photo'),
    photoCounter: document.getElementById('photo-counter'),
    btnNextPhoto: document.getElementById('btn-next-photo'),
    generateStatus: document.getElementById('generate-status')
  };

  if (!dom.previewCanvas) {
    return;
  }

  let initialConfig;
  try {
    initialConfig = loadConfig();
  } catch {
    initialConfig = createDefaultConfig();
  }
  if (typeof initialConfig.showEspecialidad !== 'boolean') {
    initialConfig.showEspecialidad = true;
  }
  if (!VALID_TEXT_CASES.has(initialConfig.nombreCase)) {
    initialConfig.nombreCase = initialConfig.forceAllCaps ? 'upper' : 'title';
  }
  if (!VALID_TEXT_CASES.has(initialConfig.especialidadCase)) {
    initialConfig.especialidadCase = 'upper';
  }

  const placeholderTemplateCanvas = createPlaceholderTemplateBitmap(DEFAULT_PREVIEW_SIZE);

  const state = {
    config: initialConfig,
    templateAsset: null,
    templateBitmap: null,
    directoryHandle: null,
    photos: [],
    rawExcelMatrix: null,
    excelRows: [],
    excelError: '',
    excelFilename: '',
    pairing: pairPhotosAndRows([], []),
    activeIndex: 0,
    activePhotoBitmap: null,
    activePhotoKey: '',
    activeTextId: 'nombre',
    mode: 'photo',
    showGuides: true,
    availableFonts: [...WINDOWS_STANDARD_FONTS],
    isGenerating: false,
    photoLoadSeq: 0
  };

  function showGlobalNotice(message, type = 'info') {
    if (!message) {
      dom.globalNotice.hidden = true;
      dom.globalNotice.textContent = '';
      dom.globalNotice.className = 'global-notice';
      return;
    }
    dom.globalNotice.hidden = false;
    dom.globalNotice.textContent = message;
    dom.globalNotice.className = `global-notice is-${type}`;
  }

  function persistConfig() {
    const result = saveConfig(state.config);
    if (!result.ok && result.warning) {
      showGlobalNotice(result.warning, 'warning');
    }
  }

  function getTemplateSize() {
    return state.templateAsset?.width || DEFAULT_PREVIEW_SIZE;
  }

  function getPreviewItems() {
    if (state.pairing.pairs.length > 0) {
      return state.pairing.pairs.map((pair) => ({
        photo: pair.photo,
        row: pair.row,
        correlative: pair.correlative
      }));
    }
    if (state.photos.length > 0) {
      return state.photos.map((photo, index) => ({
        photo,
        row: {
          nombre: 'Ing. Nombre de Ejemplo',
          especialidad: 'ESPECIALIDAD DE EJEMPLO'
        },
        correlative: String(index + 1).padStart(2, '0')
      }));
    }
    return [];
  }

  function getActivePreviewItem() {
    const items = getPreviewItems();
    if (items.length === 0) return null;
    const safeIdx = clamp(state.activeIndex, 0, items.length - 1);
    return items[safeIdx] || null;
  }

  function getActivePhotoKey() {
    const item = getActivePreviewItem();
    if (!item?.photo) return '';
    return item.photo.key || normalizePhotoKey(item.photo.name);
  }

  function getActiveAdjustment() {
    const key = getActivePhotoKey();
    if (!key) return createDefaultAdjustment();
    if (
      state.config.adjustments &&
      Object.hasOwn(state.config.adjustments, key)
    ) {
      return state.config.adjustments[key];
    }
    return createDefaultAdjustment();
  }

  function setActiveAdjustment(nextAdj) {
    const key = getActivePhotoKey();
    if (!key) return;
    const prev = getActiveAdjustment();
    Object.defineProperty(state.config.adjustments, key, {
      value: {
        panX: Number.isFinite(nextAdj.panX) ? nextAdj.panX : 0,
        panY: Number.isFinite(nextAdj.panY) ? nextAdj.panY : 0,
        zoom: clamp(Number.isFinite(nextAdj.zoom) ? nextAdj.zoom : 1, MIN_ZOOM, MAX_ZOOM),
        bgColor: normalizePhotoBgColor(nextAdj.bgColor ?? prev.bgColor)
      },
      enumerable: true,
      writable: true,
      configurable: true
    });
  }

  function getActivePhotoDimensions() {
    if (!state.activePhotoBitmap) return null;
    return {
      width: state.activePhotoBitmap.width,
      height: state.activePhotoBitmap.height
    };
  }

  function clampActivePhotoAdjustment() {
    const dims = getActivePhotoDimensions();
    const key = getActivePhotoKey();
    if (!dims || !key) return;

    const current = getActiveAdjustment();
    const holePx = normalizedHoleToPx(state.config.hole, getTemplateSize());
    const clamped = clampPanForHole({
      imgWidth: dims.width,
      imgHeight: dims.height,
      holePx,
      zoom: current.zoom,
      panX: current.panX,
      panY: current.panY
    });

    setActiveAdjustment({
      panX: clamped.panX,
      panY: clamped.panY,
      zoom: current.zoom,
      bgColor: current.bgColor
    });
  }

  function closeActivePhotoBitmap() {
    if (state.activePhotoBitmap && typeof state.activePhotoBitmap.close === 'function') {
      try {
        state.activePhotoBitmap.close();
      } catch {
        // Ignorar si ya fue cerrado
      }
    }
    state.activePhotoBitmap = null;
    state.activePhotoKey = '';
  }

  function closeTemplateBitmap() {
    if (state.templateBitmap && typeof state.templateBitmap.close === 'function') {
      try {
        state.templateBitmap.close();
      } catch {
        // Ignorar
      }
    }
    state.templateBitmap = null;
  }

  async function syncActivePhotoBitmap() {
    const item = getActivePreviewItem();
    if (!item?.photo?.file) {
      state.photoLoadSeq++;
      closeActivePhotoBitmap();
      syncPhotoAdjustmentControls();
      renderPreview();
      return;
    }

    const key = item.photo.key || normalizePhotoKey(item.photo.name);
    syncPhotoAdjustmentControls();
    if (state.activePhotoBitmap && state.activePhotoKey === key) {
      renderPreview();
      return;
    }

    const seq = ++state.photoLoadSeq;
    try {
      const bitmap = await createImageBitmap(item.photo.file, {
        imageOrientation: 'from-image'
      });

      if (seq !== state.photoLoadSeq) {
        if (typeof bitmap.close === 'function') bitmap.close();
        return;
      }

      closeActivePhotoBitmap();
      state.activePhotoBitmap = bitmap;
      state.activePhotoKey = key;
      clampActivePhotoAdjustment();
      syncPhotoAdjustmentControls();
      renderPreview();
    } catch {
      if (seq === state.photoLoadSeq) {
        closeActivePhotoBitmap();
        syncPhotoAdjustmentControls();
        renderPreview();
      }
    }
  }

  function renderPreview(overrideShowGuides = null) {
    const size = getTemplateSize();
    const activeItem = getActivePreviewItem();

    const showEspecialidad = state.config.showEspecialidad !== false;
    const nombreCase = state.config.nombreCase || (state.config.forceAllCaps ? 'upper' : 'title');
    const especialidadCase = state.config.especialidadCase || 'upper';
    const rawNombre = activeItem?.row?.nombre ?? 'Ing. Nombre de Ejemplo';
    const rawEspecialidad = activeItem?.row?.especialidad ?? 'ESPECIALIDAD DE EJEMPLO';
    const formattedNombre = formatNombre(rawNombre, nombreCase);
    const formattedEspecialidad = showEspecialidad
      ? formatEspecialidad(rawEspecialidad, especialidadCase)
      : '';
    const formattedFecha = formatFechaText(state.config.fechaText);

    const templateImage = state.templateBitmap || placeholderTemplateCanvas;
    const effectiveShowGuides =
      typeof overrideShowGuides === 'boolean' ? overrideShowGuides : state.showGuides;

    renderCardToCanvas(
      dom.previewCanvas,
      size,
      {
        photoImage: state.activePhotoBitmap,
        templateImage
      },
      {
        hole: state.config.hole,
        texts: state.config.texts,
        adjustment: getActiveAdjustment(),
        showEspecialidad,
        formattedTexts: {
          nombre: formattedNombre,
          especialidad: formattedEspecialidad,
          fecha: formattedFecha
        }
      },
      {
        showGuides: effectiveShowGuides,
        activeTextId: state.mode === 'text' ? state.activeTextId : null,
        activeHoleGuide: state.mode === 'hole'
      }
    );
  }

  function syncHoleControls() {
    const size = getTemplateSize();
    const h = state.config.hole;

    dom.holeShape.value = h.shape;
    dom.holeX.value = String(Math.round(h.x * size));
    dom.holeY.value = String(Math.round(h.y * size));
    dom.holeWidth.value = String(Math.round(h.width * size));
    dom.holeHeight.value = String(Math.round(h.height * size));

    const radiusPct = Math.round((h.borderRadius ?? 0.08) * 100);
    dom.holeRadiusRange.value = String(radiusPct);
    dom.holeRadius.value = String(radiusPct);

    const isRounded = h.shape === 'rounded';
    dom.holeRadiusGroup.style.display = isRounded ? 'flex' : 'none';
    dom.holeRadiusRange.disabled = !isRounded;
    dom.holeRadius.disabled = !isRounded;
  }

  function syncPhotoAdjustmentControls() {
    const item = getActivePreviewItem();
    const adj = getActiveAdjustment();
    const hasPhoto = Boolean(item?.photo);
    const bgHex = normalizePhotoBgColor(adj.bgColor);

    dom.photoZoom.min = String(MIN_ZOOM);
    dom.photoZoom.max = String(MAX_ZOOM);
    dom.photoZoom.value = String(clamp(adj.zoom ?? 1, MIN_ZOOM, MAX_ZOOM));
    dom.photoZoomValue.textContent = `${Number(dom.photoZoom.value).toFixed(2)}x`;
    dom.photoZoom.disabled = !hasPhoto;
    if (dom.photoBgColor) {
      dom.photoBgColor.value = bgHex;
      dom.photoBgColor.disabled = !hasPhoto;
    }
    if (dom.photoBgColorHex) {
      dom.photoBgColorHex.textContent = bgHex;
    }
    if (dom.btnPhotoEyedropper) {
      dom.btnPhotoEyedropper.disabled = !hasPhoto;
      dom.btnPhotoEyedropper.classList.toggle('is-active', state.mode === 'eyedropper');
    }
    if (dom.btnPhotoBgWhite) {
      dom.btnPhotoBgWhite.disabled = !hasPhoto || bgHex === DEFAULT_PHOTO_BG_COLOR;
    }
    if (dom.eyedropperHint) {
      dom.eyedropperHint.hidden = state.mode !== 'eyedropper';
    }
    dom.btnResetPhotoAdj.disabled = !hasPhoto;

    if (item?.photo) {
      const nombreCase = state.config.nombreCase || (state.config.forceAllCaps ? 'upper' : 'title');
      const displayLabel = item.row?.nombre
        ? `${item.photo.name} — ${formatNombre(item.row.nombre, nombreCase)}`
        : item.photo.name;
      dom.activePhotoName.textContent = `Foto activa: ${displayLabel}`;
    } else {
      dom.activePhotoName.textContent = 'Sin foto activa seleccionada.';
    }
  }

  function syncFontList() {
    const query = dom.fontSearchInput.value || '';
    const filtered = filterFonts(state.availableFonts, query);
    const currentFamily = state.config.texts[state.activeTextId]?.fontFamily || 'Segoe UI';

    dom.fontSelectList.innerHTML = '';
    for (const fontName of filtered) {
      const option = document.createElement('option');
      option.value = fontName;
      option.textContent = fontName;
      if (fontName.toLowerCase() === currentFamily.toLowerCase()) {
        option.selected = true;
      }
      dom.fontSelectList.appendChild(option);
    }
  }

  function syncTextControls() {
    const size = getTemplateSize();
    const showEspecialidad = state.config.showEspecialidad !== false;
    if (!showEspecialidad && state.activeTextId === 'especialidad') {
      state.activeTextId = 'nombre';
    }
    const layer = state.config.texts[state.activeTextId];

    dom.fechaDatePicker.value = state.config.fechaIso || '';
    dom.fechaTextInput.value = state.config.fechaText || '';
    if (dom.nombreCaseSelect) {
      dom.nombreCaseSelect.value = VALID_TEXT_CASES.has(state.config.nombreCase)
        ? state.config.nombreCase
        : 'title';
    }
    if (dom.especialidadCaseSelect) {
      dom.especialidadCaseSelect.value = VALID_TEXT_CASES.has(state.config.especialidadCase)
        ? state.config.especialidadCase
        : 'upper';
      dom.especialidadCaseSelect.disabled = !showEspecialidad;
    }
    if (dom.especialidadCaseGroup) {
      dom.especialidadCaseGroup.style.opacity = showEspecialidad ? '1' : '0.55';
    }
    if (dom.toggleShowEspecialidad) {
      dom.toggleShowEspecialidad.checked = showEspecialidad;
    }
    if (dom.especialidadHiddenHint) {
      dom.especialidadHiddenHint.hidden = showEspecialidad;
    }

    for (const btn of dom.textTabButtons) {
      const isEspecialidadTab = btn.dataset.textTab === 'especialidad';
      const isDisabled = isEspecialidadTab && !showEspecialidad;
      btn.disabled = isDisabled;
      btn.classList.toggle('is-muted', isDisabled);
      btn.title = isDisabled ? 'Especialidad desactivada en todas las tarjetas' : '';

      const isActive = btn.dataset.textTab === state.activeTextId;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    }

    dom.textX.value = String(Math.round(layer.x * size));
    dom.textY.value = String(Math.round(layer.y * size));
    dom.textFontInput.value = layer.fontFamily || 'Segoe UI';
    dom.textFontSize.value = String(Math.max(8, Math.round(layer.fontSize * size)));
    dom.textColor.value = layer.color || '#1A365D';
    dom.textColorHex.textContent = (layer.color || '#1A365D').toUpperCase();
    dom.textBold.checked = layer.fontWeight === 'bold';
    dom.textItalic.checked = layer.fontStyle === 'italic';
    dom.textMaxWidth.value = String(Math.max(40, Math.round(layer.maxWidth * size)));

    const isFecha = state.activeTextId === 'fecha';
    dom.textMaxLines.value = isFecha ? '1' : String(layer.maxLines === 2 ? 2 : 1);
    dom.textMaxLines.disabled = isFecha;
    dom.textMaxLinesGroup.style.opacity = isFecha ? '0.55' : '1';

    syncFontList();
    syncStartupFechaControls();
  }

  function syncStartupFechaControls(activeInputEl = null) {
    const hoyIso = getLocalIsoDateOffset(0);
    const mananaIso = getLocalIsoDateOffset(1);
    const hoyFormatted = formatFechaFromIso(hoyIso);
    const mananaFormatted = formatFechaFromIso(mananaIso);
    const currentText = formatFechaText(state.config.fechaText);

    if (dom.btnStartupFechaHoy && hoyFormatted) {
      dom.btnStartupFechaHoy.textContent = `Hoy (${hoyFormatted})`;
    }
    if (dom.btnStartupFechaManana && mananaFormatted) {
      dom.btnStartupFechaManana.textContent = `Mañana (${mananaFormatted})`;
    }
    if (dom.startupFechaPicker && activeInputEl !== dom.startupFechaPicker) {
      dom.startupFechaPicker.value = state.config.fechaIso || '';
    }
    if (dom.startupFechaText && activeInputEl !== dom.startupFechaText) {
      dom.startupFechaText.value = state.config.fechaText || '';
    }
    if (dom.startupFechaPreviewPill) {
      dom.startupFechaPreviewPill.textContent = currentText || 'SIN FECHA';
    }
    if (dom.startupFechaNotice) {
      if (!currentText) {
        dom.startupFechaNotice.textContent = 'Escribe o selecciona una fecha para las tarjetas.';
        dom.startupFechaNotice.className = 'status-text is-error';
      } else if (currentText === hoyFormatted) {
        dom.startupFechaNotice.textContent = '✓ Configurada con la fecha de hoy.';
        dom.startupFechaNotice.className = 'status-text is-success';
      } else if (currentText === mananaFormatted) {
        dom.startupFechaNotice.textContent = '✓ Configurada con la fecha de mañana.';
        dom.startupFechaNotice.className = 'status-text is-info';
      } else {
        dom.startupFechaNotice.textContent = 'Verifica que esta fecha sea la del lote actual.';
        dom.startupFechaNotice.className = 'status-text is-warning';
      }
    }
  }

  function syncStartupStatusControls() {
    if (dom.startupFolderStatus && dom.folderStatus) {
      dom.startupFolderStatus.textContent = dom.folderStatus.textContent;
      dom.startupFolderStatus.className = dom.folderStatus.className;
    }
    if (dom.startupExcelStatus && dom.excelStatus) {
      dom.startupExcelStatus.textContent = dom.excelStatus.textContent;
      dom.startupExcelStatus.className = dom.excelStatus.className;
    }
    if (dom.startupValidationBox && dom.validationPanel) {
      dom.startupValidationBox.className = dom.validationPanel.className;
      dom.startupValidationBox.innerHTML = dom.validationPanel.innerHTML;
    }
    if (dom.startupTemplateHint) {
      if (state.templateAsset && state.templateBitmap) {
        dom.startupTemplateHint.textContent = `✓ Plantilla PNG lista: ${state.templateAsset.name} (${state.templateAsset.width}×${state.templateAsset.height} px)`;
        dom.startupTemplateHint.className = 'status-text is-success';
      } else {
        dom.startupTemplateHint.textContent =
          'Sin plantilla PNG cargada aún (podrás cargarla al entrar en Configuraciones).';
        dom.startupTemplateHint.className = 'status-text';
      }
    }
  }

  function openStartupModal() {
    if (!dom.startupModal) return;
    syncStartupFechaControls();
    syncStartupStatusControls();
    dom.startupModal.hidden = false;
  }

  function closeStartupModal() {
    if (!dom.startupModal) return;
    dom.startupModal.hidden = true;
  }

  function syncModeControls() {
    for (const btn of dom.modeButtons) {
      btn.classList.toggle('active', btn.dataset.mode === state.mode);
    }
    dom.toggleAdjustHole.checked = state.mode === 'hole';
    dom.toggleGuides.checked = state.showGuides;
    if (dom.btnPhotoEyedropper) {
      dom.btnPhotoEyedropper.classList.toggle('is-active', state.mode === 'eyedropper');
    }
    if (dom.eyedropperHint) {
      dom.eyedropperHint.hidden = state.mode !== 'eyedropper';
    }
  }

  function syncNavigationControls() {
    const items = getPreviewItems();
    const total = items.length;
    if (total === 0) {
      state.activeIndex = 0;
      dom.photoCounter.textContent = 'Foto 0 de 0';
      dom.btnPrevPhoto.disabled = true;
      dom.btnNextPhoto.disabled = true;
      return;
    }

    state.activeIndex = clamp(state.activeIndex, 0, total - 1);
    dom.photoCounter.textContent = `Foto ${state.activeIndex + 1} de ${total}`;
    dom.btnPrevPhoto.disabled = state.activeIndex <= 0;
    dom.btnNextPhoto.disabled = state.activeIndex >= total - 1;
  }

  function updateValidationAndGenerateButton() {
    const hasTemplate = Boolean(state.templateAsset && state.templateBitmap);
    const hasFolder = Boolean(state.directoryHandle);
    const hasPhotos = state.photos.length > 0;
    const hasExcel = state.excelRows.length > 0 && !state.excelError;

    state.pairing = pairPhotosAndRows(state.photos, state.excelError ? [] : state.excelRows);

    const panel = dom.validationPanel;
    panel.innerHTML = '';

    if (state.excelError) {
      panel.className = 'validation-panel validation-error';
      const title = document.createElement('div');
      title.className = 'validation-summary';
      title.textContent = 'Error en el archivo Excel';
      const detail = document.createElement('p');
      detail.className = 'validation-detail';
      detail.textContent = state.excelError;
      panel.append(title, detail);
    } else if (!hasFolder && !hasExcel) {
      panel.className = 'validation-panel validation-pending';
      const title = document.createElement('div');
      title.className = 'validation-summary';
      title.textContent = 'Pendiente de archivos';
      const detail = document.createElement('p');
      detail.className = 'validation-detail';
      detail.textContent =
        'Selecciona la carpeta de fotos y sube el archivo Excel (.xlsx) para validar el emparejamiento.';
      panel.append(title, detail);
    } else if (!hasPhotos || !hasExcel) {
      panel.className = 'validation-panel validation-error';
      const title = document.createElement('div');
      title.className = 'validation-summary';
      title.textContent = 'Faltan datos para emparejar';
      const list = document.createElement('ul');
      list.className = 'validation-list';
      for (const err of state.pairing.errors) {
        const li = document.createElement('li');
        li.textContent = err;
        list.appendChild(li);
      }
      panel.append(title, list);
    } else if (!state.pairing.isValid) {
      panel.className = 'validation-panel validation-error';
      const title = document.createElement('div');
      title.className = 'validation-summary';
      title.textContent = `Discrepancia detectada (${state.photos.length} fotos vs ${state.excelRows.length} filas Excel)`;
      const list = document.createElement('ul');
      list.className = 'validation-list';
      for (const err of state.pairing.errors) {
        const li = document.createElement('li');
        li.textContent = err;
        list.appendChild(li);
      }
      panel.append(title, list);
    } else {
      panel.className = 'validation-panel validation-valid';
      const title = document.createElement('div');
      title.className = 'validation-summary';
      title.textContent = `Emparejamiento válido: ${state.pairing.pairs.length} tarjetas listas`;
      const detail = document.createElement('p');
      detail.className = 'validation-detail';
      detail.textContent = 'Emparejado exactamente por número de DNI.';
      panel.append(title, detail);

      if (!hasTemplate) {
        const note = document.createElement('p');
        note.className = 'validation-detail';
        note.style.marginTop = '4px';
        note.textContent = 'Falta cargar la plantilla PNG 1:1 para habilitar Generar.';
        panel.appendChild(note);
      }
    }

    const canGenerate =
      hasTemplate &&
      hasFolder &&
      !state.excelError &&
      state.pairing.isValid &&
      !state.isGenerating;

    dom.btnGenerate.disabled = !canGenerate;
    syncNavigationControls();
    syncStartupStatusControls();
  }

  function setMode(nextMode) {
    if (
      nextMode !== 'photo' &&
      nextMode !== 'text' &&
      nextMode !== 'hole' &&
      nextMode !== 'eyedropper'
    ) {
      return;
    }
    state.mode = nextMode;
    syncModeControls();
    renderPreview();
  }

  async function applyTemplateBlob(blob, name, { persist = true } = {}) {
    let isPng = false;
    try {
      isPng = await hasPngMagicBytes(blob);
    } catch {
      isPng = false;
    }

    if (!isPng) {
      throw new Error(
        'El archivo seleccionado no es un PNG válido (cabecera PNG inválida). Se conservó la plantilla anterior.'
      );
    }

    let bitmap = null;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      throw new Error(
        'No se pudo decodificar la imagen PNG (archivo corrupto o formato incompatible). Se conservó la plantilla anterior.'
      );
    }

    if (!bitmap.width || !bitmap.height || bitmap.width !== bitmap.height) {
      const dims = `${bitmap.width}×${bitmap.height}`;
      if (typeof bitmap.close === 'function') {
        bitmap.close();
      }
      throw new Error(
        `La plantilla PNG debe ser estrictamente cuadrada 1:1 (recibido: ${dims} px). Se conservó la plantilla anterior.`
      );
    }

    const hasAlpha = detectPngTransparency(bitmap);

    closeTemplateBitmap();
    state.templateBitmap = bitmap;
    state.templateAsset = {
      blob,
      name: String(name || 'plantilla.png'),
      width: bitmap.width,
      height: bitmap.height
    };

    dom.templateStatus.textContent = `Plantilla activa: ${state.templateAsset.name} (${bitmap.width}×${bitmap.height} px)`;
    dom.templateStatus.className = 'status-text is-success';

    if (!hasAlpha) {
      dom.templateAlphaWarning.hidden = false;
      dom.templateAlphaWarning.textContent =
        'Advertencia: la plantilla PNG no tiene píxeles transparentes (hueco). La foto podría quedar oculta detrás de la plantilla.';
    } else {
      dom.templateAlphaWarning.hidden = true;
      dom.templateAlphaWarning.textContent = '';
    }

    if (persist) {
      const saveResult = await saveTemplateAsset(state.templateAsset);
      if (!saveResult.ok && saveResult.warning) {
        showGlobalNotice(saveResult.warning, 'warning');
      }
    }

    clampActivePhotoAdjustment();
    syncHoleControls();
    syncTextControls();
    syncPhotoAdjustmentControls();
    updateValidationAndGenerateButton();
    renderPreview();
  }

  // Controlador interactivo de vista previa
  createPreviewController({
    canvas: dom.previewCanvas,
    getState: () => ({
      mode: state.mode,
      templateSize: getTemplateSize(),
      hole: state.config.hole,
      activePhotoDimensions: getActivePhotoDimensions(),
      activeAdjustment: getActiveAdjustment()
    }),
    onPhotoPanZoom: (adj, { commit }) => {
      setActiveAdjustment(adj);
      syncPhotoAdjustmentControls();
      renderPreview();
      if (commit) {
        persistConfig();
      }
    },
    onTextPosition: (pos, { commit }) => {
      const layer = state.config.texts[state.activeTextId];
      layer.x = clamp(pos.x, 0, 1);
      layer.y = clamp(pos.y, 0, 1);
      syncTextControls();
      renderPreview();
      if (commit) {
        persistConfig();
      }
    },
    onHoleChange: (holePatch, { commit }) => {
      state.config.hole.x = clamp(holePatch.x, 0, 1);
      state.config.hole.y = clamp(holePatch.y, 0, 1);
      state.config.hole.width = clamp(holePatch.width, 0.05, 1);
      state.config.hole.height = clamp(holePatch.height, 0.05, 1);
      clampActivePhotoAdjustment();
      syncHoleControls();
      renderPreview();
      if (commit) {
        persistConfig();
      }
    },
    onEyedropperPick: ({ px, py }) => {
      if (!getActivePhotoKey()) {
        setMode('photo');
        return;
      }
      renderPreview(false);
      const ctx = dom.previewCanvas.getContext('2d');
      if (ctx) {
        const safeX = clamp(Math.round(px), 0, Math.max(0, dom.previewCanvas.width - 1));
        const safeY = clamp(Math.round(py), 0, Math.max(0, dom.previewCanvas.height - 1));
        const pixel = ctx.getImageData(safeX, safeY, 1, 1).data;
        const toHex = (n) => Number(n || 0).toString(16).padStart(2, '0').toUpperCase();
        const pickedHex = `#${toHex(pixel[0])}${toHex(pixel[1])}${toHex(pixel[2])}`;
        const current = getActiveAdjustment();
        setActiveAdjustment({
          ...current,
          bgColor: pickedHex
        });
        persistConfig();
      }
      state.mode = 'photo';
      syncModeControls();
      syncPhotoAdjustmentControls();
      renderPreview();
    }
  });

  // --- Eventos UI: Archivos y Validación (R1) ---
  dom.btnLoadTemplate.addEventListener('click', () => {
    dom.inputTemplatePng.value = '';
    dom.inputTemplatePng.click();
  });

  dom.inputTemplatePng.addEventListener('change', async () => {
    const file = dom.inputTemplatePng.files?.[0];
    if (!file) return;
    try {
      await applyTemplateBlob(file, file.name, { persist: true });
      showGlobalNotice('', 'info');
    } catch (err) {
      dom.templateStatus.textContent = err?.message || 'Plantilla PNG inválida.';
      dom.templateStatus.className = 'status-text is-error';
      showGlobalNotice(err?.message || 'Error al cargar la plantilla PNG.', 'error');
    }
  });

  async function handlePickPhotoFolder() {
    try {
      const result = await pickPhotoDirectory();
      if (!result) return;

      state.directoryHandle = result.directoryHandle;
      state.photos = result.photos;
      state.activeIndex = 0;

      const folderLabel = result.directoryHandle?.name || 'Carpeta seleccionada';
      dom.folderStatus.textContent = `${folderLabel}: ${result.photos.length} foto(s) detectada(s).`;
      dom.folderStatus.className = result.photos.length > 0 ? 'status-text is-success' : 'status-text is-error';

      updateValidationAndGenerateButton();
      await syncActivePhotoBitmap();
      showGlobalNotice('', 'info');
    } catch (err) {
      const msg = err?.message || 'No se pudo abrir la carpeta de fotos.';
      dom.folderStatus.textContent = msg;
      dom.folderStatus.className = 'status-text is-error';
      syncStartupStatusControls();
      showGlobalNotice(msg, 'error');
    }
  }

  dom.btnPickFolder.addEventListener('click', handlePickPhotoFolder);
  if (dom.btnStartupPickFolder) {
    dom.btnStartupPickFolder.addEventListener('click', handlePickPhotoFolder);
  }

  async function handleDownloadExcelTemplate() {
    try {
      const bytes = await buildTemplateXlsx({
        headers: ['DNI', 'NOMBRE', 'ESPECIALIDAD'],
        rows: [],
        sheetName: 'Cumpleanos'
      });
      const blob = new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
      triggerBlobDownload(blob, 'Plantilla_Cumple_CIP.xlsx');
      dom.generateStatus.textContent = 'Plantilla Excel descargada: Plantilla_Cumple_CIP.xlsx';
      dom.generateStatus.className = 'generate-status is-success';
    } catch (err) {
      showGlobalNotice(err?.message || 'No se pudo generar la plantilla Excel.', 'error');
    }
  }

  dom.btnDownloadExcel.addEventListener('click', handleDownloadExcelTemplate);
  if (dom.btnStartupDownloadExcel) {
    dom.btnStartupDownloadExcel.addEventListener('click', handleDownloadExcelTemplate);
  }

  function triggerExcelUploadDialog() {
    dom.inputExcelFile.value = '';
    dom.inputExcelFile.click();
  }

  dom.btnUploadExcel.addEventListener('click', triggerExcelUploadDialog);
  if (dom.btnStartupUploadExcel) {
    dom.btnStartupUploadExcel.addEventListener('click', triggerExcelUploadDialog);
  }

  function revalidateLoadedExcelMatrix() {
    if (!state.rawExcelMatrix) {
      return;
    }
    const normalized = normalizeExcelMatrix(state.rawExcelMatrix, {
      requireEspecialidad: state.config.showEspecialidad !== false
    });
    if (!normalized.ok) {
      state.excelRows = [];
      state.excelError = normalized.error;
      dom.excelStatus.textContent = `${state.excelFilename}: ${normalized.error}`;
      dom.excelStatus.className = 'status-text is-error';
    } else {
      state.excelRows = normalized.rows;
      state.excelError = '';
      dom.excelStatus.textContent = `${state.excelFilename}: ${normalized.rows.length} fila(s) válidas.`;
      dom.excelStatus.className = 'status-text is-success';
    }
  }

  dom.inputExcelFile.addEventListener('change', async () => {
    const file = dom.inputExcelFile.files?.[0];
    if (!file) return;

    try {
      const buffer = await file.arrayBuffer();
      const parsed = await parseXlsx(buffer);
      state.rawExcelMatrix = parsed.rows;
      state.excelFilename = file.name;
      state.activeIndex = 0;
      revalidateLoadedExcelMatrix();

      updateValidationAndGenerateButton();
      await syncActivePhotoBitmap();
    } catch (err) {
      const msg = err?.message || 'No se pudo leer el archivo Excel (.xlsx).';
      state.rawExcelMatrix = null;
      state.excelRows = [];
      state.excelError = msg;
      state.excelFilename = file.name;
      dom.excelStatus.textContent = `${file.name}: ${msg}`;
      dom.excelStatus.className = 'status-text is-error';
      updateValidationAndGenerateButton();
      await syncActivePhotoBitmap();
    }
  });

  // --- Eventos UI: Cuadro de Foto / Hueco (R2) ---
  dom.toggleAdjustHole.addEventListener('change', () => {
    setMode(dom.toggleAdjustHole.checked ? 'hole' : 'photo');
  });

  dom.holeShape.addEventListener('change', () => {
    const val = dom.holeShape.value;
    if (val === 'rect' || val === 'rounded' || val === 'circle') {
      state.config.hole.shape = val;
      syncHoleControls();
      persistConfig();
      renderPreview();
    }
  });

  function updateHoleFromPxInputs() {
    const size = getTemplateSize();
    const xPx = Number(dom.holeX.value);
    const yPx = Number(dom.holeY.value);
    const wPx = Number(dom.holeWidth.value);
    const hPx = Number(dom.holeHeight.value);

    if (dom.holeX.value !== '' && Number.isFinite(xPx)) state.config.hole.x = clamp(xPx / size, 0, 1);
    if (dom.holeY.value !== '' && Number.isFinite(yPx)) state.config.hole.y = clamp(yPx / size, 0, 1);
    if (dom.holeWidth.value !== '' && Number.isFinite(wPx)) state.config.hole.width = clamp(wPx / size, 0.05, 1);
    if (dom.holeHeight.value !== '' && Number.isFinite(hPx)) state.config.hole.height = clamp(hPx / size, 0.05, 1);

    clampActivePhotoAdjustment();
    syncPhotoAdjustmentControls();
    persistConfig();
    renderPreview();
  }

  for (const el of [dom.holeX, dom.holeY, dom.holeWidth, dom.holeHeight]) {
    el.addEventListener('input', updateHoleFromPxInputs);
    el.addEventListener('change', () => {
      updateHoleFromPxInputs();
      syncHoleControls();
    });
  }

  function updateHoleRadius(rawPercent) {
    const pct = clamp(Number(rawPercent), 0, 50);
    state.config.hole.borderRadius = pct / 100;
    dom.holeRadiusRange.value = String(Math.round(pct));
    dom.holeRadius.value = String(Math.round(pct));
    persistConfig();
    renderPreview();
  }

  dom.holeRadiusRange.addEventListener('input', () => {
    updateHoleRadius(dom.holeRadiusRange.value);
  });

  dom.holeRadius.addEventListener('input', () => {
    if (dom.holeRadius.value === '') return;
    updateHoleRadius(dom.holeRadius.value);
  });

  // --- Eventos UI: Encuadre de Foto Activa (R2) ---
  dom.photoZoom.addEventListener('input', () => {
    const dims = getActivePhotoDimensions();
    const nextZoom = clamp(Number(dom.photoZoom.value), MIN_ZOOM, MAX_ZOOM);
    const current = getActiveAdjustment();

    if (dims) {
      const holePx = normalizedHoleToPx(state.config.hole, getTemplateSize());
      const clamped = clampPanForHole({
        imgWidth: dims.width,
        imgHeight: dims.height,
        holePx,
        zoom: nextZoom,
        panX: current.panX,
        panY: current.panY
      });
      setActiveAdjustment({
        panX: clamped.panX,
        panY: clamped.panY,
        zoom: nextZoom,
        bgColor: current.bgColor
      });
    } else {
      setActiveAdjustment({
        panX: current.panX,
        panY: current.panY,
        zoom: nextZoom,
        bgColor: current.bgColor
      });
    }

    dom.photoZoomValue.textContent = `${nextZoom.toFixed(2)}x`;
    persistConfig();
    renderPreview();
  });

  function applyActivePhotoBgColor(hexColor) {
    if (!getActivePhotoKey()) return;
    const normalized = normalizePhotoBgColor(hexColor);
    const current = getActiveAdjustment();
    setActiveAdjustment({
      ...current,
      bgColor: normalized
    });
    syncPhotoAdjustmentControls();
    persistConfig();
    renderPreview();
  }

  if (dom.photoBgColor) {
    dom.photoBgColor.addEventListener('input', () => {
      applyActivePhotoBgColor(dom.photoBgColor.value);
    });
  }

  if (dom.btnPhotoBgWhite) {
    dom.btnPhotoBgWhite.addEventListener('click', () => {
      if (state.mode === 'eyedropper') {
        state.mode = 'photo';
        syncModeControls();
      }
      applyActivePhotoBgColor(DEFAULT_PHOTO_BG_COLOR);
    });
  }

  if (dom.btnPhotoEyedropper) {
    dom.btnPhotoEyedropper.addEventListener('click', async () => {
      if (!getActivePhotoKey()) return;

      const canUseNativeEyeDropper =
        typeof window.EyeDropper === 'function' &&
        !window.__cumpleCipForceCanvasEyedropper;

      if (canUseNativeEyeDropper) {
        if (state.mode === 'eyedropper') {
          state.mode = 'photo';
          syncModeControls();
        }
        renderPreview(false);
        try {
          const eyeDropper = new window.EyeDropper();
          const result = await eyeDropper.open();
          if (result?.sRGBHex) {
            applyActivePhotoBgColor(result.sRGBHex);
            return;
          }
        } catch (err) {
          if (err?.name !== 'AbortError') {
            setMode('eyedropper');
            return;
          }
        } finally {
          renderPreview();
        }
        return;
      }

      setMode(state.mode === 'eyedropper' ? 'photo' : 'eyedropper');
    });
  }

  dom.btnResetPhotoAdj.addEventListener('click', () => {
    if (state.mode === 'eyedropper') {
      state.mode = 'photo';
      syncModeControls();
    }
    setActiveAdjustment(createDefaultAdjustment());
    syncPhotoAdjustmentControls();
    persistConfig();
    renderPreview();
  });

  // --- Eventos UI: Textos, Tipografías y Fecha (R3 + Ventana Inicial) ---
  function applyFechaIsoSelection(iso) {
    const cleanIso = iso || '';
    state.config.fechaIso = cleanIso;
    if (cleanIso) {
      const formatted = formatFechaFromIso(cleanIso);
      if (formatted) {
        state.config.fechaText = formatted;
      }
    }
    dom.fechaDatePicker.value = state.config.fechaIso;
    dom.fechaTextInput.value = state.config.fechaText || '';
    syncStartupFechaControls();
    persistConfig();
    renderPreview();
  }

  function applyFechaManualInput(rawValue, sourceEl) {
    const formatted = formatFechaText(rawValue);
    state.config.fechaText = formatted;
    state.config.fechaIso = '';
    dom.fechaDatePicker.value = '';
    if (sourceEl !== dom.fechaTextInput) {
      dom.fechaTextInput.value = formatted;
    }
    syncStartupFechaControls(sourceEl);
    persistConfig();
    renderPreview();
  }

  dom.fechaDatePicker.addEventListener('change', () => {
    applyFechaIsoSelection(dom.fechaDatePicker.value);
  });

  dom.fechaTextInput.addEventListener('input', () => {
    applyFechaManualInput(dom.fechaTextInput.value, dom.fechaTextInput);
  });

  dom.fechaTextInput.addEventListener('blur', () => {
    dom.fechaTextInput.value = state.config.fechaText || '';
    syncStartupFechaControls();
  });

  if (dom.startupFechaPicker) {
    dom.startupFechaPicker.addEventListener('change', () => {
      applyFechaIsoSelection(dom.startupFechaPicker.value);
    });
  }

  if (dom.startupFechaText) {
    dom.startupFechaText.addEventListener('input', () => {
      applyFechaManualInput(dom.startupFechaText.value, dom.startupFechaText);
    });
    dom.startupFechaText.addEventListener('blur', () => {
      dom.startupFechaText.value = state.config.fechaText || '';
      syncStartupFechaControls();
    });
  }

  if (dom.btnStartupFechaHoy) {
    dom.btnStartupFechaHoy.addEventListener('click', () => {
      applyFechaIsoSelection(getLocalIsoDateOffset(0));
    });
  }

  if (dom.btnStartupFechaManana) {
    dom.btnStartupFechaManana.addEventListener('click', () => {
      applyFechaIsoSelection(getLocalIsoDateOffset(1));
    });
  }

  if (dom.btnOpenStartup) {
    dom.btnOpenStartup.addEventListener('click', openStartupModal);
  }
  if (dom.btnStartupContinue) {
    dom.btnStartupContinue.addEventListener('click', closeStartupModal);
  }
  if (dom.btnStartupSkip) {
    dom.btnStartupSkip.addEventListener('click', closeStartupModal);
  }
  if (dom.btnStartupDismiss) {
    dom.btnStartupDismiss.addEventListener('click', closeStartupModal);
  }
  if (dom.startupModal) {
    dom.startupModal.addEventListener('click', (event) => {
      if (event.target === dom.startupModal) {
        closeStartupModal();
      }
    });
  }
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && dom.startupModal && !dom.startupModal.hidden) {
      closeStartupModal();
    }
  });

  if (dom.nombreCaseSelect) {
    dom.nombreCaseSelect.addEventListener('change', () => {
      const nextCase = VALID_TEXT_CASES.has(dom.nombreCaseSelect.value)
        ? dom.nombreCaseSelect.value
        : 'title';
      state.config.nombreCase = nextCase;
      state.config.forceAllCaps =
        state.config.nombreCase === 'upper' && state.config.especialidadCase === 'upper';
      syncPhotoAdjustmentControls();
      persistConfig();
      renderPreview();
    });
  }

  if (dom.especialidadCaseSelect) {
    dom.especialidadCaseSelect.addEventListener('change', () => {
      const nextCase = VALID_TEXT_CASES.has(dom.especialidadCaseSelect.value)
        ? dom.especialidadCaseSelect.value
        : 'upper';
      state.config.especialidadCase = nextCase;
      state.config.forceAllCaps =
        state.config.nombreCase === 'upper' && state.config.especialidadCase === 'upper';
      persistConfig();
      renderPreview();
    });
  }

  if (dom.toggleShowEspecialidad) {
    dom.toggleShowEspecialidad.addEventListener('change', async () => {
      state.config.showEspecialidad = Boolean(dom.toggleShowEspecialidad.checked);
      if (!state.config.showEspecialidad && state.activeTextId === 'especialidad') {
        state.activeTextId = 'nombre';
      }
      persistConfig();
      syncTextControls();
      if (state.rawExcelMatrix) {
        revalidateLoadedExcelMatrix();
        updateValidationAndGenerateButton();
        await syncActivePhotoBitmap();
      } else {
        renderPreview();
      }
    });
  }

  for (const btn of dom.textTabButtons) {
    btn.addEventListener('click', () => {
      const tabId = btn.dataset.textTab;
      if (tabId === 'especialidad' && state.config.showEspecialidad === false) {
        return;
      }
      if (tabId === 'nombre' || tabId === 'especialidad' || tabId === 'fecha') {
        state.activeTextId = tabId;
        syncTextControls();
        renderPreview();
      }
    });
  }

  function updateActiveTextFromInputs() {
    const size = getTemplateSize();
    const layer = state.config.texts[state.activeTextId];

    const xPx = Number(dom.textX.value);
    const yPx = Number(dom.textY.value);
    if (dom.textX.value !== '' && Number.isFinite(xPx)) layer.x = clamp(xPx / size, 0, 1);
    if (dom.textY.value !== '' && Number.isFinite(yPx)) layer.y = clamp(yPx / size, 0, 1);

    const fontPx = Number(dom.textFontSize.value);
    if (dom.textFontSize.value !== '' && Number.isFinite(fontPx) && fontPx > 0) {
      layer.fontSize = clamp(fontPx / size, 0.005, 0.5);
    }

    const maxW = Number(dom.textMaxWidth.value);
    if (dom.textMaxWidth.value !== '' && Number.isFinite(maxW) && maxW > 0) {
      layer.maxWidth = clamp(maxW / size, 0.05, 1.0);
    }

    persistConfig();
    renderPreview();
  }

  for (const el of [dom.textX, dom.textY, dom.textFontSize, dom.textMaxWidth]) {
    el.addEventListener('input', updateActiveTextFromInputs);
    el.addEventListener('change', () => {
      updateActiveTextFromInputs();
      syncTextControls();
    });
  }

  dom.textFontInput.addEventListener('input', () => {
    const family = dom.textFontInput.value.trim();
    if (family) {
      state.config.texts[state.activeTextId].fontFamily = family;
      persistConfig();
      renderPreview();
    }
  });

  dom.fontSearchInput.addEventListener('input', () => {
    syncFontList();
  });

  dom.fontSelectList.addEventListener('change', () => {
    const selected = dom.fontSelectList.value;
    if (!selected) return;
    state.config.texts[state.activeTextId].fontFamily = selected;
    dom.textFontInput.value = selected;
    persistConfig();
    renderPreview();
  });

  dom.btnDetectFonts.addEventListener('click', async () => {
    dom.btnDetectFonts.disabled = true;
    dom.fontStatus.textContent = 'Detectando fuentes instaladas en Windows...';
    try {
      const result = await detectLocalFonts();
      state.availableFonts = result.fonts;
      syncFontList();
      dom.fontStatus.textContent = result.message;
      dom.fontStatus.className = result.ok ? 'status-text is-success' : 'status-text';
    } catch {
      dom.fontStatus.textContent =
        'No se pudieron detectar fuentes locales; se mantienen las fuentes estándar y la entrada manual.';
      dom.fontStatus.className = 'status-text';
    } finally {
      dom.btnDetectFonts.disabled = false;
    }
  });

  dom.textColor.addEventListener('input', () => {
    const hex = (dom.textColor.value || '#1A365D').toUpperCase();
    state.config.texts[state.activeTextId].color = hex;
    dom.textColorHex.textContent = hex;
    persistConfig();
    renderPreview();
  });

  dom.textBold.addEventListener('change', () => {
    state.config.texts[state.activeTextId].fontWeight = dom.textBold.checked ? 'bold' : 'normal';
    persistConfig();
    renderPreview();
  });

  dom.textItalic.addEventListener('change', () => {
    state.config.texts[state.activeTextId].fontStyle = dom.textItalic.checked ? 'italic' : 'normal';
    persistConfig();
    renderPreview();
  });

  dom.textMaxLines.addEventListener('change', () => {
    if (state.activeTextId === 'fecha') {
      state.config.texts.fecha.maxLines = 1;
      dom.textMaxLines.value = '1';
    } else {
      state.config.texts[state.activeTextId].maxLines = dom.textMaxLines.value === '2' ? 2 : 1;
    }
    persistConfig();
    renderPreview();
  });

  // --- Eventos UI: Escenario y Navegación ---
  for (const btn of dom.modeButtons) {
    btn.addEventListener('click', () => {
      setMode(btn.dataset.mode);
    });
  }

  dom.toggleGuides.addEventListener('change', () => {
    state.showGuides = dom.toggleGuides.checked;
    renderPreview();
  });

  dom.btnPrevPhoto.addEventListener('click', async () => {
    if (state.activeIndex > 0) {
      state.activeIndex--;
      syncNavigationControls();
      await syncActivePhotoBitmap();
    }
  });

  dom.btnNextPhoto.addEventListener('click', async () => {
    const total = getPreviewItems().length;
    if (state.activeIndex < total - 1) {
      state.activeIndex++;
      syncNavigationControls();
      await syncActivePhotoBitmap();
    }
  });

  // --- Exportar / Importar Config (.json) y Generar ---
  dom.btnExportConfig.addEventListener('click', () => {
    try {
      const jsonString = serializePortableConfig(state.config);
      const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
      triggerBlobDownload(blob, 'cumple-cip-config.json');
      showGlobalNotice('Configuración exportada en formato .json sin incluir la imagen PNG.', 'success');
    } catch (err) {
      showGlobalNotice(err?.message || 'No se pudo exportar la configuración.', 'error');
    }
  });

  dom.btnImportConfig.addEventListener('click', () => {
    dom.inputImportConfig.value = '';
    dom.inputImportConfig.click();
  });

  dom.inputImportConfig.addEventListener('change', async () => {
    const file = dom.inputImportConfig.files?.[0];
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = parsePortableConfig(text);
      if (!parsed.ok) {
        showGlobalNotice(parsed.error, 'error');
        return;
      }

      state.config = parsed.config;
      if (typeof state.config.showEspecialidad !== 'boolean') {
        state.config.showEspecialidad = true;
      }
      if (!VALID_TEXT_CASES.has(state.config.nombreCase)) {
        state.config.nombreCase = state.config.forceAllCaps ? 'upper' : 'title';
      }
      if (!VALID_TEXT_CASES.has(state.config.especialidadCase)) {
        state.config.especialidadCase = 'upper';
      }
      clampActivePhotoAdjustment();
      persistConfig();
      syncHoleControls();
      syncTextControls();
      if (state.rawExcelMatrix) {
        revalidateLoadedExcelMatrix();
        updateValidationAndGenerateButton();
        await syncActivePhotoBitmap();
      } else {
        syncPhotoAdjustmentControls();
        renderPreview();
      }
      showGlobalNotice(`Configuración importada correctamente desde "${file.name}".`, 'success');
    } catch (err) {
      showGlobalNotice(err?.message || 'No se pudo importar el archivo .json.', 'error');
    }
  });

  dom.btnGenerate.addEventListener('click', async () => {
    if (state.isGenerating) return;
    state.isGenerating = true;
    updateValidationAndGenerateButton();
    dom.generateStatus.textContent = `Generando 0 de ${state.pairing.pairs.length}...`;
    dom.generateStatus.className = 'generate-status';

    try {
      const result = await generateBatchJpgs({
        directoryHandle: state.directoryHandle,
        templateAsset: state.templateAsset,
        pairs: state.pairing.pairs,
        config: state.config,
        onProgress: ({ current, total, filename }) => {
          dom.generateStatus.textContent = `Generando ${current} de ${total}: ${filename}`;
        }
      });

      dom.generateStatus.textContent = `¡Listo! Se generaron ${result.count} tarjetas .jpg en "${result.outputFolderName}/".`;
      dom.generateStatus.className = 'generate-status is-success';
      showGlobalNotice(
        `Se generaron ${result.count} tarjetas en la subcarpeta "${result.outputFolderName}".`,
        'success'
      );
    } catch (err) {
      const msg = err?.message || 'Ocurrió un error al generar las tarjetas.';
      dom.generateStatus.textContent = msg;
      dom.generateStatus.className = 'generate-status is-error';
      showGlobalNotice(msg, 'error');
    } finally {
      state.isGenerating = false;
      updateValidationAndGenerateButton();
    }
  });

  window.addEventListener('beforeunload', () => {
    closeActivePhotoBitmap();
    closeTemplateBitmap();
  });

  // --- Inicialización inicial y restauración desde IndexedDB ---
  syncHoleControls();
  syncTextControls();
  syncPhotoAdjustmentControls();
  syncModeControls();
  updateValidationAndGenerateButton();
  renderPreview();
  if (!window.location || window.location.protocol !== 'file:') {
    openStartupModal();
  }

  (async () => {
    try {
      const storedTemplate = await loadTemplateAsset();
      if (storedTemplate && storedTemplate.blob) {
        await applyTemplateBlob(storedTemplate.blob, storedTemplate.name, { persist: false });
      }
    } catch {
      // Si IndexedDB no está disponible o la plantilla guardada está corrupta, iniciar limpiamente
    }
  })();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp, { once: true });
} else {
  initApp();
}
