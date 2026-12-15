import React, { useCallback, useEffect, useRef, useState } from 'react';
import { computeNextPlaybackFrame, renderOnionSkinBuffer } from '../engine/animation';
import { packedToCss, packedToHex } from '../engine/color';
import { TileTransaction } from '../engine/history';
import { TILE_SHIFT, TiledSurface } from '../engine/TiledSurface';
import {
  floodFillSurface,
  PixelPerfectFilter,
  Point,
  rasterizeEllipse,
  rasterizeLine,
  rasterizeRect,
  snapPixelArtLine,
  stampBrushPoint,
} from '../engine/tools';
import {
  getActiveCelId,
  getActiveSurface,
  runtimeCels,
  runtimeCompositor,
  runtimeFloating,
  runtimeSelection,
  ToolId,
  useEditorStore,
} from '../store/editorStore';

interface TouchPointInfo {
  id: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  downTime: number;
}

interface LoupeState {
  screenX: number;
  screenY: number;
  color: number;
}

export const CanvasViewport: React.FC<{
  onOpenRadialMenu?: (x: number, y: number) => void;
}> = () => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const backingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const backingGenRef = useRef<number>(0);
  const onionCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const onionCacheKeyRef = useRef<string>('');
  const hasOnionPixelsRef = useRef<boolean>(false);
  const pingPongDirRef = useRef<1 | -1>(1);

  const projectId = useEditorStore((s) => s.projectId);
  const width = useEditorStore((s) => s.width);
  const height = useEditorStore((s) => s.height);
  const layers = useEditorStore((s) => s.layers);
  const activeLayerId = useEditorStore((s) => s.activeLayerId);
  const frames = useEditorStore((s) => s.frames);
  const activeFrameIndex = useEditorStore((s) => s.activeFrameIndex);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const onionSkin = useEditorStore((s) => s.onionSkin);
  const activeTagId = useEditorStore((s) => s.activeTagId);
  const loopTagOnly = useEditorStore((s) => s.loopTagOnly);
  const tags = useEditorStore((s) => s.tags);
  const renderRevision = useEditorStore((s) => s.renderRevision);
  const zoom = useEditorStore((s) => s.zoom);
  const panX = useEditorStore((s) => s.panX);
  const panY = useEditorStore((s) => s.panY);
  const activeTool = useEditorStore((s) => s.activeTool);
  const grids = useEditorStore((s) => s.grids);
  const symmetryMode = useEditorStore((s) => s.symmetryMode);
  const prefs = useEditorStore((s) => s.prefs);

  const [loupe, setLoupe] = useState<LoupeState | null>(null);
  const [cursorDocPos, setCursorDocPos] = useState<Point | null>(null);
  const [fingerScreenPos, setFingerScreenPos] = useState<{ x: number; y: number } | null>(null);
  const [spacePressed, setSpacePressed] = useState(false);

  // Live stroke / gesture refs (avoid React re-renders at 120Hz)
  const previewSurfaceRef = useRef<TiledSurface | null>(null);
  const activeTxRef = useRef<TileTransaction | null>(null);
  const ppFilterRef = useRef<PixelPerfectFilter | null>(null);
  const shadedSetRef = useRef<Set<number>>(new Set());
  const lastDocPtRef = useRef<Point | null>(null);
  const shapeStartRef = useRef<Point | null>(null);
  const lassoPointsRef = useRef<Point[]>([]);
  const moveStartRef = useRef<{
    pointerDocX: number;
    pointerDocY: number;
    origFloatX: number;
    origFloatY: number;
    origCenterX: number;
    origCenterY: number;
  } | null>(null);

  const activeStrokePointerId = useRef<number | null>(null);
  const activeStrokeTool = useRef<ToolId | null>(null);
  const activeStrokeIsFingerOffset = useRef<boolean>(false);
  const panDragRef = useRef<{
    pointerId: number;
    startScreenX: number;
    startScreenY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);

  // Multi-touch gesture tracking
  const touchesRef = useRef<Map<number, TouchPointInfo>>(new Map());
  const maxTouchCountInGesture = useRef<number>(0);
  const maxTouchMovedPx = useRef<number>(0);
  const gestureStartTime = useRef<number>(0);
  const pinchStateRef = useRef<{
    lastMidX: number;
    lastMidY: number;
    lastDist: number;
  } | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isHoldEyedropperRef = useRef<boolean>(false);
  const antsOffsetRef = useRef<number>(0);

  // Fit canvas on new document or restored project session
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    useEditorStore.getState().fitViewport(rect.width, rect.height);
  }, [width, height, projectId]);

  // Track Spacebar for temporary Pan
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && document.activeElement?.tagName !== 'INPUT') {
        setSpacePressed(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  const screenToDoc = useCallback(
    (clientX: number, clientY: number, applyFingerOffset = false): Point => {
      const el = displayCanvasRef.current;
      if (!el) return { x: 0, y: 0 };
      const rect = el.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top - (applyFingerOffset ? prefs.fingerOffsetPx : 0);
      const st = useEditorStore.getState();
      return {
        x: Math.floor((sx - st.panX) / st.zoom),
        y: Math.floor((sy - st.panY) / st.zoom),
      };
    },
    [prefs.fingerOffsetPx]
  );

  /**
   * Renders composite pixels + grids + selection + symmetry + cursor to display canvas.
   */
  const paintViewport = useCallback(() => {
    const canvas = displayCanvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = window.devicePixelRatio || 1;
    const cw = container.clientWidth;
    const ch = container.clientHeight;
    if (cw === 0 || ch === 0) return;

    if (canvas.width !== Math.floor(cw * dpr) || canvas.height !== Math.floor(ch * dpr)) {
      canvas.width = Math.floor(cw * dpr);
      canvas.height = Math.floor(ch * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const st = useEditorStore.getState();

    // Build preview overlay surface if either shape preview or floating selection exists
    let overlay: { targetLayerId: string; surface: TiledSurface } | null = null;
    if (previewSurfaceRef.current) {
      overlay = { targetLayerId: st.activeLayerId, surface: previewSurfaceRef.current };
    } else if (runtimeFloating) {
      const floatFull = new TiledSurface(st.width, st.height);
      const fs = runtimeFloating.surface;
      for (let ly = 0; ly < fs.height; ly++) {
        for (let lx = 0; lx < fs.width; lx++) {
          const c = fs.getPixel(lx, ly);
          if ((c >>> 24) !== 0) {
            floatFull.setPixel(runtimeFloating.x + lx, runtimeFloating.y + ly, c);
          }
        }
      }
      overlay = { targetLayerId: st.activeLayerId, surface: floatFull };
    }

    if (overlay) {
      runtimeCompositor.markAllDirty();
    }
    const didComposite = runtimeCompositor.compositeDirty(
      st.layers,
      (id) => getActiveSurface(id),
      overlay
    );

    if (!backingCanvasRef.current) {
      backingCanvasRef.current = document.createElement('canvas');
    }
    const backing = backingCanvasRef.current;
    const resizedBacking = backing.width !== st.width || backing.height !== st.height;
    if (resizedBacking) {
      backing.width = st.width;
      backing.height = st.height;
    }

    if (
      didComposite ||
      resizedBacking ||
      overlay ||
      backingGenRef.current !== runtimeCompositor.generation
    ) {
      const bctx = backing.getContext('2d');
      if (bctx) {
        const imgData = bctx.createImageData(st.width, st.height);
        new Uint32Array(imgData.data.buffer).set(runtimeCompositor.buffer32);
        bctx.putImageData(imgData, 0, 0);
        backingGenRef.current = runtimeCompositor.generation;
      }
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Studio neutral dark workspace void
    ctx.fillStyle = '#0f1013';
    ctx.fillRect(0, 0, cw, ch);

    const drawX = st.panX;
    const drawY = st.panY;
    const drawW = st.width * st.zoom;
    const drawH = st.height * st.zoom;

    // Subtle drop shadow under canvas
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillRect(drawX + 4, drawY + 6, drawW, drawH);

    // Crisp checkerboard transparency backdrop clipped to canvas bounds
    ctx.save();
    ctx.beginPath();
    ctx.rect(drawX, drawY, drawW, drawH);
    ctx.clip();

    ctx.fillStyle = '#1c1d22';
    ctx.fillRect(drawX, drawY, drawW, drawH);

    const checkScreenPx = Math.max(8, Math.min(24, st.zoom >= 4 ? st.zoom * 2 : 12));
    ctx.fillStyle = '#262830';
    const startCol = Math.max(0, Math.floor(-drawX / checkScreenPx));
    const endCol = Math.min(
      Math.ceil(drawW / checkScreenPx),
      Math.ceil((cw - drawX) / checkScreenPx)
    );
    const startRow = Math.max(0, Math.floor(-drawY / checkScreenPx));
    const endRow = Math.min(
      Math.ceil(drawH / checkScreenPx),
      Math.ceil((ch - drawY) / checkScreenPx)
    );

    for (let r = startRow; r < endRow; r++) {
      for (let c = startCol; c < endCol; c++) {
        if (((r + c) & 1) === 1) {
          ctx.fillRect(
            drawX + c * checkScreenPx,
            drawY + r * checkScreenPx,
            checkScreenPx,
            checkScreenPx
          );
        }
      }
    }

    // Update Onion Skin cache only when frame / onion settings / structure changes (never mid-stroke!)
    const showOnion = st.onionSkin.enabled && !st.isPlaying && st.frames.length > 1;
    if (showOnion) {
      const cacheKey = [
        st.width,
        st.height,
        st.activeFrameIndex,
        st.frames.length,
        st.onionSkin.prevCount,
        st.onionSkin.nextCount,
        st.onionSkin.tintMode,
        st.onionSkin.opacity,
        st.onionSkin.ignoreBottomLayer,
        st.layers.map((l) => `${l.id}:${l.visible}:${l.opacity}:${l.excludeOnionSkin ?? 0}`).join(','),
      ].join('|');

      if (onionCacheKeyRef.current !== cacheKey) {
        onionCacheKeyRef.current = cacheKey;
        const onionBuf = renderOnionSkinBuffer(
          st.width,
          st.height,
          st.layers,
          st.frames,
          st.activeFrameIndex,
          st.celMatrix,
          runtimeCels,
          st.onionSkin
        );
        if (onionBuf) {
          if (!onionCanvasRef.current) {
            onionCanvasRef.current = document.createElement('canvas');
          }
          const oc = onionCanvasRef.current;
          oc.width = st.width;
          oc.height = st.height;
          const octx = oc.getContext('2d');
          if (octx) {
            const imgData = octx.createImageData(st.width, st.height);
            new Uint32Array(imgData.data.buffer).set(onionBuf);
            octx.putImageData(imgData, 0, 0);
            hasOnionPixelsRef.current = true;
          }
        } else {
          hasOnionPixelsRef.current = false;
        }
      }
    }

    // Composite Pixel Art Surface + Colored Onion Skin (Nearest-Neighbor!)
    ctx.imageSmoothingEnabled = false;
    if (showOnion && hasOnionPixelsRef.current && onionCanvasRef.current && st.onionSkin.position === 'below') {
      ctx.drawImage(onionCanvasRef.current, drawX, drawY, drawW, drawH);
    }
    ctx.drawImage(backing, drawX, drawY, drawW, drawH);
    if (showOnion && hasOnionPixelsRef.current && onionCanvasRef.current && st.onionSkin.position === 'above') {
      ctx.drawImage(onionCanvasRef.current, drawX, drawY, drawW, drawH);
    }

    // 1. Pixel Grid (1x1) when zoomed in
    if (st.grids.showPixelGrid && st.zoom >= 8) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
      ctx.lineWidth = 1;
      const minX = Math.max(0, Math.floor(-drawX / st.zoom));
      const maxX = Math.min(st.width, Math.ceil((cw - drawX) / st.zoom));
      const minY = Math.max(0, Math.floor(-drawY / st.zoom));
      const maxY = Math.min(st.height, Math.ceil((ch - drawY) / st.zoom));

      ctx.beginPath();
      for (let x = minX; x <= maxX; x++) {
        const sx = Math.round(drawX + x * st.zoom) + 0.5;
        ctx.moveTo(sx, drawY + minY * st.zoom);
        ctx.lineTo(sx, drawY + maxY * st.zoom);
      }
      for (let y = minY; y <= maxY; y++) {
        const sy = Math.round(drawY + y * st.zoom) + 0.5;
        ctx.moveTo(drawX + minX * st.zoom, sy);
        ctx.lineTo(drawX + maxX * st.zoom, sy);
      }
      ctx.stroke();
    }

    // 2. Block Tile Grid (8x8, 16x16, 32x32, 64x64)
    if (st.grids.blockGridSize > 0) {
      const step = st.grids.blockGridSize;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = step; x < st.width; x += step) {
        const sx = Math.round(drawX + x * st.zoom) + 0.5;
        ctx.moveTo(sx, drawY);
        ctx.lineTo(sx, drawY + drawH);
      }
      for (let y = step; y < st.height; y += step) {
        const sy = Math.round(drawY + y * st.zoom) + 0.5;
        ctx.moveTo(drawX, sy);
        ctx.lineTo(drawX + drawW, sy);
      }
      ctx.stroke();
    }

    // 3. Isometric 2:1 Grid
    if (st.grids.showIsometricGrid) {
      const isoStepY = 16; // 32x16 diamond cells
      ctx.strokeStyle = 'rgba(167, 139, 250, 0.32)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const span = st.width + st.height * 2;
      for (let y0 = -span; y0 <= span; y0 += isoStepY) {
        // Down-right 2:1 slope: y = y0 + 0.5 * x
        ctx.moveTo(drawX, drawY + y0 * st.zoom);
        ctx.lineTo(drawX + st.width * st.zoom, drawY + (y0 + st.width * 0.5) * st.zoom);
        // Up-right 2:1 slope: y = y0 - 0.5 * x
        ctx.moveTo(drawX, drawY + y0 * st.zoom);
        ctx.lineTo(drawX + st.width * st.zoom, drawY + (y0 - st.width * 0.5) * st.zoom);
      }
      ctx.stroke();
    }

    // 4. Symmetry Axes
    if (st.symmetryMode !== 'none') {
      ctx.save();
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      if (st.symmetryMode === 'horizontal' || st.symmetryMode === 'quad') {
        const sx = drawX + (st.width / 2) * st.zoom;
        ctx.moveTo(sx, drawY);
        ctx.lineTo(sx, drawY + drawH);
      }
      if (st.symmetryMode === 'vertical' || st.symmetryMode === 'quad') {
        const sy = drawY + (st.height / 2) * st.zoom;
        ctx.moveTo(drawX, sy);
        ctx.lineTo(drawX + drawW, sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore(); // end clip

    // Canvas border frame
    ctx.strokeStyle = '#323542';
    ctx.lineWidth = 1;
    ctx.strokeRect(drawX - 0.5, drawY - 0.5, drawW + 1, drawH + 1);

    // 5. Selection Marching Ants or Floating Selection Bounding Box
    if (runtimeFloating) {
      const fx = drawX + runtimeFloating.x * st.zoom;
      const fy = drawY + runtimeFloating.y * st.zoom;
      const fw = runtimeFloating.surface.width * st.zoom;
      const fh = runtimeFloating.surface.height * st.zoom;

      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.lineDashOffset = -antsOffsetRef.current;
      ctx.strokeRect(fx, fy, fw, fh);
      ctx.restore();
    } else if (!runtimeSelection.isEmpty && runtimeSelection.bounds) {
      const b = runtimeSelection.bounds;
      ctx.save();
      ctx.lineWidth = 1.5;
      // Draw crisp boundary edges of selection mask
      ctx.beginPath();
      for (let y = b.y; y < b.y + b.height; y++) {
        for (let x = b.x; x < b.x + b.width; x++) {
          if (!runtimeSelection.isSelectedRaw(x, y)) continue;
          const sx = drawX + x * st.zoom;
          const sy = drawY + y * st.zoom;
          if (!runtimeSelection.isSelectedRaw(x, y - 1)) {
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx + st.zoom, sy);
          }
          if (!runtimeSelection.isSelectedRaw(x, y + 1)) {
            ctx.moveTo(sx, sy + st.zoom);
            ctx.lineTo(sx + st.zoom, sy + st.zoom);
          }
          if (!runtimeSelection.isSelectedRaw(x - 1, y)) {
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx, sy + st.zoom);
          }
          if (!runtimeSelection.isSelectedRaw(x + 1, y)) {
            ctx.moveTo(sx + st.zoom, sy);
            ctx.lineTo(sx + st.zoom, sy + st.zoom);
          }
        }
      }
      ctx.strokeStyle = '#000000';
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.setLineDash([4, 4]);
      ctx.lineDashOffset = -antsOffsetRef.current;
      ctx.stroke();
      ctx.restore();
    }

    // Live Freehand Lasso Path Preview
    if (lassoPointsRef.current.length > 1) {
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      lassoPointsRef.current.forEach((pt, i) => {
        const sx = drawX + (pt.x + 0.5) * st.zoom;
        const sy = drawY + (pt.y + 0.5) * st.zoom;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }

    // 6. Brush Footprint & Virtual Offset Finger Cursor
    if (cursorDocPos) {
      const isCustom =
        st.activeTool === 'pencil' && st.brushShape === 'custom' && st.customBrush !== null;
      const isBrushTool = st.activeTool === 'pencil' || st.activeTool === 'eraser';
      const footW = isCustom
        ? st.customBrush!.width
        : isBrushTool
          ? st.brushSize
          : 1;
      const footH = isCustom
        ? st.customBrush!.height
        : isBrushTool
          ? st.brushSize
          : 1;
      const halfW = Math.floor(footW / 2);
      const halfH = Math.floor(footH / 2);
      const bx = drawX + (cursorDocPos.x - (isBrushTool ? halfW : 0)) * st.zoom;
      const by = drawY + (cursorDocPos.y - (isBrushTool ? halfH : 0)) * st.zoom;
      const bw = footW * st.zoom;
      const bh = footH * st.zoom;

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, Math.max(2, bw - 1), Math.max(2, bh - 1));

      if (fingerScreenPos && st.prefs.fingerDrawMode && st.prefs.fingerOffsetCursor) {
        const cx = bx + bw / 2;
        const cy = by + bw / 2;
        ctx.save();
        ctx.strokeStyle = 'rgba(124, 92, 255, 0.85)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(fingerScreenPos.x, fingerScreenPos.y);
        ctx.lineTo(cx, cy);
        ctx.stroke();
        ctx.fillStyle = 'rgba(124, 92, 255, 0.35)';
        ctx.beginPath();
        ctx.arc(fingerScreenPos.x, fingerScreenPos.y, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    ctx.restore();
  }, [cursorDocPos, fingerScreenPos]);

  // Repaint whenever store state or cursor changes
  useEffect(() => {
    paintViewport();
  }, [
    paintViewport,
    projectId,
    width,
    height,
    layers,
    activeLayerId,
    frames,
    activeFrameIndex,
    isPlaying,
    onionSkin,
    renderRevision,
    zoom,
    panX,
    panY,
    activeTool,
    grids,
    symmetryMode,
  ]);

  // Main Canvas Animation Playback Timer (per-frame ms + Tag forward/reverse/pingpong)
  useEffect(() => {
    if (!isPlaying || frames.length <= 1) return;
    const curFrame = frames[activeFrameIndex];
    const delay = Math.max(16, curFrame?.durationMs ?? 100);
    const activeTag = loopTagOnly && activeTagId ? (tags.find((t) => t.id === activeTagId) ?? null) : null;

    const timer = setTimeout(() => {
      const { nextIndex, nextDir } = computeNextPlaybackFrame(
        activeFrameIndex,
        pingPongDirRef.current,
        frames.length,
        activeTag
      );
      pingPongDirRef.current = nextDir;
      onionCacheKeyRef.current = '';
      useEditorStore.getState().setActiveFrame(nextIndex);
    }, delay);

    return () => clearTimeout(timer);
  }, [isPlaying, activeFrameIndex, frames, loopTagOnly, activeTagId, tags]);

  // Animate marching ants only while a selection is active
  const hasSel = useEditorStore((s) => s.hasSelection || s.hasFloatingSelection);
  useEffect(() => {
    if (!hasSel) return;
    const timer = setInterval(() => {
      antsOffsetRef.current = (antsOffsetRef.current + 1) % 16;
      paintViewport();
    }, 90);
    return () => clearInterval(timer);
  }, [hasSel, paintViewport]);

  // Handle window/container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => paintViewport());
    ro.observe(el);
    return () => ro.disconnect();
  }, [paintViewport]);

  const sampleCompositeColorAt = useCallback((docX: number, docY: number): number | null => {
    const st = useEditorStore.getState();
    if (docX < 0 || docY < 0 || docX >= st.width || docY >= st.height) return null;
    runtimeCompositor.compositeDirty(st.layers, (id) => getActiveSurface(id));
    const c = runtimeCompositor.buffer32[docY * st.width + docX];
    if ((c >>> 24) === 0) return null;
    // Force full alpha on picked swatch so drawing immediately works
    return (c | 0xff000000) >>> 0;
  }, []);

  const cancelOngoingStroke = useCallback(() => {
    if (activeTxRef.current) {
      // Revert uncommitted pixels from surface
      const tx = activeTxRef.current;
      activeTxRef.current = null;
      const entry = tx.commit();
      if (entry && entry.kind === 'tiles') {
        for (const p of entry.patches) {
          const surf = runtimeCels.get(p.surfaceId);
          surf?.restoreTile(p.tileKey, p.before);
        }
      }
    }
    previewSurfaceRef.current = null;
    ppFilterRef.current = null;
    shapeStartRef.current = null;
    moveStartRef.current = null;
    activeStrokePointerId.current = null;
    activeStrokeTool.current = null;
    runtimeCompositor.markAllDirty();
    paintViewport();
  }, [paintViewport]);

  const beginToolAt = useCallback(
    (
      pointerId: number,
      effectiveTool: ToolId,
      docPt: Point,
      clientX: number,
      clientY: number,
      pressure: number,
      useSecondaryColor: boolean,
      isFingerOffset: boolean
    ) => {
      const st = useEditorStore.getState();

      if (effectiveTool === 'eyedropper') {
        activeStrokePointerId.current = pointerId;
        activeStrokeTool.current = 'eyedropper';
        activeStrokeIsFingerOffset.current = isFingerOffset;
        const picked = sampleCompositeColorAt(docPt.x, docPt.y);
        if (picked !== null) {
          st.setPrimaryColor(picked);
          setLoupe({ screenX: clientX, screenY: clientY, color: picked });
        }
        return;
      }

      if (effectiveTool === 'selectRect') {
        if (runtimeFloating) st.commitFloatingSelection();
        activeStrokePointerId.current = pointerId;
        activeStrokeTool.current = 'selectRect';
        activeStrokeIsFingerOffset.current = isFingerOffset;
        shapeStartRef.current = docPt;
        runtimeSelection.setRect(docPt.x, docPt.y, docPt.x, docPt.y);
        useEditorStore.setState({ hasSelection: !runtimeSelection.isEmpty });
        paintViewport();
        return;
      }

      if (effectiveTool === 'selectLasso') {
        if (runtimeFloating) st.commitFloatingSelection();
        activeStrokePointerId.current = pointerId;
        activeStrokeTool.current = 'selectLasso';
        activeStrokeIsFingerOffset.current = isFingerOffset;
        lassoPointsRef.current = [docPt];
        runtimeSelection.clear();
        useEditorStore.setState({ hasSelection: false });
        paintViewport();
        return;
      }

      if (effectiveTool === 'magicWand') {
        if (runtimeFloating) st.commitFloatingSelection();
        const surf = getActiveSurface(st.activeLayerId);
        if (surf) {
          runtimeSelection.magicWand(surf, docPt.x, docPt.y, st.wandContiguous);
          useEditorStore.setState({ hasSelection: !runtimeSelection.isEmpty });
          paintViewport();
        }
        return;
      }

      if (effectiveTool === 'move') {
        if (!runtimeFloating && !runtimeSelection.isEmpty) {
          st.liftSelectionToFloating(true);
        } else if (!runtimeFloating) {
          // Select all on active layer and lift so Move works immediately on whole layer too
          const surf = getActiveSurface(st.activeLayerId);
          if (surf && surf.tiles.size > 0) {
            runtimeSelection.selectAll();
            st.liftSelectionToFloating(true);
          }
        }
        if (runtimeFloating) {
          activeStrokePointerId.current = pointerId;
          activeStrokeTool.current = 'move';
          activeStrokeIsFingerOffset.current = isFingerOffset;
          moveStartRef.current = {
            pointerDocX: docPt.x,
            pointerDocY: docPt.y,
            origFloatX: runtimeFloating.x,
            origFloatY: runtimeFloating.y,
            origCenterX: runtimeFloating.centerX,
            origCenterY: runtimeFloating.centerY,
          };
        }
        return;
      }

      // Check active layer writable
      const layer = st.layers.find((l) => l.id === st.activeLayerId);
      if (!layer || layer.type !== 'layer') {
        st.showToast('Select a pixel layer to draw');
        return;
      }
      if (layer.locked || !layer.visible) {
        st.showToast(layer.locked ? 'Layer is locked' : 'Layer is hidden');
        return;
      }
      const celId = getActiveCelId(st.activeLayerId);
      const surf = celId ? runtimeCels.get(celId) : undefined;
      if (!celId || !surf) return;

      const drawColor =
        effectiveTool === 'eraser' ? 0 : useSecondaryColor ? st.secondaryColor : st.primaryColor;

      if (effectiveTool === 'bucket') {
        const tx = new TileTransaction('Bucket Fill', celId, surf);
        floodFillSurface(
          surf,
          tx,
          docPt.x,
          docPt.y,
          drawColor,
          st.bucketContiguous,
          layer.alphaLock,
          runtimeSelection
        );
        onionCacheKeyRef.current = '';
        st.commitTileTransaction(tx);
        return;
      }

      if (effectiveTool === 'line' || effectiveTool === 'rect' || effectiveTool === 'ellipse') {
        activeStrokePointerId.current = pointerId;
        activeStrokeTool.current = effectiveTool;
        activeStrokeIsFingerOffset.current = isFingerOffset;
        shapeStartRef.current = docPt;
        previewSurfaceRef.current = new TiledSurface(st.width, st.height);
        stampBrushPoint(
          docPt.x,
          docPt.y,
          previewSurfaceRef.current,
          (x, y, c) => previewSurfaceRef.current?.setPixel(x, y, c),
          {
            size: st.brushSize,
            shape: st.brushShape,
            customBrush: st.customBrush,
            color: drawColor,
            dither: st.ditherMode,
            symmetry: st.symmetryMode,
            alphaLock: false,
            shadeMode: 'off',
            palette: st.palette,
            selection: runtimeSelection,
          }
        );
        paintViewport();
        return;
      }

      // Freehand Pencil or Eraser
      activeStrokePointerId.current = pointerId;
      activeStrokeTool.current = effectiveTool;
      activeStrokeIsFingerOffset.current = isFingerOffset;
      const tx = new TileTransaction(
        effectiveTool === 'eraser' ? 'Erase' : 'Brush Stroke',
        celId,
        surf
      );
      activeTxRef.current = tx;
      shadedSetRef.current.clear();
      lastDocPtRef.current = docPt;

      const effectiveSize =
        st.prefs.pressureToSize && pressure > 0
          ? Math.max(1, Math.round(st.brushSize * Math.min(1, pressure * 1.25)))
          : st.brushSize;

      const usePP =
        effectiveTool === 'pencil' &&
        st.brushShape !== 'custom' &&
        st.pixelPerfect &&
        effectiveSize === 1 &&
        st.ditherMode === 'none';

      const stampFn = (pt: Point) => {
        stampBrushPoint(
          pt.x,
          pt.y,
          surf,
          (x, y, c, al) => {
            if (tx.setPixel(x, y, c, al)) {
              runtimeCompositor.markTileDirty(x >> TILE_SHIFT, y >> TILE_SHIFT);
            }
          },
          {
            size: effectiveSize,
            shape: effectiveTool === 'eraser' && st.brushShape === 'custom' ? 'square' : st.brushShape,
            customBrush: effectiveTool === 'eraser' ? null : st.customBrush,
            color: drawColor,
            dither: effectiveTool === 'eraser' ? 'none' : st.ditherMode,
            symmetry: st.symmetryMode,
            alphaLock: effectiveTool === 'eraser' ? false : layer.alphaLock,
            shadeMode: effectiveTool === 'eraser' ? 'off' : st.shadeMode,
            palette: st.palette,
            shadedOnce: shadedSetRef.current,
            selection: runtimeSelection,
          }
        );
      };

      if (usePP) {
        const filter = new PixelPerfectFilter();
        ppFilterRef.current = filter;
        for (const p of filter.push(docPt)) stampFn(p);
      } else {
        ppFilterRef.current = null;
        stampFn(docPt);
      }

      paintViewport();
    },
    [paintViewport, sampleCompositeColorAt]
  );

  const continueToolAt = useCallback(
    (
      docPt: Point,
      clientX: number,
      clientY: number,
      pressure: number,
      shiftKey: boolean,
      useSecondaryColor: boolean
    ) => {
      const tool = activeStrokeTool.current;
      if (!tool) return;
      const st = useEditorStore.getState();

      if (tool === 'eyedropper') {
        const picked = sampleCompositeColorAt(docPt.x, docPt.y);
        if (picked !== null) {
          st.setPrimaryColor(picked);
          setLoupe({ screenX: clientX, screenY: clientY, color: picked });
        }
        return;
      }

      if (tool === 'selectRect' && shapeStartRef.current) {
        runtimeSelection.setRect(
          shapeStartRef.current.x,
          shapeStartRef.current.y,
          docPt.x,
          docPt.y
        );
        useEditorStore.setState({ hasSelection: !runtimeSelection.isEmpty });
        paintViewport();
        return;
      }

      if (tool === 'selectLasso') {
        const pts = lassoPointsRef.current;
        const last = pts[pts.length - 1];
        if (!last || last.x !== docPt.x || last.y !== docPt.y) {
          pts.push(docPt);
          paintViewport();
        }
        return;
      }

      if (tool === 'move' && moveStartRef.current && runtimeFloating) {
        const dx = docPt.x - moveStartRef.current.pointerDocX;
        const dy = docPt.y - moveStartRef.current.pointerDocY;
        runtimeFloating.x = moveStartRef.current.origFloatX + dx;
        runtimeFloating.y = moveStartRef.current.origFloatY + dy;
        runtimeFloating.centerX = moveStartRef.current.origCenterX + dx;
        runtimeFloating.centerY = moveStartRef.current.origCenterY + dy;
        paintViewport();
        return;
      }

      if (
        (tool === 'line' || tool === 'rect' || tool === 'ellipse') &&
        shapeStartRef.current
      ) {
        const start = shapeStartRef.current;
        let end = docPt;
        if (tool === 'line' && (st.angleSnap || shiftKey)) {
          end = snapPixelArtLine(start.x, start.y, docPt.x, docPt.y);
        } else if ((tool === 'rect' || tool === 'ellipse') && (st.angleSnap || shiftKey)) {
          const size = Math.max(Math.abs(docPt.x - start.x), Math.abs(docPt.y - start.y));
          end = {
            x: start.x + (docPt.x >= start.x ? size : -size),
            y: start.y + (docPt.y >= start.y ? size : -size),
          };
        }

        const preview = new TiledSurface(st.width, st.height);
        const pts =
          tool === 'line'
            ? rasterizeLine(start.x, start.y, end.x, end.y)
            : tool === 'rect'
              ? rasterizeRect(start.x, start.y, end.x, end.y, st.shapeFilled)
              : rasterizeEllipse(start.x, start.y, end.x, end.y, st.shapeFilled);

        const drawColor = useSecondaryColor ? st.secondaryColor : st.primaryColor;
        for (const p of pts) {
          stampBrushPoint(
            p.x,
            p.y,
            preview,
            (x, y, c) => preview.setPixel(x, y, c),
            {
              size: tool === 'line' ? st.brushSize : st.shapeFilled ? 1 : st.brushSize,
              shape: st.brushShape,
              color: drawColor,
              dither: st.ditherMode,
              symmetry: st.symmetryMode,
              alphaLock: false,
              shadeMode: 'off',
              palette: st.palette,
              selection: runtimeSelection,
            }
          );
        }
        previewSurfaceRef.current = preview;
        paintViewport();
        return;
      }

      // Freehand Pencil or Eraser
      const tx = activeTxRef.current;
      const surf = getActiveSurface(st.activeLayerId);
      const layer = st.layers.find((l) => l.id === st.activeLayerId);
      if (!tx || !surf || !layer) return;

      const drawColor =
        tool === 'eraser' ? 0 : useSecondaryColor ? st.secondaryColor : st.primaryColor;
      const effectiveSize =
        st.prefs.pressureToSize && pressure > 0
          ? Math.max(1, Math.round(st.brushSize * Math.min(1, pressure * 1.25)))
          : st.brushSize;

      const stampFn = (pt: Point) => {
        stampBrushPoint(
          pt.x,
          pt.y,
          surf,
          (x, y, c, al) => {
            if (tx.setPixel(x, y, c, al)) {
              runtimeCompositor.markTileDirty(x >> TILE_SHIFT, y >> TILE_SHIFT);
            }
          },
          {
            size: effectiveSize,
            shape: tool === 'eraser' && st.brushShape === 'custom' ? 'square' : st.brushShape,
            customBrush: tool === 'eraser' ? null : st.customBrush,
            color: drawColor,
            dither: tool === 'eraser' ? 'none' : st.ditherMode,
            symmetry: st.symmetryMode,
            alphaLock: tool === 'eraser' ? false : layer.alphaLock,
            shadeMode: tool === 'eraser' ? 'off' : st.shadeMode,
            palette: st.palette,
            shadedOnce: shadedSetRef.current,
            selection: runtimeSelection,
          }
        );
      };

      if (ppFilterRef.current) {
        for (const p of ppFilterRef.current.push(docPt)) {
          stampFn(p);
        }
      } else {
        const prev = lastDocPtRef.current ?? docPt;
        const linePts = rasterizeLine(prev.x, prev.y, docPt.x, docPt.y);
        for (const p of linePts) {
          stampFn(p);
        }
      }

      lastDocPtRef.current = docPt;
      paintViewport();
    },
    [paintViewport, sampleCompositeColorAt]
  );

  const finishTool = useCallback(() => {
    const tool = activeStrokeTool.current;
    const st = useEditorStore.getState();

    if (tool === 'eyedropper') {
      setLoupe(null);
    } else if (tool === 'selectLasso') {
      if (lassoPointsRef.current.length >= 2) {
        runtimeSelection.setLassoPolygon(lassoPointsRef.current);
      }
      lassoPointsRef.current = [];
      useEditorStore.setState({ hasSelection: !runtimeSelection.isEmpty });
    } else if (
      (tool === 'line' || tool === 'rect' || tool === 'ellipse') &&
      previewSurfaceRef.current
    ) {
      const celId = getActiveCelId(st.activeLayerId);
      const surf = celId ? runtimeCels.get(celId) : undefined;
      const layer = st.layers.find((l) => l.id === st.activeLayerId);
      if (celId && surf && layer && layer.type === 'layer' && !layer.locked) {
        const tx = new TileTransaction('Draw Shape', celId, surf);
        const prev = previewSurfaceRef.current;
        for (let y = 0; y < prev.height; y++) {
          for (let x = 0; x < prev.width; x++) {
            const c = prev.getPixel(x, y);
            if ((c >>> 24) !== 0) {
              tx.setPixel(x, y, c, layer.alphaLock);
            }
          }
        }
        previewSurfaceRef.current = null;
        onionCacheKeyRef.current = '';
        runtimeCompositor.markAllDirty();
        st.commitTileTransaction(tx);
      } else {
        previewSurfaceRef.current = null;
        runtimeCompositor.markAllDirty();
      }
    } else if (activeTxRef.current) {
      const tx = activeTxRef.current;
      const surf = getActiveSurface(st.activeLayerId);
      const layer = st.layers.find((l) => l.id === st.activeLayerId);
      if (ppFilterRef.current && surf && layer) {
        for (const p of ppFilterRef.current.flush()) {
          stampBrushPoint(
            p.x,
            p.y,
            surf,
            (x, y, c, al) => {
              if (tx.setPixel(x, y, c, al)) {
                runtimeCompositor.markTileDirty(x >> TILE_SHIFT, y >> TILE_SHIFT);
              }
            },
            {
              size: 1,
              shape: st.brushShape,
              color: st.primaryColor,
              dither: 'none',
              symmetry: st.symmetryMode,
              alphaLock: layer.alphaLock,
              shadeMode: st.shadeMode,
              palette: st.palette,
              shadedOnce: shadedSetRef.current,
              selection: runtimeSelection,
            }
          );
        }
      }
      activeTxRef.current = null;
      ppFilterRef.current = null;
      st.commitTileTransaction(tx);
    }

    shapeStartRef.current = null;
    moveStartRef.current = null;
    activeStrokePointerId.current = null;
    activeStrokeTool.current = null;
    paintViewport();
  }, [paintViewport]);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const st = useEditorStore.getState();

    // 1. STYLUS (Samsung S Pen / Apple Pencil)
    if (e.pointerType === 'pen') {
      clearLongPressTimer();
      isHoldEyedropperRef.current = false;
      panDragRef.current = null;
      pinchStateRef.current = null;
      setFingerScreenPos(null);

      // Detect S Pen side barrel button (buttons bitmask 32 / button 5 or secondary button 2)
      const isBarrelPressed = (e.buttons & 32) !== 0 || e.button === 5 || e.button === 2;
      let toolToUse = st.activeTool;
      if (spacePressed || st.activeTool === 'pan') {
        panDragRef.current = {
          pointerId: e.pointerId,
          startScreenX: e.clientX,
          startScreenY: e.clientY,
          origPanX: st.panX,
          origPanY: st.panY,
        };
        return;
      }
      if (isBarrelPressed || e.altKey) {
        toolToUse = e.altKey ? 'eyedropper' : st.prefs.sPenButtonAction;
      }

      const pt = screenToDoc(e.clientX, e.clientY, false);
      setCursorDocPos(pt);
      beginToolAt(e.pointerId, toolToUse, pt, e.clientX, e.clientY, e.pressure, false, false);
      return;
    }

    // 2. TOUCH (Fingers: Gestures, Pan/Zoom, Long-Press Eyedropper, or Hybrid Finger Offset Draw)
    if (e.pointerType === 'touch') {
      const now = performance.now();
      if (touchesRef.current.size === 0) {
        maxTouchCountInGesture.current = 0;
        maxTouchMovedPx.current = 0;
        gestureStartTime.current = now;
      }

      touchesRef.current.set(e.pointerId, {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        x: e.clientX,
        y: e.clientY,
        downTime: now,
      });

      const count = touchesRef.current.size;
      if (count > maxTouchCountInGesture.current) {
        maxTouchCountInGesture.current = count;
      }

      if (count >= 2) {
        // Cancel any 1-finger hold or accidental start of finger stroke
        clearLongPressTimer();
        isHoldEyedropperRef.current = false;
        setLoupe(null);
        panDragRef.current = null;
        if (activeStrokePointerId.current !== null) {
          cancelOngoingStroke();
        }

        if (count === 2) {
          const pts = Array.from(touchesRef.current.values());
          const midX = (pts[0].x + pts[1].x) / 2;
          const midY = (pts[0].y + pts[1].y) / 2;
          const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          pinchStateRef.current = { lastMidX: midX, lastMidY: midY, lastDist: Math.max(10, dist) };
        }
        return;
      }

      // Single finger down
      if (st.prefs.fingerDrawMode && st.activeTool !== 'pan') {
        const useOffset = st.prefs.fingerOffsetCursor;
        const rect = e.currentTarget.getBoundingClientRect();
        if (useOffset) {
          setFingerScreenPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
        }
        const pt = screenToDoc(e.clientX, e.clientY, useOffset);
        setCursorDocPos(pt);
        beginToolAt(e.pointerId, st.activeTool, pt, e.clientX, e.clientY, 0.5, false, useOffset);
      } else {
        // Default Pen-First Mode: 1 finger pans + 380ms stationary hold triggers Quick Eyedropper!
        panDragRef.current = {
          pointerId: e.pointerId,
          startScreenX: e.clientX,
          startScreenY: e.clientY,
          origPanX: st.panX,
          origPanY: st.panY,
        };

        clearLongPressTimer();
        const startClientX = e.clientX;
        const startClientY = e.clientY;
        longPressTimerRef.current = setTimeout(() => {
          if (touchesRef.current.size === 1 && maxTouchMovedPx.current < 9) {
            panDragRef.current = null;
            isHoldEyedropperRef.current = true;
            const docPt = screenToDoc(startClientX, startClientY, false);
            const picked = sampleCompositeColorAt(docPt.x, docPt.y);
            if (picked !== null) {
              useEditorStore.getState().setPrimaryColor(picked);
              setLoupe({ screenX: startClientX, screenY: startClientY, color: picked });
            }
          }
        }, 380);
      }
      return;
    }

    // 3. MOUSE (PC / iPad Trackpad)
    if (e.button === 1 || spacePressed || st.activeTool === 'pan') {
      panDragRef.current = {
        pointerId: e.pointerId,
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        origPanX: st.panX,
        origPanY: st.panY,
      };
      return;
    }

    const isRightClick = e.button === 2;
    const toolToUse: ToolId = e.altKey || isRightClick ? 'eyedropper' : st.activeTool;
    const pt = screenToDoc(e.clientX, e.clientY, false);
    setCursorDocPos(pt);
    beginToolAt(e.pointerId, toolToUse, pt, e.clientX, e.clientY, 0.5, false, false);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const st = useEditorStore.getState();

    if (e.pointerType === 'touch') {
      const info = touchesRef.current.get(e.pointerId);
      if (info) {
        info.x = e.clientX;
        info.y = e.clientY;
        const moved = Math.hypot(info.x - info.startX, info.y - info.startY);
        if (moved > maxTouchMovedPx.current) {
          maxTouchMovedPx.current = moved;
        }
        if (moved > 9) {
          clearLongPressTimer();
        }
      }

      if (isHoldEyedropperRef.current) {
        const docPt = screenToDoc(e.clientX, e.clientY, false);
        const picked = sampleCompositeColorAt(docPt.x, docPt.y);
        if (picked !== null) {
          st.setPrimaryColor(picked);
          setLoupe({ screenX: e.clientX, screenY: e.clientY, color: picked });
        }
        return;
      }

      if (touchesRef.current.size === 2 && pinchStateRef.current) {
        const pts = Array.from(touchesRef.current.values());
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));

        const rect = e.currentTarget.getBoundingClientRect();
        const localMidX = midX - rect.left;
        const localMidY = midY - rect.top;

        const scaleFactor = dist / pinchStateRef.current.lastDist;
        const newZoom = Math.max(0.25, Math.min(96, st.zoom * scaleFactor));

        // Zoom anchored at pinch midpoint + pan delta
        const worldX = (localMidX - st.panX) / st.zoom;
        const worldY = (localMidY - st.panY) / st.zoom;
        const dMidX = midX - pinchStateRef.current.lastMidX;
        const dMidY = midY - pinchStateRef.current.lastMidY;

        const newPanX = localMidX - worldX * newZoom + dMidX;
        const newPanY = localMidY - worldY * newZoom + dMidY;

        st.setViewport(newZoom, newPanX, newPanY);
        pinchStateRef.current = { lastMidX: midX, lastMidY: midY, lastDist: dist };
        return;
      }
    }

    if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
      const dx = e.clientX - panDragRef.current.startScreenX;
      const dy = e.clientY - panDragRef.current.startScreenY;
      st.setViewport(st.zoom, panDragRef.current.origPanX + dx, panDragRef.current.origPanY + dy);
      return;
    }

    const isFingerOffset =
      e.pointerType === 'touch' && st.prefs.fingerDrawMode && st.prefs.fingerOffsetCursor;
    if (isFingerOffset) {
      const rect = e.currentTarget.getBoundingClientRect();
      setFingerScreenPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    }

    if (activeStrokePointerId.current === e.pointerId) {
      // Use coalesced high-frequency stylus events (120Hz S Pen / 240Hz Apple Pencil)
      const nativeEvt = e.nativeEvent as PointerEvent;
      const coalesced =
        typeof (nativeEvt as Partial<PointerEvent>).getCoalescedEvents === 'function' &&
        activeStrokeTool.current === 'pencil'
          ? nativeEvt.getCoalescedEvents()
          : [nativeEvt];

      const eventsToProcess = coalesced.length > 0 ? coalesced : [nativeEvt];
      for (const ce of eventsToProcess) {
        const pt = screenToDoc(ce.clientX, ce.clientY, activeStrokeIsFingerOffset.current);
        continueToolAt(pt, ce.clientX, ce.clientY, ce.pressure, e.shiftKey, false);
      }
      const latestPt = screenToDoc(e.clientX, e.clientY, activeStrokeIsFingerOffset.current);
      setCursorDocPos(latestPt);
      return;
    }

    if (e.pointerType !== 'touch') {
      setCursorDocPos(screenToDoc(e.clientX, e.clientY, false));
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    clearLongPressTimer();

    if (e.pointerType === 'touch') {
      touchesRef.current.delete(e.pointerId);

      if (isHoldEyedropperRef.current && touchesRef.current.size === 0) {
        isHoldEyedropperRef.current = false;
        setLoupe(null);
        return;
      }

      if (touchesRef.current.size < 2) {
        pinchStateRef.current = null;
      }

      // Check 2-finger Tap = Undo, 3-finger Tap = Redo when all fingers lift!
      if (touchesRef.current.size === 0) {
        setFingerScreenPos(null);
        const elapsed = performance.now() - gestureStartTime.current;
        if (maxTouchCountInGesture.current === 2 && elapsed < 280 && maxTouchMovedPx.current < 16) {
          useEditorStore.getState().undo();
          useEditorStore.getState().showToast('Undo');
          maxTouchCountInGesture.current = 0;
          return;
        }
        if (maxTouchCountInGesture.current === 3 && elapsed < 300 && maxTouchMovedPx.current < 18) {
          useEditorStore.getState().redo();
          useEditorStore.getState().showToast('Redo');
          maxTouchCountInGesture.current = 0;
          return;
        }
        maxTouchCountInGesture.current = 0;
      }
    }

    if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
      panDragRef.current = null;
    }

    if (activeStrokePointerId.current === e.pointerId) {
      finishTool();
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const st = useEditorStore.getState();
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const newZoom = Math.max(0.25, Math.min(96, st.zoom * factor));
    const worldX = (mx - st.panX) / st.zoom;
    const worldY = (my - st.panY) / st.zoom;

    st.setViewport(newZoom, mx - worldX * newZoom, my - worldY * newZoom);
  };

  return (
    <div
      ref={containerRef}
      className="viewport-container"
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas
        ref={displayCanvasRef}
        className="viewport-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        onPointerLeave={() => {
          if (activeStrokePointerId.current === null) {
            setCursorDocPos(null);
          }
        }}
        onWheel={handleWheel}
      />

      {/* Quick Eyedropper Magnified Color Loupe */}
      {loupe && (
        <div
          className="eyedropper-loupe"
          style={{
            left: loupe.screenX,
            top: loupe.screenY - 68,
            borderColor: packedToCss(loupe.color),
          }}
        >
          <span
            className="eyedropper-swatch"
            style={{ backgroundColor: packedToCss(loupe.color) }}
          />
          <span className="eyedropper-hex">{packedToHex(loupe.color).toUpperCase()}</span>
        </div>
      )}

      {/* Subtle Canvas HUD Pill (Zoom, Resolution & Coordinates) */}
      <div className="viewport-hud">
        <span>
          {width}×{height}
        </span>
        <span className="hud-sep">•</span>
        <button
          type="button"
          className="hud-zoom-btn"
          onClick={() => {
            const el = containerRef.current;
            if (el) {
              useEditorStore.getState().fitViewport(el.clientWidth, el.clientHeight);
            }
          }}
          title="Tap to Fit Canvas"
        >
          {Math.round(zoom * 100)}%
        </button>
        {cursorDocPos &&
          cursorDocPos.x >= 0 &&
          cursorDocPos.y >= 0 &&
          cursorDocPos.x < width &&
          cursorDocPos.y < height && (
            <>
              <span className="hud-sep">•</span>
              <span>
                {cursorDocPos.x},{cursorDocPos.y}
              </span>
            </>
          )}
      </div>
    </div>
  );
};
