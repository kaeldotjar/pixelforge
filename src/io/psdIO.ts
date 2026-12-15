import { BlendMode } from '../engine/blend';
import { packRGBA } from '../engine/color';
import { LayerCompositor, LayerNode } from '../engine/compositor';
import { TiledSurface } from '../engine/TiledSurface';
import { extractPaletteFromImageData } from '../engine/palettes';
import { SerializedPxlProject, serializeSurface } from './projectIO';

function blendToPsdKey(mode: BlendMode): string {
  switch (mode) {
    case 'normal':
      return 'norm';
    case 'multiply':
      return 'mul ';
    case 'screen':
      return 'scrn';
    case 'overlay':
      return 'over';
    case 'add':
      return 'lddg'; // Linear Dodge (Add)
    case 'darken':
      return 'dark';
    case 'lighten':
      return 'lite';
    case 'difference':
      return 'diff';
  }
}

function psdKeyToBlend(key: string): BlendMode {
  switch (key) {
    case 'mul ':
      return 'multiply';
    case 'scrn':
      return 'screen';
    case 'over':
      return 'overlay';
    case 'lddg':
    case 'div ':
      return 'add';
    case 'dark':
      return 'darken';
    case 'lite':
      return 'lighten';
    case 'diff':
      return 'difference';
    default:
      return 'normal';
  }
}

class PsdWriter {
  private buf: Uint8Array;
  private view: DataView;
  length = 0;

  constructor(cap = 131072) {
    this.buf = new Uint8Array(cap);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    if (this.length + extra <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < this.length + extra) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.length++] = v & 0xff;
  }

  u16BE(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.length, v, false);
    this.length += 2;
  }

  i16BE(v: number): void {
    this.ensure(2);
    this.view.setInt16(this.length, v, false);
    this.length += 2;
  }

  u32BE(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.length, v, false);
    this.length += 4;
  }

  i32BE(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.length, v, false);
    this.length += 4;
  }

  ascii(str: string): void {
    this.ensure(str.length);
    for (let i = 0; i < str.length; i++) {
      this.buf[this.length++] = str.charCodeAt(i) & 0xff;
    }
  }

  bytes(arr: Uint8Array): void {
    this.ensure(arr.byteLength);
    this.buf.set(arr, this.length);
    this.length += arr.byteLength;
  }

  zeros(count: number): void {
    this.ensure(count);
    this.buf.fill(0, this.length, this.length + count);
    this.length += count;
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

/**
 * Decodes PackBits RLE scanlines used by Adobe Photoshop & Procreate PSD channel data.
 */
function decodePackBitsChannel(
  bytes: Uint8Array,
  startOffset: number,
  rows: number,
  cols: number,
  isPsb = false
): { plane: Uint8Array; nextOffset: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const countSize = isPsb ? 4 : 2;
  const rowByteCounts: number[] = [];
  let cur = startOffset;

  for (let r = 0; r < rows; r++) {
    const cnt = isPsb ? view.getUint32(cur, false) : view.getUint16(cur, false);
    rowByteCounts.push(cnt);
    cur += countSize;
  }

  const plane = new Uint8Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    const rowEnd = Math.min(bytes.byteLength, cur + rowByteCounts[r]);
    let dstIdx = r * cols;
    const dstLimit = dstIdx + cols;

    while (cur < rowEnd && dstIdx < dstLimit) {
      const header = (bytes[cur++] << 24) >> 24; // sign-extend int8
      if (header >= 0) {
        const count = header + 1;
        for (let k = 0; k < count && cur < rowEnd && dstIdx < dstLimit; k++) {
          plane[dstIdx++] = bytes[cur++];
        }
      } else if (header !== -128) {
        const count = 1 - header;
        const val = cur < rowEnd ? bytes[cur++] : 0;
        for (let k = 0; k < count && dstIdx < dstLimit; k++) {
          plane[dstIdx++] = val;
        }
      }
    }
    cur = rowEnd;
  }

  return { plane, nextOffset: cur };
}

/**
 * Exports a layered 8-bit RGBA Adobe Photoshop .psd file (compatible with Procreate, Photoshop, Krita)
 * preserving Layer Names, Opacity, Visibility, Blend Modes, Clipping Masks, and Composite Preview.
 */
export function exportLayeredPsdBinary(
  width: number,
  height: number,
  layers: LayerNode[],
  getSurface: (layerId: string) => TiledSurface | undefined
): Uint8Array {
  const leafLayers = layers.filter((l) => l.type === 'layer');
  const w = new PsdWriter(width * height * 4 * (leafLayers.length + 1) + 4096);

  // 1. PSD File Header (26 bytes)
  w.ascii('8BPS');
  w.u16BE(1); // Version 1 PSD
  w.zeros(6); // Reserved
  w.u16BE(4); // 4 Channels (R, G, B, A)
  w.u32BE(height);
  w.u32BE(width);
  w.u16BE(8); // 8 bits per channel
  w.u16BE(3); // Color Mode 3 = RGB

  // 2. Color Mode Data (empty)
  w.u32BE(0);

  // 3. Image Resources (empty)
  w.u32BE(0);

  // 4. Layer and Mask Information Section
  const layerInfoWriter = new PsdWriter();
  layerInfoWriter.i16BE(-leafLayers.length); // Negative count indicates 1st alpha channel is transparency

  const channelPayloads: Array<{ a: Uint8Array; r: Uint8Array; g: Uint8Array; b: Uint8Array }> = [];
  const area = width * height;
  const chanByteLength = 2 + area; // 2-byte compression=0 (Raw) + width*height bytes

  // 4a. Layer Records
  for (const layer of leafLayers) {
    const surf = getSurface(layer.id);
    const buf32 = surf ? surf.toUint32Buffer() : new Uint32Array(area);

    const rPlane = new Uint8Array(area);
    const gPlane = new Uint8Array(area);
    const bPlane = new Uint8Array(area);
    const aPlane = new Uint8Array(area);

    for (let i = 0; i < area; i++) {
      const px = buf32[i];
      rPlane[i] = px & 0xff;
      gPlane[i] = (px >>> 8) & 0xff;
      bPlane[i] = (px >>> 16) & 0xff;
      aPlane[i] = (px >>> 24) & 0xff;
    }
    channelPayloads.push({ a: aPlane, r: rPlane, g: gPlane, b: bPlane });

    // Bounds: top, left, bottom, right
    layerInfoWriter.i32BE(0);
    layerInfoWriter.i32BE(0);
    layerInfoWriter.i32BE(height);
    layerInfoWriter.i32BE(width);

    // 4 channels: -1 (Alpha), 0 (Red), 1 (Green), 2 (Blue)
    layerInfoWriter.u16BE(4);
    for (const cid of [-1, 0, 1, 2]) {
      layerInfoWriter.i16BE(cid);
      layerInfoWriter.u32BE(chanByteLength);
    }

    layerInfoWriter.ascii('8BIM');
    layerInfoWriter.ascii(blendToPsdKey(layer.blendMode));
    layerInfoWriter.u8(Math.round((layer.opacity / 100) * 255));
    layerInfoWriter.u8(layer.clippingMask ? 1 : 0);
    // Flags: bit 0 = transparency protected (alphaLock), bit 1 = invisible (!visible)
    const flags = (layer.alphaLock ? 1 : 0) | (!layer.visible ? 2 : 0);
    layerInfoWriter.u8(flags);
    layerInfoWriter.u8(0); // filler

    // Extra Data Field: Mask Data (4 bytes = 0) + Blending Ranges (4 bytes = 0) + Pascal Name padded to 4 bytes
    const safeAsciiName = layer.name.replace(/[^\x20-\x7E]/g, '_').slice(0, 127) || 'Layer';
    const pascalTotal = 1 + safeAsciiName.length;
    const padBytes = (4 - (pascalTotal % 4)) % 4;
    const extraLen = 4 + 4 + pascalTotal + padBytes;

    layerInfoWriter.u32BE(extraLen);
    layerInfoWriter.u32BE(0); // Layer mask data size
    layerInfoWriter.u32BE(0); // Layer blending ranges size
    layerInfoWriter.u8(safeAsciiName.length);
    layerInfoWriter.ascii(safeAsciiName);
    if (padBytes > 0) layerInfoWriter.zeros(padBytes);
  }

  // 4b. Channel Image Data per Layer
  for (const planes of channelPayloads) {
    for (const plane of [planes.a, planes.r, planes.g, planes.b]) {
      layerInfoWriter.u16BE(0); // Compression 0 = Raw Data
      layerInfoWriter.bytes(plane);
    }
  }

  // Pad Layer Info length to even multiple of 2
  if (layerInfoWriter.length % 2 !== 0) {
    layerInfoWriter.u8(0);
  }

  const layerInfoBytes = layerInfoWriter.toUint8Array();
  // Total Layer & Mask section length = 4 (layerInfo len) + layerInfoBytes.length + 4 (global mask len = 0)
  w.u32BE(4 + layerInfoBytes.byteLength + 4);
  w.u32BE(layerInfoBytes.byteLength);
  w.bytes(layerInfoBytes);
  w.u32BE(0); // Global layer mask info length = 0

  // 5. Merged Composite Image Data Section (Raw planar R, G, B, A)
  const comp = new LayerCompositor(width, height);
  comp.markAllDirty();
  comp.compositeDirty(layers, getSurface);

  const compR = new Uint8Array(area);
  const compG = new Uint8Array(area);
  const compB = new Uint8Array(area);
  const compA = new Uint8Array(area);
  for (let i = 0; i < area; i++) {
    const px = comp.buffer32[i];
    compR[i] = px & 0xff;
    compG[i] = (px >>> 8) & 0xff;
    compB[i] = (px >>> 16) & 0xff;
    compA[i] = (px >>> 24) & 0xff;
  }

  w.u16BE(0); // Compression 0 = Raw planar
  w.bytes(compR);
  w.bytes(compG);
  w.bytes(compB);
  w.bytes(compA);

  return w.toUint8Array();
}

/**
 * Imports an 8-bit RGB/RGBA layered .psd file (supporting both Raw and PackBits RLE layers
 * from Procreate, Photoshop, and Krita) into a PixelForge project.
 */
export function importLayeredPsdBinary(
  buffer: ArrayBuffer,
  filename = 'Imported.psd'
): SerializedPxlProject {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const version = view.getUint16(4, false);
  if (sig !== '8BPS' || (version !== 1 && version !== 2)) {
    throw new Error('Invalid PSD file signature');
  }
  const isPsb = version === 2;
  const docChannels = view.getUint16(12, false);
  const height = view.getUint32(14, false);
  const width = view.getUint32(18, false);
  const depth = view.getUint16(22, false);
  const colorMode = view.getUint16(24, false);

  if (depth !== 8 || colorMode !== 3) {
    throw new Error('Only 8-bit RGB/RGBA PSD files are supported');
  }

  let off = 26;
  // Skip Color Mode Data
  const colorModeLen = view.getUint32(off, false);
  off += 4 + colorModeLen;

  // Skip Image Resources
  const imgResLen = view.getUint32(off, false);
  off += 4 + imgResLen;

  // Layer and Mask Info
  const layerMaskSectionLen = isPsb ? Number(view.getBigUint64(off, false)) : view.getUint32(off, false);
  off += isPsb ? 8 : 4;
  const layerMaskEnd = off + layerMaskSectionLen;

  const layers: LayerNode[] = [];
  const celMatrix: Record<string, Record<string, string>> = {};
  const celsRecord: Record<string, ReturnType<typeof serializeSurface>> = {};
  const frame1Id = `frame_0_${Date.now()}`;
  const allSampleRgba: number[] = [];

  if (layerMaskSectionLen > 0 && off + 4 <= bytes.byteLength) {
    const layerInfoLen = isPsb ? Number(view.getBigUint64(off, false)) : view.getUint32(off, false);
    off += isPsb ? 8 : 4;

    if (layerInfoLen > 0) {
      const rawLayerCount = view.getInt16(off, false);
      off += 2;
      const layerCount = Math.abs(rawLayerCount);

      interface ParsedLayerMeta {
        node: LayerNode;
        isGroupMarker: boolean;
        top: number;
        left: number;
        bottom: number;
        right: number;
        channels: Array<{ id: number; byteLen: number }>;
      }

      const metas: ParsedLayerMeta[] = [];

      for (let i = 0; i < layerCount; i++) {
        const top = view.getInt32(off, false);
        const left = view.getInt32(off + 4, false);
        const bottom = view.getInt32(off + 8, false);
        const right = view.getInt32(off + 12, false);
        const numChans = view.getUint16(off + 16, false);
        off += 18;

        const channels: Array<{ id: number; byteLen: number }> = [];
        for (let c = 0; c < numChans; c++) {
          const cid = view.getInt16(off, false);
          const byteLen = isPsb
            ? Number(view.getBigUint64(off + 2, false))
            : view.getUint32(off + 2, false);
          off += isPsb ? 10 : 6;
          channels.push({ id: cid, byteLen });
        }

        // '8BIM' + 4-char blend key
        const blendKey = String.fromCharCode(
          bytes[off + 4],
          bytes[off + 5],
          bytes[off + 6],
          bytes[off + 7]
        );
        const opacity255 = bytes[off + 8];
        const clipping = bytes[off + 9];
        const flags = bytes[off + 10];
        off += 12;

        const extraLen = view.getUint32(off, false);
        off += 4;
        const extraEnd = off + extraLen;

        // Skip mask data & blending ranges
        const maskLen = view.getUint32(off, false);
        off += 4 + maskLen;
        const rangesLen = view.getUint32(off, false);
        off += 4 + rangesLen;

        const nameLen = bytes[off];
        let layerName = '';
        for (let k = 0; k < nameLen; k++) {
          layerName += String.fromCharCode(bytes[off + 1 + k]);
        }
        const pascalTotal = 1 + nameLen;
        const pad = (4 - (pascalTotal % 4)) % 4;
        off += pascalTotal + pad;

        // Check Additional Layer Info ('lsct' section divider for groups, 'luni' UTF-16 name)
        let isGroupMarker = false;
        while (off + 12 <= extraEnd) {
          const aSig = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
          if (aSig !== '8BIM' && aSig !== '8B64') break;
          const aKey = String.fromCharCode(
            bytes[off + 4],
            bytes[off + 5],
            bytes[off + 6],
            bytes[off + 7]
          );
          const aLen = view.getUint32(off + 8, false);
          const aDataStart = off + 12;

          if (aKey === 'lsct' && aLen >= 4) {
            const dividerType = view.getUint32(aDataStart, false);
            if (dividerType >= 1 && dividerType <= 3) {
              isGroupMarker = true;
            }
          } else if (aKey === 'luni' && aLen >= 4) {
            const uChars = view.getUint32(aDataStart, false);
            let uni = '';
            for (let u = 0; u < uChars && aDataStart + 4 + u * 2 + 1 < extraEnd; u++) {
              uni += String.fromCharCode(view.getUint16(aDataStart + 4 + u * 2, false));
            }
            if (uni.trim()) layerName = uni;
          }

          off = aDataStart + aLen + (aLen % 2);
        }

        off = extraEnd;

        metas.push({
          node: {
            id: `layer_${i}_${Date.now()}`,
            name: layerName || `Layer ${i + 1}`,
            type: 'layer',
            parentId: null,
            visible: (flags & 2) === 0,
            locked: false,
            alphaLock: (flags & 1) !== 0,
            clippingMask: clipping === 1,
            opacity: Math.round((opacity255 / 255) * 100),
            blendMode: psdKeyToBlend(blendKey),
          },
          isGroupMarker,
          top,
          left,
          bottom,
          right,
          channels,
        });
      }

      // Read Channel Image Data for each layer
      for (let i = 0; i < metas.length; i++) {
        const m = metas[i];
        const lw = Math.max(0, m.right - m.left);
        const lh = Math.max(0, m.bottom - m.top);
        const planeMap = new Map<number, Uint8Array>();

        for (const ch of m.channels) {
          const chEnd = off + ch.byteLen;
          if (lw > 0 && lh > 0 && ch.byteLen >= 2) {
            const compression = view.getUint16(off, false);
            if (compression === 0) {
              planeMap.set(ch.id, bytes.subarray(off + 2, off + 2 + lw * lh));
            } else if (compression === 1) {
              const decoded = decodePackBitsChannel(bytes, off + 2, lh, lw, isPsb);
              planeMap.set(ch.id, decoded.plane);
            }
          }
          off = chEnd;
        }

        if (m.isGroupMarker || m.node.name === '</Layer group>') continue;

        const surf = new TiledSurface(width, height);
        const rP = planeMap.get(0);
        const gP = planeMap.get(1);
        const bP = planeMap.get(2);
        const aP = planeMap.get(-1);

        if (rP && gP && bP && lw > 0 && lh > 0) {
          for (let ly = 0; ly < lh; ly++) {
            const wy = m.top + ly;
            if (wy < 0 || wy >= height) continue;
            const row = ly * lw;
            for (let lx = 0; lx < lw; lx++) {
              const wx = m.left + lx;
              if (wx < 0 || wx >= width) continue;
              const idx = row + lx;
              const a = aP ? aP[idx] : 255;
              if (a > 0) {
                const r = rP[idx];
                const g = gP[idx];
                const b = bP[idx];
                surf.setPixel(wx, wy, packRGBA(r, g, b, a));
                if (allSampleRgba.length < 4096) {
                  allSampleRgba.push(r, g, b, a);
                }
              }
            }
          }
        }

        const cid = `cel_${i}_${Date.now()}`;
        layers.push(m.node);
        celMatrix[m.node.id] = { [frame1Id]: cid };
        celsRecord[cid] = serializeSurface(surf);
      }
    }
  }

  // Fallback to Merged Composite Image Data if PSD had 0 layers (flattened PSD)
  if (layers.length === 0) {
    off = layerMaskEnd;
    const compCompression = view.getUint16(off, false);
    off += 2;
    const area = width * height;
    const planes: Uint8Array[] = [];

    if (compCompression === 0) {
      for (let c = 0; c < docChannels; c++) {
        planes.push(bytes.subarray(off + c * area, off + (c + 1) * area));
      }
    } else if (compCompression === 1) {
      const countSize = isPsb ? 4 : 2;
      const totalRows = height * docChannels;
      const decoded = decodePackBitsChannel(bytes, off, totalRows, width, isPsb);
      for (let c = 0; c < docChannels; c++) {
        planes.push(decoded.plane.subarray(c * area, (c + 1) * area));
      }
    }

    const surf = new TiledSurface(width, height);
    if (planes.length >= 3) {
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const idx = row + x;
          const a = planes[3] ? planes[3][idx] : 255;
          if (a > 0) {
            const r = planes[0][idx];
            const g = planes[1][idx];
            const b = planes[2][idx];
            surf.setPixel(x, y, packRGBA(r, g, b, a));
            if (allSampleRgba.length < 4096) allSampleRgba.push(r, g, b, a);
          }
        }
      }
    }

    const lid = `layer_flat_${Date.now()}`;
    const cid = `cel_flat_${Date.now()}`;
    layers.push({
      id: lid,
      name: 'Background',
      type: 'layer',
      parentId: null,
      visible: true,
      locked: false,
      alphaLock: false,
      clippingMask: false,
      opacity: 100,
      blendMode: 'normal',
    });
    celMatrix[lid] = { [frame1Id]: cid };
    celsRecord[cid] = serializeSurface(surf);
  }

  const extractedPal = extractPaletteFromImageData(new Uint8ClampedArray(allSampleRgba), 64);

  return {
    format: 'pixelforge-pxl',
    version: 2,
    id: `proj_${Date.now()}`,
    name: filename.replace(/\.psd$/i, ''),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    width,
    height,
    palette: extractedPal,
    layers,
    activeLayerId: layers[layers.length - 1].id,
    frames: [{ id: frame1Id, durationMs: 100 }],
    activeFrameIndex: 0,
    celMatrix,
    cels: celsRecord,
    tags: [],
  };
}
