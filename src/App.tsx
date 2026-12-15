import React, { useEffect, useState } from 'react';
import {
  Circle,
  Compass,
  Download,
  Eraser,
  FolderKanban,
  Grid,
  Hand,
  Image as ImageIcon,
  Lasso,
  Layers,
  Maximize2,
  Minimize2,
  Minus,
  Move,
  PaintBucket,
  Palette,
  Pencil,
  Pipette,
  Pointer,
  Redo2,
  Sliders,
  Square,
  SquareDashedMousePointer,
  Undo2,
  Wand2,
} from 'lucide-react';
import { AnimationPreviewWindow } from './components/AnimationPreviewWindow';
import { CanvasViewport } from './components/CanvasViewport';
import { ColorPalettePanel } from './components/ColorPalettePanel';
import { ExportSettingsModal } from './components/ExportSettingsModal';
import { LayersPanel } from './components/LayersPanel';
import { ProjectGalleryModal } from './components/ProjectGalleryModal';
import { RadialMenu } from './components/RadialMenu';
import { ReferenceImageWindow } from './components/ReferenceImageWindow';
import { TimelinePanel } from './components/TimelinePanel';
import { ToolOptionsBar } from './components/ToolOptionsBar';
import { packedToCss } from './engine/color';
import { flushEmergencySaveSync, ToolId, useEditorStore } from './store/editorStore';

const TOOLS: { id: ToolId; label: string; shortcut: string; icon: React.ReactNode }[] = [
  { id: 'pencil', label: 'Pencil', shortcut: 'B', icon: <Pencil size={18} /> },
  { id: 'eraser', label: 'Eraser', shortcut: 'E', icon: <Eraser size={18} /> },
  { id: 'bucket', label: 'Bucket Fill', shortcut: 'G', icon: <PaintBucket size={18} /> },
  { id: 'eyedropper', label: 'Eyedropper', shortcut: 'I', icon: <Pipette size={18} /> },
  { id: 'line', label: 'Line', shortcut: 'L', icon: <Minus size={18} /> },
  { id: 'rect', label: 'Rectangle', shortcut: 'U', icon: <Square size={17} /> },
  { id: 'ellipse', label: 'Ellipse', shortcut: 'O', icon: <Circle size={17} /> },
  {
    id: 'selectRect',
    label: 'Rect Select',
    shortcut: 'M',
    icon: <SquareDashedMousePointer size={18} />,
  },
  { id: 'selectLasso', label: 'Freehand Lasso', shortcut: 'S', icon: <Lasso size={18} /> },
  { id: 'magicWand', label: 'Magic Wand', shortcut: 'W', icon: <Wand2 size={18} /> },
  { id: 'move', label: 'Move / Transform', shortcut: 'V', icon: <Move size={18} /> },
  { id: 'pan', label: 'Pan View', shortcut: 'H', icon: <Hand size={18} /> },
];

export const App: React.FC = () => {
  const projectName = useEditorStore((s) => s.projectName);
  const activeTool = useEditorStore((s) => s.activeTool);
  const primaryColor = useEditorStore((s) => s.primaryColor);
  const secondaryColor = useEditorStore((s) => s.secondaryColor);
  const canUndo = useEditorStore((s) => s.canUndo);
  const canRedo = useEditorStore((s) => s.canRedo);
  const prefs = useEditorStore((s) => s.prefs);
  const grids = useEditorStore((s) => s.grids);
  const saveStatus = useEditorStore((s) => s.saveStatus);
  const statusToast = useEditorStore((s) => s.statusToast);
  const layers = useEditorStore((s) => s.layers);
  const activeLayerId = useEditorStore((s) => s.activeLayerId);
  const referenceWindowOpen = useEditorStore((s) => s.referenceWindowOpen);
  const setReferenceWindowOpen = useEditorStore((s) => s.setReferenceWindowOpen);

  const setProjectName = useEditorStore((s) => s.setProjectName);
  const setTool = useEditorStore((s) => s.setTool);
  const swapColors = useEditorStore((s) => s.swapColors);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const updatePrefs = useEditorStore((s) => s.updatePrefs);
  const updateGrids = useEditorStore((s) => s.updateGrids);
  const hydrateLastSession = useEditorStore((s) => s.hydrateLastSession);

  const [galleryOpen, setGalleryOpen] = useState(false);
  const [exportModal, setExportModal] = useState<{
    open: boolean;
    tab: 'export' | 'settings';
  }>({ open: false, tab: 'export' });
  const [radialOpen, setRadialOpen] = useState(false);
  const [mobileDrawer, setMobileDrawer] = useState<'none' | 'colors' | 'layers'>('none');

  // Auto-restore exact project & workspace on boot, and flush synchronously on refresh/tab-hide!
  useEffect(() => {
    void hydrateLastSession();

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const persistedOk = flushEmergencySaveSync();
      if (!persistedOk) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const onPageHide = () => {
      flushEmergencySaveSync();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushEmergencySaveSync();
      }
    };

    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [hydrateLastSession]);

  // Industry-standard keyboard shortcuts (iPad Smart/BT Keyboard + Desktop)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const st = useEditorStore.getState();
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) st.redo();
        else st.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        st.redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        st.selectAll();
        return;
      }
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        st.clearSelection();
        return;
      }
      if (mod && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        st.copySelection();
        return;
      }
      if (mod && e.key.toLowerCase() === 'x') {
        e.preventDefault();
        st.cutSelection();
        return;
      }
      if (mod && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        st.pasteClipboard();
        return;
      }

      if (e.key === 'Escape') {
        if (radialOpen) setRadialOpen(false);
        else st.clearSelection();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (st.hasSelection || st.hasFloatingSelection) {
          e.preventDefault();
          st.deleteSelectedPixels();
        }
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        st.togglePlayback();
        return;
      }
      if (e.key === ',' || e.key === '<') {
        e.preventDefault();
        st.stepFrame(-1);
        return;
      }
      if (e.key === '.' || e.key === '>') {
        e.preventDefault();
        st.stepFrame(1);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        st.updatePrefs({ focusMode: !st.prefs.focusMode });
        return;
      }

      switch (e.key.toLowerCase()) {
        case 'b':
          st.setTool('pencil');
          break;
        case 'e':
          st.setTool('eraser');
          break;
        case 'g':
          st.setTool('bucket');
          break;
        case 'i':
          st.setTool('eyedropper');
          break;
        case 'l':
          st.setTool('line');
          break;
        case 'u':
          st.setTool('rect');
          break;
        case 'o':
          st.setTool('ellipse');
          break;
        case 'm':
          st.setTool('selectRect');
          break;
        case 's':
          st.setTool('selectLasso');
          break;
        case 'r':
          st.setReferenceWindowOpen(!st.referenceWindowOpen);
          break;
        case 'w':
          st.setTool('magicWand');
          break;
        case 'v':
          st.setTool('move');
          break;
        case 'h':
          st.setTool('pan');
          break;
        case 'x':
          st.swapColors();
          break;
        case '[':
          st.setBrushSize(st.brushSize - 1);
          break;
        case ']':
          st.setBrushSize(st.brushSize + 1);
          break;
        case 'q':
          setRadialOpen((v) => !v);
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [radialOpen]);

  const activeLayerName = layers.find((l) => l.id === activeLayerId)?.name ?? 'Layer';

  return (
    <div
      className={`studio-shell ${prefs.handedness === 'left' ? 'left-handed' : 'right-handed'} ${
        prefs.focusMode ? 'focus-mode' : ''
      }`}
    >
      {/* Top Studio Header (hidden in Focus Mode) */}
      {!prefs.focusMode && (
        <>
          <header className="studio-topbar">
            <div className="topbar-left">
              <button
                type="button"
                className="brand-gallery-btn"
                onClick={() => setGalleryOpen(true)}
                title="Projects & New Canvas"
              >
                <FolderKanban size={17} />
                <span className="hide-xs">Projects</span>
              </button>

              <input
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                className="project-title-input"
                aria-label="Project Name"
              />
              <span
                className={`save-status-dot ${saveStatus}`}
                title={
                  saveStatus === 'saved'
                    ? 'All changes saved locally — safe to refresh'
                    : 'Auto-saving changes...'
                }
              >
                <i />
                <span className="hide-xs">{saveStatus === 'saved' ? 'Saved' : 'Saving'}</span>
              </span>
            </div>

            <div className="topbar-center">
              <button
                type="button"
                className="icon-btn"
                disabled={!canUndo}
                onClick={undo}
                title="Undo (Ctrl+Z / 2-Finger Tap)"
              >
                <Undo2 size={18} />
              </button>
              <button
                type="button"
                className="icon-btn"
                disabled={!canRedo}
                onClick={redo}
                title="Redo (Ctrl+Shift+Z / 3-Finger Tap)"
              >
                <Redo2 size={18} />
              </button>

              <button
                type="button"
                className={`pill-toggle-btn ${prefs.fingerDrawMode ? 'active' : ''}`}
                onClick={() => updatePrefs({ fingerDrawMode: !prefs.fingerDrawMode })}
                title={
                  prefs.fingerDrawMode
                    ? 'Finger Draw ON (With Offset Cursor)'
                    : 'Pen-Only Mode (Fingers Pan/Zoom & Hold=Eyedropper)'
                }
              >
                <Pointer size={14} />
                <span className="hide-xs">
                  {prefs.fingerDrawMode ? 'Finger Draw' : 'Pen Mode'}
                </span>
              </button>

              <button
                type="button"
                className={`icon-btn ${
                  grids.blockGridSize > 0 || grids.showIsometricGrid ? 'active' : ''
                }`}
                onClick={() =>
                  updateGrids({
                    blockGridSize:
                      grids.blockGridSize === 0 ? 16 : grids.blockGridSize === 16 ? 32 : 0,
                  })
                }
                title="Cycle 16×16 / 32×32 Block Grid"
              >
                <Grid size={17} />
              </button>

              <button
                type="button"
                className={`icon-btn ${referenceWindowOpen ? 'active' : ''}`}
                onClick={() => setReferenceWindowOpen(!referenceWindowOpen)}
                title="Floating Reference Image Window (R)"
              >
                <ImageIcon size={17} />
              </button>

              <button
                type="button"
                className="icon-btn"
                onClick={() => setRadialOpen(true)}
                title="Radial Quick Menu (Q)"
              >
                <Compass size={18} />
              </button>
            </div>

            <div className="topbar-right">
              <button
                type="button"
                className="icon-btn"
                onClick={() => updatePrefs({ focusMode: true })}
                title="Focus Fullscreen Mode (Tab)"
              >
                <Maximize2 size={17} />
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setExportModal({ open: true, tab: 'settings' })}
                title="Stylus, Touch & Grid Preferences"
              >
                <Sliders size={17} />
              </button>
              <button
                type="button"
                className="btn-export-top"
                onClick={() => setExportModal({ open: true, tab: 'export' })}
                title="Export PNG / .pxl"
              >
                <Download size={15} />
                <span className="hide-xs">Export</span>
              </button>
            </div>
          </header>

          {/* Contextual Tool Options Bar */}
          <ToolOptionsBar />
        </>
      )}

      {/* Main Studio Workspace */}
      <div className="studio-workspace">
        {/* Desktop / iPad Docked Tool Rail */}
        {!prefs.focusMode && (
          <aside className="docked-tool-rail">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`tool-rail-btn ${activeTool === t.id ? 'active' : ''}`}
                onClick={() => setTool(t.id)}
                title={`${t.label} (${t.shortcut})`}
              >
                {t.icon}
              </button>
            ))}

            <div className="rail-divider" />

            <div className="rail-swatches" onClick={swapColors} title="Tap to Swap Colors (X)">
              <span
                className="rail-swatch-sec"
                style={{ backgroundColor: packedToCss(secondaryColor) }}
              />
              <span
                className="rail-swatch-pri"
                style={{ backgroundColor: packedToCss(primaryColor) }}
              />
            </div>
          </aside>
        )}

        {/* Center Hardware-Accelerated Pixel Viewport */}
        <main className="studio-center">
          <CanvasViewport />
          <AnimationPreviewWindow />
          <ReferenceImageWindow
            open={referenceWindowOpen}
            onClose={() => setReferenceWindowOpen(false)}
          />

          {/* Floating Focus Mode Pill (when all UI is hidden) */}
          {prefs.focusMode && (
            <div className="focus-floating-pill">
              <button type="button" onClick={undo} disabled={!canUndo} title="Undo">
                <Undo2 size={17} />
              </button>
              <button type="button" onClick={redo} disabled={!canRedo} title="Redo">
                <Redo2 size={17} />
              </button>
              <button type="button" onClick={() => setRadialOpen(true)} title="Radial Menu">
                <Compass size={18} />
              </button>
              <button
                type="button"
                onClick={() => updatePrefs({ focusMode: false })}
                title="Exit Focus Mode"
              >
                <Minimize2 size={17} />
              </button>
            </div>
          )}

          {/* Transient Status Toast */}
          {statusToast && <div className="studio-toast">{statusToast}</div>}
        </main>

        {/* Desktop / iPad 9th Gen Docked Right Inspector (Colors + Layers) */}
        {!prefs.focusMode && (
          <aside className="docked-inspector">
            <ColorPalettePanel />
            <LayersPanel />
          </aside>
        )}
      </div>

      {/* Phase 2: Aseprite-Grade Layers x Frames Timeline Dock */}
      {!prefs.focusMode && <TimelinePanel />}

      {/* S25 Ultra Compact Bottom Thumb Bar & Slide-Up Drawers (< 820px) */}
      {!prefs.focusMode && (
        <>
          {mobileDrawer !== 'none' && (
            <div className="mobile-drawer-backdrop" onClick={() => setMobileDrawer('none')}>
              <div className="mobile-drawer-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="drawer-handle" onClick={() => setMobileDrawer('none')} />
                {mobileDrawer === 'colors' ? <ColorPalettePanel /> : <LayersPanel />}
              </div>
            </div>
          )}

          <nav className="mobile-bottom-bar">
            <button
              type="button"
              className={`mobile-color-trigger ${mobileDrawer === 'colors' ? 'active' : ''}`}
              onClick={() =>
                setMobileDrawer((d) => (d === 'colors' ? 'none' : 'colors'))
              }
              title="Color & Palette"
            >
              <span
                className="mobile-swatch-dot"
                style={{ backgroundColor: packedToCss(primaryColor) }}
              />
              <Palette size={16} />
            </button>

            <div className="mobile-tools-scroll">
              {TOOLS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`mobile-tool-btn ${activeTool === t.id ? 'active' : ''}`}
                  onClick={() => {
                    setTool(t.id);
                    setMobileDrawer('none');
                  }}
                  title={t.label}
                >
                  {t.icon}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`mobile-layer-trigger ${mobileDrawer === 'layers' ? 'active' : ''}`}
              onClick={() =>
                setMobileDrawer((d) => (d === 'layers' ? 'none' : 'layers'))
              }
              title="Layers"
            >
              <Layers size={16} />
              <span className="mobile-layer-name">{activeLayerName}</span>
            </button>
          </nav>
        </>
      )}

      {/* Modals & Radial Quick Menu */}
      <RadialMenu open={radialOpen} onClose={() => setRadialOpen(false)} />
      <ProjectGalleryModal open={galleryOpen} onClose={() => setGalleryOpen(false)} />
      <ExportSettingsModal
        open={exportModal.open}
        initialTab={exportModal.tab}
        onClose={() => setExportModal((s) => ({ ...s, open: false }))}
      />
    </div>
  );
};
