/**
 * Medición, ajuste automático de tamaño, división balanceada en hasta 2 líneas
 * y dibujado centrado de capas de texto sobre el lienzo 1:1.
 */

const DEFAULT_MIN_FONT_SIZE_PX = 10;
const LINE_HEIGHT_RATIO = 1.2;
const SEARCH_ITERATIONS = 24;

/**
 * Construye una cadena CSS/Canvas `ctx.font` segura con comillas en el nombre de fuente.
 * @param {{ fontStyle?: string, fontWeight?: string, fontSizePx: number, fontFamily: string }} opts
 * @returns {string}
 */
export function buildCanvasFontString({
  fontStyle = 'normal',
  fontWeight = 'normal',
  fontSizePx,
  fontFamily
}) {
  const safeStyle = fontStyle === 'italic' ? 'italic' : 'normal';
  const safeWeight = fontWeight === 'bold' ? 'bold' : 'normal';
  const safeSize = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 16;
  const rawFamily = String(fontFamily ?? 'Segoe UI').trim() || 'Segoe UI';
  const unquoted = rawFamily.replace(/^["']+|["']+$/g, '');
  const escapedFamily = (unquoted || 'Segoe UI')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');

  return `${safeStyle} ${safeWeight} ${Number(safeSize.toFixed(2))}px "${escapedFamily}"`;
}

function normalizeTextInput(text) {
  return String(text ?? '').trim().replace(/\s+/g, ' ');
}

function measureWidth(ctx, text, fontSpec) {
  ctx.font = buildCanvasFontString(fontSpec);
  return ctx.measureText(text).width;
}

function findBalancedTwoLineSplit(ctx, words, fontSpec) {
  let bestLines = [words[0], words.slice(1).join(' ')];
  let bestMaxWidth = Infinity;
  let bestDiff = Infinity;

  ctx.font = buildCanvasFontString(fontSpec);

  for (let i = 1; i < words.length; i++) {
    const line1 = words.slice(0, i).join(' ');
    const line2 = words.slice(i).join(' ');
    const w1 = ctx.measureText(line1).width;
    const w2 = ctx.measureText(line2).width;
    const maxW = Math.max(w1, w2);
    const diff = Math.abs(w1 - w2);

    if (maxW < bestMaxWidth - 1e-6 || (Math.abs(maxW - bestMaxWidth) <= 1e-6 && diff < bestDiff)) {
      bestMaxWidth = maxW;
      bestDiff = diff;
      bestLines = [line1, line2];
    }
  }

  return { lines: bestLines, maxLineWidth: bestMaxWidth };
}

function searchBestFontSize(minSize, maxSize, fitsPredicate) {
  if (fitsPredicate(maxSize)) {
    return maxSize;
  }
  if (!fitsPredicate(minSize)) {
    return minSize;
  }

  let low = minSize;
  let high = maxSize;
  let best = minSize;

  for (let iter = 0; iter < SEARCH_ITERATIONS; iter++) {
    const mid = (low + high) / 2;
    if (fitsPredicate(mid)) {
      best = mid;
      low = mid;
    } else {
      high = mid;
    }
    if (high - low < 0.25) {
      break;
    }
  }

  return Math.floor(best * 4) / 4;
}

/**
 * Calcula líneas y tamaño de fuente final ajustados al ancho máximo permitido.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {{
 *   fontFamily?: string,
 *   baseFontSizePx: number,
 *   fontWeight?: 'normal'|'bold',
 *   fontStyle?: 'normal'|'italic',
 *   maxWidthPx: number,
 *   maxLines?: 1|2,
 *   minFontSizePx?: number
 * }} options
 * @returns {{ lines: string[], fontSizePx: number, fontString: string, lineHeightPx: number }}
 */
export function layoutTextLines(
  ctx,
  text,
  {
    fontFamily = 'Segoe UI',
    baseFontSizePx,
    fontWeight = 'normal',
    fontStyle = 'normal',
    maxWidthPx,
    maxLines = 1,
    minFontSizePx = DEFAULT_MIN_FONT_SIZE_PX
  }
) {
  const safeBase = Number.isFinite(baseFontSizePx) && baseFontSizePx > 0 ? baseFontSizePx : 24;
  const requestedMin =
    Number.isFinite(minFontSizePx) && minFontSizePx > 0 ? minFontSizePx : DEFAULT_MIN_FONT_SIZE_PX;
  const safeMin = Math.min(safeBase, requestedMin);
  const safeMaxWidth = Number.isFinite(maxWidthPx) && maxWidthPx > 0 ? maxWidthPx : 1;
  const allowedLines = maxLines === 2 ? 2 : 1;

  const normalized = normalizeTextInput(text);
  if (!normalized) {
    const fontString = buildCanvasFontString({
      fontStyle,
      fontWeight,
      fontSizePx: safeBase,
      fontFamily
    });
    return {
      lines: [],
      fontSizePx: safeBase,
      fontString,
      lineHeightPx: safeBase * LINE_HEIGHT_RATIO
    };
  }

  const words = normalized.split(' ');
  const useSingleLineMode = allowedLines === 1 || words.length <= 1;

  if (allowedLines === 2 && words.length > 1) {
    const singleLineAtBase = measureWidth(ctx, normalized, {
      fontStyle,
      fontWeight,
      fontSizePx: safeBase,
      fontFamily
    });

    if (singleLineAtBase <= safeMaxWidth) {
      const fontString = buildCanvasFontString({
        fontStyle,
        fontWeight,
        fontSizePx: safeBase,
        fontFamily
      });
      return {
        lines: [normalized],
        fontSizePx: safeBase,
        fontString,
        lineHeightPx: safeBase * LINE_HEIGHT_RATIO
      };
    }

    const chosenSize = searchBestFontSize(safeMin, safeBase, (candidateSize) => {
      const split = findBalancedTwoLineSplit(ctx, words, {
        fontStyle,
        fontWeight,
        fontSizePx: candidateSize,
        fontFamily
      });
      return split.maxLineWidth <= safeMaxWidth;
    });

    const finalSplit = findBalancedTwoLineSplit(ctx, words, {
      fontStyle,
      fontWeight,
      fontSizePx: chosenSize,
      fontFamily
    });
    const fontString = buildCanvasFontString({
      fontStyle,
      fontWeight,
      fontSizePx: chosenSize,
      fontFamily
    });

    return {
      lines: finalSplit.lines,
      fontSizePx: chosenSize,
      fontString,
      lineHeightPx: chosenSize * LINE_HEIGHT_RATIO
    };
  }

  // Modo de 1 línea (o palabra única sin espacios en modo 2 líneas)
  const chosenSize = useSingleLineMode
    ? searchBestFontSize(safeMin, safeBase, (candidateSize) => {
        const w = measureWidth(ctx, normalized, {
          fontStyle,
          fontWeight,
          fontSizePx: candidateSize,
          fontFamily
        });
        return w <= safeMaxWidth;
      })
    : safeBase;

  const fontString = buildCanvasFontString({
    fontStyle,
    fontWeight,
    fontSizePx: chosenSize,
    fontFamily
  });

  return {
    lines: [normalized],
    fontSizePx: chosenSize,
    fontString,
    lineHeightPx: chosenSize * LINE_HEIGHT_RATIO
  };
}

/**
 * Dibuja una capa de texto centrada en (layerConfig.x * templateSize, layerConfig.y * templateSize).
 * Dibuja la guía discontinua únicamente cuando `isActiveGuide === true`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {import('../state/schema.js').TextLayerConfig} layerConfig
 * @param {number} templateSize
 * @param {{ isActiveGuide?: boolean }} [options]
 */
export function drawCenteredTextLayer(
  ctx,
  text,
  layerConfig,
  templateSize,
  { isActiveGuide = false } = {}
) {
  if (!ctx || !layerConfig) return;
  const size = Number.isFinite(templateSize) && templateSize > 0 ? templateSize : 1;
  const centerX = (Number.isFinite(layerConfig.x) ? layerConfig.x : 0.5) * size;
  const centerY = (Number.isFinite(layerConfig.y) ? layerConfig.y : 0.5) * size;
  const baseFontSizePx = Math.max(
    1,
    (Number.isFinite(layerConfig.fontSize) ? layerConfig.fontSize : 0.04) * size
  );
  const maxWidthPx = Math.max(
    1,
    (Number.isFinite(layerConfig.maxWidth) ? layerConfig.maxWidth : 0.8) * size
  );
  const minFontSizePx = Math.min(baseFontSizePx, Math.max(6, Math.min(10, size * 0.015)));

  ctx.save();
  try {
    const layout = layoutTextLines(ctx, text, {
      fontFamily: layerConfig.fontFamily || 'Segoe UI',
      baseFontSizePx,
      fontWeight: layerConfig.fontWeight || 'normal',
      fontStyle: layerConfig.fontStyle || 'normal',
      maxWidthPx,
      maxLines: layerConfig.maxLines === 2 ? 2 : 1,
      minFontSizePx
    });

    if (layout.lines.length > 0) {
      ctx.font = layout.fontString;
      ctx.fillStyle = layerConfig.color || '#000000';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const totalLines = layout.lines.length;
      const firstLineY = centerY - ((totalLines - 1) * layout.lineHeightPx) / 2;

      for (let i = 0; i < totalLines; i++) {
        ctx.fillText(layout.lines[i], centerX, firstLineY + i * layout.lineHeightPx);
      }
    }

    if (isActiveGuide) {
      const lineCount = Math.max(1, layout.lines.length);
      const boxHeight = Math.max(layout.lineHeightPx * lineCount + 8, baseFontSizePx * 1.3);
      const boxX = centerX - maxWidthPx / 2;
      const boxY = centerY - boxHeight / 2;
      const strokeW = Math.max(1, size * 0.002);

      ctx.save();
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.85)';
      ctx.lineWidth = strokeW;
      if (typeof ctx.setLineDash === 'function') {
        ctx.setLineDash([Math.max(4, size * 0.01), Math.max(3, size * 0.007)]);
      }
      ctx.strokeRect(boxX, boxY, maxWidthPx, boxHeight);

      if (typeof ctx.setLineDash === 'function') {
        ctx.setLineDash([]);
      }
      const cross = Math.max(4, size * 0.01);
      ctx.beginPath();
      ctx.moveTo(centerX - cross, centerY);
      ctx.lineTo(centerX + cross, centerY);
      ctx.moveTo(centerX, centerY - cross);
      ctx.lineTo(centerX, centerY + cross);
      ctx.stroke();
      ctx.restore();
    }
  } finally {
    ctx.restore();
  }
}
