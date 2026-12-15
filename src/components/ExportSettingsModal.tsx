import React, { useState } from 'react';
import {
  Download,
  FileArchive,
  Film,
  Grid,
  Layers,
  Share2,
  Sliders,
  X,
} from 'lucide-react';
import { hexToPacked, packedToCss } from '../engine/color';
import { LayerCompositor } from '../engine/compositor';
import { exportAsepriteBinary } from '../io/asepriteIO';
import { encodeAnimatedGif } from '../io/gifEncoder';
import {
  exportUpscaledPngBlob,
  getMaxSafeExportScale,
  shareOrDownloadBlob,
  triggerBlobDownload,
} from '../io/projectIO';
import { exportLayeredPsdBinary } from '../io/psdIO';
import { exportSpritesheetAndJson, SheetLayout } from '../io/spritesheetExporter';
import { exportAnimationVideoBlob } from '../io/videoExporter';
import {
  getActiveSurface,
  getSurfaceAtFrame,
  runtimeCels,
  SPenButtonAction,
  useEditorStore,
} from '../store/editorStore';

const EXPORT_SCALES = [1, 2, 4, 8, 10];

export const ExportSettingsModal: React.FC<{
  open: boolean;
  initialTab?: 'export' | 'settings';
  onClose: () => void;
}> = ({ open, initialTab = 'export', onClose }) => {
  const [tab, setTab] = useState<'export' | 'settings'>(initialTab);
  const width = useEditorStore((s) => s.width);
  const height = useEditorStore((s) => s.height);
  const projectName = useEditorStore((s) => s.projectName);
  const layers = useEditorStore((s) => s.layers);
  const frames = useEditorStore((s) => s.frames);
  const celMatrix = useEditorStore((s) => s.celMatrix);
  const tags = useEditorStore((s) => s.tags);
  const palette = useEditorStore((s) => s.palette);
  const secondaryColor = useEditorStore((s) => s.secondaryColor);
  const grids = useEditorStore((s) => s.grids);
  const prefs = useEditorStore((s) => s.prefs);

  const updateGrids = useEditorStore((s) => s.updateGrids);
  const updatePrefs = useEditorStore((s) => s.updatePrefs);
  const serializeCurrentProject = useEditorStore((s) => s.serializeCurrentProject);
  const showToast = useEditorStore((s) => s.showToast);

  const maxSafeScale = getMaxSafeExportScale(width, height);
  const [scale, setScale] = useState<number>(Math.min(4, maxSafeScale));
  const [bgMode, setBgMode] = useState<'transparent' | 'dark' | 'secondary'>('transparent');
  const [videoLoops, setVideoLoops] = useState<1 | 3 | 5>(3);
  const [sheetLayout, setSheetLayout] = useState<SheetLayout>('grid');
  const [sheetPadding, setSheetPadding] = useState<0 | 1 | 2>(0);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);

  if (!open) return null;

  const effectiveScale = Math.min(scale, maxSafeScale);
  const safeBaseName = projectName.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'pixelforge_art';

  const resolveBgCss = (): string | null =>
    bgMode === 'transparent' ? null : bgMode === 'dark' ? '#141417' : packedToCss(secondaryColor);

  const resolveBgPacked = (): number | null =>
    bgMode === 'transparent'
      ? null
      : bgMode === 'dark'
        ? hexToPacked('#141417')
        : secondaryColor;

  const handleExportPng = async (useShare: boolean) => {
    try {
      setBusyMsg('Encoding PNG...');
      const blob = await exportUpscaledPngBlob(
        width,
        height,
        layers,
        (id) => getActiveSurface(id),
        effectiveScale,
        resolveBgCss()
      );
      const filename = `${safeBaseName}_${width * effectiveScale}x${height * effectiveScale}.png`;
      if (useShare) {
        await shareOrDownloadBlob(blob, filename, 'image/png', true);
      } else {
        triggerBlobDownload(blob, filename);
      }
      showToast(`Exported PNG (${width * effectiveScale}×${height * effectiveScale})`);
    } catch {
      showToast('PNG export failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleExportGif = async (useShare: boolean) => {
    try {
      setBusyMsg('Encoding Animated GIF...');
      const comp = new LayerCompositor(width, height);
      const gifFrames = frames.map((f, idx) => {
        comp.markAllDirty();
        comp.compositeDirty(layers, (lid) => getSurfaceAtFrame(lid, idx));
        return {
          rgba32: new Uint32Array(comp.buffer32),
          durationMs: f.durationMs,
        };
      });

      const gifBytes = encodeAnimatedGif(
        width,
        height,
        gifFrames,
        effectiveScale,
        resolveBgPacked()
      );
      const blob = new Blob([gifBytes.buffer as ArrayBuffer], { type: 'image/gif' });
      const filename = `${safeBaseName}_${effectiveScale}x.gif`;
      if (useShare) {
        await shareOrDownloadBlob(blob, filename, 'image/gif', true);
      } else {
        triggerBlobDownload(blob, filename);
      }
      showToast(`Exported Animated GIF (${frames.length} frames)`);
    } catch {
      showToast('GIF export failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleExportVideo = async (useShare: boolean) => {
    try {
      setBusyMsg('Recording crisp video...');
      const bgCss = resolveBgCss() ?? '#141417';
      const { blob, extension, mimeType } = await exportAnimationVideoBlob(
        width,
        height,
        layers,
        frames,
        (lid, idx) => getSurfaceAtFrame(lid, idx),
        effectiveScale,
        videoLoops,
        bgCss
      );
      const filename = `${safeBaseName}_${effectiveScale}x.${extension}`;
      if (useShare) {
        await shareOrDownloadBlob(blob, filename, mimeType, true);
      } else {
        triggerBlobDownload(blob, filename);
      }
      showToast(`Exported ${extension.toUpperCase()} Video (${videoLoops}× loop)`);
    } catch {
      showToast('Video export unavailable in this browser');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleExportSpritesheet = async (useShare: boolean) => {
    try {
      setBusyMsg('Packing Spritesheet...');
      const { pngBlob, jsonString, sheetWidth, sheetHeight } = await exportSpritesheetAndJson(
        safeBaseName,
        width,
        height,
        layers,
        frames,
        tags,
        (lid, idx) => getSurfaceAtFrame(lid, idx),
        sheetLayout,
        Math.min(4, effectiveScale),
        sheetPadding
      );

      const pngName = `${safeBaseName}_sheet.png`;
      const jsonName = `${safeBaseName}_sheet.json`;
      const jsonBlob = new Blob([jsonString], { type: 'application/json' });

      if (useShare && typeof navigator !== 'undefined' && navigator.canShare) {
        const files = [
          new File([pngBlob], pngName, { type: 'image/png' }),
          new File([jsonBlob], jsonName, { type: 'application/json' }),
        ];
        if (navigator.canShare({ files })) {
          await navigator.share({ files, title: `${safeBaseName} Spritesheet` });
          showToast(`Shared Spritesheet (${sheetWidth}×${sheetHeight}) + JSON`);
          return;
        }
      }

      triggerBlobDownload(pngBlob, pngName);
      setTimeout(() => triggerBlobDownload(jsonBlob, jsonName), 250);
      showToast(`Exported Spritesheet (${sheetWidth}×${sheetHeight}) + JSON`);
    } catch {
      showToast('Spritesheet export failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleExportPxl = async (useShare: boolean) => {
    const proj = serializeCurrentProject();
    const blob = new Blob([JSON.stringify(proj)], { type: 'application/json' });
    const filename = `${safeBaseName}.pxl`;
    if (useShare) {
      await shareOrDownloadBlob(blob, filename, 'application/octet-stream', true);
    } else {
      triggerBlobDownload(blob, filename);
    }
    showToast(`Saved ${filename}`);
  };

  const handleExportAseprite = async (useShare: boolean) => {
    try {
      setBusyMsg('Building .aseprite...');
      const aseBytes = await exportAsepriteBinary(
        width,
        height,
        layers,
        frames,
        celMatrix,
        tags,
        palette,
        (cid) => runtimeCels.get(cid)
      );
      const blob = new Blob([aseBytes.buffer as ArrayBuffer], {
        type: 'application/octet-stream',
      });
      const filename = `${safeBaseName}.aseprite`;
      if (useShare) {
        await shareOrDownloadBlob(blob, filename, 'application/octet-stream', true);
      } else {
        triggerBlobDownload(blob, filename);
      }
      showToast(`Exported ${filename}`);
    } catch {
      showToast('Aseprite export failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const handleExportPsd = async (useShare: boolean) => {
    try {
      setBusyMsg('Building layered .psd...');
      const psdBytes = exportLayeredPsdBinary(width, height, layers, (id) =>
        getActiveSurface(id)
      );
      const blob = new Blob([psdBytes.buffer as ArrayBuffer], {
        type: 'image/vnd.adobe.photoshop',
      });
      const filename = `${safeBaseName}.psd`;
      if (useShare) {
        await shareOrDownloadBlob(blob, filename, 'application/octet-stream', true);
      } else {
        triggerBlobDownload(blob, filename);
      }
      showToast(`Exported layered ${filename}`);
    } catch {
      showToast('PSD export failed');
    } finally {
      setBusyMsg(null);
    }
  };

  const busy = busyMsg !== null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="tab-pills">
            <button
              type="button"
              className={`tab-pill ${tab === 'export' ? 'active' : ''}`}
              onClick={() => setTab('export')}
            >
              <Download size={14} /> Export & Interop
            </button>
            <button
              type="button"
              className={`tab-pill ${tab === 'settings' ? 'active' : ''}`}
              onClick={() => setTab('settings')}
            >
              <Sliders size={14} /> Stylus, Touch & Grids
            </button>
          </div>
          {busyMsg && <span className="busy-badge">{busyMsg}</span>}
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {tab === 'export' ? (
          <div className="modal-body">
            {/* Shared Scale & Backdrop Selector */}
            <div className="settings-card">
              <h3>Scale & Backdrop (PNG / GIF / Video)</h3>
              <div className="scale-row">
                <span className="opt-label">Scale:</span>
                {EXPORT_SCALES.map((s) => {
                  const exceedsWebkit = s > maxSafeScale;
                  return (
                    <button
                      key={s}
                      type="button"
                      disabled={exceedsWebkit}
                      className={`chip-btn ${effectiveScale === s ? 'active' : ''}`}
                      onClick={() => setScale(s)}
                      title={
                        exceedsWebkit
                          ? 'Exceeds iPad Safari 4096×4096 max canvas limit'
                          : `${width * s}×${height * s}px`
                      }
                    >
                      {s}×
                    </button>
                  );
                })}
                <span className="output-res-badge">
                  →{' '}
                  <strong>
                    {width * effectiveScale} × {height * effectiveScale} px
                  </strong>
                </span>
              </div>

              <div className="bg-mode-row">
                <span className="opt-label">Backdrop:</span>
                {(['transparent', 'dark', 'secondary'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`chip-btn ${bgMode === m ? 'active' : ''}`}
                    onClick={() => setBgMode(m)}
                  >
                    {m === 'transparent'
                      ? 'Transparent'
                      : m === 'dark'
                        ? 'Studio Dark'
                        : '2nd Color'}
                  </button>
                ))}
              </div>

              <div className="action-btn-pair">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => handleExportPng(false)}
                >
                  <Download size={15} /> PNG ({effectiveScale}×)
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => handleExportPng(true)}
                >
                  <Share2 size={15} /> Share PNG
                </button>
              </div>
            </div>

            {/* Animated GIF & Social Video (MP4 / WebM) */}
            <div className="settings-card">
              <h3>
                <Film size={16} /> Animated GIF & Social Video (MP4 / WebM)
              </h3>
              <p className="card-desc">
                Exports {frames.length} frame{frames.length > 1 ? 's' : ''} with exact per-frame ms
                timing. Video export records crisp upscaled loops ready for Instagram, WhatsApp &
                TikTok.
              </p>

              <div className="bg-mode-row">
                <span className="opt-label">Video Loops:</span>
                {([1, 3, 5] as const).map((lp) => (
                  <button
                    key={lp}
                    type="button"
                    className={`chip-btn ${videoLoops === lp ? 'active' : ''}`}
                    onClick={() => setVideoLoops(lp)}
                  >
                    {lp}× Loop
                  </button>
                ))}
              </div>

              <div className="action-btn-pair">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => handleExportGif(false)}
                >
                  <Download size={15} /> Animated GIF
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => handleExportGif(true)}
                >
                  <Share2 size={15} /> Share GIF
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => handleExportVideo(false)}
                >
                  <Film size={15} /> Video (MP4/WebM)
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => handleExportVideo(true)}
                >
                  <Share2 size={15} /> Share Video
                </button>
              </div>
            </div>

            {/* Spritesheet PNG + Game Engine JSON */}
            <div className="settings-card">
              <h3>
                <Grid size={16} /> Game Engine Spritesheet (PNG + JSON)
              </h3>
              <div className="bg-mode-row">
                <span className="opt-label">Layout:</span>
                {(['grid', 'horizontal', 'vertical'] as SheetLayout[]).map((ly) => (
                  <button
                    key={ly}
                    type="button"
                    className={`chip-btn ${sheetLayout === ly ? 'active' : ''}`}
                    onClick={() => setSheetLayout(ly)}
                  >
                    {ly === 'grid' ? 'Packed Grid' : ly === 'horizontal' ? 'H-Strip' : 'V-Strip'}
                  </button>
                ))}

                <span className="opt-label" style={{ marginLeft: 8 }}>
                  Pad:
                </span>
                {([0, 1, 2] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    className={`chip-btn ${sheetPadding === p ? 'active' : ''}`}
                    onClick={() => setSheetPadding(p)}
                  >
                    {p}px
                  </button>
                ))}
              </div>

              <div className="action-btn-pair">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => handleExportSpritesheet(false)}
                >
                  <Download size={15} /> Download Sheet + JSON
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => handleExportSpritesheet(true)}
                >
                  <Share2 size={15} /> Share Sheet + JSON
                </button>
              </div>
            </div>

            {/* Project & Desktop Interoperability (.pxl, .aseprite, .psd) */}
            <div className="settings-card">
              <h3>
                <Layers size={16} /> Studio & Interop Projects (.pxl · .aseprite · .psd)
              </h3>
              <p className="card-desc">
                <strong>.pxl</strong> transfers losslessly between your S25 Ultra and iPad.{' '}
                <strong>.aseprite</strong> opens frames, linked cels & tags in PC Aseprite.{' '}
                <strong>.psd</strong> opens layered artwork in Procreate, Photoshop & Krita.
              </p>
              <div className="action-btn-pair">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => handleExportPxl(true)}
                >
                  <FileArchive size={15} /> Share .pxl
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => handleExportPxl(false)}
                >
                  <Download size={15} /> .pxl
                </button>

                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => handleExportAseprite(false)}
                >
                  <Download size={15} /> .aseprite
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => handleExportAseprite(true)}
                >
                  <Share2 size={15} /> Share .aseprite
                </button>

                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => handleExportPsd(false)}
                >
                  <Download size={15} /> Layered .psd
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => handleExportPsd(true)}
                >
                  <Share2 size={15} /> Share .psd
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="modal-body">
            {/* Stylus & Touch Ergonomics */}
            <div className="settings-card">
              <h3>Stylus & Touch Ergonomics (S Pen & Apple Pencil)</h3>

              <div className="pref-row">
                <div>
                  <strong>Handedness Layout</strong>
                  <span>Mirrors docked studio panels & floating focus controls</span>
                </div>
                <div className="segmented">
                  <button
                    type="button"
                    className={prefs.handedness === 'right' ? 'active' : ''}
                    onClick={() => updatePrefs({ handedness: 'right' })}
                  >
                    Right-Handed
                  </button>
                  <button
                    type="button"
                    className={prefs.handedness === 'left' ? 'active' : ''}
                    onClick={() => updatePrefs({ handedness: 'left' })}
                  >
                    Left-Handed
                  </button>
                </div>
              </div>

              <div className="pref-row">
                <div>
                  <strong>Finger Touch Behavior</strong>
                  <span>
                    Default: Pen draws, 1 finger pans & hold=Eyedropper, 2-finger tap=Undo,
                    3-finger=Redo
                  </span>
                </div>
                <div className="segmented">
                  <button
                    type="button"
                    className={!prefs.fingerDrawMode ? 'active' : ''}
                    onClick={() => updatePrefs({ fingerDrawMode: false })}
                  >
                    Pen Only
                  </button>
                  <button
                    type="button"
                    className={prefs.fingerDrawMode ? 'active' : ''}
                    onClick={() => updatePrefs({ fingerDrawMode: true })}
                  >
                    Finger Draw
                  </button>
                </div>
              </div>

              {prefs.fingerDrawMode && (
                <div className="pref-row">
                  <div>
                    <strong>Offset Virtual Cursor ({prefs.fingerOffsetPx}px)</strong>
                    <span>Shifts cursor above your fingertip so you can see every pixel</span>
                  </div>
                  <div className="offset-controls">
                    <input
                      type="checkbox"
                      checked={prefs.fingerOffsetCursor}
                      onChange={(e) => updatePrefs({ fingerOffsetCursor: e.target.checked })}
                    />
                    <input
                      type="range"
                      min={28}
                      max={96}
                      value={prefs.fingerOffsetPx}
                      onChange={(e) => updatePrefs({ fingerOffsetPx: Number(e.target.value) })}
                    />
                  </div>
                </div>
              )}

              <div className="pref-row">
                <div>
                  <strong>Pen Pressure → Brush Size</strong>
                  <span>
                    Keep off for pure uniform pixel strokes; turn on for dynamic line weight
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={prefs.pressureToSize}
                  onChange={(e) => updatePrefs({ pressureToSize: e.target.checked })}
                />
              </div>

              <div className="pref-row">
                <div>
                  <strong>S Pen Side Button Action</strong>
                  <span>Triggered while holding the S Pen barrel button</span>
                </div>
                <select
                  className="studio-select-sm"
                  value={prefs.sPenButtonAction}
                  onChange={(e) =>
                    updatePrefs({ sPenButtonAction: e.target.value as SPenButtonAction })
                  }
                >
                  <option value="eyedropper">Quick Eyedropper</option>
                  <option value="eraser">Quick Eraser</option>
                </select>
              </div>
            </div>

            {/* Grids & Guides */}
            <div className="settings-card">
              <h3>Grids & Pixel Guides</h3>

              <div className="pref-row">
                <div>
                  <strong>1×1 Pixel Grid</strong>
                  <span>Automatically appears when zoomed in ≥ 800%</span>
                </div>
                <input
                  type="checkbox"
                  checked={grids.showPixelGrid}
                  onChange={(e) => updateGrids({ showPixelGrid: e.target.checked })}
                />
              </div>

              <div className="pref-row">
                <div>
                  <strong>Tile / Block Grid</strong>
                  <span>Subdivides canvas into fixed sprite/tile cells</span>
                </div>
                <div className="segmented">
                  {([0, 8, 16, 32, 64] as const).map((g) => (
                    <button
                      key={g}
                      type="button"
                      className={grids.blockGridSize === g ? 'active' : ''}
                      onClick={() => updateGrids({ blockGridSize: g })}
                    >
                      {g === 0 ? 'Off' : `${g}×${g}`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pref-row">
                <div>
                  <strong>Isometric 2:1 Diamond Grid</strong>
                  <span>True pixel-art 2:1 isometric guide lines</span>
                </div>
                <input
                  type="checkbox"
                  checked={grids.showIsometricGrid}
                  onChange={(e) => updateGrids({ showIsometricGrid: e.target.checked })}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
