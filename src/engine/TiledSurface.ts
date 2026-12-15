export const TILE_SIZE = 64;
export const TILE_SHIFT = 6;
export const TILE_MASK = 63;
export const TILE_AREA = TILE_SIZE * TILE_SIZE; // 4096 pixels = 16 KB per tile

export function makeTileKey(tx: number, ty: number): number {
  return ((ty & 0xffff) << 16) | (tx & 0xffff);
}

export function unpackTileKey(key: number): { tx: number; ty: number } {
  return {
    tx: key & 0xffff,
    ty: (key >>> 16) & 0xffff,
  };
}

/**
 * Sparse 64x64 Uint32 tiled pixel surface.
 * Empty 64x64 regions allocate 0 bytes, protecting iPad 9th Gen (3GB RAM) even on 1024x1024+ canvases.
 */
export class TiledSurface {
  readonly width: number;
  readonly height: number;
  readonly tilesX: number;
  readonly tilesY: number;
  readonly tiles: Map<number, Uint32Array>;

  constructor(width: number, height: number) {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.tilesX = Math.ceil(this.width / TILE_SIZE);
    this.tilesY = Math.ceil(this.height / TILE_SIZE);
    this.tiles = new Map();
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  getPixel(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    const tx = x >> TILE_SHIFT;
    const ty = y >> TILE_SHIFT;
    const tile = this.tiles.get(makeTileKey(tx, ty));
    if (!tile) return 0;
    return tile[((y & TILE_MASK) << TILE_SHIFT) | (x & TILE_MASK)];
  }

  /**
   * Sets a pixel. Returns true if the pixel value actually changed.
   */
  setPixel(x: number, y: number, color: number): boolean {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return false;
    const tx = x >> TILE_SHIFT;
    const ty = y >> TILE_SHIFT;
    const key = makeTileKey(tx, ty);
    let tile = this.tiles.get(key);
    const idx = ((y & TILE_MASK) << TILE_SHIFT) | (x & TILE_MASK);
    const u32 = color >>> 0;

    if (!tile) {
      if ((u32 >>> 24) === 0) return false; // transparent on empty tile -> no-op
      tile = new Uint32Array(TILE_AREA);
      this.tiles.set(key, tile);
    } else if (tile[idx] === u32) {
      return false;
    }

    tile[idx] = u32;
    return true;
  }

  getTileCopy(key: number): Uint32Array | null {
    const tile = this.tiles.get(key);
    return tile ? new Uint32Array(tile) : null;
  }

  restoreTile(key: number, data: Uint32Array | null): void {
    if (!data) {
      this.tiles.delete(key);
      return;
    }
    this.tiles.set(key, new Uint32Array(data));
  }

  /**
   * Frees any allocated tiles whose pixels are completely transparent.
   */
  pruneEmptyTile(key: number): void {
    const tile = this.tiles.get(key);
    if (!tile) return;
    for (let i = 0; i < TILE_AREA; i++) {
      if ((tile[i] >>> 24) !== 0) return;
    }
    this.tiles.delete(key);
  }

  pruneAllEmptyTiles(): void {
    for (const key of Array.from(this.tiles.keys())) {
      this.pruneEmptyTile(key);
    }
  }

  clear(): void {
    this.tiles.clear();
  }

  clone(): TiledSurface {
    const copy = new TiledSurface(this.width, this.height);
    for (const [k, v] of this.tiles.entries()) {
      copy.tiles.set(k, new Uint32Array(v));
    }
    return copy;
  }

  get allocatedByteSize(): number {
    return this.tiles.size * TILE_AREA * 4;
  }

  toUint32Buffer(): Uint32Array {
    const out = new Uint32Array(this.width * this.height);
    for (const [key, tile] of this.tiles.entries()) {
      const { tx, ty } = unpackTileKey(key);
      const startX = tx << TILE_SHIFT;
      const startY = ty << TILE_SHIFT;
      const maxW = Math.min(TILE_SIZE, this.width - startX);
      const maxH = Math.min(TILE_SIZE, this.height - startY);
      for (let ly = 0; ly < maxH; ly++) {
        const srcOffset = ly << TILE_SHIFT;
        const dstOffset = (startY + ly) * this.width + startX;
        for (let lx = 0; lx < maxW; lx++) {
          out[dstOffset + lx] = tile[srcOffset + lx];
        }
      }
    }
    return out;
  }

  static fromUint32Buffer(width: number, height: number, buf: Uint32Array): TiledSurface {
    const surf = new TiledSurface(width, height);
    for (let y = 0; y < height; y++) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x++) {
        const c = buf[rowOffset + x];
        if ((c >>> 24) !== 0) {
          surf.setPixel(x, y, c);
        }
      }
    }
    return surf;
  }

  flipHorizontal(): void {
    const buf = this.toUint32Buffer();
    this.clear();
    for (let y = 0; y < this.height; y++) {
      const row = y * this.width;
      for (let x = 0; x < this.width; x++) {
        const c = buf[row + x];
        if ((c >>> 24) !== 0) {
          this.setPixel(this.width - 1 - x, y, c);
        }
      }
    }
  }

  flipVertical(): void {
    const buf = this.toUint32Buffer();
    this.clear();
    for (let y = 0; y < this.height; y++) {
      const row = y * this.width;
      for (let x = 0; x < this.width; x++) {
        const c = buf[row + x];
        if ((c >>> 24) !== 0) {
          this.setPixel(x, this.height - 1 - y, c);
        }
      }
    }
  }

  rotate90CW(): TiledSurface {
    const rotated = new TiledSurface(this.height, this.width);
    for (const [key, tile] of this.tiles.entries()) {
      const { tx, ty } = unpackTileKey(key);
      const startX = tx << TILE_SHIFT;
      const startY = ty << TILE_SHIFT;
      const maxW = Math.min(TILE_SIZE, this.width - startX);
      const maxH = Math.min(TILE_SIZE, this.height - startY);
      for (let ly = 0; ly < maxH; ly++) {
        const srcRow = ly << TILE_SHIFT;
        const y = startY + ly;
        for (let lx = 0; lx < maxW; lx++) {
          const c = tile[srcRow + lx];
          if ((c >>> 24) !== 0) {
            const x = startX + lx;
            rotated.setPixel(this.height - 1 - y, x, c);
          }
        }
      }
    }
    return rotated;
  }
}
