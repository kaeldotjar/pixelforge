export interface GifFrameInput {
  rgba32: Uint32Array; // width * height packed ABGR
  durationMs: number;
}

class ByteWriter {
  private buf: Uint8Array;
  length = 0;

  constructor(initialCapacity = 65536) {
    this.buf = new Uint8Array(initialCapacity);
  }

  private ensure(extra: number): void {
    if (this.length + extra <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < this.length + extra) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }

  writeByte(b: number): void {
    this.ensure(1);
    this.buf[this.length++] = b & 0xff;
  }

  writeUint16LE(v: number): void {
    this.ensure(2);
    this.buf[this.length++] = v & 0xff;
    this.buf[this.length++] = (v >>> 8) & 0xff;
  }

  writeBytes(arr: Uint8Array | number[]): void {
    this.ensure(arr.length);
    this.buf.set(arr, this.length);
    this.length += arr.length;
  }

  writeAscii(str: string): void {
    this.ensure(str.length);
    for (let i = 0; i < str.length; i++) {
      this.buf[this.length++] = str.charCodeAt(i) & 0xff;
    }
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

/**
 * LZW variable-code-size compressor for 8-bit indexed GIF pixel streams (minCodeSize = 8).
 */
function lzwEncode(indices: Uint8Array): Uint8Array {
  const minCodeSize = 8;
  const clearCode = 1 << minCodeSize; // 256
  const eoiCode = clearCode + 1; // 257

  const out = new ByteWriter(Math.max(1024, indices.length));
  out.writeByte(minCodeSize);

  // Sub-block buffer (max 255 bytes per GIF sub-block)
  const subBlock = new Uint8Array(255);
  let subLen = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const flushSubBlock = () => {
    if (subLen > 0) {
      out.writeByte(subLen);
      out.writeBytes(subBlock.subarray(0, subLen));
      subLen = 0;
    }
  };

  const emitCode = (code: number, size: number) => {
    bitBuf |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      subBlock[subLen++] = bitBuf & 0xff;
      if (subLen === 255) flushSubBlock();
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  // Direct-mapped trie table: 4096 codes * 256 next symbols (-1 when empty)
  const trie = new Int32Array(4096 * 256);
  trie.fill(-1);

  let codeSize = minCodeSize + 1; // 9
  let nextCode = eoiCode + 1; // 258

  emitCode(clearCode, codeSize);

  if (indices.length === 0) {
    emitCode(eoiCode, codeSize);
  } else {
    let prefix = indices[0];

    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const slot = (prefix << 8) | k;
      const existing = trie[slot];

      if (existing !== -1) {
        prefix = existing;
      } else {
        emitCode(prefix, codeSize);
        if (nextCode < 4096) {
          trie[slot] = nextCode;
          if (nextCode === 1 << codeSize && codeSize < 12) {
            codeSize++;
          }
          nextCode++;
        } else {
          emitCode(clearCode, codeSize);
          trie.fill(-1);
          codeSize = minCodeSize + 1;
          nextCode = eoiCode + 1;
        }
        prefix = k;
      }
    }

    emitCode(prefix, codeSize);
    emitCode(eoiCode, codeSize);
  }

  if (bitCount > 0) {
    subBlock[subLen++] = bitBuf & 0xff;
  }
  flushSubBlock();
  out.writeByte(0); // Block terminator

  return out.toUint8Array();
}

/**
 * Quantizes an RGBA32 frame into a 256-entry color table (indices 0..254 opaque, 255 transparent).
 */
function quantizeFrameTo256(
  rgba32: Uint32Array,
  backgroundRgb24: number | null
): { palette768: Uint8Array; indexed: Uint8Array; hasTransparency: boolean } {
  const palette768 = new Uint8Array(256 * 3);
  const freq = new Map<number, number>();
  let hasTransparency = false;

  for (let i = 0; i < rgba32.length; i++) {
    const px = rgba32[i];
    const a = (px >>> 24) & 0xff;
    if (a < 128) {
      if (backgroundRgb24 === null) {
        hasTransparency = true;
        continue;
      }
      freq.set(backgroundRgb24, (freq.get(backgroundRgb24) ?? 0) + 1);
    } else {
      const rgb24 = px & 0xffffff;
      freq.set(rgb24, (freq.get(rgb24) ?? 0) + 1);
    }
  }

  // Up to 255 opaque colors (slot 255 reserved for transparency)
  let chosenColors: number[];
  if (freq.size <= 255) {
    chosenColors = Array.from(freq.keys());
  } else {
    // Coalesce into 5-bit RGB (32x32x32) popularity buckets and pick top 255
    const buckets = new Map<number, { count: number; rSum: number; gSum: number; bSum: number }>();
    for (const [rgb24, count] of freq.entries()) {
      const r = rgb24 & 0xff;
      const g = (rgb24 >>> 8) & 0xff;
      const b = (rgb24 >>> 16) & 0xff;
      const bKey = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      const cur = buckets.get(bKey);
      if (cur) {
        cur.count += count;
        cur.rSum += r * count;
        cur.gSum += g * count;
        cur.bSum += b * count;
      } else {
        buckets.set(bKey, {
          count,
          rSum: r * count,
          gSum: g * count,
          bSum: b * count,
        });
      }
    }
    chosenColors = Array.from(buckets.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 255)
      .map((bk) => {
        const r = Math.round(bk.rSum / bk.count) & 0xff;
        const g = Math.round(bk.gSum / bk.count) & 0xff;
        const b = Math.round(bk.bSum / bk.count) & 0xff;
        return (b << 16) | (g << 8) | r;
      });
  }

  if (chosenColors.length === 0) {
    chosenColors = [0x000000];
  }

  const exactLookup = new Map<number, number>();
  for (let idx = 0; idx < chosenColors.length; idx++) {
    const c = chosenColors[idx];
    palette768[idx * 3] = c & 0xff;
    palette768[idx * 3 + 1] = (c >>> 8) & 0xff;
    palette768[idx * 3 + 2] = (c >>> 16) & 0xff;
    exactLookup.set(c, idx);
  }

  const nearestCache = new Map<number, number>();
  const findNearestIndex = (rgb24: number): number => {
    const exact = exactLookup.get(rgb24);
    if (exact !== undefined) return exact;
    const cached = nearestCache.get(rgb24);
    if (cached !== undefined) return cached;

    const r = rgb24 & 0xff;
    const g = (rgb24 >>> 8) & 0xff;
    const b = (rgb24 >>> 16) & 0xff;
    let bestIdx = 0;
    let bestDist = Infinity;

    for (let i = 0; i < chosenColors.length; i++) {
      const dr = palette768[i * 3] - r;
      const dg = palette768[i * 3 + 1] - g;
      const db = palette768[i * 3 + 2] - b;
      const d = dr * dr + dg * dg + db * db;
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
        if (d === 0) break;
      }
    }
    nearestCache.set(rgb24, bestIdx);
    return bestIdx;
  };

  const indexed = new Uint8Array(rgba32.length);
  for (let i = 0; i < rgba32.length; i++) {
    const px = rgba32[i];
    const a = (px >>> 24) & 0xff;
    if (a < 128) {
      indexed[i] = backgroundRgb24 === null ? 255 : findNearestIndex(backgroundRgb24);
    } else {
      indexed[i] = findNearestIndex(px & 0xffffff);
    }
  }

  return { palette768, indexed, hasTransparency };
}

function upscaleIndexedNearest(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  scale: number
): Uint8Array {
  if (scale <= 1) return src;
  const outW = srcW * scale;
  const outH = srcH * scale;
  const out = new Uint8Array(outW * outH);

  for (let sy = 0; sy < srcH; sy++) {
    const srcRow = sy * srcW;
    const firstDstRow = sy * scale * outW;
    // Fill one scaled horizontal row
    for (let sx = 0; sx < srcW; sx++) {
      const val = src[srcRow + sx];
      const dxStart = sx * scale;
      out.fill(val, firstDstRow + dxStart, firstDstRow + dxStart + scale);
    }
    // Duplicate that scaled row `scale - 1` times vertically
    const templateRow = out.subarray(firstDstRow, firstDstRow + outW);
    for (let ry = 1; ry < scale; ry++) {
      out.set(templateRow, firstDstRow + ry * outW);
    }
  }

  return out;
}

/**
 * Encodes a multi-frame pixel-art animation into a standards-compliant GIF89a binary buffer.
 */
export function encodeAnimatedGif(
  width: number,
  height: number,
  frames: GifFrameInput[],
  scale = 1,
  backgroundPacked: number | null = null
): Uint8Array {
  // Clamp GIF output dimension safely (max ~2048x2048 so RAM stays low on iPad 9th Gen)
  const maxSafeGifScale = Math.max(1, Math.floor(Math.sqrt((2048 * 2048) / Math.max(1, width * height))));
  const s = Math.max(1, Math.min(scale, maxSafeGifScale));
  const outW = width * s;
  const outH = height * s;

  const bgRgb24 = backgroundPacked !== null ? backgroundPacked & 0xffffff : null;
  const writer = new ByteWriter(outW * outH + 8192);

  // 1. GIF89a Header & Logical Screen Descriptor (no global color table; each frame uses local 256 table for full fidelity)
  writer.writeAscii('GIF89a');
  writer.writeUint16LE(outW);
  writer.writeUint16LE(outH);
  writer.writeByte(0x70); // Global table flag = 0, Color resolution = 7 (8 bits)
  writer.writeByte(0); // Background index
  writer.writeByte(0); // Pixel aspect ratio

  // 2. Netscape 2.0 Infinite Loop Application Extension
  writer.writeBytes([
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, // "NETSCAPE2.0"
    0x03, 0x01, 0x00, 0x00, 0x00, // Loop count = 0 (infinite)
  ]);

  // 3. Encode each Frame with Local Color Table + Graphic Control Extension + LZW Image Data
  for (const frame of frames) {
    const { palette768, indexed, hasTransparency } = quantizeFrameTo256(frame.rgba32, bgRgb24);
    const scaledIndexed = upscaleIndexedNearest(indexed, width, height, s);

    // Delay in 1/100th of a second (centiseconds); browsers clamp < 2cs to 10cs, so min 2cs (20ms = 50fps)
    const delayCs = Math.max(2, Math.round(frame.durationMs / 10));

    // Graphic Control Extension (0x21 0xF9)
    // Packed field: Disposal Method 2 (Restore to Background = 0b000_010_0_x = 0x08) | Transparent Flag (0x01)
    const gcePacked = 0x08 | (hasTransparency ? 0x01 : 0x00);
    writer.writeBytes([0x21, 0xf9, 0x04, gcePacked]);
    writer.writeUint16LE(delayCs);
    writer.writeByte(255); // Transparent color index
    writer.writeByte(0x00); // Terminator

    // Image Descriptor (0x2C) with Local Color Table (256 entries -> size bits = 7 -> 0x87)
    writer.writeByte(0x2c);
    writer.writeUint16LE(0); // Left
    writer.writeUint16LE(0); // Top
    writer.writeUint16LE(outW);
    writer.writeUint16LE(outH);
    writer.writeByte(0x87); // Local Color Table Flag (0x80) | Size 2^(7+1)=256 (0x07)

    // Local Color Table (768 bytes)
    writer.writeBytes(palette768);

    // LZW Compressed Image Data
    const compressed = lzwEncode(scaledIndexed);
    writer.writeBytes(compressed);
  }

  // 4. GIF Trailer
  writer.writeByte(0x3b);
  return writer.toUint8Array();
}
