import { TiledSurface } from './TiledSurface';

function colorsSimilar(a: number, b: number): boolean {
  if (a === b) return true;
  const aa = (a >>> 24) & 0xff;
  const ba = (b >>> 24) & 0xff;
  if (aa === 0 && ba === 0) return true;
  if ((aa === 0) !== (ba === 0)) return false;

  const dr = (a & 0xff) - (b & 0xff);
  const dg = ((a >>> 8) & 0xff) - ((b >>> 8) & 0xff);
  const db = ((a >>> 16) & 0xff) - ((b >>> 16) & 0xff);
  return dr * dr + dg * dg + db * db <= 324; // perceptual tolerance (~18 per channel)
}

/**
 * Single 2x EPX / Scale2x pass with perceptual similarity (Xenowhirl RotSprite variant).
 */
function scale2xPass(src: Uint32Array, w: number, h: number): { buf: Uint32Array; w: number; h: number } {
  const dstW = w * 2;
  const dstH = h * 2;
  const dst = new Uint32Array(dstW * dstH);

  const sample = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x >= w || y >= h) return 0;
    return src[y * w + x];
  };

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    const dstRow0 = (y * 2) * dstW;
    const dstRow1 = dstRow0 + dstW;

    for (let x = 0; x < w; x++) {
      const p = src[rowOff + x];
      const a = sample(x, y - 1); // top
      const b = sample(x + 1, y); // right
      const c = sample(x - 1, y); // left
      const d = sample(x, y + 1); // bottom

      const ca = colorsSimilar(c, a);
      const ab = colorsSimilar(a, b);
      const bd = colorsSimilar(b, d);
      const dc = colorsSimilar(d, c);
      const cd = colorsSimilar(c, d);

      const p1 = ca && !cd && !ab ? a : p;
      const p2 = ab && !ca && !bd ? b : p;
      const p3 = dc && !bd && !ca ? c : p;
      const p4 = bd && !ab && !dc ? d : p;

      const dx = x * 2;
      dst[dstRow0 + dx] = p1;
      dst[dstRow0 + dx + 1] = p2;
      dst[dstRow1 + dx] = p3;
      dst[dstRow1 + dx + 1] = p4;
    }
  }

  return { buf: dst, w: dstW, h: dstH };
}

/**
 * Rotates a TiledSurface cleanly at any arbitrary angle in degrees using the RotSprite algorithm
 * (iterative Scale2x upscaling followed by high-res inverse rotation & nearest-center sampling).
 * Automatically adapts upscale passes (8x / 4x / 2x) to stay within iPad 9th Gen 3GB RAM budget.
 */
export function rotateSurfaceRotSprite(
  source: TiledSurface,
  angleDegrees: number
): TiledSurface {
  const normAngle = (((angleDegrees % 360) + 360) % 360);
  if (Math.abs(normAngle) < 0.05 || Math.abs(normAngle - 360) < 0.05) {
    return source.clone();
  }
  if (Math.abs(normAngle - 90) < 0.05) {
    return source.rotate90CW();
  }
  if (Math.abs(normAngle - 180) < 0.05) {
    return source.rotate90CW().rotate90CW();
  }
  if (Math.abs(normAngle - 270) < 0.05) {
    return source.rotate90CW().rotate90CW().rotate90CW();
  }

  const srcW = source.width;
  const srcH = source.height;
  const area = srcW * srcH;

  // Choose Scale2x pass count safely for RAM: <= 256x256 -> 3 passes (8x), <= 512x512 -> 2 passes (4x), larger -> 1 pass (2x)
  const passes = area <= 65_536 ? 3 : area <= 262_144 ? 2 : 1;
  const scaleFactor = 1 << passes;

  let hi = {
    buf: source.toUint32Buffer(),
    w: srcW,
    h: srcH,
  };
  for (let i = 0; i < passes; i++) {
    hi = scale2xPass(hi.buf, hi.w, hi.h);
  }

  const rad = (angleDegrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  // Compute expanded bounding box so rotated corners are never clipped
  const outW = Math.max(1, Math.ceil(Math.abs(srcW * cos) + Math.abs(srcH * sin)));
  const outH = Math.max(1, Math.ceil(Math.abs(srcW * sin) + Math.abs(srcH * cos)));

  const outSurf = new TiledSurface(outW, outH);
  const outCx = outW / 2;
  const outCy = outH / 2;
  const hiCx = hi.w / 2;
  const hiCy = hi.h / 2;

  for (let dy = 0; dy < outH; dy++) {
    const oy = dy + 0.5 - outCy;
    for (let dx = 0; dx < outW; dx++) {
      const ox = dx + 0.5 - outCx;

      // Inverse rotation back into 8x upscaled space
      const sx = (ox * cos + oy * sin) * scaleFactor + hiCx;
      const sy = (-ox * sin + oy * cos) * scaleFactor + hiCy;

      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      if (ix >= 0 && iy >= 0 && ix < hi.w && iy < hi.h) {
        const col = hi.buf[iy * hi.w + ix];
        if ((col >>> 24) !== 0) {
          outSurf.setPixel(dx, dy, col);
        }
      }
    }
  }

  return outSurf;
}
