import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  GripHorizontal,
  Hand,
  ImagePlus,
  Minimize2,
  Pipette,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { packedToCss, packedToHex, packRGBA } from '../engine/color';
import { useEditorStore } from '../store/editorStore';

export const ReferenceImageWindow: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const setPrimaryColor = useEditorStore((s) => s.setPrimaryColor);
  const showToast = useEditorStore((s) => s.showToast);

  const [imgElement, setImgElement] = useState<HTMLImageElement | null>(null);
  const [imgDataBuffer, setImgDataBuffer] = useState<{
    width: number;
    height: number;
    data: Uint8ClampedArray;
  } | null>(null);

  const [pos, setPos] = useState({ x: 64, y: 16 });
  const [boxDim, setBoxDim] = useState<170 | 240 | 320>(240);
  const [minimized, setMinimized] = useState(false);
  const [mode, setMode] = useState<'picker' | 'pan'>('picker');
  const [refZoom, setRefZoom] = useState(1);
  const [refPan, setRefPan] = useState({ x: 0, y: 0 });
  const [sampledColor, setSampledColor] = useState<number | null>(null);

  const viewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const windowDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const panDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const fitImage = useCallback(
    (img: HTMLImageElement, targetBox: number) => {
      const z = Math.min(targetBox / img.width, targetBox / img.height);
      setRefZoom(z);
      setRefPan({
        x: (targetBox - img.width * z) / 2,
        y: (targetBox - img.height * z) / 2,
      });
    },
    []
  );

  const handleFileLoad = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      // Cache pixel buffer up to 2048x2048 for instant 0ms eyedropper sampling
      const maxDim = 2048;
      const ratio = Math.min(1, maxDim / Math.max(img.width, img.height));
      const sw = Math.max(1, Math.round(img.width * ratio));
      const sh = Math.max(1, Math.round(img.height * ratio));

      const off = document.createElement('canvas');
      off.width = sw;
      off.height = sh;
      const octx = off.getContext('2d');
      if (octx) {
        octx.drawImage(img, 0, 0, sw, sh);
        const idata = octx.getImageData(0, 0, sw, sh);
        setImgDataBuffer({ width: sw, height: sh, data: idata.data });
      }

      setImgElement(img);
      fitImage(img, boxDim);
      showToast('Reference image loaded');
    };
    img.src = url;
  };

  // Paint reference viewport
  useEffect(() => {
    if (!open || minimized) return;
    const canvas = viewCanvasRef.current;
    if (!canvas) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(boxDim * dpr);
    canvas.height = Math.round(boxDim * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#14151a';
    ctx.fillRect(0, 0, boxDim, boxDim);

    if (imgElement) {
      // Keep crisp pixels when zoomed in past 2x
      ctx.imageSmoothingEnabled = refZoom < 2;
      ctx.drawImage(
        imgElement,
        refPan.x,
        refPan.y,
        imgElement.width * refZoom,
        imgElement.height * refZoom
      );
    }
    ctx.restore();
  }, [open, minimized, boxDim, imgElement, refZoom, refPan]);

  if (!open) return null;

  const sampleAtPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!imgElement || !imgDataBuffer) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;

    const imgX = (lx - refPan.x) / refZoom;
    const imgY = (ly - refPan.y) / refZoom;
    if (imgX < 0 || imgY < 0 || imgX >= imgElement.width || imgY >= imgElement.height) return;

    const bx = Math.min(
      imgDataBuffer.width - 1,
      Math.floor((imgX / imgElement.width) * imgDataBuffer.width)
    );
    const by = Math.min(
      imgDataBuffer.height - 1,
      Math.floor((imgY / imgElement.height) * imgDataBuffer.height)
    );
    const idx = (by * imgDataBuffer.width + bx) * 4;
    const a = imgDataBuffer.data[idx + 3];
    if (a < 16) return;

    const packed = packRGBA(
      imgDataBuffer.data[idx],
      imgDataBuffer.data[idx + 1],
      imgDataBuffer.data[idx + 2],
      255
    );
    setPrimaryColor(packed);
    setSampledColor(packed);
  };

  return (
    <div
      className="floating-ref-card"
      style={{ left: pos.x, top: pos.y }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Draggable Title Bar */}
      <div
        className="floating-preview-header"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          windowDragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: pos.x,
            origY: pos.y,
          };
        }}
        onPointerMove={(e) => {
          if (!windowDragRef.current) return;
          setPos({
            x: Math.max(4, windowDragRef.current.origX + (e.clientX - windowDragRef.current.startX)),
            y: Math.max(4, windowDragRef.current.origY + (e.clientY - windowDragRef.current.startY)),
          });
        }}
        onPointerUp={() => {
          windowDragRef.current = null;
        }}
      >
        <span className="preview-drag-title">
          <GripHorizontal size={13} /> Reference
        </span>

        <div className="preview-header-btns">
          <button
            type="button"
            className="icon-btn-xs"
            onClick={() => fileInputRef.current?.click()}
            title="Load Reference Image"
          >
            <ImagePlus size={13} />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={handleFileLoad}
          />

          {!minimized && (
            <button
              type="button"
              className="icon-btn-xs"
              onClick={() => {
                const next = boxDim === 170 ? 240 : boxDim === 240 ? 320 : 170;
                setBoxDim(next);
                if (imgElement) fitImage(imgElement, next);
              }}
              title="Cycle Window Size (S / M / L)"
            >
              {boxDim === 170 ? 'S' : boxDim === 240 ? 'M' : 'L'}
            </button>
          )}

          <button
            type="button"
            className="icon-btn-xs"
            onClick={() => setMinimized((m) => !m)}
            title={minimized ? 'Restore Reference' : 'Minimize Reference'}
          >
            <Minimize2 size={12} />
          </button>

          <button type="button" className="icon-btn-xs" onClick={onClose} title="Close Reference">
            <X size={13} />
          </button>
        </div>
      </div>

      {!minimized && (
        <>
          {imgElement ? (
            <>
              <div className="ref-toolbar-row">
                <div className="segmented">
                  <button
                    type="button"
                    className={mode === 'picker' ? 'active' : ''}
                    onClick={() => setMode('picker')}
                    title="Eyedropper Mode: Tap image to pick color"
                  >
                    <Pipette size={11} /> Pick
                  </button>
                  <button
                    type="button"
                    className={mode === 'pan' ? 'active' : ''}
                    onClick={() => setMode('pan')}
                    title="Pan Mode: Drag to pan reference"
                  >
                    <Hand size={11} /> Pan
                  </button>
                </div>

                <div className="ref-zoom-btns">
                  <button
                    type="button"
                    className="icon-btn-xs"
                    onClick={() => setRefZoom((z) => Math.max(0.1, z / 1.3))}
                    title="Zoom Out"
                  >
                    <ZoomOut size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn-xs"
                    onClick={() => setRefZoom((z) => Math.min(24, z * 1.3))}
                    title="Zoom In"
                  >
                    <ZoomIn size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn-xs"
                    onClick={() => fitImage(imgElement, boxDim)}
                    title="Reset Fit"
                  >
                    <RotateCcw size={12} />
                  </button>
                </div>

                {sampledColor !== null && (
                  <span className="ref-sampled-pill">
                    <i style={{ backgroundColor: packedToCss(sampledColor) }} />
                    {packedToHex(sampledColor).toUpperCase()}
                  </span>
                )}
              </div>

              <canvas
                ref={viewCanvasRef}
                className="ref-view-canvas"
                style={{ width: boxDim, height: boxDim }}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  if (mode === 'picker' || e.altKey) {
                    sampleAtPointer(e);
                  } else {
                    panDragRef.current = {
                      startX: e.clientX,
                      startY: e.clientY,
                      origX: refPan.x,
                      origY: refPan.y,
                    };
                  }
                }}
                onPointerMove={(e) => {
                  if (e.buttons <= 0) return;
                  if (panDragRef.current) {
                    setRefPan({
                      x: panDragRef.current.origX + (e.clientX - panDragRef.current.startX),
                      y: panDragRef.current.origY + (e.clientY - panDragRef.current.startY),
                    });
                  } else if (mode === 'picker' || e.altKey) {
                    sampleAtPointer(e);
                  }
                }}
                onPointerUp={() => {
                  panDragRef.current = null;
                }}
                onWheel={(e) => {
                  e.preventDefault();
                  const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
                  setRefZoom((z) => Math.max(0.1, Math.min(24, z * factor)));
                }}
              />
            </>
          ) : (
            <div
              className="ref-empty-drop"
              style={{ width: boxDim, height: Math.round(boxDim * 0.72) }}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus size={26} />
              <span>Tap to load a Reference Image</span>
              <small>Includes built-in Color Eyedropper</small>
            </div>
          )}
        </>
      )}
    </div>
  );
};
