/**
 * Controlador interactivo para el lienzo 1:1 de vista previa.
 * Soporta modos:
 *  - 'photo': arrastrar encuadre (panX/panY) y zoom con rueda únicamente de la foto activa
 *  - 'text': clic/arrastre para ubicar el texto activo centrado en (x, y)
 *  - 'hole': arrastrar interior para mover el hueco o arrastrar esquinas para redimensionarlo
 */

import { MIN_ZOOM, MAX_ZOOM } from '../state/schema.js';
import { clampPanForHole, normalizedHoleToPx } from '../domain/geometry.js';

const MIN_HOLE_NORM = 0.05;

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (min > max) return min;
  return Math.min(max, Math.max(min, value));
}

function getCanvasPoint(canvas, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
  const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
  const px = (clientX - rect.left) * scaleX;
  const py = (clientY - rect.top) * scaleY;
  const size = Math.max(1, canvas.width || 1080);

  return {
    px,
    py,
    normX: clamp(px / size, 0, 1),
    normY: clamp(py / size, 0, 1)
  };
}

function detectHoleHitZone(px, py, holePx, templateSize) {
  const tolerance = Math.max(14, templateSize * 0.025);
  const corners = [
    { zone: 'nw', x: holePx.x, y: holePx.y },
    { zone: 'ne', x: holePx.x + holePx.width, y: holePx.y },
    { zone: 'sw', x: holePx.x, y: holePx.y + holePx.height },
    { zone: 'se', x: holePx.x + holePx.width, y: holePx.y + holePx.height }
  ];

  let bestZone = null;
  let bestDist = Infinity;
  for (const corner of corners) {
    const dist = Math.hypot(px - corner.x, py - corner.y);
    if (dist <= tolerance && dist < bestDist) {
      bestDist = dist;
      bestZone = corner.zone;
    }
  }
  if (bestZone) {
    return bestZone;
  }

  if (
    px >= holePx.x &&
    px <= holePx.x + holePx.width &&
    py >= holePx.y &&
    py <= holePx.y + holePx.height
  ) {
    return 'move';
  }

  return null;
}

function cursorForHoleZone(zone, isDragging) {
  if (zone === 'nw' || zone === 'se') return 'nwse-resize';
  if (zone === 'ne' || zone === 'sw') return 'nesw-resize';
  if (zone === 'move') return isDragging ? 'grabbing' : 'grab';
  return 'default';
}

/**
 * Crea un controlador de puntero/rueda sobre `<canvas id="preview-canvas">`.
 * @param {{
 *   canvas: HTMLCanvasElement,
 *   getState: () => {
 *     mode: 'photo'|'text'|'hole'|'eyedropper',
 *     templateSize: number,
 *     hole: import('../state/schema.js').HoleConfig,
 *     activePhotoDimensions: { width: number, height: number } | null,
 *     activeAdjustment: import('../state/schema.js').PhotoAdjustment | null
 *   },
 *   onPhotoPanZoom: (adj: { panX: number, panY: number, zoom: number }, meta: { commit: boolean }) => void,
 *   onTextPosition: (pos: { x: number, y: number }, meta: { commit: boolean }) => void,
 *   onHoleChange: (holePatch: { x: number, y: number, width: number, height: number }, meta: { commit: boolean }) => void,
 *   onEyedropperPick?: (point: { px: number, py: number }) => void
 * }} opts
 */
export function createPreviewController({
  canvas,
  getState,
  onPhotoPanZoom,
  onTextPosition,
  onHoleChange,
  onEyedropperPick
}) {
  if (!canvas) {
    throw new Error('Se requiere un elemento canvas válido para inicializar la vista previa.');
  }

  let dragSession = null;

  function updateHoverCursor(clientX, clientY) {
    const state = getState();
    if (dragSession) {
      if (dragSession.mode === 'photo') {
        canvas.style.cursor = 'grabbing';
      } else if (dragSession.mode === 'text') {
        canvas.style.cursor = 'crosshair';
      } else if (dragSession.mode === 'hole') {
        canvas.style.cursor = cursorForHoleZone(dragSession.zone, true);
      }
      return;
    }

    if (state.mode === 'photo') {
      canvas.style.cursor = state.activePhotoDimensions ? 'grab' : 'default';
      return;
    }

    if (state.mode === 'text' || state.mode === 'eyedropper') {
      canvas.style.cursor = 'crosshair';
      return;
    }

    if (state.mode === 'hole') {
      const point = getCanvasPoint(canvas, clientX, clientY);
      const holePx = normalizedHoleToPx(state.hole, state.templateSize);
      const zone = detectHoleHitZone(point.px, point.py, holePx, state.templateSize);
      canvas.style.cursor = cursorForHoleZone(zone, false);
      return;
    }

    canvas.style.cursor = 'default';
  }

  function handlePointerDown(event) {
    if (event.button !== 0) return;
    const state = getState();
    const point = getCanvasPoint(canvas, event.clientX, event.clientY);

    if (state.mode === 'eyedropper') {
      if (typeof onEyedropperPick === 'function') {
        onEyedropperPick({ px: point.px, py: point.py });
      }
      updateHoverCursor(event.clientX, event.clientY);
      return;
    }

    if (state.mode === 'text') {
      dragSession = {
        pointerId: event.pointerId,
        mode: 'text'
      };
      if (typeof canvas.setPointerCapture === 'function') {
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          // Ignorar si no es capturable en entorno sintético
        }
      }
      onTextPosition({ x: point.normX, y: point.normY }, { commit: false });
      updateHoverCursor(event.clientX, event.clientY);
      return;
    }

    if (state.mode === 'photo') {
      if (!state.activePhotoDimensions || !state.activeAdjustment) {
        return;
      }
      const holePx = normalizedHoleToPx(state.hole, state.templateSize);
      dragSession = {
        pointerId: event.pointerId,
        mode: 'photo',
        startPx: point.px,
        startPy: point.py,
        startPanX: state.activeAdjustment.panX || 0,
        startPanY: state.activeAdjustment.panY || 0,
        zoom: clamp(state.activeAdjustment.zoom || 1, MIN_ZOOM, MAX_ZOOM),
        holePx,
        imgWidth: state.activePhotoDimensions.width,
        imgHeight: state.activePhotoDimensions.height
      };
      if (typeof canvas.setPointerCapture === 'function') {
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          // Ignorar
        }
      }
      updateHoverCursor(event.clientX, event.clientY);
      return;
    }

    if (state.mode === 'hole') {
      const holePx = normalizedHoleToPx(state.hole, state.templateSize);
      const zone = detectHoleHitZone(point.px, point.py, holePx, state.templateSize);
      if (!zone) {
        return;
      }
      dragSession = {
        pointerId: event.pointerId,
        mode: 'hole',
        zone,
        startNormX: point.normX,
        startNormY: point.normY,
        startHole: {
          x: state.hole.x,
          y: state.hole.y,
          width: state.hole.width,
          height: state.hole.height
        }
      };
      if (typeof canvas.setPointerCapture === 'function') {
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          // Ignorar
        }
      }
      updateHoverCursor(event.clientX, event.clientY);
    }
  }

  function applyHoleDrag(session, point) {
    const dx = point.normX - session.startNormX;
    const dy = point.normY - session.startNormY;
    const s = session.startHole;

    if (session.zone === 'move') {
      const nextX = clamp(s.x + dx, 0, Math.max(0, 1 - s.width));
      const nextY = clamp(s.y + dy, 0, Math.max(0, 1 - s.height));
      return {
        x: nextX,
        y: nextY,
        width: s.width,
        height: s.height
      };
    }

    let left = s.x;
    let top = s.y;
    let right = s.x + s.width;
    let bottom = s.y + s.height;

    if (session.zone === 'nw' || session.zone === 'sw') {
      left = clamp(s.x + dx, 0, right - MIN_HOLE_NORM);
    }
    if (session.zone === 'ne' || session.zone === 'se') {
      right = clamp(s.x + s.width + dx, left + MIN_HOLE_NORM, 1);
    }
    if (session.zone === 'nw' || session.zone === 'ne') {
      top = clamp(s.y + dy, 0, bottom - MIN_HOLE_NORM);
    }
    if (session.zone === 'sw' || session.zone === 'se') {
      bottom = clamp(s.y + s.height + dy, top + MIN_HOLE_NORM, 1);
    }

    return {
      x: left,
      y: top,
      width: Math.max(MIN_HOLE_NORM, right - left),
      height: Math.max(MIN_HOLE_NORM, bottom - top)
    };
  }

  function handlePointerMove(event) {
    if (!dragSession || dragSession.pointerId !== event.pointerId) {
      updateHoverCursor(event.clientX, event.clientY);
      return;
    }

    const point = getCanvasPoint(canvas, event.clientX, event.clientY);

    if (dragSession.mode === 'text') {
      onTextPosition({ x: point.normX, y: point.normY }, { commit: false });
      return;
    }

    if (dragSession.mode === 'photo') {
      const dxPx = point.px - dragSession.startPx;
      const dyPx = point.py - dragSession.startPy;
      const rawPanX = dragSession.startPanX + dxPx / Math.max(1, dragSession.holePx.width);
      const rawPanY = dragSession.startPanY + dyPx / Math.max(1, dragSession.holePx.height);
      const clamped = clampPanForHole({
        imgWidth: dragSession.imgWidth,
        imgHeight: dragSession.imgHeight,
        holePx: dragSession.holePx,
        zoom: dragSession.zoom,
        panX: rawPanX,
        panY: rawPanY
      });

      onPhotoPanZoom(
        {
          panX: clamped.panX,
          panY: clamped.panY,
          zoom: dragSession.zoom
        },
        { commit: false }
      );
      return;
    }

    if (dragSession.mode === 'hole') {
      const nextHole = applyHoleDrag(dragSession, point);
      onHoleChange(nextHole, { commit: false });
    }
  }

  function finishDrag(event, isCancel = false) {
    if (!dragSession || dragSession.pointerId !== event.pointerId) {
      return;
    }

    const activeSession = dragSession;
    dragSession = null;

    if (typeof canvas.releasePointerCapture === 'function') {
      try {
        if (typeof canvas.hasPointerCapture !== 'function' || canvas.hasPointerCapture(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignorar
      }
    }

    if (!isCancel) {
      const point = getCanvasPoint(canvas, event.clientX, event.clientY);
      if (activeSession.mode === 'text') {
        onTextPosition({ x: point.normX, y: point.normY }, { commit: true });
      } else if (activeSession.mode === 'photo') {
        const dxPx = point.px - activeSession.startPx;
        const dyPx = point.py - activeSession.startPy;
        const rawPanX = activeSession.startPanX + dxPx / Math.max(1, activeSession.holePx.width);
        const rawPanY = activeSession.startPanY + dyPx / Math.max(1, activeSession.holePx.height);
        const clamped = clampPanForHole({
          imgWidth: activeSession.imgWidth,
          imgHeight: activeSession.imgHeight,
          holePx: activeSession.holePx,
          zoom: activeSession.zoom,
          panX: rawPanX,
          panY: rawPanY
        });
        onPhotoPanZoom(
          {
            panX: clamped.panX,
            panY: clamped.panY,
            zoom: activeSession.zoom
          },
          { commit: true }
        );
      } else if (activeSession.mode === 'hole') {
        const nextHole = applyHoleDrag(activeSession, point);
        onHoleChange(nextHole, { commit: true });
      }
    }

    updateHoverCursor(event.clientX, event.clientY);
  }

  function handlePointerUp(event) {
    finishDrag(event, false);
  }

  function handlePointerCancel(event) {
    finishDrag(event, true);
  }

  function handleWheel(event) {
    const state = getState();
    if (state.mode !== 'photo') {
      return;
    }
    if (!state.activePhotoDimensions || !state.activeAdjustment) {
      return;
    }

    event.preventDefault();
    if (event.deltaY === 0) {
      return;
    }

    const currentZoom = clamp(state.activeAdjustment.zoom || 1, MIN_ZOOM, MAX_ZOOM);
    const step = event.deltaY < 0 ? 0.12 : -0.12;
    const nextZoom = Number(clamp(currentZoom + step, MIN_ZOOM, MAX_ZOOM).toFixed(2));
    const holePx = normalizedHoleToPx(state.hole, state.templateSize);

    const clamped = clampPanForHole({
      imgWidth: state.activePhotoDimensions.width,
      imgHeight: state.activePhotoDimensions.height,
      holePx,
      zoom: nextZoom,
      panX: state.activeAdjustment.panX || 0,
      panY: state.activeAdjustment.panY || 0
    });

    onPhotoPanZoom(
      {
        panX: clamped.panX,
        panY: clamped.panY,
        zoom: nextZoom
      },
      { commit: true }
    );
  }

  canvas.addEventListener('pointerdown', handlePointerDown);
  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerup', handlePointerUp);
  canvas.addEventListener('pointercancel', handlePointerCancel);
  canvas.addEventListener('wheel', handleWheel, { passive: false });

  return {
    destroy() {
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerUp);
      canvas.removeEventListener('pointercancel', handlePointerCancel);
      canvas.removeEventListener('wheel', handleWheel);
    }
  };
}
