import React, { useEffect, useRef, useState } from 'react';
import { GripHorizontal, Pause, Play, X } from 'lucide-react';
import { computeNextPlaybackFrame } from '../engine/animation';
import { LayerCompositor } from '../engine/compositor';
import { getSurfaceAtFrame, useEditorStore } from '../store/editorStore';

/**
 * Draggable live Animation Preview floating window (Aseprite-style).
 * Plays the animation continuously in the corner even while the user paints on a single frame!
 */
export const AnimationPreviewWindow: React.FC = () => {
  const open = useEditorStore((s) => s.previewWindowOpen);
  const setOpen = useEditorStore((s) => s.setPreviewWindowOpen);
  const width = useEditorStore((s) => s.width);
  const height = useEditorStore((s) => s.height);
  const layers = useEditorStore((s) => s.layers);
  const frames = useEditorStore((s) => s.frames);
  const activeFrameIndex = useEditorStore((s) => s.activeFrameIndex);
  const tags = useEditorStore((s) => s.tags);
  const activeTagId = useEditorStore((s) => s.activeTagId);
  const loopTagOnly = useEditorStore((s) => s.loopTagOnly);
  const renderRevision = useEditorStore((s) => s.renderRevision);

  const [previewPlaying, setPreviewPlaying] = useState(true);
  const [previewFrameIdx, setPreviewFrameIdx] = useState(0);
  const [boxSize, setBoxSize] = useState<120 | 180 | 240>(160 as 180);
  const [pos, setPos] = useState({ x: 14, y: 14 });

  const pingPongDirRef = useRef<1 | -1>(1);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const compRef = useRef<LayerCompositor | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );

  useEffect(() => {
    if (!previewPlaying) {
      setPreviewFrameIdx(activeFrameIndex);
    }
  }, [activeFrameIndex, previewPlaying]);

  useEffect(() => {
    if (!open || !previewPlaying || frames.length <= 1) return;
    const safeIdx = Math.min(frames.length - 1, previewFrameIdx);
    const delay = Math.max(16, frames[safeIdx]?.durationMs ?? 100);
    const activeTag =
      loopTagOnly && activeTagId ? (tags.find((t) => t.id === activeTagId) ?? null) : null;

    const timer = setTimeout(() => {
      const { nextIndex, nextDir } = computeNextPlaybackFrame(
        safeIdx,
        pingPongDirRef.current,
        frames.length,
        activeTag
      );
      pingPongDirRef.current = nextDir;
      setPreviewFrameIdx(nextIndex);
    }, delay);

    return () => clearTimeout(timer);
  }, [open, previewPlaying, previewFrameIdx, frames, tags, activeTagId, loopTagOnly]);

  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const frameToShow = previewPlaying
      ? Math.min(frames.length - 1, previewFrameIdx)
      : activeFrameIndex;

    if (!compRef.current || compRef.current.width !== width || compRef.current.height !== height) {
      compRef.current = new LayerCompositor(width, height);
    }
    const comp = compRef.current;
    comp.markAllDirty();
    comp.compositeDirty(layers, (lid) => getSurfaceAtFrame(lid, frameToShow));

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = width;
    srcCanvas.height = height;
    const sctx = srcCanvas.getContext('2d');
    if (!sctx) return;
    const imgData = sctx.createImageData(width, height);
    new Uint32Array(imgData.data.buffer).set(comp.buffer32);
    sctx.putImageData(imgData, 0, 0);

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetDim = boxSize || 160;
    const scale = Math.min(targetDim / width, targetDim / height);
    const dispW = Math.max(48, Math.round(width * scale));
    const dispH = Math.max(48, Math.round(height * scale));

    canvas.style.width = `${dispW}px`;
    canvas.style.height = `${dispH}px`;
    canvas.width = Math.round(dispW * dpr);
    canvas.height = Math.round(dispH * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#191a20';
    ctx.fillRect(0, 0, dispW, dispH);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(srcCanvas, 0, 0, dispW, dispH);
  }, [
    open,
    width,
    height,
    layers,
    frames,
    previewFrameIdx,
    activeFrameIndex,
    previewPlaying,
    renderRevision,
    boxSize,
  ]);

  if (!open) return null;

  const shownIdx = previewPlaying
    ? Math.min(frames.length - 1, previewFrameIdx)
    : activeFrameIndex;

  return (
    <div
      className="floating-preview-card"
      style={{ left: pos.x, top: pos.y }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="floating-preview-header"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: pos.x,
            origY: pos.y,
          };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          setPos({
            x: Math.max(4, dragRef.current.origX + (e.clientX - dragRef.current.startX)),
            y: Math.max(4, dragRef.current.origY + (e.clientY - dragRef.current.startY)),
          });
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
      >
        <span className="preview-drag-title">
          <GripHorizontal size={13} /> Preview #{shownIdx + 1}
        </span>
        <div className="preview-header-btns">
          <button
            type="button"
            className="icon-btn-xs"
            onClick={() => setPreviewPlaying((p) => !p)}
            title={previewPlaying ? 'Pause Live Preview' : 'Play Live Preview'}
          >
            {previewPlaying ? <Pause size={12} /> : <Play size={12} />}
          </button>
          <button
            type="button"
            className="icon-btn-xs"
            onClick={() =>
              setBoxSize((s) => (s === 120 ? 180 : s === 180 ? 240 : 120))
            }
            title="Cycle Preview Window Size"
          >
            {boxSize === 120 ? 'S' : boxSize === 180 ? 'M' : 'L'}
          </button>
          <button
            type="button"
            className="icon-btn-xs"
            onClick={() => setOpen(false)}
            title="Close Preview"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="floating-preview-body">
        <canvas ref={canvasRef} className="floating-preview-canvas" />
      </div>
    </div>
  );
};
