import React from 'react';
import {
  Check,
  ClipboardPaste,
  Copy,
  FlipHorizontal2,
  FlipVertical2,
  RotateCw,
  Scissors,
  Stamp,
  Trash2,
  X,
} from 'lucide-react';
import { DitherMode, ShadeMode, SymmetryMode } from '../engine/tools';
import { useEditorStore } from '../store/editorStore';

export const ToolOptionsBar: React.FC = () => {
  const activeTool = useEditorStore((s) => s.activeTool);
  const brushSize = useEditorStore((s) => s.brushSize);
  const brushShape = useEditorStore((s) => s.brushShape);
  const customBrush = useEditorStore((s) => s.customBrush);
  const pixelPerfect = useEditorStore((s) => s.pixelPerfect);
  const ditherMode = useEditorStore((s) => s.ditherMode);
  const symmetryMode = useEditorStore((s) => s.symmetryMode);
  const shadeMode = useEditorStore((s) => s.shadeMode);
  const shapeFilled = useEditorStore((s) => s.shapeFilled);
  const angleSnap = useEditorStore((s) => s.angleSnap);
  const bucketContiguous = useEditorStore((s) => s.bucketContiguous);
  const wandContiguous = useEditorStore((s) => s.wandContiguous);
  const hasSelection = useEditorStore((s) => s.hasSelection);
  const hasFloating = useEditorStore((s) => s.hasFloatingSelection);
  const floatingAngleDeg = useEditorStore((s) => s.floatingAngleDeg);

  const setBrushSize = useEditorStore((s) => s.setBrushSize);
  const setBrushShape = useEditorStore((s) => s.setBrushShape);
  const clearCustomBrush = useEditorStore((s) => s.clearCustomBrush);
  const captureCustomBrush = useEditorStore((s) => s.captureCustomBrushFromSelection);
  const setPixelPerfect = useEditorStore((s) => s.setPixelPerfect);
  const setDitherMode = useEditorStore((s) => s.setDitherMode);
  const setSymmetryMode = useEditorStore((s) => s.setSymmetryMode);
  const setShadeMode = useEditorStore((s) => s.setShadeMode);
  const setShapeFilled = useEditorStore((s) => s.setShapeFilled);
  const setAngleSnap = useEditorStore((s) => s.setAngleSnap);
  const setBucketContiguous = useEditorStore((s) => s.setBucketContiguous);
  const setWandContiguous = useEditorStore((s) => s.setWandContiguous);

  const copySelection = useEditorStore((s) => s.copySelection);
  const cutSelection = useEditorStore((s) => s.cutSelection);
  const pasteClipboard = useEditorStore((s) => s.pasteClipboard);
  const deleteSelectedPixels = useEditorStore((s) => s.deleteSelectedPixels);
  const clearSelection = useEditorStore((s) => s.clearSelection);
  const commitFloating = useEditorStore((s) => s.commitFloatingSelection);
  const setFloatingRotation = useEditorStore((s) => s.setFloatingRotation);
  const flipActiveTarget = useEditorStore((s) => s.flipActiveTarget);
  const rotateCanvas90CW = useEditorStore((s) => s.rotateCanvas90CW);

  const showBrushSize =
    activeTool === 'pencil' ||
    activeTool === 'eraser' ||
    activeTool === 'line' ||
    activeTool === 'rect' ||
    activeTool === 'ellipse';

  return (
    <div className="tool-options-bar">
      {showBrushSize && (
        <div className="opt-group">
          {activeTool === 'pencil' && customBrush && brushShape === 'custom' ? (
            <button
              type="button"
              className="chip-btn active"
              onClick={clearCustomBrush}
              title="Active Custom Multi-Color Stamp Brush (Tap to revert to standard pixel brush)"
            >
              <Stamp size={12} /> {customBrush.name} ×
            </button>
          ) : (
            <>
              <span className="opt-label">Size</span>
              {[1, 2, 4, 8].map((sz) => (
                <button
                  key={sz}
                  type="button"
                  className={`chip-btn ${brushSize === sz ? 'active' : ''}`}
                  onClick={() => setBrushSize(sz)}
                >
                  {sz}px
                </button>
              ))}
              <input
                type="range"
                min={1}
                max={32}
                value={brushSize}
                onChange={(e) => setBrushSize(Number(e.target.value))}
                className="size-slider"
                aria-label="Brush Size"
              />
              <button
                type="button"
                className={`chip-btn ${brushShape === 'circle' ? 'active' : ''}`}
                onClick={() => setBrushShape(brushShape === 'square' ? 'circle' : 'square')}
                title="Toggle Square / Circle Brush Tip"
              >
                {brushShape === 'square' ? '■ Sq' : '● Cir'}
              </button>
              {activeTool === 'pencil' && customBrush && (
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => setBrushShape('custom')}
                  title="Switch to captured Custom Stamp Brush"
                >
                  <Stamp size={12} /> Stamp
                </button>
              )}
            </>
          )}
        </div>
      )}

      {activeTool === 'pencil' && (
        <>
          {brushShape !== 'custom' && (
            <button
              type="button"
              className={`chip-btn ${pixelPerfect && brushSize === 1 ? 'active' : ''}`}
              onClick={() => setPixelPerfect(!pixelPerfect)}
              title="Pixel-Perfect 1px Stroke (Removes L-corner jaggies)"
            >
              Pixel-Perfect
            </button>
          )}

          <div className="opt-group">
            <span className="opt-label">Dither</span>
            <select
              className="studio-select-sm"
              value={ditherMode}
              onChange={(e) => setDitherMode(e.target.value as DitherMode)}
              aria-label="Dithering Pattern"
            >
              <option value="none">Solid</option>
              <option value="checker50">Checker 50%</option>
              <option value="bayer25">Bayer 25%</option>
              <option value="bayer75">Bayer 75%</option>
              <option value="stripesH">H-Lines</option>
              <option value="stripesV">V-Lines</option>
            </select>
          </div>

          {brushShape !== 'custom' && (
            <div className="opt-group">
              <span className="opt-label">Shade</span>
              <select
                className="studio-select-sm"
                value={shadeMode}
                onChange={(e) => setShadeMode(e.target.value as ShadeMode)}
                aria-label="Palette Shading Mode"
              >
                <option value="off">Off</option>
                <option value="lighten">Lighten (+)</option>
                <option value="darken">Darken (-)</option>
              </select>
            </div>
          )}
        </>
      )}

      {(activeTool === 'line' || activeTool === 'rect' || activeTool === 'ellipse') && (
        <div className="opt-group">
          {(activeTool === 'rect' || activeTool === 'ellipse') && (
            <button
              type="button"
              className={`chip-btn ${shapeFilled ? 'active' : ''}`}
              onClick={() => setShapeFilled(!shapeFilled)}
            >
              {shapeFilled ? 'Filled' : 'Outline'}
            </button>
          )}
          <button
            type="button"
            className={`chip-btn ${angleSnap ? 'active' : ''}`}
            onClick={() => setAngleSnap(!angleSnap)}
            title="Snap Line to Pixel-Art & 2:1 Isometric Angles / Lock 1:1 Aspect"
          >
            {activeTool === 'line' ? 'Snap 2:1 / 45°' : '1:1 Square'}
          </button>
        </div>
      )}

      {activeTool === 'bucket' && (
        <div className="opt-group">
          <button
            type="button"
            className={`chip-btn ${bucketContiguous ? 'active' : ''}`}
            onClick={() => setBucketContiguous(true)}
          >
            Contiguous
          </button>
          <button
            type="button"
            className={`chip-btn ${!bucketContiguous ? 'active' : ''}`}
            onClick={() => setBucketContiguous(false)}
          >
            Global Color
          </button>
        </div>
      )}

      {activeTool === 'magicWand' && (
        <div className="opt-group">
          <button
            type="button"
            className={`chip-btn ${wandContiguous ? 'active' : ''}`}
            onClick={() => setWandContiguous(true)}
          >
            Contiguous
          </button>
          <button
            type="button"
            className={`chip-btn ${!wandContiguous ? 'active' : ''}`}
            onClick={() => setWandContiguous(false)}
          >
            All Matching
          </button>
        </div>
      )}

      {/* Symmetry Selector available on drawing tools */}
      {(activeTool === 'pencil' ||
        activeTool === 'eraser' ||
        activeTool === 'line' ||
        activeTool === 'rect' ||
        activeTool === 'ellipse') && (
        <div className="opt-group">
          <span className="opt-label">Sym</span>
          {(['none', 'horizontal', 'vertical', 'quad'] as SymmetryMode[]).map((m) => (
            <button
              key={m}
              type="button"
              className={`chip-btn ${symmetryMode === m ? 'active' : ''}`}
              onClick={() => setSymmetryMode(m)}
            >
              {m === 'none' ? 'Off' : m === 'horizontal' ? 'H' : m === 'vertical' ? 'V' : '4×'}
            </button>
          ))}
        </div>
      )}

      {/* Selection, Custom Brush Capture & RotSprite Clean Rotation Actions */}
      {(activeTool === 'selectRect' ||
        activeTool === 'selectLasso' ||
        activeTool === 'magicWand' ||
        activeTool === 'move' ||
        hasSelection ||
        hasFloating) && (
        <div className="opt-group">
          <button type="button" className="chip-btn" onClick={copySelection} title="Copy">
            <Copy size={12} /> Copy
          </button>
          <button type="button" className="chip-btn" onClick={cutSelection} title="Cut">
            <Scissors size={12} /> Cut
          </button>
          <button type="button" className="chip-btn" onClick={pasteClipboard} title="Paste">
            <ClipboardPaste size={12} /> Paste
          </button>

          {(hasSelection || hasFloating) && (
            <button
              type="button"
              className="chip-btn"
              onClick={captureCustomBrush}
              title="Grab selection as a Multi-Color Custom Stamp Brush"
            >
              <Stamp size={12} /> Grab Brush
            </button>
          )}

          {/* RotSprite Arbitrary-Angle Clean Rotation Controls */}
          {(hasSelection || hasFloating) && (
            <div className="opt-group rotsprite-group">
              <span className="opt-label">RotSprite</span>
              <button
                type="button"
                className="chip-btn"
                onClick={() => setFloatingRotation(floatingAngleDeg - 15)}
                title="Rotate -15° cleanly via RotSprite"
              >
                -15°
              </button>
              <input
                type="range"
                min={-180}
                max={180}
                value={floatingAngleDeg}
                onChange={(e) => setFloatingRotation(Number(e.target.value))}
                className="size-slider"
                title={`RotSprite Angle: ${floatingAngleDeg}°`}
              />
              <span className="rot-deg-badge">{floatingAngleDeg}°</span>
              <button
                type="button"
                className="chip-btn"
                onClick={() => setFloatingRotation(floatingAngleDeg + 15)}
                title="Rotate +15° cleanly via RotSprite"
              >
                +15°
              </button>
            </div>
          )}

          <button
            type="button"
            className="chip-btn"
            onClick={() => flipActiveTarget('h')}
            title="Flip Horizontal"
          >
            <FlipHorizontal2 size={13} />
          </button>
          <button
            type="button"
            className="chip-btn"
            onClick={() => flipActiveTarget('v')}
            title="Flip Vertical"
          >
            <FlipVertical2 size={13} />
          </button>
          <button
            type="button"
            className="chip-btn"
            onClick={rotateCanvas90CW}
            title="Rotate 90° CW"
          >
            <RotateCw size={13} />
          </button>

          {(hasSelection || hasFloating) && (
            <>
              <button
                type="button"
                className="chip-btn danger"
                onClick={deleteSelectedPixels}
                title="Delete Selected Pixels"
              >
                <Trash2 size={12} />
              </button>
              {hasFloating ? (
                <button
                  type="button"
                  className="chip-btn accent"
                  onClick={commitFloating}
                  title="Apply Transform"
                >
                  <Check size={13} /> Apply
                </button>
              ) : (
                <button
                  type="button"
                  className="chip-btn"
                  onClick={clearSelection}
                  title="Deselect"
                >
                  <X size={13} /> Deselect
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
