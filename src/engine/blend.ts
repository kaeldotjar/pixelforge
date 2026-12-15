export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'add'
  | 'darken'
  | 'lighten'
  | 'difference';

function blendChannel(b: number, s: number, mode: BlendMode): number {
  switch (mode) {
    case 'normal':
      return s;
    case 'multiply':
      return ((b * s + 127) / 255) | 0;
    case 'screen':
      return 255 - ((((255 - b) * (255 - s) + 127) / 255) | 0);
    case 'overlay':
      return b < 128
        ? ((2 * b * s + 127) / 255) | 0
        : 255 - (((2 * (255 - b) * (255 - s) + 127) / 255) | 0);
    case 'add':
      return Math.min(255, b + s);
    case 'darken':
      return b < s ? b : s;
    case 'lighten':
      return b > s ? b : s;
    case 'difference':
      return Math.abs(b - s);
  }
}

/**
 * Straight-alpha Porter-Duff compositing with blend mode support on packed 32-bit ABGR integers.
 * If clipAlphaCeiling (0..255) is provided, effective source alpha is bounded by destination/clipping alpha.
 */
export function blendPackedPixel(
  dstPacked: number,
  srcPacked: number,
  layerOpacity255: number,
  mode: BlendMode,
  isClipped = false
): number {
  const rawSrcA = (srcPacked >>> 24) & 0xff;
  if (rawSrcA === 0 || layerOpacity255 === 0) return dstPacked;

  let srcA = ((rawSrcA * layerOpacity255 + 127) / 255) | 0;
  if (srcA === 0) return dstPacked;

  const dstA = (dstPacked >>> 24) & 0xff;
  if (isClipped) {
    if (dstA === 0) return dstPacked;
    // Clipping mask restricts source contribution strictly inside existing base alpha
    srcA = ((srcA * dstA + 127) / 255) | 0;
    if (srcA === 0) return dstPacked;
  }

  const srcR = srcPacked & 0xff;
  const srcG = (srcPacked >>> 8) & 0xff;
  const srcB = (srcPacked >>> 16) & 0xff;

  if (dstA === 0) {
    return (((srcA & 0xff) << 24) | (srcB << 16) | (srcG << 8) | srcR) >>> 0;
  }

  const dstR = dstPacked & 0xff;
  const dstG = (dstPacked >>> 8) & 0xff;
  const dstB = (dstPacked >>> 16) & 0xff;

  let mixR = srcR;
  let mixG = srcG;
  let mixB = srcB;

  if (mode !== 'normal') {
    const br = blendChannel(dstR, srcR, mode);
    const bg = blendChannel(dstG, srcG, mode);
    const bb = blendChannel(dstB, srcB, mode);
    // W3C blend formula weighted by backdrop alpha
    mixR = (((255 - dstA) * srcR + dstA * br + 127) / 255) | 0;
    mixG = (((255 - dstA) * srcG + dstA * bg + 127) / 255) | 0;
    mixB = (((255 - dstA) * srcB + dstA * bb + 127) / 255) | 0;
  }

  if (isClipped) {
    // Keep exact backdrop alpha; interpolate RGB by srcA
    const invSa = 255 - srcA;
    const outR = ((mixR * srcA + dstR * invSa + 127) / 255) | 0;
    const outG = ((mixG * srcA + dstG * invSa + 127) / 255) | 0;
    const outB = ((mixB * srcA + dstB * invSa + 127) / 255) | 0;
    return (((dstA & 0xff) << 24) | (outB << 16) | (outG << 8) | outR) >>> 0;
  }

  const invSa = 255 - srcA;
  const outA = srcA + (((dstA * invSa + 127) / 255) | 0);
  if (outA === 0) return 0;

  // Premultiplied accumulation then unpremultiply
  const pmR = mixR * srcA + (((dstR * dstA * invSa + 127) / 255) | 0);
  const pmG = mixG * srcA + (((dstG * dstA * invSa + 127) / 255) | 0);
  const pmB = mixB * srcA + (((dstB * dstA * invSa + 127) / 255) | 0);

  const outR = Math.min(255, ((pmR + (outA >> 1)) / outA) | 0);
  const outG = Math.min(255, ((pmG + (outA >> 1)) / outA) | 0);
  const outB = Math.min(255, ((pmB + (outA >> 1)) / outA) | 0);

  return (((outA & 0xff) << 24) | (outB << 16) | (outG << 8) | outR) >>> 0;
}
