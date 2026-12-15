import { BlendMode, blendPackedPixel } from './blend';
import {
  makeTileKey,
  TILE_AREA,
  TILE_MASK,
  TILE_SHIFT,
  TILE_SIZE,
  TiledSurface,
  unpackTileKey,
} from './TiledSurface';

export interface LayerNode {
  id: string;
  name: string;
  type: 'layer' | 'group';
  parentId: string | null;
  visible: boolean;
  locked: boolean;
  alphaLock: boolean;
  clippingMask: boolean;
  opacity: number; // 0..100
  blendMode: BlendMode;
  collapsed?: boolean;
  excludeOnionSkin?: boolean;
}

/**
 * Dirty-tile layer compositor supporting Groups, Blend Modes, Opacity, and Clipping Masks.
 * Only recomposites modified 64x64 tiles so 1024x1024 canvases paint at 60-120 FPS.
 */
let nextCompositorGeneration = 1;

export class LayerCompositor {
  width: number;
  height: number;
  buffer32: Uint32Array;
  generation: number;
  private dirtyTiles: Set<number> = new Set();
  private allDirty = true;
  private scratchBase = new Uint32Array(TILE_AREA);
  private scratchClip = new Uint32Array(TILE_AREA);

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.buffer32 = new Uint32Array(width * height);
    this.generation = nextCompositorGeneration++;
  }

  resize(width: number, height: number): void {
    if (this.width === width && this.height === height) return;
    this.width = width;
    this.height = height;
    this.buffer32 = new Uint32Array(width * height);
    this.allDirty = true;
    this.dirtyTiles.clear();
  }

  markTileDirty(tx: number, ty: number): void {
    this.dirtyTiles.add(makeTileKey(tx, ty));
  }

  markPixelDirty(x: number, y: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.dirtyTiles.add(makeTileKey(x >> TILE_SHIFT, y >> TILE_SHIFT));
  }

  markAllDirty(): void {
    this.allDirty = true;
  }

  /**
   * Flattens visible leaf layers in bottom-to-top rendering order, propagating group visibility & opacity.
   */
  static resolveRenderableLayers(layers: LayerNode[]): Array<{
    layer: LayerNode;
    effectiveOpacity255: number;
  }> {
    const nodeMap = new Map<string, LayerNode>();
    for (const l of layers) nodeMap.set(l.id, l);

    const out: Array<{ layer: LayerNode; effectiveOpacity255: number }> = [];
    // Layers array is stored bottom-to-top (index 0 = bottommost layer)
    for (const l of layers) {
      if (l.type !== 'layer' || !l.visible) continue;
      let op = l.opacity / 100;
      let visible = true;
      let curParentId = l.parentId;
      let guard = 0;
      while (curParentId && guard++ < 16) {
        const parent = nodeMap.get(curParentId);
        if (!parent) break;
        if (!parent.visible) {
          visible = false;
          break;
        }
        op *= parent.opacity / 100;
        curParentId = parent.parentId;
      }
      if (!visible) continue;
      const effectiveOpacity255 = Math.round(op * 255);
      if (effectiveOpacity255 <= 0) continue;
      out.push({ layer: l, effectiveOpacity255 });
    }
    return out;
  }

  /**
   * Recomposites only dirty 64x64 tiles into buffer32.
   * Also supports an optional active preview overlay surface (e.g. live line/rect/ellipse/floating move preview)
   * targeted above a specific layerId.
   */
  compositeDirty(
    layers: LayerNode[],
    getSurface: (layerId: string) => TiledSurface | undefined,
    previewOverlay?: { targetLayerId: string; surface: TiledSurface } | null
  ): boolean {
    const tilesX = Math.ceil(this.width / TILE_SIZE);
    const tilesY = Math.ceil(this.height / TILE_SIZE);

    if (!this.allDirty && this.dirtyTiles.size === 0) {
      return false;
    }

    const renderList = LayerCompositor.resolveRenderableLayers(layers);

    const keysToProcess: number[] = [];
    if (this.allDirty) {
      for (let ty = 0; ty < tilesY; ty++) {
        for (let tx = 0; tx < tilesX; tx++) {
          keysToProcess.push(makeTileKey(tx, ty));
        }
      }
    } else {
      for (const k of this.dirtyTiles) keysToProcess.push(k);
    }

    for (const key of keysToProcess) {
      const { tx, ty } = unpackTileKey(key);
      if (tx >= tilesX || ty >= tilesY) continue;
      this.compositeSingleTile(tx, ty, key, renderList, getSurface, previewOverlay);
    }

    this.allDirty = false;
    this.dirtyTiles.clear();
    this.generation = nextCompositorGeneration++;
    return true;
  }

  private compositeSingleTile(
    tx: number,
    ty: number,
    key: number,
    renderList: Array<{ layer: LayerNode; effectiveOpacity255: number }>,
    getSurface: (layerId: string) => TiledSurface | undefined,
    previewOverlay?: { targetLayerId: string; surface: TiledSurface } | null
  ): void {
    const accum = this.scratchBase;
    accum.fill(0);

    let idx = 0;
    while (idx < renderList.length) {
      const baseEntry = renderList[idx];
      const baseSurf = getSurface(baseEntry.layer.id);
      const baseTile = baseSurf?.tiles.get(key);
      const basePreviewTile =
        previewOverlay?.targetLayerId === baseEntry.layer.id
          ? previewOverlay.surface.tiles.get(key)
          : undefined;

      // Check if upcoming layers are clipped to this base layer
      let clipEnd = idx + 1;
      while (clipEnd < renderList.length && renderList[clipEnd].layer.clippingMask) {
        clipEnd++;
      }

      if (clipEnd === idx + 1) {
        // Fast path: no clipping children attached
        if (baseTile) {
          const op = baseEntry.effectiveOpacity255;
          const mode = baseEntry.layer.blendMode;
          for (let i = 0; i < TILE_AREA; i++) {
            const s = baseTile[i];
            if ((s >>> 24) !== 0) {
              accum[i] = blendPackedPixel(accum[i], s, op, mode, false);
            }
          }
        }
        if (basePreviewTile) {
          const op = baseEntry.effectiveOpacity255;
          const mode = baseEntry.layer.blendMode;
          for (let i = 0; i < TILE_AREA; i++) {
            const s = basePreviewTile[i];
            if ((s >>> 24) !== 0) {
              accum[i] = blendPackedPixel(accum[i], s, op, mode, false);
            }
          }
        }
      } else {
        // Clipping group path: build clipped stack onto base layer first, then blend onto accum
        const clipBuf = this.scratchClip;
        clipBuf.fill(0);
        if (baseTile) clipBuf.set(baseTile);
        if (basePreviewTile) {
          for (let i = 0; i < TILE_AREA; i++) {
            const s = basePreviewTile[i];
            if ((s >>> 24) !== 0) {
              clipBuf[i] = blendPackedPixel(clipBuf[i], s, 255, 'normal', false);
            }
          }
        }

        for (let c = idx + 1; c < clipEnd; c++) {
          const clipEntry = renderList[c];
          const clipSurf = getSurface(clipEntry.layer.id);
          const clipTile = clipSurf?.tiles.get(key);
          const clipPreview =
            previewOverlay?.targetLayerId === clipEntry.layer.id
              ? previewOverlay.surface.tiles.get(key)
              : undefined;

          if (clipTile) {
            const cop = clipEntry.effectiveOpacity255;
            const cmode = clipEntry.layer.blendMode;
            for (let i = 0; i < TILE_AREA; i++) {
              const s = clipTile[i];
              if ((s >>> 24) !== 0) {
                clipBuf[i] = blendPackedPixel(clipBuf[i], s, cop, cmode, true);
              }
            }
          }
          if (clipPreview) {
            const cop = clipEntry.effectiveOpacity255;
            const cmode = clipEntry.layer.blendMode;
            for (let i = 0; i < TILE_AREA; i++) {
              const s = clipPreview[i];
              if ((s >>> 24) !== 0) {
                clipBuf[i] = blendPackedPixel(clipBuf[i], s, cop, cmode, true);
              }
            }
          }
        }

        const op = baseEntry.effectiveOpacity255;
        const mode = baseEntry.layer.blendMode;
        for (let i = 0; i < TILE_AREA; i++) {
          const s = clipBuf[i];
          if ((s >>> 24) !== 0) {
            accum[i] = blendPackedPixel(accum[i], s, op, mode, false);
          }
        }
      }

      idx = clipEnd;
    }

    // Write 64x64 scratch tile into full composite buffer32
    const startX = tx << TILE_SHIFT;
    const startY = ty << TILE_SHIFT;
    const maxW = Math.min(TILE_SIZE, this.width - startX);
    const maxH = Math.min(TILE_SIZE, this.height - startY);

    for (let ly = 0; ly < maxH; ly++) {
      const srcRow = ly << TILE_SHIFT;
      const dstRow = (startY + ly) * this.width + startX;
      for (let lx = 0; lx < maxW; lx++) {
        this.buffer32[dstRow + lx] = accum[srcRow + lx];
      }
    }
  }
}
