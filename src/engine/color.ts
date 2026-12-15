export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface HSV {
  h: number; // 0..360
  s: number; // 0..100
  v: number; // 0..100
}

/**
 * Packs RGBA (0..255) into a 32-bit unsigned ABGR integer matching little-endian ImageData.
 */
export function packRGBA(r: number, g: number, b: number, a = 255): number {
  return (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)) >>> 0;
}

export function unpackRGBA(packed: number): RGBA {
  return {
    r: packed & 0xff,
    g: (packed >>> 8) & 0xff,
    b: (packed >>> 16) & 0xff,
    a: (packed >>> 24) & 0xff,
  };
}

export function hexToPacked(hex: string, alpha = 255): number {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return packRGBA(r, g, b, alpha);
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return packRGBA(r, g, b, alpha);
  }
  if (clean.length === 8) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const a = parseInt(clean.slice(6, 8), 16);
    return packRGBA(r, g, b, a);
  }
  return packRGBA(0, 0, 0, 255);
}

export function packedToHex(packed: number, includeAlpha = false): string {
  const { r, g, b, a } = unpackRGBA(packed);
  const to2 = (n: number) => n.toString(16).padStart(2, '0');
  return `#${to2(r)}${to2(g)}${to2(b)}${includeAlpha ? to2(a) : ''}`;
}

export function packedToCss(packed: number): string {
  const { r, g, b, a } = unpackRGBA(packed);
  if (a === 255) return packedToHex(packed);
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

export function rgbToHsv(r: number, g: number, b: number): HSV {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }

  const s = max === 0 ? 0 : (d / max) * 100;
  const v = max * 100;
  return { h, s: Math.round(s), v: Math.round(v) };
}

export function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const vn = Math.max(0, Math.min(100, v)) / 100;

  const c = vn * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = vn - c;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (hn < 60) [r1, g1, b1] = [c, x, 0];
  else if (hn < 120) [r1, g1, b1] = [x, c, 0];
  else if (hn < 180) [r1, g1, b1] = [0, c, x];
  else if (hn < 240) [r1, g1, b1] = [0, x, c];
  else if (hn < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];

  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

/**
 * Generates a pixel-art Hue-Shifted shading ramp centered on baseColor.
 * Shadows shift toward cool indigo/purple (~245 deg); highlights shift toward warm yellow (~55 deg).
 */
export function generateHueShiftRamp(basePacked: number, steps = 5): number[] {
  const { r, g, b, a } = unpackRGBA(basePacked);
  const baseHsv = rgbToHsv(r, g, b);
  const mid = Math.floor(steps / 2);
  const ramp: number[] = [];

  const shortestAngle = (from: number, to: number) => {
    const diff = ((to - from + 540) % 360) - 180;
    return diff;
  };

  for (let i = 0; i < steps; i++) {
    const offset = i - mid; // negative = shadow, positive = highlight
    if (offset === 0) {
      ramp.push(basePacked);
      continue;
    }
    const t = Math.abs(offset) / Math.max(1, mid);
    const targetHue = offset < 0 ? 245 : 55;
    const hueShift = shortestAngle(baseHsv.h, targetHue) * (0.28 * t);
    const h = (baseHsv.h + hueShift + 360) % 360;

    // Shadows gain slight saturation while darkening; highlights lose saturation as they brighten
    const s =
      offset < 0
        ? Math.min(96, baseHsv.s + 14 * t)
        : Math.max(8, baseHsv.s - 22 * t);
    const v =
      offset < 0
        ? Math.max(8, baseHsv.v - 34 * t)
        : Math.min(98, baseHsv.v + 32 * t);

    const rgb = hsvToRgb(h, s, v);
    ramp.push(packRGBA(rgb.r, rgb.g, rgb.b, a || 255));
  }

  return ramp;
}

/**
 * Finds the next lighter or darker color in a palette relative to the sampled pixel color.
 */
export function stepPaletteShade(
  currentPacked: number,
  palette: number[],
  direction: 'lighten' | 'darken'
): number {
  if ((currentPacked >>> 24) === 0 || palette.length === 0) return currentPacked;
  const cur = unpackRGBA(currentPacked);
  const curLuma = 0.299 * cur.r + 0.587 * cur.g + 0.114 * cur.b;

  // Check if exact color is in palette; if not, snap to nearest first
  let bestCandidate = currentPacked;
  let bestScore = Infinity;

  for (const col of palette) {
    if (col === currentPacked) continue;
    const c = unpackRGBA(col);
    const luma = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
    const dl = luma - curLuma;
    if (direction === 'lighten' && dl <= 2) continue;
    if (direction === 'darken' && dl >= -2) continue;

    // Prefer nearby hue/chroma with the closest luma step
    const dr = c.r - cur.r;
    const dg = c.g - cur.g;
    const db = c.b - cur.b;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db) + Math.abs(dl) * 0.8;
    if (dist < bestScore) {
      bestScore = dist;
      bestCandidate = col;
    }
  }

  return bestCandidate;
}
