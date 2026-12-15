import { makeTileKey, TILE_MASK, TILE_SHIFT, TiledSurface } from './TiledSurface';

/**
 * Renders a crisp Procreate/Photoshop-style miniature preview of one or more TiledSurfaces
 * onto a small HTMLCanvasElement (e.g. 36x36) without allocating full-resolution ImageData.
 * Preserves thin 1px lineart even on 1024x1024+ canvases by sub-block max-coverage sampling
 * and O(1) skipping of empty 64x64 sparse tiles.
 */
export function renderLayerThumbnail(
  canvas: HTMLCanvasElement,
  docWidth: number,
  docHeight: number,
  surfaces: Array<{ surface: TiledSurface; opacity: number }>,
  boxSize = 36
): void {
  const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  const pxBox = Math.round(boxSize * dpr);

  if (canvas.width !== pxBox || canvas.height !== pxBox) {
    canvas.width = pxBox;
    canvas.height = pxBox;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Outer void background
  ctx.fillStyle = '#121317';
  ctx.fillRect(0, 0, pxBox, pxBox);

  if (docWidth <= 0 || docHeight <= 0) return;

  // Fit document aspect ratio inside pxBox
  const scale = Math.min(pxBox / docWidth, pxBox / docHeight);
  const tw = Math.max(1, Math.round(docWidth * scale));
  const th = Math.max(1, Math.round(docHeight * scale));
  const ox = Math.floor((pxBox - tw) / 2);
  const oy = Math.floor((pxBox - th) / 2);

  // Draw crisp miniature checkerboard inside the fitted canvas bounds
  const check = Math.max(3, Math.round(4 * dpr));
  for (let cy = 0; cy < th; cy += check) {
    for (let cx = 0; cx < tw; cx += check) {
      const odd = (((cx / check) | 0) + ((cy / check) | 0)) & 1;
      ctx.fillStyle = odd ? '#2b2e38' : '#1e2027';
      ctx.fillRect(ox + cx, oy + cy, Math.min(check, tw - cx), Math.min(check, th - cy));
    }
  }

  // Fast exit if every surface has 0 allocated tiles
  const nonEmpty = surfaces.filter((s) => s.surface.tiles.size > 0 && s.opacity > 0);
  if (nonEmpty.length === 0) return;

  const imgData = ctx.getImageData(ox, oy, tw, th);
  const dst32 = new Uint32Array(imgData.data.buffer);

  // For small sprites (e.g. 16x16 upscaled to 36x36), tw >= docWidth -> pure nearest-neighbor!
  const isUpscale = tw >= docWidth && th >= docHeight;
  const sampleStep = docWidth * docHeight > 512 * 512 ? 2 : 1;

  for (let py = 0; py < th; py++) {
    const sy0 = Math.floor((py * docHeight) / th);
    const sy1 = isUpscale ? sy0 + 1 : Math.max(sy0 + 1, Math.floor(((py + 1) * docHeight) / th));

    for (let px = 0; px < tw; px++) {
      const sx0 = Math.floor((px * docWidth) / tw);
      const sx1 = isUpscale ? sx0 + 1 : Math.max(sx0 + 1, Math.floor(((px + 1) * docWidth) / tw));

      let outR = 0;
      let outG = 0;
      let outB = 0;
      let outA = 0;

      // Composite bottom-to-top across requested surfaces (1 for a layer, N for a group)
      for (const entry of nonEmpty) {
        const surf = entry.surface;
        const opFactor = entry.opacity / 100;

        // O(1) sparse tile check when sample block lies inside a single 64x64 tile
        const tx0 = sx0 >> TILE_SHIFT;
        const tx1 = (sx1 - 1) >> TILE_SHIFT;
        const ty0 = sy0 >> TILE_SHIFT;
        const ty1 = (sy1 - 1) >> TILE_SHIFT;

        if (tx0 === tx1 && ty0 === ty1) {
          const singleTile = surf.tiles.get(makeTileKey(tx0, ty0));
          if (!singleTile) continue;

          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          let maxA = 0;
          let hitCount = 0;

          for (let y = sy0; y < sy1; y += sampleStep) {
            const rowOff = (y & TILE_MASK) << TILE_SHIFT;
            for (let x = sx0; x < sx1; x += sampleStep) {
              const c = singleTile[rowOff | (x & TILE_MASK)];
              const a = (c >>> 24) & 0xff;
              if (a > 0) {
                sumR += c & 0xff;
                sumG += (c >>> 8) & 0xff;
                sumB += (c >>> 16) & 0xff;
                if (a > maxA) maxA = a;
                hitCount++;
              }
            }
          }

          if (hitCount > 0) {
            const sr = (sumR / hitCount) | 0;
            const sg = (sumG / hitCount) | 0;
            const sb = (sumB / hitCount) | 0;
            const sa = Math.min(255, Math.round(maxA * opFactor));
            if (outA === 0) {
              outR = sr;
              outG = sg;
              outB = sb;
              outA = sa;
            } else {
              const inv = 255 - sa;
              outR = ((sr * sa + outR * inv + 127) / 255) | 0;
              outG = ((sg * sa + outG * inv + 127) / 255) | 0;
              outB = ((sb * sa + outB * inv + 127) / 255) | 0;
              outA = sa + (((outA * inv + 127) / 255) | 0);
            }
          }
        } else {
          // Crosses a 64x64 tile boundary
          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          let maxA = 0;
          let hitCount = 0;

          for (let y = sy0; y < sy1; y += sampleStep) {
            for (let x = sx0; x < sx1; x += sampleStep) {
              const c = surf.getPixel(x, y);
              const a = (c >>> 24) & 0xff;
              if (a > 0) {
                sumR += c & 0xff;
                sumG += (c >>> 8) & 0xff;
                sumB += (c >>> 16) & 0xff;
                if (a > maxA) maxA = a;
                hitCount++;
              }
            }
          }

          if (hitCount > 0) {
            const sr = (sumR / hitCount) | 0;
            const sg = (sumG / hitCount) | 0;
            const sb = (sumB / hitCount) | 0;
            const sa = Math.min(255, Math.round(maxA * opFactor));
            if (outA === 0) {
              outR = sr;
              outG = sg;
              outB = sb;
              outA = sa;
            } else {
              const inv = 255 - sa;
              outR = ((sr * sa + outR * inv + 127) / 255) | 0;
              outG = ((sg * sa + outG * inv + 127) / 255) | 0;
              outB = ((sb * sa + outB * inv + 127) / 255) | 0;
              outA = sa + (((outA * inv + 127) / 255) | 0);
            }
          }
        }
      }

      if (outA > 0) {
        const bg = dst32[py * tw + px];
        const bgR = bg & 0xff;
        const bgG = (bg >>> 8) & 0xff;
        const bgB = (bg >>> 16) & 0xff;
        const inv = 255 - outA;
        const finR = ((outR * outA + bgR * inv + 127) / 255) | 0;
        const finG = ((outG * outA + bgG * inv + 127) / 255) | 0;
        const finB = ((outB * outA + bgB * inv + 127) / 255) | 0;
        dst32[py * tw + px] = ((255 << 24) | (finB << 16) | (finG << 8) | finR) >>> 0;
      }
    }
  }

  ctx.putImageData(imgData, ox, oy);
}
