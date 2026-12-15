import { TiledSurface } from './TiledSurface';

export interface RectBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class SelectionMask {
  readonly width: number;
  readonly height: number;
  readonly mask: Uint8Array;
  bounds: RectBounds | null = null;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.mask = new Uint8Array(width * height);
  }

  get isEmpty(): boolean {
    return this.bounds === null;
  }

  contains(x: number, y: number): boolean {
    if (!this.bounds) return true; // when no selection is active, all pixels are editable
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return false;
    return this.mask[y * this.width + x] === 1;
  }

  isSelectedRaw(x: number, y: number): boolean {
    if (!this.bounds || x < 0 || y < 0 || x >= this.width || y >= this.height) return false;
    return this.mask[y * this.width + x] === 1;
  }

  clear(): void {
    this.mask.fill(0);
    this.bounds = null;
  }

  selectAll(): void {
    this.mask.fill(1);
    this.bounds = { x: 0, y: 0, width: this.width, height: this.height };
  }

  setRect(x0: number, y0: number, x1: number, y1: number): void {
    this.mask.fill(0);
    const minX = Math.max(0, Math.min(x0, x1));
    const minY = Math.max(0, Math.min(y0, y1));
    const maxX = Math.min(this.width - 1, Math.max(x0, x1));
    const maxY = Math.min(this.height - 1, Math.max(y0, y1));

    if (minX > maxX || minY > maxY) {
      this.bounds = null;
      return;
    }

    for (let y = minY; y <= maxY; y++) {
      const row = y * this.width;
      this.mask.fill(1, row + minX, row + maxX + 1);
    }

    this.bounds = {
      x: minX,
      y: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    };
  }

  recomputeBounds(): void {
    let minX = this.width;
    let minY = this.height;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < this.height; y++) {
      const row = y * this.width;
      for (let x = 0; x < this.width; x++) {
        if (this.mask[row + x] === 1) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX < minX || maxY < minY) {
      this.bounds = null;
    } else {
      this.bounds = {
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
      };
    }
  }

  /**
   * Freehand Lasso Polygon Selection using even-odd scanline fill + boundary rasterization.
   */
  setLassoPolygon(points: Array<{ x: number; y: number }>): void {
    this.mask.fill(0);
    if (points.length === 0) {
      this.bounds = null;
      return;
    }

    const mark = (px: number, py: number) => {
      if (px >= 0 && py >= 0 && px < this.width && py < this.height) {
        this.mask[py * this.width + px] = 1;
      }
    };

    if (points.length < 3) {
      for (const p of points) mark(p.x | 0, p.y | 0);
      this.recomputeBounds();
      return;
    }

    // 1. Mark closed polygon outline via integer Bresenham so thin 1px loops select cleanly
    let minY = this.height;
    let maxY = -1;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      let cx = a.x | 0;
      let cy = a.y | 0;
      const tx = b.x | 0;
      const ty = b.y | 0;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      const dx = Math.abs(tx - cx);
      const sx = cx < tx ? 1 : -1;
      const dy = -Math.abs(ty - cy);
      const sy = cy < ty ? 1 : -1;
      let err = dx + dy;
      while (true) {
        mark(cx, cy);
        if (cx === tx && cy === ty) break;
        const e2 = 2 * err;
        if (e2 >= dy) {
          err += dy;
          cx += sx;
        }
        if (e2 <= dx) {
          err += dx;
          cy += sy;
        }
      }
    }

    // 2. Even-odd scanline interior fill
    const clampMinY = Math.max(0, minY);
    const clampMaxY = Math.min(this.height - 1, maxY);
    for (let y = clampMinY; y <= clampMaxY; y++) {
      const py = y + 0.5;
      const intersections: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const p0 = points[i];
        const p1 = points[(i + 1) % points.length];
        const y0 = p0.y + 0.5;
        const y1 = p1.y + 0.5;
        if ((y0 <= py && y1 > py) || (y1 <= py && y0 > py)) {
          const t = (py - y0) / (y1 - y0);
          intersections.push(p0.x + 0.5 + t * (p1.x - p0.x));
        }
      }
      intersections.sort((a, b) => a - b);
      const rowOff = y * this.width;
      for (let k = 0; k + 1 < intersections.length; k += 2) {
        const xStart = Math.max(0, Math.floor(intersections[k]));
        const xEnd = Math.min(this.width - 1, Math.floor(intersections[k + 1]));
        if (xStart <= xEnd) {
          this.mask.fill(1, rowOff + xStart, rowOff + xEnd + 1);
        }
      }
    }

    this.recomputeBounds();
  }

  magicWand(surface: TiledSurface, startX: number, startY: number, contiguous = true): void {
    this.mask.fill(0);
    if (!surface.inBounds(startX, startY)) {
      this.bounds = null;
      return;
    }

    const targetColor = surface.getPixel(startX, startY);
    const w = this.width;
    const h = this.height;

    if (!contiguous) {
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          if (surface.getPixel(x, y) === targetColor) {
            this.mask[row + x] = 1;
          }
        }
      }
      this.recomputeBounds();
      return;
    }

    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let head = 0;
    let tail = 0;

    const startIdx = startY * w + startX;
    visited[startIdx] = 1;
    queue[tail++] = startIdx;

    while (head < tail) {
      const idx = queue[head++];
      this.mask[idx] = 1;
      const x = idx % w;
      const y = (idx / w) | 0;

      if (x > 0) {
        const n = idx - 1;
        if (!visited[n] && surface.getPixel(x - 1, y) === targetColor) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (x + 1 < w) {
        const n = idx + 1;
        if (!visited[n] && surface.getPixel(x + 1, y) === targetColor) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y > 0) {
        const n = idx - w;
        if (!visited[n] && surface.getPixel(x, y - 1) === targetColor) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y + 1 < h) {
        const n = idx + w;
        if (!visited[n] && surface.getPixel(x, y + 1) === targetColor) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    this.recomputeBounds();
  }
}

export interface FloatingSelection {
  surface: TiledSurface; // current displayed (possibly RotSprite-rotated) surface
  sourceSurface: TiledSurface; // pristine unrotated source surface for non-destructive live rotation
  x: number;
  y: number;
  centerX: number;
  centerY: number;
  angleDeg: number;
}
