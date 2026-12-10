/**
 * Renderizador 1:1 de tarjetas Cumple CIP respetando el orden estricto de 3 capas:
 * (1 - atrás) Foto recortada dentro del hueco con escala cover y prioridad superior,
 * (2 - medio) Plantilla PNG 1:1 con hueco transparente,
 * (3 - adelante) 3 textos centrados (Nombre, Especialidad, Fecha),
 * más guías opcionales solo en vista previa (`options.showGuides === true`).
 */

import {
  normalizedHoleToPx,
  computeCoverDrawRect,
  traceHoleClipPath
} from '../domain/geometry.js';
import { normalizePhotoBgColor } from '../state/schema.js';
import { drawCenteredTextLayer } from './textLayout.js';

function resolveContext(canvasOrCtx, templateSize) {
  if (!canvasOrCtx) {
    throw new Error('Se requiere un canvas o contexto 2D válido para renderizar la tarjeta.');
  }

  if (typeof canvasOrCtx.getContext === 'function') {
    const canvas = canvasOrCtx;
    if (canvas.width !== templateSize) {
      canvas.width = templateSize;
    }
    if (canvas.height !== templateSize) {
      canvas.height = templateSize;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('No se pudo obtener el contexto 2D del canvas.');
    }
    return ctx;
  }

  return canvasOrCtx;
}

function getImageDimensions(image) {
  if (!image) return { width: 0, height: 0 };
  const width = image.naturalWidth || image.videoWidth || image.width || 0;
  const height = image.naturalHeight || image.videoHeight || image.height || 0;
  return { width, height };
}

function drawHoleGuides(ctx, holePx, templateSize, isHoleActive) {
  const strokeW = Math.max(1.5, templateSize * 0.0025);
  const dash = Math.max(5, templateSize * 0.012);
  const gap = Math.max(4, templateSize * 0.008);

  ctx.save();
  traceHoleClipPath(ctx, holePx);
  ctx.strokeStyle = isHoleActive ? 'rgba(234, 88, 12, 0.95)' : 'rgba(14, 165, 233, 0.85)';
  ctx.lineWidth = strokeW;
  if (typeof ctx.setLineDash === 'function') {
    ctx.setLineDash([dash, gap]);
  }
  ctx.stroke();

  if (isHoleActive) {
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([]);
    }
    const handleSize = Math.max(8, templateSize * 0.018);
    const half = handleSize / 2;
    const handles = [
      [holePx.x, holePx.y],
      [holePx.x + holePx.width, holePx.y],
      [holePx.x, holePx.y + holePx.height],
      [holePx.x + holePx.width, holePx.y + holePx.height]
    ];

    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#EA580C';
    ctx.lineWidth = Math.max(1.5, strokeW * 0.8);

    for (const [hx, hy] of handles) {
      ctx.fillRect(hx - half, hy - half, handleSize, handleSize);
      ctx.strokeRect(hx - half, hy - half, handleSize, handleSize);
    }
  }
  ctx.restore();
}

/**
 * Renderiza una tarjeta 1:1 en el canvas/contexto provisto.
 * @param {HTMLCanvasElement|OffscreenCanvas|CanvasRenderingContext2D} canvasOrCtx
 * @param {number} templateSize
 * @param {{ photoImage?: CanvasImageSource|null, templateImage?: CanvasImageSource|null }} assets
 * @param {{
 *   hole: import('../state/schema.js').HoleConfig,
 *   texts: { nombre: import('../state/schema.js').TextLayerConfig, especialidad: import('../state/schema.js').TextLayerConfig, fecha: import('../state/schema.js').TextLayerConfig },
 *   adjustment?: import('../state/schema.js').PhotoAdjustment,
 *   showEspecialidad?: boolean,
 *   formattedTexts?: { nombre?: string, especialidad?: string, fecha?: string },
 *   nombre?: string,
 *   especialidad?: string,
 *   fecha?: string
 * }} renderData
 * @param {{
 *   showGuides?: boolean,
 *   activeTextId?: 'nombre'|'especialidad'|'fecha'|null,
 *   activeHoleGuide?: boolean
 * }} [options]
 */
export function renderCardToCanvas(
  canvasOrCtx,
  templateSize,
  assets = {},
  renderData = {},
  options = {}
) {
  const size = Number.isFinite(templateSize) && templateSize > 0 ? Math.round(templateSize) : 1080;
  const ctx = resolveContext(canvasOrCtx, size);
  const showGuides = options?.showGuides === true;
  const activeTextId = options?.activeTextId ?? null;
  const activeHoleGuide = options?.activeHoleGuide === true;

  // 1. Limpiar lienzo y rellenar color de fondo base de la foto activa (blanco #FFFFFF por defecto)
  const bgColor = normalizePhotoBgColor(renderData?.adjustment?.bgColor);
  ctx.clearRect(0, 0, size, size);
  if (typeof ctx.fillRect === 'function') {
    ctx.save();
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, size, size);
    ctx.restore();
  }

  const holePx = normalizedHoleToPx(renderData?.hole, size);

  // 2. Capa 1 (Atrás): Fondo del hueco + foto recortada estrictamente al hueco sin deformar
  const photoImage = assets?.photoImage || null;
  ctx.save();
  try {
    traceHoleClipPath(ctx, holePx);
    ctx.clip();
    if (typeof ctx.fillRect === 'function') {
      ctx.fillStyle = bgColor;
      ctx.fillRect(holePx.x, holePx.y, holePx.width, holePx.height);
    }
    if (photoImage) {
      const { width: imgWidth, height: imgHeight } = getImageDimensions(photoImage);
      if (imgWidth > 0 && imgHeight > 0) {
        const drawRect = computeCoverDrawRect({
          imgWidth,
          imgHeight,
          holePx,
          adjustment: renderData?.adjustment
        });
        ctx.drawImage(photoImage, drawRect.x, drawRect.y, drawRect.width, drawRect.height);
      }
    }
  } finally {
    ctx.restore();
  }

  // 3. Capa 2 (Medio): Plantilla PNG 1:1 con hueco transparente
  const templateImage = assets?.templateImage || null;
  if (templateImage) {
    ctx.drawImage(templateImage, 0, 0, size, size);
  }

  // 4. Capa 3 (Adelante): Textos centrados
  const texts = renderData?.texts;
  if (texts) {
    const formatted = renderData?.formattedTexts || {};
    const nombreText = formatted.nombre ?? renderData?.nombre ?? '';
    const especialidadText = formatted.especialidad ?? renderData?.especialidad ?? '';
    const fechaText = formatted.fecha ?? renderData?.fecha ?? '';
    const showEspecialidad = renderData?.showEspecialidad !== false;

    if (texts.nombre) {
      drawCenteredTextLayer(ctx, nombreText, texts.nombre, size, {
        isActiveGuide: showGuides && activeTextId === 'nombre'
      });
    }
    if (showEspecialidad && texts.especialidad) {
      drawCenteredTextLayer(ctx, especialidadText, texts.especialidad, size, {
        isActiveGuide: showGuides && activeTextId === 'especialidad'
      });
    }
    if (texts.fecha) {
      drawCenteredTextLayer(ctx, fechaText, texts.fecha, size, {
        isActiveGuide: showGuides && activeTextId === 'fecha'
      });
    }
  }

  // 5. Guías opcionales (nunca en exportación .jpg)
  if (showGuides) {
    drawHoleGuides(ctx, holePx, size, activeHoleGuide);
  }
}

/**
 * Codifica un canvas como Blob JPEG en máxima calidad.
 * @param {HTMLCanvasElement|OffscreenCanvas} canvas
 * @param {number} [quality=1.0]
 * @returns {Promise<Blob>}
 */
export async function canvasToJpegBlob(canvas, quality = 1.0) {
  if (!canvas) {
    throw new Error('Canvas inválido para exportar JPEG.');
  }

  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/jpeg', quality });
  }

  if (typeof canvas.toBlob === 'function') {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('No se pudo codificar la tarjeta como archivo .jpg.'));
          }
        },
        'image/jpeg',
        quality
      );
    });
  }

  throw new Error('El navegador no soporta exportación de canvas a Blob.');
}
