import { stepPaletteShade } from './color';
import { TileTransaction } from './history';
import { SelectionMask } from './selection';
import { TiledSurface } from './TiledSurface';

export interface Point {
  x: number;
  y: number;
}

export type DitherMode = 'none' | 'checker50' | 'bayer25' | 'bayer75' | 'stripesH' | 'stripesV';
export type SymmetryMode = 'none' | 'horizontal' | 'vertical' | 'quad';
export type BrushShape = 'square' | 'circle' | 'custom';
export type ShadeMode = 'off' | 'lighten' | 'darken';

export interface CustomStampBrush {
  name: string;
  width: number;
  height: number;
  pixels: Uint32Array;
}

const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

export function passesDither(x: number, y: number, mode: DitherMode): boolean {
  if (mode === 'none') return true;
  const mx = ((x % 4) + 4) % 4;
  const my = ((y % 4) + 4) % 4;
  switch (mode) {
    case 'checker50':
      return ((x + y) & 1) === 0;
    case 'bayer25':
      return BAYER_4X4[my][mx] < 4;
    case 'bayer75':
      return BAYER_4X4[my][mx] < 12;
    case 'stripesH':
      return (y & 1) === 0;
    case 'stripesV':
      return (x & 1) === 0;
  }
}

/**
 * Integer Bresenham line rasterizer.
 */
export function rasterizeLine(x0: number, y0: number, x1: number, y1: number): Point[] {
  const pts: Point[] = [];
  let cx = x0 | 0;
  let cy = y0 | 0;
  const tx = x1 | 0;
  const ty = y1 | 0;

  const dx = Math.abs(tx - cx);
  const sx = cx < tx ? 1 : -1;
  const dy = -Math.abs(ty - cy);
  const sy = cy < ty ? 1 : -1;
  let err = dx + dy;

  while (true) {
    pts.push({ x: cx, y: cy });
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
  return pts;
}

/**
 * Snaps endpoint (x1, y1) relative to (x0, y0) to clean pixel-art angles:
 * 0 deg, 90 deg, 1:1 (45 deg), 2:1 isometric (26.565 deg), and 1:2 (63.435 deg).
 */
export function snapPixelArtLine(x0: number, y0: number, x1: number, y1: number): Point {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  if (adx === 0 && ady === 0) return { x: x1, y: y1 };

  const sx = dx >= 0 ? 1 : -1;
  const sy = dy >= 0 ? 1 : -1;
  const ratio = ady / Math.max(0.0001, adx);

  if (ratio < 0.25) {
    // Horizontal
    return { x: x1, y: y0 };
  }
  if (ratio < 0.75) {
    // 2:1 Isometric pixel step!
    const steps = Math.round(adx / 2);
    return { x: x0 + sx * steps * 2, y: y0 + sy * steps };
  }
  if (ratio < 1.5) {
    // 1:1 Diagonal
    const d = Math.max(adx, ady);
    return { x: x0 + sx * d, y: y0 + sy * d };
  }
  if (ratio < 3.0) {
    // 1:2 Steep pixel step
    const steps = Math.round(ady / 2);
    return { x: x0 + sx * steps, y: y0 + sy * steps * 2 };
  }
  // Vertical
  return { x: x0, y: y1 };
}

export function rasterizeRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  filled: boolean
): Point[] {
  const minX = Math.min(x0, x1) | 0;
  const maxX = Math.max(x0, x1) | 0;
  const minY = Math.min(y0, y1) | 0;
  const maxY = Math.max(y0, y1) | 0;
  const pts: Point[] = [];

  if (filled) {
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        pts.push({ x, y });
      }
    }
    return pts;
  }

  for (let x = minX; x <= maxX; x++) {
    pts.push({ x, y: minY });
    if (maxY !== minY) pts.push({ x, y: maxY });
  }
  for (let y = minY + 1; y < maxY; y++) {
    pts.push({ x: minX, y });
    if (maxX !== minX) pts.push({ x: maxX, y });
  }
  return pts;
}

/**
 * Clean bounding-box midpoint pixel ellipse (handles both odd and even widths/heights cleanly).
 */
export function rasterizeEllipse(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  filled: boolean
): Point[] {
  let left = Math.min(x0, x1) | 0;
  let right = Math.max(x0, x1) | 0;
  let top = Math.min(y0, y1) | 0;
  let bottom = Math.max(y0, y1) | 0;

  const pts: Point[] = [];
  const a = right - left;
  const b = bottom - top;

  if (a === 0 || b === 0) {
    return rasterizeLine(left, top, right, bottom);
  }

  if (filled) {
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const rx = Math.max(0.5, (right - left + 0.5) / 2);
    const ry = Math.max(0.5, (bottom - top + 0.5) / 2);
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        if (nx * nx + ny * ny <= 1.0) {
          pts.push({ x, y });
        }
      }
    }
    return pts;
  }

  // Zingl's bounding-box midpoint ellipse algorithm
  let b1 = b & 1;
  let dx = 4 * (1 - a) * b * b;
  let dy = 4 * (b1 + 1) * a * a;
  let err = dx + dy + b1 * a * a;
  let e2 = 0;

  let yTop = top + Math.floor((b + 1) / 2);
  let yBot = yTop - b1;
  const a2 = 8 * a * a;
  const b2 = 8 * b * b;

  const seen = new Set<number>();
  const pushUnique = (px: number, py: number) => {
    const k = ((py & 0xffff) << 16) | (px & 0xffff);
    if (!seen.has(k)) {
      seen.add(k);
      pts.push({ x: px, y: py });
    }
  };

  do {
    pushUnique(right, yTop);
    pushUnique(left, yTop);
    pushUnique(left, yBot);
    pushUnique(right, yBot);
    e2 = 2 * err;
    if (e2 <= dy) {
      yTop++;
      yBot--;
      err += dy += a2;
    }
    if (e2 >= dx || 2 * err > dy) {
      left++;
      right--;
      err += dx += b2;
    }
  } while (left <= right);

  while (yTop - yBot <= b) {
    pushUnique(left - 1, yTop);
    pushUnique(right + 1, yTop++);
    pushUnique(left - 1, yBot);
    pushUnique(right + 1, yBot--);
  }

  return pts;
}

/**
 * Expands a single point into symmetric counterparts across canvas axes.
 */
export function expandSymmetry(
  x: number,
  y: number,
  canvasWidth: number,
  canvasHeight: number,
  mode: SymmetryMode,
  axisX?: number,
  axisY?: number
): Point[] {
  if (mode === 'none') return [{ x, y }];
  const cx2 = axisX !== undefined ? Math.round(axisX * 2) - 1 : canvasWidth - 1;
  const cy2 = axisY !== undefined ? Math.round(axisY * 2) - 1 : canvasHeight - 1;

  const mx = cx2 - x;
  const my = cy2 - y;

  if (mode === 'horizontal') {
    return mx === x ? [{ x, y }] : [{ x, y }, { x: mx, y }];
  }
  if (mode === 'vertical') {
    return my === y ? [{ x, y }] : [{ x, y }, { x, y: my }];
  }
  // Quad
  const out: Point[] = [{ x, y }];
  if (mx !== x) out.push({ x: mx, y });
  if (my !== y) out.push({ x, y: my });
  if (mx !== x && my !== y) out.push({ x: mx, y: my });
  return out;
}

export interface StampOptions {
  size: number;
  shape: BrushShape;
  customBrush?: CustomStampBrush | null;
  color: number;
  dither: DitherMode;
  symmetry: SymmetryMode;
  alphaLock: boolean;
  shadeMode: ShadeMode;
  palette: number[];
  shadedOnce?: Set<number>;
  selection?: SelectionMask | null;
}

export function stampBrushPoint(
  cx: number,
  cy: number,
  surface: TiledSurface,
   writer: (x: number, y: number, color: number, alphaLock: boolean) => void,
  opts: StampOptions
): void {
  // Custom Multi-Color Stamp Brush path
  if (opts.shape === 'custom' && opts.customBrush) {
    const cb = opts.customBrush;
    const halfW = Math.floor(cb.width / 2);
    const halfH = Math.floor(cb.height / 2);
    for (let oy = 0; oy < cb.height; oy++) {
      const row = oy * cb.width;
      for (let ox = 0; ox < cb.width; ox++) {
        const stampCol = cb.pixels[row + ox];
        if ((stampCol >>> 24) === 0) continue;
        const px = cx - halfW + ox;
        const py = cy - halfH + oy;
        const targets = expandSymmetry(px, py, surface.width, surface.height, opts.symmetry);
        for (const pt of targets) {
          if (!surface.inBounds(pt.x, pt.y)) continue;
          if (opts.selection && !opts.selection.contains(pt.x, pt.y)) continue;
          if (!passesDither(pt.x, pt.y, opts.dither)) continue;
          writer(pt.x, pt.y, stampCol, opts.alphaLock);
        }
      }
    }
    return;
  }

  const size = Math.max(1, Math.round(opts.size));
  const half = Math.floor(size / 2);
  const rSq = (size / 2) * (size / 2);

  for (let oy = 0; oy < size; oy++) {
    for (let ox = 0; ox < size; ox++) {
      const px = cx - half + ox;
      const py = cy - half + oy;

      if (opts.shape === 'circle' && size > 2) {
        const dx = ox + 0.5 - size / 2;
        const dy = oy + 0.5 - size / 2;
        if (dx * dx + dy * dy > rSq) continue;
      }

      const targets = expandSymmetry(px, py, surface.width, surface.height, opts.symmetry);
      for (const pt of targets) {
        if (!surface.inBounds(pt.x, pt.y)) continue;
        if (opts.selection && !opts.selection.contains(pt.x, pt.y)) continue;
        if (!passesDither(pt.x, pt.y, opts.dither)) continue;

        let outColor = opts.color;
        if (opts.shadeMode !== 'off') {
          const pKey = pt.y * surface.width + pt.x;
          if (opts.shadedOnce?.has(pKey)) continue;
          const existing = surface.getPixel(pt.x, pt.y);
          if ((existing >>> 24) === 0) continue;
          outColor = stepPaletteShade(existing, opts.palette, opts.shadeMode);
          opts.shadedOnce?.add(pKey);
        }

        writer(pt.x, pt.y, outColor, opts.alphaLock);
      }
    }
  }
}

/**
 * Pixel-Perfect 1px stroke filter (Aseprite L-corner removal).
 * Call pushPoint(x, y) as cursor moves; returns points confirmed safe to draw immediately,
 * and call flush() on pointerup for the final pending pixel.
 */
export class PixelPerfectFilter {
  private queue: Point[] = [];

  push(pt: Point): Point[] {
    const q = this.queue;
    if (q.length > 0) {
      const last = q[q.length - 1];
      if (last.x === pt.x && last.y === pt.y) return [];
    }

    // Ensure 8-connected continuity via Bresenham between last point and new point
    const emitted: Point[] = [];
    const steps =
      q.length > 0 ? rasterizeLine(q[q.length - 1].x, q[q.length - 1].y, pt.x, pt.y).slice(1) : [pt];

    for (const step of steps) {
      q.push(step);
      if (q.length === 3) {
        const [p0, p1, p2] = q;
        const isLCorner =
          Math.abs(p0.x - p2.x) === 1 &&
          Math.abs(p0.y - p2.y) === 1 &&
          ((p1.x === p0.x && p1.y === p2.y) || (p1.y === p0.y && p1.x === p2.x));

        if (isLCorner) {
          // Drop the middle L-corner pixel!
          emitted.push(p0);
          this.queue = [p2];
        } else {
          emitted.push(p0);
          q.shift();
        }
      }
    }

    return emitted;
  }

  flush(): Point[] {
    const rest = [...this.queue];
    this.queue = [];
    return rest;
  }
}

/**
 * Contiguous Flood Fill or Global Replace Color inside a TileTransaction.
 */
export function floodFillSurface(
  surface: TiledSurface,
  tx: TileTransaction,
  startX: number,
  startY: number,
  fillColor: number,
  contiguous = true,
  alphaLock = false,
  selection?: SelectionMask | null
): void {
  if (!surface.inBounds(startX, startY)) return;
  if (selection && !selection.contains(startX, startY)) return;

  const targetColor = surface.getPixel(startX, startY);
  if (targetColor === (fillColor >>> 0)) return;

  const w = surface.width;
  const h = surface.height;

  if (!contiguous) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (selection && !selection.contains(x, y)) continue;
        if (surface.getPixel(x, y) === targetColor) {
          tx.setPixel(x, y, fillColor, alphaLock);
        }
      }
    }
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
    const x = idx % w;
    const y = (idx / w) | 0;

    tx.setPixel(x, y, fillColor, alphaLock);

    if (x > 0) {
      const n = idx - 1;
      if (
        !visited[n] &&
        (!selection || selection.contains(x - 1, y)) &&
        surface.getPixel(x - 1, y) === targetColor
      ) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
    if (x + 1 < w) {
      const n = idx + 1;
      if (
        !visited[n] &&
        (!selection || selection.contains(x + 1, y)) &&
        surface.getPixel(x + 1, y) === targetColor
      ) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
    if (y > 0) {
      const n = idx - w;
      if (
        !visited[n] &&
        (!selection || selection.contains(x, y - 1)) &&
        surface.getPixel(x, y - 1) === targetColor
      ) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
    if (y + 1 < h) {
      const n = idx + w;
      if (
        !visited[n] &&
        (!selection || selection.contains(x, y + 1)) &&
        surface.getPixel(x, y + 1) === targetColor
      ) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
  }
}
