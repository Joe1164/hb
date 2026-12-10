/**
 * Cálculos puros de geometría para el hueco 1:1, encuadre tipo cover
 * con prioridad superior/rostro en fotos verticales y recorte de trazado.
 */

import { MIN_ZOOM, MAX_ZOOM } from '../state/schema.js';

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (min > max) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeZero(n) {
  return Object.is(n, -0) || Math.abs(n) < 1e-12 ? 0 : n;
}

/**
 * Convierte la configuración normalizada [0..1] del hueco a píxeles de plantilla.
 * @param {import('../state/schema.js').HoleConfig} hole
 * @param {number} templateSize
 * @returns {{ x: number, y: number, width: number, height: number, shape: 'rect'|'rounded'|'circle', borderRadiusPx: number }}
 */
export function normalizedHoleToPx(hole, templateSize) {
  const size = Number.isFinite(templateSize) && templateSize > 0 ? templateSize : 1;
  const x = clamp(hole?.x ?? 0.15, 0, 1) * size;
  const y = clamp(hole?.y ?? 0.15, 0, 1) * size;
  const width = Math.max(1, clamp(hole?.width ?? 0.7, 0.01, 1) * size);
  const height = Math.max(1, clamp(hole?.height ?? 0.5, 0.01, 1) * size);
  const shape =
    hole?.shape === 'rounded' || hole?.shape === 'circle' || hole?.shape === 'rect'
      ? hole.shape
      : 'rect';
  const borderRadiusNorm = clamp(hole?.borderRadius ?? 0.08, 0, 0.5);
  const borderRadiusPx = borderRadiusNorm * Math.min(width, height);

  return { x, y, width, height, shape, borderRadiusPx };
}

function computeCoverMetrics({ imgWidth, imgHeight, holePx, zoom }) {
  const safeImgW = Math.max(1, Number(imgWidth) || 1);
  const safeImgH = Math.max(1, Number(imgHeight) || 1);
  const safeHoleW = Math.max(1, Number(holePx?.width) || 1);
  const safeHoleH = Math.max(1, Number(holePx?.height) || 1);
  const holeX = Number(holePx?.x) || 0;
  const holeY = Number(holePx?.y) || 0;

  const safeZoom = clamp(Number.isFinite(zoom) ? zoom : 1, MIN_ZOOM, MAX_ZOOM);
  const baseScale = Math.max(safeHoleW / safeImgW, safeHoleH / safeImgH);
  const drawWidth = safeImgW * baseScale * safeZoom;
  const drawHeight = safeImgH * baseScale * safeZoom;

  // Priorizar la zona superior/rostro (anclaje 0.15) cuando la foto es más vertical que el hueco y desborda verticalmente
  const isVerticalRelativeToHole = safeImgW / safeImgH < safeHoleW / safeHoleH;
  const defaultAnchorX = 0.5;
  const defaultAnchorY = isVerticalRelativeToHole && drawHeight >= safeHoleH ? 0.15 : 0.5;

  const baseX = holeX - (drawWidth - safeHoleW) * defaultAnchorX;
  const baseY = holeY - (drawHeight - safeHoleH) * defaultAnchorY;

  const minX = Math.min(holeX, holeX + safeHoleW - drawWidth);
  const maxX = Math.max(holeX, holeX + safeHoleW - drawWidth);
  const minY = Math.min(holeY, holeY + safeHoleH - drawHeight);
  const maxY = Math.max(holeY, holeY + safeHoleH - drawHeight);

  return {
    safeHoleW,
    safeHoleH,
    drawWidth,
    drawHeight,
    baseX,
    baseY,
    minX,
    maxX,
    minY,
    maxY,
    zoom: safeZoom
  };
}

/**
 * Calcula el rectángulo de dibujo estricto tipo cover dentro del hueco sin deformar
 * ni dejar huecos vacíos, priorizando la zona superior en fotos verticales.
 * @param {{ imgWidth: number, imgHeight: number, holePx: { x: number, y: number, width: number, height: number }, adjustment?: { panX?: number, panY?: number, zoom?: number } }} params
 * @returns {{ x: number, y: number, width: number, height: number, zoom: number }}
 */
export function computeCoverDrawRect({ imgWidth, imgHeight, holePx, adjustment }) {
  const m = computeCoverMetrics({
    imgWidth,
    imgHeight,
    holePx,
    zoom: adjustment?.zoom ?? 1
  });

  const panX = Number.isFinite(adjustment?.panX) ? adjustment.panX : 0;
  const panY = Number.isFinite(adjustment?.panY) ? adjustment.panY : 0;

  const rawX = m.baseX + panX * m.safeHoleW;
  const rawY = m.baseY + panY * m.safeHoleH;

  const x = clamp(rawX, m.minX, m.maxX);
  const y = clamp(rawY, m.minY, m.maxY);

  return {
    x,
    y,
    width: m.drawWidth,
    height: m.drawHeight,
    zoom: m.zoom
  };
}

/**
 * Limita panX y panY a los límites válidos de cobertura para el zoom y hueco actuales.
 * @param {{ imgWidth: number, imgHeight: number, holePx: { x: number, y: number, width: number, height: number }, zoom: number, panX: number, panY: number }} params
 * @returns {{ panX: number, panY: number }}
 */
export function clampPanForHole({ imgWidth, imgHeight, holePx, zoom, panX, panY }) {
  const m = computeCoverMetrics({ imgWidth, imgHeight, holePx, zoom });

  const safePanX = Number.isFinite(panX) ? panX : 0;
  const safePanY = Number.isFinite(panY) ? panY : 0;

  const rawX = m.baseX + safePanX * m.safeHoleW;
  const rawY = m.baseY + safePanY * m.safeHoleH;

  const clampedX = clamp(rawX, m.minX, m.maxX);
  const clampedY = clamp(rawY, m.minY, m.maxY);

  return {
    panX: normalizeZero((clampedX - m.baseX) / m.safeHoleW),
    panY: normalizeZero((clampedY - m.baseY) / m.safeHoleH)
  };
}

/**
 * Traza en el contexto 2D el recorrido de recorte estricto del hueco ('rect', 'rounded' o 'circle').
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ x: number, y: number, width: number, height: number, shape?: string, borderRadiusPx?: number }} holePx
 */
export function traceHoleClipPath(ctx, holePx) {
  const x = holePx.x;
  const y = holePx.y;
  const w = holePx.width;
  const h = holePx.height;
  const shape = holePx.shape || 'rect';

  ctx.beginPath();

  if (shape === 'circle') {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const radius = Math.min(w, h) / 2;
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.closePath();
    return;
  }

  if (shape === 'rounded') {
    const r = Math.min(Math.max(0, holePx.borderRadiusPx || 0), w / 2, h / 2);
    if (r <= 0) {
      ctx.rect(x, y, w, h);
      ctx.closePath();
      return;
    }
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    return;
  }

  ctx.rect(x, y, w, h);
  ctx.closePath();
}
