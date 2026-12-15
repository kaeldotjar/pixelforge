import { AnimationTag, CelMatrix, FrameInfo } from './animation';
import { LayerNode } from './compositor';
import { makeTileKey, TILE_AREA, TILE_SHIFT, TiledSurface } from './TiledSurface';

export interface TilePatch {
  surfaceId: string;
  tileKey: number;
  before: Uint32Array | null;
  after: Uint32Array | null;
}

export interface StructuralSnapshot {
  width: number;
  height: number;
  layers: LayerNode[];
  activeLayerId: string;
  frames: FrameInfo[];
  activeFrameIndex: number;
  celMatrix: CelMatrix;
  tags: AnimationTag[];
  cels: Map<string, TiledSurface>;
}

export type HistoryEntry =
  | {
      kind: 'tiles';
      label: string;
      patches: TilePatch[];
      byteCost: number;
    }
  | {
      kind: 'structural';
      label: string;
      before: StructuralSnapshot;
      after: StructuralSnapshot;
      byteCost: number;
    };

const MAX_HISTORY_STEPS = 150;
const MAX_HISTORY_BYTES = 64 * 1024 * 1024; // 64 MB budget safe for 3GB iPad 9th Gen

function tilesEqual(a: Uint32Array | null, b: Uint32Array | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  for (let i = 0; i < TILE_AREA; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Active stroke transaction that lazily snapshots 64x64 tiles right before they are mutated.
 */
export class TileTransaction {
  readonly label: string;
  private surface: TiledSurface;
  private surfaceId: string;
  private beforeTiles = new Map<number, Uint32Array | null>();
  private touchedTiles = new Set<number>();

  constructor(label: string, surfaceId: string, surface: TiledSurface) {
    this.label = label;
    this.surfaceId = surfaceId;
    this.surface = surface;
  }

  setPixel(x: number, y: number, color: number, alphaLock = false): boolean {
    if (!this.surface.inBounds(x, y)) return false;
    if (alphaLock) {
      const existing = this.surface.getPixel(x, y);
      if ((existing >>> 24) === 0) return false;
    }
    const tx = x >> TILE_SHIFT;
    const ty = y >> TILE_SHIFT;
    const key = makeTileKey(tx, ty);

    if (!this.beforeTiles.has(key)) {
      this.beforeTiles.set(key, this.surface.getTileCopy(key));
    }

    const changed = this.surface.setPixel(x, y, color);
    if (changed) {
      this.touchedTiles.add(key);
    }
    return changed;
  }

  getDirtyTileKeys(): number[] {
    return Array.from(this.touchedTiles);
  }

  commit(): HistoryEntry | null {
    const patches: TilePatch[] = [];
    let byteCost = 0;

    for (const key of this.touchedTiles) {
      this.surface.pruneEmptyTile(key);
      const before = this.beforeTiles.get(key) ?? null;
      const after = this.surface.getTileCopy(key);
      if (!tilesEqual(before, after)) {
        patches.push({
          surfaceId: this.surfaceId,
          tileKey: key,
          before,
          after,
        });
        if (before) byteCost += TILE_AREA * 4;
        if (after) byteCost += TILE_AREA * 4;
      }
    }

    if (patches.length === 0) return null;
    return {
      kind: 'tiles',
      label: this.label,
      patches,
      byteCost,
    };
  }
}

export class HistoryManager {
  undoStack: HistoryEntry[] = [];
  redoStack: HistoryEntry[] = [];
  private totalBytes = 0;

  push(entry: HistoryEntry): void {
    // Drop redo stack and reclaim bytes
    for (const r of this.redoStack) {
      this.totalBytes -= r.byteCost;
    }
    this.redoStack = [];

    this.undoStack.push(entry);
    this.totalBytes += entry.byteCost;

    while (
      this.undoStack.length > 1 &&
      (this.undoStack.length > MAX_HISTORY_STEPS || this.totalBytes > MAX_HISTORY_BYTES)
    ) {
      const evicted = this.undoStack.shift();
      if (evicted) this.totalBytes -= evicted.byteCost;
    }
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.totalBytes = 0;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }
}
