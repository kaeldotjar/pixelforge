import { create } from 'zustand';
import {
  AnimationTag,
  CelMatrix,
  FrameInfo,
  LoopDirection,
  OnionSkinSettings,
  TAG_COLORS,
} from '../engine/animation';
import { BlendMode } from '../engine/blend';
import { hexToPacked, packRGBA } from '../engine/color';
import { LayerCompositor, LayerNode } from '../engine/compositor';
import { HistoryManager, StructuralSnapshot, TileTransaction } from '../engine/history';
import { BUILTIN_PALETTES } from '../engine/palettes';
import { rotateSurfaceRotSprite } from '../engine/rotsprite';
import { FloatingSelection, SelectionMask } from '../engine/selection';
import { TiledSurface, unpackTileKey } from '../engine/TiledSurface';
import {
  BrushShape,
  CustomStampBrush,
  DitherMode,
  ShadeMode,
  SymmetryMode,
} from '../engine/tools';
import {
  deleteProjectFromDB,
  listProjectSummariesFromDB,
  loadProjectFromDB,
  requestPersistentStorage,
  saveProjectToDB,
} from '../io/db';
import {
  deserializeSurface,
  generateThumbnailDataUrl,
  ProjectSummary,
  SerializedPxlProject,
  serializeSurface,
} from '../io/projectIO';

export type ToolId =
  | 'pencil'
  | 'eraser'
  | 'bucket'
  | 'eyedropper'
  | 'line'
  | 'rect'
  | 'ellipse'
  | 'selectRect'
  | 'selectLasso'
  | 'magicWand'
  | 'move'
  | 'pan';

export type SPenButtonAction = 'eraser' | 'eyedropper';

export interface GridSettings {
  showPixelGrid: boolean;
  blockGridSize: 0 | 8 | 16 | 32 | 64;
  showIsometricGrid: boolean;
}

export interface PreferencesState {
  handedness: 'right' | 'left';
  fingerDrawMode: boolean;
  fingerOffsetCursor: boolean;
  fingerOffsetPx: number;
  pressureToSize: boolean;
  sPenButtonAction: SPenButtonAction;
  focusMode: boolean;
}

// High-frequency runtime pixel cels keyed by celId (supports zero-copy Linked Cels across frames!)
export const runtimeCels = new Map<string, TiledSurface>();
export const runtimeHistory = new HistoryManager();
export let runtimeCompositor = new LayerCompositor(64, 64);
export let runtimeSelection = new SelectionMask(64, 64);
export let runtimeFloating: FloatingSelection | null = null;
export let runtimeClipboard: TiledSurface | null = null;

function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36)}`;
}

function cloneCelMatrix(matrix: CelMatrix): CelMatrix {
  const out: CelMatrix = {};
  for (const [lid, row] of Object.entries(matrix)) {
    out[lid] = { ...row };
  }
  return out;
}

function pruneOrphanedCels(matrix: CelMatrix): void {
  const referenced = new Set<string>();
  for (const row of Object.values(matrix)) {
    for (const cid of Object.values(row)) {
      referenced.add(cid);
    }
  }
  for (const cid of Array.from(runtimeCels.keys())) {
    if (!referenced.has(cid)) {
      runtimeCels.delete(cid);
    }
  }
}

function captureStructuralSnapshot(
  width: number,
  height: number,
  layers: LayerNode[],
  activeLayerId: string,
  frames: FrameInfo[],
  activeFrameIndex: number,
  celMatrix: CelMatrix,
  tags: AnimationTag[]
): StructuralSnapshot {
  const cels = new Map<string, TiledSurface>();
  const referenced = new Set<string>();
  for (const row of Object.values(celMatrix)) {
    for (const cid of Object.values(row)) referenced.add(cid);
  }
  for (const cid of referenced) {
    const s = runtimeCels.get(cid);
    if (s) cels.set(cid, s.clone());
  }
  return {
    width,
    height,
    layers: layers.map((l) => ({ ...l })),
    activeLayerId,
    frames: frames.map((f) => ({ ...f })),
    activeFrameIndex,
    celMatrix: cloneCelMatrix(celMatrix),
    tags: tags.map((t) => ({ ...t })),
    cels,
  };
}

function estimateSnapshotBytes(snap: StructuralSnapshot): number {
  let bytes = 0;
  for (const s of snap.cels.values()) {
    bytes += s.allocatedByteSize;
  }
  return Math.max(1024, bytes);
}

/**
 * Helper to look up the active frame's celId and TiledSurface for a given layerId.
 */
export function getActiveCelId(layerId: string): string | undefined {
  const st = useEditorStore.getState();
  const frame = st.frames[st.activeFrameIndex];
  if (!frame) return undefined;
  return st.celMatrix[layerId]?.[frame.id];
}

export function getActiveSurface(layerId: string): TiledSurface | undefined {
  const cid = getActiveCelId(layerId);
  return cid ? runtimeCels.get(cid) : undefined;
}

export function getSurfaceAtFrame(layerId: string, frameIndex: number): TiledSurface | undefined {
  const st = useEditorStore.getState();
  const frame = st.frames[frameIndex];
  if (!frame) return undefined;
  const cid = st.celMatrix[layerId]?.[frame.id];
  return cid ? runtimeCels.get(cid) : undefined;
}

export interface EditorState {
  // Navigation
  screen: 'gallery' | 'editor';
  galleryProjects: ProjectSummary[];
  storagePersisted: boolean;

  // Document & Animation Matrix
  projectId: string;
  projectName: string;
  createdAt: number;
  width: number;
  height: number;
  layers: LayerNode[];
  activeLayerId: string;
  frames: FrameInfo[];
  activeFrameIndex: number;
  celMatrix: CelMatrix;
  tags: AnimationTag[];
  activeTagId: string | null;
  loopTagOnly: boolean;
  isPlaying: boolean;
  onionSkin: OnionSkinSettings;
  timelineOpen: boolean;
  previewWindowOpen: boolean;
  referenceWindowOpen: boolean;

  renderRevision: number;
  canUndo: boolean;
  canRedo: boolean;
  hasSelection: boolean;
  hasFloatingSelection: boolean;
  floatingAngleDeg: number;

  // Viewport
  zoom: number;
  panX: number;
  panY: number;

  // Active Tool & Tool Settings
  activeTool: ToolId;
  brushSize: number;
  brushShape: BrushShape;
  customBrush: CustomStampBrush | null;
  pixelPerfect: boolean;
  ditherMode: DitherMode;
  symmetryMode: SymmetryMode;
  shadeMode: ShadeMode;
  shapeFilled: boolean;
  angleSnap: boolean;
  bucketContiguous: boolean;
  wandContiguous: boolean;

  // Colors & Palette
  primaryColor: number;
  secondaryColor: number;
  palette: number[];
  activePaletteName: string;
  recentColors: number[];

  // Grids & Preferences
  grids: GridSettings;
  prefs: PreferencesState;
  saveStatus: 'saved' | 'saving';
  statusToast: string | null;

  // Project Actions
  initGallery: () => Promise<void>;
  hydrateLastSession: () => Promise<void>;
  createNewProject: (name: string, width: number, height: number, skipAutoSave?: boolean) => void;
  openProjectById: (id: string) => Promise<void>;
  deleteProjectById: (id: string) => Promise<void>;
  saveCurrentProject: () => Promise<void>;
  serializeCurrentProject: (skipThumbnail?: boolean) => SerializedPxlProject;
  importSerializedProject: (proj: SerializedPxlProject) => Promise<void>;
  setScreen: (screen: 'gallery' | 'editor') => void;
  setProjectName: (name: string) => void;
  showToast: (msg: string) => void;

  // Viewport & Tool Actions
  setViewport: (zoom: number, panX: number, panY: number) => void;
  fitViewport: (viewportW: number, viewportH: number) => void;
  setTool: (tool: ToolId) => void;
  setBrushSize: (size: number) => void;
  setBrushShape: (shape: BrushShape) => void;
  setPixelPerfect: (v: boolean) => void;
  setDitherMode: (m: DitherMode) => void;
  setSymmetryMode: (m: SymmetryMode) => void;
  setShadeMode: (m: ShadeMode) => void;
  setShapeFilled: (v: boolean) => void;
  setAngleSnap: (v: boolean) => void;
  setBucketContiguous: (v: boolean) => void;
  setWandContiguous: (v: boolean) => void;

  // Color Actions
  setPrimaryColor: (c: number) => void;
  setSecondaryColor: (c: number) => void;
  swapColors: () => void;
  loadPalettePreset: (presetId: string) => void;
  setCustomPalette: (name: string, colors: number[]) => void;
  addColorToPalette: (c: number) => void;
  removePaletteColorAt: (index: number) => void;
  replaceColorInLayer: (fromColor: number, toColor: number) => void;

  // Layer Actions
  addLayer: (name?: string) => void;
  addGroup: (name?: string) => void;
  duplicateLayer: (id: string) => void;
  deleteLayer: (id: string) => void;
  mergeLayerDown: (id: string) => void;
  moveLayerOrder: (id: string, direction: 'up' | 'down') => void;
  setActiveLayer: (id: string) => void;
  updateLayerProps: (id: string, patch: Partial<LayerNode>) => void;
  clearActiveLayer: () => void;
  flipActiveTarget: (axis: 'h' | 'v') => void;
  rotateCanvas90CW: () => void;

  // Timeline, Frames, Linked Cels & Tags Actions
  setActiveFrame: (index: number) => void;
  stepFrame: (delta: -1 | 1) => void;
  setIsPlaying: (playing: boolean) => void;
  togglePlayback: () => void;
  addBlankFrame: () => void;
  duplicateFrame: (linked?: boolean) => void;
  deleteFrame: (index?: number) => void;
  moveFrame: (index: number, direction: 'left' | 'right') => void;
  setFrameDuration: (index: number, durationMs: number, applyToAll?: boolean) => void;
  selectCel: (layerId: string, frameIndex: number) => void;
  linkCelToPrevious: (layerId?: string, frameIndex?: number) => void;
  linkLayerAcrossAllFrames: (layerId?: string) => void;
  unlinkCel: (layerId?: string, frameIndex?: number) => void;
  addTag: (
    name: string,
    fromFrame: number,
    toFrame: number,
    direction: LoopDirection,
    color?: string
  ) => void;
  updateTag: (id: string, patch: Partial<AnimationTag>) => void;
  deleteTag: (id: string) => void;
  setActiveTag: (id: string | null) => void;
  setLoopTagOnly: (v: boolean) => void;
  updateOnionSkin: (patch: Partial<OnionSkinSettings>) => void;
  setTimelineOpen: (open: boolean) => void;
  setPreviewWindowOpen: (open: boolean) => void;
  setReferenceWindowOpen: (open: boolean) => void;

  // Selection, RotSprite & Custom Brush Actions
  bumpRender: (dirtyTileKeys?: number[], markAll?: boolean) => void;
  commitTileTransaction: (tx: TileTransaction) => void;
  liftSelectionToFloating: (cutSource?: boolean) => void;
  setFloatingRotation: (angleDeg: number) => void;
  captureCustomBrushFromSelection: () => void;
  clearCustomBrush: () => void;
  commitFloatingSelection: () => void;
  clearSelection: () => void;
  selectAll: () => void;
  deleteSelectedPixels: () => void;
  copySelection: () => void;
  cutSelection: () => void;
  pasteClipboard: () => void;

  // Undo / Redo
  undo: () => void;
  redo: () => void;

  // Grids & Prefs
  updateGrids: (patch: Partial<GridSettings>) => void;
  updatePrefs: (patch: Partial<PreferencesState>) => void;
}

const LAST_PROJECT_ID_KEY = 'pixelforge_last_project_id';
const EMERGENCY_SNAPSHOT_KEY = 'pixelforge_emergency_recovery';
const WORKSPACE_PREFS_KEY = 'pixelforge_workspace_prefs';

let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let hasPendingAutoSave = false;
let hasBootHydrated = false;

function safeStorageGet(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
  } catch {
    // Ignore restricted storage
  }
  return null;
}

function safeStorageSet(key: string, value: string): boolean {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
      return true;
    }
  } catch {
    // QuotaExceededError or private mode restriction
  }
  return false;
}

function safeStorageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

function persistWorkspacePrefs(): void {
  const s = useEditorStore.getState();
  safeStorageSet(
    WORKSPACE_PREFS_KEY,
    JSON.stringify({
      primaryColor: s.primaryColor,
      secondaryColor: s.secondaryColor,
      activeTool: s.activeTool,
      brushSize: s.brushSize,
      prefs: s.prefs,
      grids: s.grids,
      onionSkin: s.onionSkin,
      timelineOpen: s.timelineOpen,
    })
  );
}

function scheduleAutoSave(saveFn: () => Promise<void>) {
  hasPendingAutoSave = true;
  if (typeof indexedDB !== 'undefined') {
    useEditorStore.setState({ saveStatus: 'saving' });
  }
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    void saveFn();
  }, 250);
}

/**
 * Synchronously snapshots any pending unsaved stroke/project changes to localStorage
 * right before page refresh, tab close, or iPadOS app switch.
 * Returns true if everything is safely persisted; false if browser should show a confirm prompt.
 */
export function flushEmergencySaveSync(): boolean {
  persistWorkspacePrefs();
  if (!hasPendingAutoSave && !runtimeFloating) return true;

  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }

  const st = useEditorStore.getState();
  if (st.layers.length === 0 || st.frames.length === 0) return true;

  const serialized = st.serializeCurrentProject(true);
  safeStorageSet(LAST_PROJECT_ID_KEY, serialized.id);
  const ok = safeStorageSet(EMERGENCY_SNAPSHOT_KEY, JSON.stringify(serialized));
  void st.saveCurrentProject();
  return ok;
}

export const useEditorStore = create<EditorState>((set, get) => {
  const snapCurrent = () => {
    const s = get();
    return captureStructuralSnapshot(
      s.width,
      s.height,
      s.layers,
      s.activeLayerId,
      s.frames,
      s.activeFrameIndex,
      s.celMatrix,
      s.tags
    );
  };

  const applySnapshot = (snap: StructuralSnapshot) => {
    runtimeCels.clear();
    for (const [cid, surf] of snap.cels.entries()) {
      runtimeCels.set(cid, surf.clone());
    }
    runtimeCompositor.resize(snap.width, snap.height);
    runtimeCompositor.markAllDirty();
    runtimeSelection = new SelectionMask(snap.width, snap.height);
    runtimeFloating = null;

    set((s) => ({
      width: snap.width,
      height: snap.height,
      layers: snap.layers.map((l) => ({ ...l })),
      activeLayerId: snap.activeLayerId,
      frames: snap.frames.map((f) => ({ ...f })),
      activeFrameIndex: Math.max(0, Math.min(snap.frames.length - 1, snap.activeFrameIndex)),
      celMatrix: cloneCelMatrix(snap.celMatrix),
      tags: snap.tags.map((t) => ({ ...t })),
      hasSelection: false,
      hasFloatingSelection: false,
      renderRevision: s.renderRevision + 1,
      canUndo: runtimeHistory.canUndo,
      canRedo: runtimeHistory.canRedo,
    }));
  };

  return {
    screen: 'editor',
    galleryProjects: [],
    storagePersisted: false,

    projectId: uid('proj'),
    projectName: 'Untitled Sprite',
    createdAt: Date.now(),
    width: 64,
    height: 64,
    layers: [],
    activeLayerId: '',
    frames: [],
    activeFrameIndex: 0,
    celMatrix: {},
    tags: [],
    activeTagId: null,
    loopTagOnly: false,
    isPlaying: false,
    onionSkin: {
      enabled: false,
      prevCount: 1,
      nextCount: 1,
      tintMode: 'colored',
      position: 'above',
      opacity: 38,
      ignoreBottomLayer: true,
    },
    timelineOpen: true,
    previewWindowOpen: false,
    referenceWindowOpen: false,

    renderRevision: 0,
    canUndo: false,
    canRedo: false,
    hasSelection: false,
    hasFloatingSelection: false,
    floatingAngleDeg: 0,

    zoom: 8,
    panX: 40,
    panY: 40,

    activeTool: 'pencil',
    brushSize: 1,
    brushShape: 'square',
    customBrush: null,
    pixelPerfect: true,
    ditherMode: 'none',
    symmetryMode: 'none',
    shadeMode: 'off',
    shapeFilled: false,
    angleSnap: false,
    bucketContiguous: true,
    wandContiguous: true,

    primaryColor: hexToPacked('#ffffff'),
    secondaryColor: packRGBA(0, 0, 0, 255),
    palette: [...BUILTIN_PALETTES[0].colors],
    activePaletteName: BUILTIN_PALETTES[0].name,
    recentColors: [hexToPacked('#ffffff'), hexToPacked('#181425'), hexToPacked('#ff0044')],

    grids: {
      showPixelGrid: true,
      blockGridSize: 0,
      showIsometricGrid: false,
    },
    prefs: {
      handedness: 'right',
      fingerDrawMode: false,
      fingerOffsetCursor: true,
      fingerOffsetPx: 54,
      pressureToSize: false,
      sPenButtonAction: 'eyedropper',
      focusMode: false,
    },
    saveStatus: 'saved',
    statusToast: null,

    initGallery: async () => {
      const persisted = await requestPersistentStorage();
      const list = await listProjectSummariesFromDB();
      set({ storagePersisted: persisted, galleryProjects: list });
    },

    hydrateLastSession: async () => {
      if (hasBootHydrated) return;
      hasBootHydrated = true;

      // 1. Restore UI & tool workspace preferences
      const rawPrefs = safeStorageGet(WORKSPACE_PREFS_KEY);
      if (rawPrefs) {
        try {
          const parsed = JSON.parse(rawPrefs);
          set((s) => ({
            primaryColor: typeof parsed.primaryColor === 'number' ? parsed.primaryColor : s.primaryColor,
            secondaryColor:
              typeof parsed.secondaryColor === 'number' ? parsed.secondaryColor : s.secondaryColor,
            brushSize: typeof parsed.brushSize === 'number' ? parsed.brushSize : s.brushSize,
            prefs: parsed.prefs ? { ...s.prefs, ...parsed.prefs } : s.prefs,
            grids: parsed.grids ? { ...s.grids, ...parsed.grids } : s.grids,
            onionSkin: parsed.onionSkin ? { ...s.onionSkin, ...parsed.onionSkin } : s.onionSkin,
            timelineOpen:
              typeof parsed.timelineOpen === 'boolean' ? parsed.timelineOpen : s.timelineOpen,
          }));
        } catch {
          // Ignore malformed prefs
        }
      }

      if (typeof indexedDB === 'undefined') return;
      const persisted = await requestPersistentStorage();

      // 2. Recover emergency synchronous refresh buffer if page was reloaded mid-debounce!
      const rawEmergency = safeStorageGet(EMERGENCY_SNAPSHOT_KEY);
      if (rawEmergency) {
        try {
          const recovered = JSON.parse(rawEmergency) as SerializedPxlProject;
          if (recovered?.format === 'pixelforge-pxl' && recovered.width && recovered.height) {
            safeStorageRemove(EMERGENCY_SNAPSHOT_KEY);
            await get().importSerializedProject(recovered);
            const list = await listProjectSummariesFromDB();
            set({ storagePersisted: persisted, galleryProjects: list, saveStatus: 'saved' });
            return;
          }
        } catch {
          safeStorageRemove(EMERGENCY_SNAPSHOT_KEY);
        }
      }

      // 3. Load last active project (or most recently edited project) from IndexedDB
      const list = await listProjectSummariesFromDB();
      set({ storagePersisted: persisted, galleryProjects: list });

      const lastId = safeStorageGet(LAST_PROJECT_ID_KEY);
      const targetId =
        lastId && list.some((p) => p.id === lastId) ? lastId : (list[0]?.id ?? null);

      if (targetId) {
        const proj = await loadProjectFromDB(targetId);
        if (proj) {
          await get().importSerializedProject(proj);
          set({ saveStatus: 'saved' });
          return;
        }
      }

      // First-time user: persist the initial blank project cleanly
      await get().saveCurrentProject();
    },

    showToast: (msg: string) => {
      set({ statusToast: msg });
      setTimeout(() => {
        if (get().statusToast === msg) {
          set({ statusToast: null });
        }
      }, 2200);
    },

    createNewProject: (name: string, width: number, height: number, skipAutoSave = false) => {
      const w = Math.max(4, Math.min(2048, Math.floor(width)));
      const h = Math.max(4, Math.min(2048, Math.floor(height)));
      const layer1Id = uid('layer');
      const frame1Id = uid('frame');
      const cel1Id = uid('cel');

      runtimeCels.clear();
      runtimeCels.set(cel1Id, new TiledSurface(w, h));
      runtimeHistory.clear();
      runtimeCompositor = new LayerCompositor(w, h);
      runtimeCompositor.markAllDirty();
      runtimeSelection = new SelectionMask(w, h);
      runtimeFloating = null;

      const initialLayer: LayerNode = {
        id: layer1Id,
        name: 'Layer 1',
        type: 'layer',
        parentId: null,
        visible: true,
        locked: false,
        alphaLock: false,
        clippingMask: false,
        opacity: 100,
        blendMode: 'normal',
      };

      const initialFrame: FrameInfo = {
        id: frame1Id,
        durationMs: 100,
      };

      const now = Date.now();
      set((s) => ({
        screen: 'editor',
        projectId: uid('proj'),
        projectName: name.trim() || 'Untitled Art',
        createdAt: now,
        width: w,
        height: h,
        layers: [initialLayer],
        activeLayerId: layer1Id,
        frames: [initialFrame],
        activeFrameIndex: 0,
        celMatrix: {
          [layer1Id]: { [frame1Id]: cel1Id },
        },
        tags: [],
        activeTagId: null,
        isPlaying: false,
        canUndo: false,
        canRedo: false,
        hasSelection: false,
        hasFloatingSelection: false,
        floatingAngleDeg: 0,
        renderRevision: s.renderRevision + 1,
      }));
      if (!skipAutoSave) {
        safeStorageSet(LAST_PROJECT_ID_KEY, get().projectId);
        scheduleAutoSave(get().saveCurrentProject);
      }
    },

    serializeCurrentProject: (skipThumbnail = false): SerializedPxlProject => {
      get().commitFloatingSelection();
      const state = get();
      let thumb: string | undefined;
      if (!skipThumbnail) {
        const activeFrame = state.frames[state.activeFrameIndex] ?? state.frames[0];
        runtimeCompositor.markAllDirty();
        runtimeCompositor.compositeDirty(state.layers, (lid) => {
          const cid = activeFrame ? state.celMatrix[lid]?.[activeFrame.id] : undefined;
          return cid ? runtimeCels.get(cid) : undefined;
        });
        thumb = generateThumbnailDataUrl(state.width, state.height, runtimeCompositor.buffer32);
      }

      // Serialize only referenced unique cels (Linked Cels serialize once!)
      const celsRecord: Record<string, ReturnType<typeof serializeSurface>> = {};
      for (const row of Object.values(state.celMatrix)) {
        for (const cid of Object.values(row)) {
          if (!celsRecord[cid]) {
            const surf = runtimeCels.get(cid);
            if (surf) {
              celsRecord[cid] = serializeSurface(surf);
            }
          }
        }
      }

      return {
        format: 'pixelforge-pxl',
        version: 2,
        id: state.projectId,
        name: state.projectName,
        createdAt: state.createdAt,
        updatedAt: Date.now(),
        width: state.width,
        height: state.height,
        palette: [...state.palette],
        layers: state.layers.map((l) => ({ ...l })),
        activeLayerId: state.activeLayerId,
        frames: state.frames.map((f) => ({ ...f })),
        activeFrameIndex: state.activeFrameIndex,
        celMatrix: cloneCelMatrix(state.celMatrix),
        cels: celsRecord,
        tags: state.tags.map((t) => ({ ...t })),
        thumbnailDataUrl: thumb,
      };
    },

    saveCurrentProject: async () => {
      if (typeof indexedDB === 'undefined') return;
      const state = get();
      if (state.layers.length === 0 || state.frames.length === 0) return;
      const serialized = state.serializeCurrentProject(false);
      await saveProjectToDB(serialized);
      safeStorageSet(LAST_PROJECT_ID_KEY, serialized.id);
      safeStorageRemove(EMERGENCY_SNAPSHOT_KEY);
      hasPendingAutoSave = false;
      const list = await listProjectSummariesFromDB();
      set({ galleryProjects: list, saveStatus: 'saved' });
    },

    openProjectById: async (id: string) => {
      const proj = await loadProjectFromDB(id);
      if (!proj) return;
      await get().importSerializedProject(proj);
    },

    importSerializedProject: async (proj: SerializedPxlProject) => {
      runtimeCels.clear();

      let frames: FrameInfo[];
      let celMatrix: CelMatrix = {};

      if (proj.version === 2 && proj.frames?.length && proj.celMatrix && proj.cels) {
        frames = proj.frames.map((f) => ({ ...f }));
        celMatrix = cloneCelMatrix(proj.celMatrix);
        for (const [cid, tiles] of Object.entries(proj.cels)) {
          runtimeCels.set(cid, deserializeSurface(proj.width, proj.height, tiles));
        }
        // Ensure every leaf layer + frame pair has a valid cel
        for (const l of proj.layers) {
          if (l.type !== 'layer') continue;
          if (!celMatrix[l.id]) celMatrix[l.id] = {};
          for (const f of frames) {
            const existingCid = celMatrix[l.id][f.id];
            if (!existingCid || !runtimeCels.has(existingCid)) {
              const fallbackCid = uid('cel');
              runtimeCels.set(fallbackCid, new TiledSurface(proj.width, proj.height));
              celMatrix[l.id][f.id] = fallbackCid;
            }
          }
        }
      } else {
        // Seamless v1 single-frame migration!
        const frame1Id = uid('frame');
        frames = [{ id: frame1Id, durationMs: 100 }];
        for (const l of proj.layers) {
          if (l.type === 'layer') {
            const cid = uid('cel');
            runtimeCels.set(
              cid,
              deserializeSurface(proj.width, proj.height, proj.surfaces?.[l.id])
            );
            celMatrix[l.id] = { [frame1Id]: cid };
          }
        }
      }

      runtimeHistory.clear();
      runtimeCompositor = new LayerCompositor(proj.width, proj.height);
      runtimeCompositor.markAllDirty();
      runtimeSelection = new SelectionMask(proj.width, proj.height);
      runtimeFloating = null;

      const firstLeaf = proj.layers.find((l) => l.type === 'layer')?.id ?? '';
      const activeId = proj.layers.some((l) => l.id === proj.activeLayerId)
        ? proj.activeLayerId
        : firstLeaf;
      const activeFrameIdx = Math.max(
        0,
        Math.min(frames.length - 1, proj.activeFrameIndex ?? 0)
      );

      set((s) => ({
        screen: 'editor',
        projectId: proj.id || uid('proj'),
        projectName: proj.name || 'Imported Art',
        createdAt: proj.createdAt || Date.now(),
        width: proj.width,
        height: proj.height,
        palette: proj.palette?.length ? [...proj.palette] : [...s.palette],
        layers: proj.layers.map((l) => ({ ...l })),
        activeLayerId: activeId,
        frames,
        activeFrameIndex: activeFrameIdx,
        celMatrix,
        tags: proj.tags ? proj.tags.map((t) => ({ ...t })) : [],
        activeTagId: null,
        isPlaying: false,
        canUndo: false,
        canRedo: false,
        hasSelection: false,
        hasFloatingSelection: false,
        renderRevision: s.renderRevision + 1,
      }));

      if (typeof indexedDB !== 'undefined') {
        safeStorageSet(LAST_PROJECT_ID_KEY, get().projectId);
        await get().saveCurrentProject();
      }
    },

    deleteProjectById: async (id: string) => {
      await deleteProjectFromDB(id);
      if (safeStorageGet(LAST_PROJECT_ID_KEY) === id) {
        safeStorageRemove(LAST_PROJECT_ID_KEY);
      }
      const list = await listProjectSummariesFromDB();
      set({ galleryProjects: list });
    },

    setScreen: (screen) => {
      if (screen === 'gallery') {
        set({ isPlaying: false });
        void get().saveCurrentProject();
      }
      set({ screen });
    },

    setProjectName: (name) => {
      set({ projectName: name });
      scheduleAutoSave(get().saveCurrentProject);
    },

    setViewport: (zoom, panX, panY) => {
      const clampedZoom = Math.max(0.2, Math.min(96, zoom));
      set({ zoom: clampedZoom, panX, panY });
    },

    fitViewport: (viewportW, viewportH) => {
      const { width, height } = get();
      if (viewportW <= 0 || viewportH <= 0) return;
      const pad = 42;
      const availW = Math.max(64, viewportW - pad * 2);
      const availH = Math.max(64, viewportH - pad * 2);
      let z = Math.min(availW / width, availH / height);
      if (z >= 2) z = Math.floor(z);
      z = Math.max(0.25, Math.min(64, z));
      const panX = Math.round((viewportW - width * z) / 2);
      const panY = Math.round((viewportH - height * z) / 2);
      set({ zoom: z, panX, panY });
    },

    setTool: (tool) => {
      if (tool !== 'move' && runtimeFloating) {
        get().commitFloatingSelection();
      }
      set({ activeTool: tool });
    },
    setBrushSize: (size) => set({ brushSize: Math.max(1, Math.min(32, Math.round(size))) }),
    setBrushShape: (brushShape) => set({ brushShape }),
    setPixelPerfect: (pixelPerfect) => set({ pixelPerfect }),
    setDitherMode: (ditherMode) => set({ ditherMode }),
    setSymmetryMode: (symmetryMode) => set({ symmetryMode }),
    setShadeMode: (shadeMode) => set({ shadeMode }),
    setShapeFilled: (shapeFilled) => set({ shapeFilled }),
    setAngleSnap: (angleSnap) => set({ angleSnap }),
    setBucketContiguous: (bucketContiguous) => set({ bucketContiguous }),
    setWandContiguous: (wandContiguous) => set({ wandContiguous }),

    setPrimaryColor: (c) => {
      const u = c >>> 0;
      set((s) => {
        const nextRecent = [u, ...s.recentColors.filter((x) => x !== u)].slice(0, 12);
        return { primaryColor: u, recentColors: nextRecent };
      });
    },
    setSecondaryColor: (c) => set({ secondaryColor: c >>> 0 }),
    swapColors: () =>
      set((s) => ({ primaryColor: s.secondaryColor, secondaryColor: s.primaryColor })),

    loadPalettePreset: (presetId) => {
      const found = BUILTIN_PALETTES.find((p) => p.id === presetId);
      if (!found) return;
      set({
        palette: [...found.colors],
        activePaletteName: found.name,
      });
      scheduleAutoSave(get().saveCurrentProject);
    },

    setCustomPalette: (name, colors) => {
      if (colors.length === 0) return;
      set({ palette: [...colors], activePaletteName: name });
      scheduleAutoSave(get().saveCurrentProject);
    },

    addColorToPalette: (c) => {
      const u = c >>> 0;
      set((s) => {
        if (s.palette.includes(u)) return s;
        return { palette: [...s.palette, u] };
      });
      scheduleAutoSave(get().saveCurrentProject);
    },

    removePaletteColorAt: (index) => {
      set((s) => ({
        palette: s.palette.filter((_, idx) => idx !== index),
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    replaceColorInLayer: (fromColor, toColor) => {
      const { activeLayerId, layers, width, height } = get();
      const layer = layers.find((l) => l.id === activeLayerId);
      if (!layer || layer.type !== 'layer' || layer.locked) return;
      const celId = getActiveCelId(activeLayerId);
      const surf = celId ? runtimeCels.get(celId) : undefined;
      if (!celId || !surf) return;

      const tx = new TileTransaction('Replace Color', celId, surf);
      const fromU = fromColor >>> 0;
      const toU = toColor >>> 0;
      if (fromU === toU) return;

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (!runtimeSelection.contains(x, y)) continue;
          if (surf.getPixel(x, y) === fromU) {
            tx.setPixel(x, y, toU, layer.alphaLock);
          }
        }
      }
      get().commitTileTransaction(tx);
      get().showToast('Replaced color on active cel');
    },

    bumpRender: (dirtyTileKeys, markAll = false) => {
      if (markAll) {
        runtimeCompositor.markAllDirty();
      } else if (dirtyTileKeys) {
        for (const k of dirtyTileKeys) {
          const { tx, ty } = unpackTileKey(k);
          runtimeCompositor.markTileDirty(tx, ty);
        }
      }
      set((s) => ({ renderRevision: s.renderRevision + 1 }));
    },

    commitTileTransaction: (tx) => {
      const dirtyKeys = tx.getDirtyTileKeys();
      const entry = tx.commit();
      if (entry) {
        runtimeHistory.push(entry);
        get().bumpRender(dirtyKeys);
        set({
          canUndo: runtimeHistory.canUndo,
          canRedo: runtimeHistory.canRedo,
        });
        scheduleAutoSave(get().saveCurrentProject);
      }
    },

    // Layer Operations (Multi-Frame & Linked-Cel Aware)
    addLayer: (name) => {
      get().commitFloatingSelection();
      const state = get();
      const before = snapCurrent();

      const newId = uid('layer');
      const nextMatrix = cloneCelMatrix(state.celMatrix);
      nextMatrix[newId] = {};
      for (const f of state.frames) {
        const cid = uid('cel');
        runtimeCels.set(cid, new TiledSurface(state.width, state.height));
        nextMatrix[newId][f.id] = cid;
      }

      const leafCount = state.layers.filter((l) => l.type === 'layer').length;
      const activeIdx = state.layers.findIndex((l) => l.id === state.activeLayerId);
      const activeNode = state.layers[activeIdx];
      const parentId =
        activeNode?.type === 'group' ? activeNode.id : (activeNode?.parentId ?? null);

      const newLayer: LayerNode = {
        id: newId,
        name: name || `Layer ${leafCount + 1}`,
        type: 'layer',
        parentId,
        visible: true,
        locked: false,
        alphaLock: false,
        clippingMask: false,
        opacity: 100,
        blendMode: 'normal',
      };

      const nextLayers = [...state.layers];
      const insertAt = activeIdx >= 0 ? activeIdx + 1 : nextLayers.length;
      nextLayers.splice(insertAt, 0, newLayer);

      const after = captureStructuralSnapshot(
        state.width,
        state.height,
        nextLayers,
        newId,
        state.frames,
        state.activeFrameIndex,
        nextMatrix,
        state.tags
      );
      runtimeHistory.push({
        kind: 'structural',
        label: 'Add Layer',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });

      runtimeCompositor.markAllDirty();
      set((s) => ({
        layers: nextLayers,
        activeLayerId: newId,
        celMatrix: nextMatrix,
        renderRevision: s.renderRevision + 1,
        canUndo: runtimeHistory.canUndo,
        canRedo: runtimeHistory.canRedo,
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    addGroup: (name) => {
      get().commitFloatingSelection();
      const state = get();
      const before = snapCurrent();
      const groupCount = state.layers.filter((l) => l.type === 'group').length;
      const groupId = uid('group');

      const groupNode: LayerNode = {
        id: groupId,
        name: name || `Group ${groupCount + 1}`,
        type: 'group',
        parentId: null,
        visible: true,
        locked: false,
        alphaLock: false,
        clippingMask: false,
        opacity: 100,
        blendMode: 'normal',
        collapsed: false,
      };

      const nextLayers = [...state.layers, groupNode];
      const after = captureStructuralSnapshot(
        state.width,
        state.height,
        nextLayers,
        state.activeLayerId,
        state.frames,
        state.activeFrameIndex,
        state.celMatrix,
        state.tags
      );
      runtimeHistory.push({
        kind: 'structural',
        label: 'Add Group',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });

      set({
        layers: nextLayers,
        canUndo: runtimeHistory.canUndo,
        canRedo: runtimeHistory.canRedo,
      });
      scheduleAutoSave(get().saveCurrentProject);
    },

    duplicateLayer: (id) => {
      get().commitFloatingSelection();
      const state = get();
      const idx = state.layers.findIndex((l) => l.id === id);
      if (idx < 0 || state.layers[idx].type !== 'layer') return;

      const before = snapCurrent();
      const srcNode = state.layers[idx];
      const newId = uid('layer');
      const nextMatrix = cloneCelMatrix(state.celMatrix);
      nextMatrix[newId] = {};

      // Preserve linked-cel topology across frames when duplicating a layer!
      const clonedCelIdMap = new Map<string, string>();
      for (const f of state.frames) {
        const origCid = state.celMatrix[id]?.[f.id];
        if (origCid && clonedCelIdMap.has(origCid)) {
          nextMatrix[newId][f.id] = clonedCelIdMap.get(origCid)!;
        } else {
          const newCid = uid('cel');
          const origSurf = origCid ? runtimeCels.get(origCid) : undefined;
          runtimeCels.set(
            newCid,
            origSurf ? origSurf.clone() : new TiledSurface(state.width, state.height)
          );
          if (origCid) clonedCelIdMap.set(origCid, newCid);
          nextMatrix[newId][f.id] = newCid;
        }
      }

      const copyNode: LayerNode = {
        ...srcNode,
        id: newId,
        name: `${srcNode.name} Copy`,
      };
      const nextLayers = [...state.layers];
      nextLayers.splice(idx + 1, 0, copyNode);

      const after = captureStructuralSnapshot(
        state.width,
        state.height,
        nextLayers,
        newId,
        state.frames,
        state.activeFrameIndex,
        nextMatrix,
        state.tags
      );
      runtimeHistory.push({
        kind: 'structural',
        label: 'Duplicate Layer',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });

      runtimeCompositor.markAllDirty();
      set((s) => ({
        layers: nextLayers,
        activeLayerId: newId,
        celMatrix: nextMatrix,
        renderRevision: s.renderRevision + 1,
        canUndo: runtimeHistory.canUndo,
        canRedo: runtimeHistory.canRedo,
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    deleteLayer: (id) => {
      get().commitFloatingSelection();
      const state = get();
      const leafLayers = state.layers.filter((l) => l.type === 'layer');
      const target = state.layers.find((l) => l.id === id);
      if (!target) return;
      if (target.type === 'layer' && leafLayers.length <= 1) {
        get().showToast('Cannot delete the last remaining layer');
        return;
      }

      const before = snapCurrent();
      const nextMatrix = cloneCelMatrix(state.celMatrix);
      let nextLayers: LayerNode[];

      if (target.type === 'group') {
        nextLayers = state.layers
          .filter((l) => l.id !== id)
          .map((l) => (l.parentId === id ? { ...l, parentId: target.parentId } : l));
      } else {
        nextLayers = state.layers.filter((l) => l.id !== id);
        delete nextMatrix[id];
        pruneOrphanedCels(nextMatrix);
      }

      const nextActive =
        nextLayers.find((l) => l.id === state.activeLayerId && l.type === 'layer')?.id ??
        nextLayers.filter((l) => l.type === 'layer').slice(-1)[0]?.id ??
        '';

      const after = captureStructuralSnapshot(
        state.width,
        state.height,
        nextLayers,
        nextActive,
        state.frames,
        state.activeFrameIndex,
        nextMatrix,
        state.tags
      );
      runtimeHistory.push({
        kind: 'structural',
        label: 'Delete Layer',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });

      runtimeCompositor.markAllDirty();
      set((s) => ({
        layers: nextLayers,
        activeLayerId: nextActive,
        celMatrix: nextMatrix,
        renderRevision: s.renderRevision + 1,
        canUndo: runtimeHistory.canUndo,
        canRedo: runtimeHistory.canRedo,
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    mergeLayerDown: (id) => {
      get().commitFloatingSelection();
      const state = get();
      const idx = state.layers.findIndex((l) => l.id === id);
      if (idx <= 0 || state.layers[idx].type !== 'layer') return;

      let belowIdx = idx - 1;
      while (belowIdx >= 0 && state.layers[belowIdx].type !== 'layer') {
        belowIdx--;
      }
      if (belowIdx < 0) return;

      const before = snapCurrent();
      const topNode = state.layers[idx];
      const botNode = state.layers[belowIdx];
      const nextMatrix = cloneCelMatrix(state.celMatrix);
      const tempComp = new LayerCompositor(state.width, state.height);

      // Merge per frame (preserving linked cels when the exact pair of (botCel, topCel) repeats!)
      const mergedPairCache = new Map<string, string>();
      for (const f of state.frames) {
        const botCid = state.celMatrix[botNode.id]?.[f.id];
        const topCid = state.celMatrix[topNode.id]?.[f.id];
        const pairKey = `${botCid ?? ''}+${topCid ?? ''}`;
        if (mergedPairCache.has(pairKey)) {
          nextMatrix[botNode.id][f.id] = mergedPairCache.get(pairKey)!;
          continue;
        }

        tempComp.markAllDirty();
        tempComp.compositeDirty(
          [
            { ...botNode, visible: true, opacity: botNode.opacity, parentId: null },
            { ...topNode, visible: true, parentId: null },
          ],
          (lid) => {
            const cid = lid === botNode.id ? botCid : topCid;
            return cid ? runtimeCels.get(cid) : undefined;
          }
        );

        const mergedCid = uid('cel');
        runtimeCels.set(
          mergedCid,
          TiledSurface.fromUint32Buffer(state.width, state.height, tempComp.buffer32)
        );
        mergedPairCache.set(pairKey, mergedCid);
        nextMatrix[botNode.id][f.id] = mergedCid;
      }

      delete nextMatrix[topNode.id];
      pruneOrphanedCels(nextMatrix);

      const nextLayers = state.layers
        .filter((l) => l.id !== topNode.id)
        .map((l) => (l.id === botNode.id ? { ...l, opacity: 100 } : l));

      const after = captureStructuralSnapshot(
        state.width,
        state.height,
        nextLayers,
        botNode.id,
        state.frames,
        state.activeFrameIndex,
        nextMatrix,
        state.tags
      );
      runtimeHistory.push({
        kind: 'structural',
        label: 'Merge Down',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });

      runtimeCompositor.markAllDirty();
      set((s) => ({
        layers: nextLayers,
        activeLayerId: botNode.id,
        celMatrix: nextMatrix,
        renderRevision: s.renderRevision + 1,
        canUndo: runtimeHistory.canUndo,
        canRedo: runtimeHistory.canRedo,
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    moveLayerOrder: (id, direction) => {
      const state = get();
      const idx = state.layers.findIndex((l) => l.id === id);
      if (idx < 0) return;
      const swapIdx = direction === 'up' ? idx + 1 : idx - 1;
      if (swapIdx < 0 || swapIdx >= state.layers.length) return;

      const nextLayers = [...state.layers];
      const [item] = nextLayers.splice(idx, 1);
      nextLayers.splice(swapIdx, 0, item);

      runtimeCompositor.markAllDirty();
      set((s) => ({
        layers: nextLayers,
        renderRevision: s.renderRevision + 1,
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    setActiveLayer: (id) => {
      if (runtimeFloating) get().commitFloatingSelection();
      set({ activeLayerId: id });
    },

    updateLayerProps: (id, patch) => {
      const nextLayers = get().layers.map((l) => (l.id === id ? { ...l, ...patch } : l));
      runtimeCompositor.markAllDirty();
      set((s) => ({
        layers: nextLayers,
        renderRevision: s.renderRevision + 1,
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    clearActiveLayer: () => {
      const { activeLayerId, layers } = get();
      const layer = layers.find((l) => l.id === activeLayerId);
      if (!layer || layer.type !== 'layer' || layer.locked) return;
      const celId = getActiveCelId(activeLayerId);
      const surf = celId ? runtimeCels.get(celId) : undefined;
      if (!celId || !surf || surf.tiles.size === 0) return;

      const tx = new TileTransaction('Clear Cel', celId, surf);
      for (let y = 0; y < surf.height; y++) {
        for (let x = 0; x < surf.width; x++) {
          if (runtimeSelection.contains(x, y)) {
            tx.setPixel(x, y, 0, false);
          }
        }
      }
      get().commitTileTransaction(tx);
    },

    flipActiveTarget: (axis) => {
      if (runtimeFloating) {
        if (axis === 'h') {
          runtimeFloating.surface.flipHorizontal();
          runtimeFloating.sourceSurface.flipHorizontal();
        } else {
          runtimeFloating.surface.flipVertical();
          runtimeFloating.sourceSurface.flipVertical();
        }
        get().bumpRender(undefined, true);
        return;
      }

      if (!runtimeSelection.isEmpty) {
        get().liftSelectionToFloating(true);
        const lifted = runtimeFloating as FloatingSelection | null;
        if (lifted) {
          if (axis === 'h') {
            lifted.surface.flipHorizontal();
            lifted.sourceSurface.flipHorizontal();
          } else {
            lifted.surface.flipVertical();
            lifted.sourceSurface.flipVertical();
          }
          get().bumpRender(undefined, true);
        }
        return;
      }

      const { activeLayerId, layers } = get();
      const layer = layers.find((l) => l.id === activeLayerId);
      if (!layer || layer.type !== 'layer' || layer.locked) return;
      const surf = getActiveSurface(activeLayerId);
      if (!surf) return;

      const before = snapCurrent();
      if (axis === 'h') surf.flipHorizontal();
      else surf.flipVertical();
      const after = snapCurrent();

      runtimeHistory.push({
        kind: 'structural',
        label: axis === 'h' ? 'Flip Horizontal' : 'Flip Vertical',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });
      get().bumpRender(undefined, true);
      set({ canUndo: runtimeHistory.canUndo, canRedo: runtimeHistory.canRedo });
      scheduleAutoSave(get().saveCurrentProject);
    },

    rotateCanvas90CW: () => {
      if (runtimeFloating) {
        get().setFloatingRotation(((runtimeFloating.angleDeg + 90 + 180) % 360) - 180);
        return;
      }
      const state = get();
      const before = snapCurrent();

      const newW = state.height;
      const newH = state.width;
      // Rotate every unique cel once (safe for Linked Cels!)
      for (const [cid, surf] of Array.from(runtimeCels.entries())) {
        runtimeCels.set(cid, surf.rotate90CW());
      }

      runtimeCompositor.resize(newW, newH);
      runtimeCompositor.markAllDirty();
      runtimeSelection = new SelectionMask(newW, newH);

      set((s) => ({
        width: newW,
        height: newH,
        hasSelection: false,
        hasFloatingSelection: false,
        renderRevision: s.renderRevision + 1,
      }));

      const after = snapCurrent();
      runtimeHistory.push({
        kind: 'structural',
        label: 'Rotate 90° CW',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });
      set({ canUndo: runtimeHistory.canUndo, canRedo: runtimeHistory.canRedo });
      scheduleAutoSave(get().saveCurrentProject);
    },

    // =========================================================================
    // PHASE 2: TIMELINE, FRAMES, LINKED CELS & TAGS
    // =========================================================================
    setActiveFrame: (index) => {
      const state = get();
      if (index < 0 || index >= state.frames.length || index === state.activeFrameIndex) return;
      if (runtimeFloating) get().commitFloatingSelection();
      runtimeCompositor.markAllDirty();
      set((s) => ({
        activeFrameIndex: index,
        renderRevision: s.renderRevision + 1,
      }));
    },

    stepFrame: (delta) => {
      const state = get();
      if (state.frames.length <= 1) return;
      const next = (state.activeFrameIndex + delta + state.frames.length) % state.frames.length;
      get().setActiveFrame(next);
    },

    setIsPlaying: (isPlaying) => {
      if (isPlaying && runtimeFloating) {
        get().commitFloatingSelection();
      }
      set({ isPlaying });
    },

    togglePlayback: () => {
      const next = !get().isPlaying;
      get().setIsPlaying(next);
    },

    selectCel: (layerId, frameIndex) => {
      if (runtimeFloating) get().commitFloatingSelection();
      const state = get();
      const clampedFrame = Math.max(0, Math.min(state.frames.length - 1, frameIndex));
      if (clampedFrame !== state.activeFrameIndex) {
        runtimeCompositor.markAllDirty();
      }
      set((s) => ({
        activeLayerId: layerId,
        activeFrameIndex: clampedFrame,
        renderRevision: s.renderRevision + 1,
      }));
    },

    addBlankFrame: () => {
      get().commitFloatingSelection();
      const state = get();
      const before = snapCurrent();
      const insertAt = state.activeFrameIndex + 1;
      const curFrame = state.frames[state.activeFrameIndex];
      const newFrame: FrameInfo = {
        id: uid('frame'),
        durationMs: curFrame?.durationMs ?? 100,
      };

      const nextFrames = [...state.frames];
      nextFrames.splice(insertAt, 0, newFrame);

      const nextMatrix = cloneCelMatrix(state.celMatrix);
      for (const l of state.layers) {
        if (l.type !== 'layer') continue;
        if (!nextMatrix[l.id]) nextMatrix[l.id] = {};
        // If this layer already shares a single Linked Cel across ALL existing frames (>=2) as a background, keep it linked!
        const existingCids = state.frames.map((f) => state.celMatrix[l.id]?.[f.id]).filter(Boolean);
        const uniqueExisting = new Set(existingCids);
        if (state.frames.length >= 2 && uniqueExisting.size === 1 && existingCids[0]) {
          nextMatrix[l.id][newFrame.id] = existingCids[0];
        } else {
          const cid = uid('cel');
          runtimeCels.set(cid, new TiledSurface(state.width, state.height));
          nextMatrix[l.id][newFrame.id] = cid;
        }
      }

      // Shift tags covering or after insertAt
      const nextTags = state.tags.map((t) => ({
        ...t,
        fromFrame: t.fromFrame >= insertAt ? t.fromFrame + 1 : t.fromFrame,
        toFrame: t.toFrame >= insertAt - 1 && t.fromFrame <= insertAt ? t.toFrame + 1 : t.toFrame,
      }));

      runtimeCompositor.markAllDirty();
      set((s) => ({
        frames: nextFrames,
        activeFrameIndex: insertAt,
        celMatrix: nextMatrix,
        tags: nextTags,
        renderRevision: s.renderRevision + 1,
      }));

      const after = snapCurrent();
      runtimeHistory.push({
        kind: 'structural',
        label: 'Add Blank Frame',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });
      set({ canUndo: runtimeHistory.canUndo, canRedo: runtimeHistory.canRedo });
      scheduleAutoSave(get().saveCurrentProject);
    },

    duplicateFrame: (linked = false) => {
      get().commitFloatingSelection();
      const state = get();
      const curFrame = state.frames[state.activeFrameIndex];
      if (!curFrame) return;

      const before = snapCurrent();
      const insertAt = state.activeFrameIndex + 1;
      const newFrame: FrameInfo = {
        id: uid('frame'),
        durationMs: curFrame.durationMs,
      };

      const nextFrames = [...state.frames];
      nextFrames.splice(insertAt, 0, newFrame);

      const nextMatrix = cloneCelMatrix(state.celMatrix);
      const leafLayers = state.layers.filter((l) => l.type === 'layer');

      for (const l of leafLayers) {
        if (!nextMatrix[l.id]) nextMatrix[l.id] = {};
        const srcCid = state.celMatrix[l.id]?.[curFrame.id];

        // Check if this layer is already linked across multiple frames (e.g. background)
        const refCount = state.frames.filter(
          (f) => state.celMatrix[l.id]?.[f.id] === srcCid
        ).length;

        if ((linked || refCount >= 2) && srcCid) {
          nextMatrix[l.id][newFrame.id] = srcCid;
        } else {
          const newCid = uid('cel');
          const srcSurf = srcCid ? runtimeCels.get(srcCid) : undefined;
          runtimeCels.set(
            newCid,
            srcSurf ? srcSurf.clone() : new TiledSurface(state.width, state.height)
          );
          nextMatrix[l.id][newFrame.id] = newCid;
        }
      }

      const nextTags = state.tags.map((t) => ({
        ...t,
        fromFrame: t.fromFrame >= insertAt ? t.fromFrame + 1 : t.fromFrame,
        toFrame: t.toFrame >= state.activeFrameIndex ? t.toFrame + 1 : t.toFrame,
      }));

      runtimeCompositor.markAllDirty();
      set((s) => ({
        frames: nextFrames,
        activeFrameIndex: insertAt,
        celMatrix: nextMatrix,
        tags: nextTags,
        renderRevision: s.renderRevision + 1,
      }));

      const after = snapCurrent();
      runtimeHistory.push({
        kind: 'structural',
        label: linked ? 'Duplicate Linked Frame' : 'Duplicate Frame',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });
      set({ canUndo: runtimeHistory.canUndo, canRedo: runtimeHistory.canRedo });
      scheduleAutoSave(get().saveCurrentProject);
    },

    deleteFrame: (index) => {
      get().commitFloatingSelection();
      const state = get();
      if (state.frames.length <= 1) {
        get().showToast('Cannot delete the only frame');
        return;
      }
      const targetIdx = index ?? state.activeFrameIndex;
      const targetFrame = state.frames[targetIdx];
      if (!targetFrame) return;

      const before = snapCurrent();
      const nextFrames = state.frames.filter((_, i) => i !== targetIdx);
      const nextMatrix = cloneCelMatrix(state.celMatrix);
      for (const lid of Object.keys(nextMatrix)) {
        delete nextMatrix[lid][targetFrame.id];
      }
      pruneOrphanedCels(nextMatrix);

      const maxIdx = nextFrames.length - 1;
      const nextTags = state.tags
        .map((t) => ({
          ...t,
          fromFrame: Math.min(maxIdx, t.fromFrame > targetIdx ? t.fromFrame - 1 : t.fromFrame),
          toFrame: Math.min(maxIdx, t.toFrame >= targetIdx ? Math.max(0, t.toFrame - 1) : t.toFrame),
        }))
        .filter((t) => t.fromFrame <= t.toFrame);

      const nextActiveIdx = Math.min(maxIdx, state.activeFrameIndex >= targetIdx ? Math.max(0, state.activeFrameIndex - 1) : state.activeFrameIndex);

      runtimeCompositor.markAllDirty();
      set((s) => ({
        frames: nextFrames,
        activeFrameIndex: nextActiveIdx,
        celMatrix: nextMatrix,
        tags: nextTags,
        renderRevision: s.renderRevision + 1,
      }));

      const after = snapCurrent();
      runtimeHistory.push({
        kind: 'structural',
        label: 'Delete Frame',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });
      set({ canUndo: runtimeHistory.canUndo, canRedo: runtimeHistory.canRedo });
      scheduleAutoSave(get().saveCurrentProject);
    },

    moveFrame: (index, direction) => {
      const state = get();
      const swapIdx = direction === 'left' ? index - 1 : index + 1;
      if (index < 0 || swapIdx < 0 || swapIdx >= state.frames.length) return;

      const nextFrames = [...state.frames];
      const [f] = nextFrames.splice(index, 1);
      nextFrames.splice(swapIdx, 0, f);

      runtimeCompositor.markAllDirty();
      set((s) => ({
        frames: nextFrames,
        activeFrameIndex: swapIdx,
        renderRevision: s.renderRevision + 1,
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    setFrameDuration: (index, durationMs, applyToAll = false) => {
      const clamped = Math.max(16, Math.min(10000, Math.round(durationMs)));
      set((s) => ({
        frames: s.frames.map((f, i) =>
          applyToAll || i === index ? { ...f, durationMs: clamped } : f
        ),
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    linkCelToPrevious: (layerId, frameIndex) => {
      get().commitFloatingSelection();
      const state = get();
      const lid = layerId ?? state.activeLayerId;
      const fIdx = frameIndex ?? state.activeFrameIndex;
      if (fIdx <= 0 || fIdx >= state.frames.length) {
        get().showToast('Select frame 2 or later to link with previous frame');
        return;
      }
      const prevFrame = state.frames[fIdx - 1];
      const curFrame = state.frames[fIdx];
      const prevCid = state.celMatrix[lid]?.[prevFrame.id];
      const curCid = state.celMatrix[lid]?.[curFrame.id];
      if (!prevCid || prevCid === curCid) return;

      const before = snapCurrent();
      const nextMatrix = cloneCelMatrix(state.celMatrix);
      nextMatrix[lid][curFrame.id] = prevCid;
      pruneOrphanedCels(nextMatrix);

      runtimeCompositor.markAllDirty();
      set((s) => ({
        celMatrix: nextMatrix,
        renderRevision: s.renderRevision + 1,
      }));

      const after = snapCurrent();
      runtimeHistory.push({
        kind: 'structural',
        label: 'Link Cel',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });
      set({ canUndo: runtimeHistory.canUndo, canRedo: runtimeHistory.canRedo });
      get().showToast('Linked cel to previous frame');
      scheduleAutoSave(get().saveCurrentProject);
    },

    linkLayerAcrossAllFrames: (layerId) => {
      get().commitFloatingSelection();
      const state = get();
      if (state.frames.length <= 1) {
        get().showToast('Add more frames first to link across frames');
        return;
      }
      const lid = layerId ?? state.activeLayerId;
      const layer = state.layers.find((l) => l.id === lid);
      if (!layer || layer.type !== 'layer') return;

      const curFrame = state.frames[state.activeFrameIndex];
      const masterCid = state.celMatrix[lid]?.[curFrame.id];
      if (!masterCid) return;

      const before = snapCurrent();
      const nextMatrix = cloneCelMatrix(state.celMatrix);
      for (const f of state.frames) {
        nextMatrix[lid][f.id] = masterCid;
      }
      pruneOrphanedCels(nextMatrix);

      runtimeCompositor.markAllDirty();
      set((s) => ({
        celMatrix: nextMatrix,
        renderRevision: s.renderRevision + 1,
      }));

      const after = snapCurrent();
      runtimeHistory.push({
        kind: 'structural',
        label: 'Link Layer Across All Frames',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });
      set({ canUndo: runtimeHistory.canUndo, canRedo: runtimeHistory.canRedo });
      get().showToast(`Linked "${layer.name}" across all ${state.frames.length} frames`);
      scheduleAutoSave(get().saveCurrentProject);
    },

    unlinkCel: (layerId, frameIndex) => {
      get().commitFloatingSelection();
      const state = get();
      const lid = layerId ?? state.activeLayerId;
      const fIdx = frameIndex ?? state.activeFrameIndex;
      const curFrame = state.frames[fIdx];
      if (!curFrame) return;

      const curCid = state.celMatrix[lid]?.[curFrame.id];
      if (!curCid) return;

      const refCount = state.frames.filter((f) => state.celMatrix[lid]?.[f.id] === curCid).length;
      if (refCount <= 1) {
        get().showToast('Cel is already independent');
        return;
      }

      const before = snapCurrent();
      const srcSurf = runtimeCels.get(curCid);
      const newCid = uid('cel');
      runtimeCels.set(
        newCid,
        srcSurf ? srcSurf.clone() : new TiledSurface(state.width, state.height)
      );

      const nextMatrix = cloneCelMatrix(state.celMatrix);
      nextMatrix[lid][curFrame.id] = newCid;

      set((s) => ({
        celMatrix: nextMatrix,
        renderRevision: s.renderRevision + 1,
      }));

      const after = snapCurrent();
      runtimeHistory.push({
        kind: 'structural',
        label: 'Unlink Cel',
        before,
        after,
        byteCost: estimateSnapshotBytes(before) + estimateSnapshotBytes(after),
      });
      set({ canUndo: runtimeHistory.canUndo, canRedo: runtimeHistory.canRedo });
      get().showToast('Unlinked cel into independent copy');
      scheduleAutoSave(get().saveCurrentProject);
    },

    addTag: (name, fromFrame, toFrame, direction, color) => {
      const state = get();
      const maxF = Math.max(0, state.frames.length - 1);
      const from = Math.max(0, Math.min(maxF, Math.min(fromFrame, toFrame)));
      const to = Math.max(from, Math.min(maxF, Math.max(fromFrame, toFrame)));
      const newTag: AnimationTag = {
        id: uid('tag'),
        name: name.trim() || `Tag ${state.tags.length + 1}`,
        fromFrame: from,
        toFrame: to,
        direction,
        color: color || TAG_COLORS[state.tags.length % TAG_COLORS.length],
      };
      set((s) => ({
        tags: [...s.tags, newTag],
        activeTagId: newTag.id,
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    updateTag: (id, patch) => {
      set((s) => ({
        tags: s.tags.map((t) => (t.id === id ? { ...t, ...patch } : t)),
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    deleteTag: (id) => {
      set((s) => ({
        tags: s.tags.filter((t) => t.id !== id),
        activeTagId: s.activeTagId === id ? null : s.activeTagId,
      }));
      scheduleAutoSave(get().saveCurrentProject);
    },

    setActiveTag: (activeTagId) => set({ activeTagId }),
    setLoopTagOnly: (loopTagOnly) => set({ loopTagOnly }),

    updateOnionSkin: (patch) =>
      set((s) => ({
        onionSkin: { ...s.onionSkin, ...patch },
        renderRevision: s.renderRevision + 1,
      })),

    setTimelineOpen: (timelineOpen) => set({ timelineOpen }),
    setPreviewWindowOpen: (previewWindowOpen) => set({ previewWindowOpen }),
    setReferenceWindowOpen: (referenceWindowOpen) => set({ referenceWindowOpen }),

    // =========================================================================
    // SELECTION, ROTSPRITE & CUSTOM STAMP BRUSH
    // =========================================================================
    liftSelectionToFloating: (cutSource = true) => {
      if (runtimeFloating || runtimeSelection.isEmpty || !runtimeSelection.bounds) return;
      const { activeLayerId, layers } = get();
      const layer = layers.find((l) => l.id === activeLayerId);
      if (!layer || layer.type !== 'layer' || layer.locked) return;
      const celId = getActiveCelId(activeLayerId);
      const surf = celId ? runtimeCels.get(celId) : undefined;
      if (!celId || !surf) return;

      const b = runtimeSelection.bounds;
      const floatSurf = new TiledSurface(b.width, b.height);
      const tx = cutSource ? new TileTransaction('Lift Selection', celId, surf) : null;

      for (let ly = 0; ly < b.height; ly++) {
        const wy = b.y + ly;
        for (let lx = 0; lx < b.width; lx++) {
          const wx = b.x + lx;
          if (runtimeSelection.isSelectedRaw(wx, wy)) {
            const c = surf.getPixel(wx, wy);
            if ((c >>> 24) !== 0) {
              floatSurf.setPixel(lx, ly, c);
              if (tx) tx.setPixel(wx, wy, 0, false);
            }
          }
        }
      }

      if (tx) {
        get().commitTileTransaction(tx);
      }

      runtimeFloating = {
        surface: floatSurf,
        sourceSurface: floatSurf.clone(),
        x: b.x,
        y: b.y,
        centerX: b.x + b.width / 2,
        centerY: b.y + b.height / 2,
        angleDeg: 0,
      };
      runtimeSelection.clear();
      set({
        hasSelection: false,
        hasFloatingSelection: true,
        floatingAngleDeg: 0,
        activeTool: 'move',
      });
      get().bumpRender(undefined, true);
    },

    setFloatingRotation: (angleDeg) => {
      if (!runtimeFloating && !runtimeSelection.isEmpty) {
        get().liftSelectionToFloating(true);
      }
      if (!runtimeFloating) return;

      const clamped = Math.max(-180, Math.min(180, Math.round(angleDeg)));
      const rotated = rotateSurfaceRotSprite(runtimeFloating.sourceSurface, clamped);
      runtimeFloating.surface = rotated;
      runtimeFloating.angleDeg = clamped;
      runtimeFloating.x = Math.round(runtimeFloating.centerX - rotated.width / 2);
      runtimeFloating.y = Math.round(runtimeFloating.centerY - rotated.height / 2);

      set({ floatingAngleDeg: clamped });
      get().bumpRender(undefined, true);
    },

    captureCustomBrushFromSelection: () => {
      let stampSurf: TiledSurface | null = null;
      if (runtimeFloating) {
        stampSurf = runtimeFloating.surface.clone();
      } else if (!runtimeSelection.isEmpty && runtimeSelection.bounds) {
        const surf = getActiveSurface(get().activeLayerId);
        if (surf) {
          const b = runtimeSelection.bounds;
          stampSurf = new TiledSurface(b.width, b.height);
          for (let ly = 0; ly < b.height; ly++) {
            for (let lx = 0; lx < b.width; lx++) {
              if (runtimeSelection.isSelectedRaw(b.x + lx, b.y + ly)) {
                const c = surf.getPixel(b.x + lx, b.y + ly);
                if ((c >>> 24) !== 0) stampSurf.setPixel(lx, ly, c);
              }
            }
          }
        }
      }

      if (!stampSurf || stampSurf.tiles.size === 0) {
        get().showToast('Select non-empty pixels first to grab a brush');
        return;
      }

      const brush: CustomStampBrush = {
        name: `Stamp ${stampSurf.width}×${stampSurf.height}`,
        width: stampSurf.width,
        height: stampSurf.height,
        pixels: stampSurf.toUint32Buffer(),
      };

      set({
        customBrush: brush,
        brushShape: 'custom',
        activeTool: 'pencil',
      });
      get().showToast(`Captured ${brush.width}×${brush.height} custom stamp brush`);
    },

    clearCustomBrush: () => {
      set({
        customBrush: null,
        brushShape: 'square',
      });
    },

    commitFloatingSelection: () => {
      if (!runtimeFloating) return;
      const { activeLayerId, layers } = get();
      const layer = layers.find((l) => l.id === activeLayerId);
      const celId = getActiveCelId(activeLayerId);
      const surf = celId ? runtimeCels.get(celId) : undefined;
      const floating = runtimeFloating;
      runtimeFloating = null;

      if (celId && surf && layer && layer.type === 'layer' && !layer.locked) {
        const tx = new TileTransaction('Commit Transform', celId, surf);
        for (let ly = 0; ly < floating.surface.height; ly++) {
          for (let lx = 0; lx < floating.surface.width; lx++) {
            const c = floating.surface.getPixel(lx, ly);
            if ((c >>> 24) !== 0) {
              tx.setPixel(floating.x + lx, floating.y + ly, c, layer.alphaLock);
            }
          }
        }
        get().commitTileTransaction(tx);
      }

      set({ hasFloatingSelection: false, floatingAngleDeg: 0 });
      get().bumpRender(undefined, true);
    },

    clearSelection: () => {
      if (runtimeFloating) get().commitFloatingSelection();
      runtimeSelection.clear();
      set((s) => ({
        hasSelection: false,
        hasFloatingSelection: false,
        renderRevision: s.renderRevision + 1,
      }));
    },

    selectAll: () => {
      if (runtimeFloating) get().commitFloatingSelection();
      runtimeSelection.selectAll();
      set((s) => ({ hasSelection: true, renderRevision: s.renderRevision + 1 }));
    },

    deleteSelectedPixels: () => {
      if (runtimeFloating) {
        runtimeFloating = null;
        set({ hasFloatingSelection: false });
        get().bumpRender(undefined, true);
        return;
      }
      if (runtimeSelection.isEmpty || !runtimeSelection.bounds) return;
      const { activeLayerId, layers } = get();
      const layer = layers.find((l) => l.id === activeLayerId);
      if (!layer || layer.type !== 'layer' || layer.locked) return;
      const celId = getActiveCelId(activeLayerId);
      const surf = celId ? runtimeCels.get(celId) : undefined;
      if (!celId || !surf) return;

      const b = runtimeSelection.bounds;
      const tx = new TileTransaction('Delete Selection', celId, surf);
      for (let y = b.y; y < b.y + b.height; y++) {
        for (let x = b.x; x < b.x + b.width; x++) {
          if (runtimeSelection.isSelectedRaw(x, y)) {
            tx.setPixel(x, y, 0, false);
          }
        }
      }
      get().commitTileTransaction(tx);
    },

    copySelection: () => {
      if (runtimeFloating) {
        runtimeClipboard = runtimeFloating.surface.clone();
        get().showToast('Copied floating selection');
        return;
      }
      if (runtimeSelection.isEmpty || !runtimeSelection.bounds) return;
      const surf = getActiveSurface(get().activeLayerId);
      if (!surf) return;
      const b = runtimeSelection.bounds;
      const clip = new TiledSurface(b.width, b.height);
      for (let ly = 0; ly < b.height; ly++) {
        for (let lx = 0; lx < b.width; lx++) {
          if (runtimeSelection.isSelectedRaw(b.x + lx, b.y + ly)) {
            const c = surf.getPixel(b.x + lx, b.y + ly);
            if ((c >>> 24) !== 0) clip.setPixel(lx, ly, c);
          }
        }
      }
      runtimeClipboard = clip;
      get().showToast('Copied to clipboard');
    },

    cutSelection: () => {
      get().copySelection();
      get().deleteSelectedPixels();
      get().showToast('Cut selection');
    },

    pasteClipboard: () => {
      if (!runtimeClipboard) {
        get().showToast('Clipboard is empty');
        return;
      }
      if (runtimeFloating) get().commitFloatingSelection();
      runtimeSelection.clear();
      const { width, height } = get();
      const cx = Math.max(0, Math.floor((width - runtimeClipboard.width) / 2));
      const cy = Math.max(0, Math.floor((height - runtimeClipboard.height) / 2));
      const cloned = runtimeClipboard.clone();
      runtimeFloating = {
        surface: cloned,
        sourceSurface: cloned.clone(),
        x: cx,
        y: cy,
        centerX: cx + cloned.width / 2,
        centerY: cy + cloned.height / 2,
        angleDeg: 0,
      };
      set({
        hasSelection: false,
        hasFloatingSelection: true,
        floatingAngleDeg: 0,
        activeTool: 'move',
      });
      get().bumpRender(undefined, true);
      get().showToast('Pasted floating layer');
    },

    undo: () => {
      if (runtimeFloating) {
        get().commitFloatingSelection();
        return;
      }
      const entry = runtimeHistory.undoStack.pop();
      if (!entry) return;
      runtimeHistory.redoStack.push(entry);

      if (entry.kind === 'tiles') {
        const dirtyKeys: number[] = [];
        for (const p of entry.patches) {
          const surf = runtimeCels.get(p.surfaceId);
          if (surf) {
            surf.restoreTile(p.tileKey, p.before);
            dirtyKeys.push(p.tileKey);
          }
        }
        get().bumpRender(dirtyKeys);
        set({ canUndo: runtimeHistory.canUndo, canRedo: runtimeHistory.canRedo });
      } else {
        applySnapshot(entry.before);
      }
      scheduleAutoSave(get().saveCurrentProject);
    },

    redo: () => {
      if (runtimeFloating) get().commitFloatingSelection();
      const entry = runtimeHistory.redoStack.pop();
      if (!entry) return;
      runtimeHistory.undoStack.push(entry);

      if (entry.kind === 'tiles') {
        const dirtyKeys: number[] = [];
        for (const p of entry.patches) {
          const surf = runtimeCels.get(p.surfaceId);
          if (surf) {
            surf.restoreTile(p.tileKey, p.after);
            dirtyKeys.push(p.tileKey);
          }
        }
        get().bumpRender(dirtyKeys);
        set({ canUndo: runtimeHistory.canUndo, canRedo: runtimeHistory.canRedo });
      } else {
        applySnapshot(entry.after);
      }
      scheduleAutoSave(get().saveCurrentProject);
    },

    updateGrids: (patch) => {
      set((s) => ({
        grids: { ...s.grids, ...patch },
        renderRevision: s.renderRevision + 1,
      }));
      persistWorkspacePrefs();
    },

    updatePrefs: (patch) => {
      set((s) => ({
        prefs: { ...s.prefs, ...patch },
      }));
      persistWorkspacePrefs();
    },
  };
});

// Initialize default in-memory 64x64 canvas without overwriting IndexedDB before session hydration
useEditorStore.getState().createNewProject('Untitled Sprite', 64, 64, true);
