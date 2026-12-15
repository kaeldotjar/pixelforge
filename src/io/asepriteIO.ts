import { AnimationTag, CelMatrix, FrameInfo, LoopDirection, TAG_COLORS } from '../engine/animation';
import { BlendMode } from '../engine/blend';
import { hexToPacked, packedToHex, packRGBA, unpackRGBA } from '../engine/color';
import { LayerNode } from '../engine/compositor';
import { TiledSurface } from '../engine/TiledSurface';
import { SerializedPxlProject, serializeSurface } from './projectIO';

async function zlibCompress(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  void writer.write(new Uint8Array(raw));
  void writer.close();
  const ab = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(ab);
}

async function zlibDecompress(compressed: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  void writer.write(new Uint8Array(compressed));
  void writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

function blendToAseCode(mode: BlendMode): number {
  switch (mode) {
    case 'normal':
      return 0;
    case 'multiply':
      return 1;
    case 'screen':
      return 2;
    case 'overlay':
      return 3;
    case 'darken':
      return 4;
    case 'lighten':
      return 5;
    case 'difference':
      return 11;
    case 'add':
      return 16;
  }
}

function aseCodeToBlend(code: number): BlendMode {
  switch (code) {
    case 1:
      return 'multiply';
    case 2:
      return 'screen';
    case 3:
      return 'overlay';
    case 4:
      return 'darken';
    case 5:
      return 'lighten';
    case 11:
      return 'difference';
    case 16:
    case 12:
      return 'add';
    default:
      return 'normal';
  }
}

class BinaryChunkBuilder {
  private parts: Uint8Array[] = [];
  totalLength = 0;

  push(bytes: Uint8Array): void {
    this.parts.push(bytes);
    this.totalLength += bytes.byteLength;
  }

  toUint8Array(): Uint8Array {
    const out = new Uint8Array(this.totalLength);
    let offset = 0;
    for (const p of this.parts) {
      out.set(p, offset);
      offset += p.byteLength;
    }
    return out;
  }
}

function encodeAseString(str: string): Uint8Array {
  const utf8 = new TextEncoder().encode(str);
  const out = new Uint8Array(2 + utf8.byteLength);
  new DataView(out.buffer).setUint16(0, utf8.byteLength, true);
  out.set(utf8, 2);
  return out;
}

function wrapAseChunk(chunkType: number, payload: Uint8Array): Uint8Array {
  const total = 6 + payload.byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, total, true);
  view.setUint16(4, chunkType, true);
  out.set(payload, 6);
  return out;
}

/**
 * Exports a PixelForge multi-layer, multi-frame project (including Groups, Blend Modes,
 * Linked Cels, Frame Durations, Tags, and Palette) into a binary 32-bit RGBA .aseprite file.
 */
export async function exportAsepriteBinary(
  width: number,
  height: number,
  layers: LayerNode[],
  frames: FrameInfo[],
  celMatrix: CelMatrix,
  tags: AnimationTag[],
  palette: number[],
  getCelById: (celId: string) => TiledSurface | undefined
): Promise<Uint8Array> {
  // Build ordered layer list (bottom-to-top, respecting childLevel for group children)
  const orderedLayers: Array<{ node: LayerNode; childLevel: number }> = [];
  const groupIds = new Set(layers.filter((l) => l.type === 'group').map((l) => l.id));

  for (const l of layers) {
    const childLevel = l.parentId && groupIds.has(l.parentId) ? 1 : 0;
    orderedLayers.push({ node: l, childLevel });
  }

  const frameBuffers: Uint8Array[] = [];

  // Track first frame index where a celId was written per layerIndex (for CelType = 1 Linked Cels!)
  const firstFrameForCel = new Map<string, number>();

  for (let fIdx = 0; fIdx < frames.length; fIdx++) {
    const frame = frames[fIdx];
    const chunks: Uint8Array[] = [];

    if (fIdx === 0) {
      // 1. Palette Chunk (0x2019)
      if (palette.length > 0) {
        const palCount = Math.min(256, palette.length);
        const palPayload = new Uint8Array(20 + palCount * 6);
        const pv = new DataView(palPayload.buffer);
        pv.setUint32(0, palCount, true);
        pv.setUint32(4, 0, true);
        pv.setUint32(8, palCount - 1, true);
        let off = 20;
        for (let i = 0; i < palCount; i++) {
          const { r, g, b, a } = unpackRGBA(palette[i]);
          pv.setUint16(off, 0, true); // flags = 0 (no name)
          palPayload[off + 2] = r;
          palPayload[off + 3] = g;
          palPayload[off + 4] = b;
          palPayload[off + 5] = a;
          off += 6;
        }
        chunks.push(wrapAseChunk(0x2019, palPayload));
      }

      // 2. Layer Chunks (0x2004)
      for (const { node, childLevel } of orderedLayers) {
        const nameBytes = encodeAseString(node.name);
        const lp = new Uint8Array(16 + nameBytes.byteLength);
        const lv = new DataView(lp.buffer);
        const flags = (node.visible ? 1 : 0) | (!node.locked ? 2 : 0);
        lv.setUint16(0, flags, true);
        lv.setUint16(2, node.type === 'group' ? 1 : 0, true);
        lv.setUint16(4, childLevel, true);
        lv.setUint16(6, 0, true); // defaultW
        lv.setUint16(8, 0, true); // defaultH
        lv.setUint16(10, blendToAseCode(node.blendMode), true);
        lp[12] = Math.round((node.opacity / 100) * 255);
        lp.set(nameBytes, 16);
        chunks.push(wrapAseChunk(0x2004, lp));
      }

      // 3. Tags Chunk (0x2018)
      if (tags.length > 0) {
        const tagParts = new BinaryChunkBuilder();
        const th = new Uint8Array(10);
        new DataView(th.buffer).setUint16(0, tags.length, true);
        tagParts.push(th);

        for (const t of tags) {
          const tName = encodeAseString(t.name);
          const item = new Uint8Array(17 + tName.byteLength);
          const tv = new DataView(item.buffer);
          tv.setUint16(0, t.fromFrame, true);
          tv.setUint16(2, t.toFrame, true);
          item[4] = t.direction === 'reverse' ? 1 : t.direction === 'pingpong' ? 2 : 0;
          tv.setUint16(5, 0, true); // infinite repeat
          const rgb = unpackRGBA(hexToPacked(t.color));
          item[13] = rgb.r;
          item[14] = rgb.g;
          item[15] = rgb.b;
          item[16] = 0;
          item.set(tName, 17);
          tagParts.push(item);
        }
        chunks.push(wrapAseChunk(0x2018, tagParts.toUint8Array()));
      }
    }

    // 4. Cel Chunks (0x2005) for non-empty cels on this frame
    for (let lIdx = 0; lIdx < orderedLayers.length; lIdx++) {
      const layer = orderedLayers[lIdx].node;
      if (layer.type !== 'layer') continue;
      const cid = celMatrix[layer.id]?.[frame.id];
      if (!cid) continue;
      const surf = getCelById(cid);
      if (!surf || surf.tiles.size === 0) continue;

      const linkKey = `${lIdx}:${cid}`;
      const existingFrame = firstFrameForCel.get(linkKey);

      if (existingFrame !== undefined) {
        // Emit CelType = 1 (Linked Cel!)
        const cp = new Uint8Array(18);
        const cv = new DataView(cp.buffer);
        cv.setUint16(0, lIdx, true);
        cv.setInt16(2, 0, true); // x
        cv.setInt16(4, 0, true); // y
        cp[6] = 255; // cel opacity
        cv.setUint16(7, 1, true); // celType = 1 (Linked)
        cv.setInt16(9, 0, true); // zIndex
        // bytes 11..15 reserved = 0
        cv.setUint16(16, existingFrame, true); // linked frame index
        chunks.push(wrapAseChunk(0x2005, cp));
      } else {
        // Find tight non-empty pixel bounding box so cel data is ultra-compact!
        const buf32 = surf.toUint32Buffer();
        let minX = width;
        let minY = height;
        let maxX = -1;
        let maxY = -1;

        for (let y = 0; y < height; y++) {
          const row = y * width;
          for (let x = 0; x < width; x++) {
            if ((buf32[row + x] >>> 24) !== 0) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }

        if (maxX < minX || maxY < minY) continue;
        firstFrameForCel.set(linkKey, fIdx);

        const cw = maxX - minX + 1;
        const ch = maxY - minY + 1;
        const crop32 = new Uint32Array(cw * ch);
        for (let cy = 0; cy < ch; cy++) {
          const srcOff = (minY + cy) * width + minX;
          const dstOff = cy * cw;
          for (let cx = 0; cx < cw; cx++) {
            crop32[dstOff + cx] = buf32[srcOff + cx];
          }
        }

        const rawRgba = new Uint8Array(crop32.buffer);
        const compressed = await zlibCompress(rawRgba);

        // 16-byte Cel header + 4-byte (cw, ch) + zlib payload
        const cp = new Uint8Array(20 + compressed.byteLength);
        const cv = new DataView(cp.buffer);
        cv.setUint16(0, lIdx, true);
        cv.setInt16(2, minX, true);
        cv.setInt16(4, minY, true);
        cp[6] = 255; // cel opacity
        cv.setUint16(7, 2, true); // celType = 2 (Compressed Image)
        cv.setInt16(9, 0, true); // zIndex
        cv.setUint16(16, cw, true);
        cv.setUint16(18, ch, true);
        cp.set(compressed, 20);
        chunks.push(wrapAseChunk(0x2005, cp));
      }
    }

    // Assemble Frame (16-byte header + chunks)
    const frameBuilder = new BinaryChunkBuilder();
    const fh = new Uint8Array(16);
    const fv = new DataView(fh.buffer);
    let chunksByteLen = 0;
    for (const c of chunks) chunksByteLen += c.byteLength;

    fv.setUint32(0, 16 + chunksByteLen, true);
    fv.setUint16(4, 0xf1fa, true);
    fv.setUint16(6, Math.min(0xffff, chunks.length), true);
    fv.setUint16(8, Math.max(16, Math.min(65535, frame.durationMs)), true);
    fv.setUint32(12, chunks.length, true);

    frameBuilder.push(fh);
    for (const c of chunks) frameBuilder.push(c);
    frameBuffers.push(frameBuilder.toUint8Array());
  }

  // Assemble 128-byte File Header + All Frames
  let totalFileBytes = 128;
  for (const fb of frameBuffers) totalFileBytes += fb.byteLength;

  const header = new Uint8Array(128);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, totalFileBytes, true);
  hv.setUint16(4, 0xa5e0, true);
  hv.setUint16(6, frames.length, true);
  hv.setUint16(8, width, true);
  hv.setUint16(10, height, true);
  hv.setUint16(12, 32, true); // 32-bit RGBA
  hv.setUint32(14, 1, true); // Flag 1: Layer opacity is valid
  hv.setUint16(18, frames[0]?.durationMs ?? 100, true);
  header[28] = 0;
  hv.setUint16(32, Math.min(256, palette.length), true);
  header[34] = 1; // pixel width
  header[35] = 1; // pixel height
  hv.setUint16(40, 16, true); // grid W
  hv.setUint16(42, 16, true); // grid H

  const fileBuilder = new BinaryChunkBuilder();
  fileBuilder.push(header);
  for (const fb of frameBuffers) fileBuilder.push(fb);
  return fileBuilder.toUint8Array();
}

/**
 * Imports a binary .ase / .aseprite file (supporting 32-bit RGBA, 16-bit Grayscale, and 8-bit Indexed,
 * Raw & Zlib-compressed Cels, Linked Cels, Layers, Groups, Blend Modes, Tags, and Palettes)
 * into a SerializedPxlProject ready for PixelForge.
 */
export async function importAsepriteBinary(
  buffer: ArrayBuffer,
  filename = 'Imported.aseprite'
): Promise<SerializedPxlProject> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (bytes.byteLength < 128 || view.getUint16(4, true) !== 0xa5e0) {
    throw new Error('Invalid .aseprite file header');
  }

  const numFrames = Math.max(1, view.getUint16(6, true));
  const width = view.getUint16(8, true);
  const height = view.getUint16(10, true);
  const colorDepth = view.getUint16(12, true); // 32 = RGBA, 16 = Grayscale, 8 = Indexed
  const flags = view.getUint32(14, true);
  const opacityValid = (flags & 1) !== 0;
  const transparentIndex = bytes[28];

  const decoder = new TextDecoder('utf-8');
  const readString = (off: number): { text: string; nextOffset: number } => {
    const len = view.getUint16(off, true);
    const text = decoder.decode(bytes.subarray(off + 2, off + 2 + len));
    return { text, nextOffset: off + 2 + len };
  };

  const palette: number[] = [];
  const layers: LayerNode[] = [];
  const groupStack: string[] = []; // stack of group IDs by childLevel
  const frames: FrameInfo[] = [];
  const tags: AnimationTag[] = [];
  const celMatrix: CelMatrix = {};
  const celsMap = new Map<string, TiledSurface>();

  let offset = 128;

  for (let fIdx = 0; fIdx < numFrames && offset + 16 <= bytes.byteLength; fIdx++) {
    const frameBytes = view.getUint32(offset, true);
    const frameMagic = view.getUint16(offset + 4, true);
    if (frameMagic !== 0xf1fa) break;

    const oldChunks = view.getUint16(offset + 6, true);
    const durationMs = view.getUint16(offset + 8, true) || 100;
    const newChunks = view.getUint32(offset + 12, true);
    const chunkCount = newChunks !== 0 ? newChunks : oldChunks;

    const frameId = `frame_${fIdx}_${Date.now()}`;
    frames.push({ id: frameId, durationMs });

    let cOff = offset + 16;
    const frameEnd = Math.min(bytes.byteLength, offset + frameBytes);

    for (let c = 0; c < chunkCount && cOff + 6 <= frameEnd; c++) {
      const chunkSize = view.getUint32(cOff, true);
      const chunkType = view.getUint16(cOff + 4, true);
      const pOff = cOff + 6;
      const pEnd = Math.min(frameEnd, cOff + chunkSize);

      if (chunkType === 0x2019) {
        // New Palette Chunk
        const palSize = view.getUint32(pOff, true);
        const firstIdx = view.getUint32(pOff + 4, true);
        const lastIdx = view.getUint32(pOff + 8, true);
        while (palette.length < palSize) palette.push(packRGBA(0, 0, 0, 255));
        let cur = pOff + 20;
        for (let idx = firstIdx; idx <= lastIdx && cur + 6 <= pEnd; idx++) {
          const eFlags = view.getUint16(cur, true);
          const r = bytes[cur + 2];
          const g = bytes[cur + 3];
          const b = bytes[cur + 4];
          const a = bytes[cur + 5];
          palette[idx] = packRGBA(r, g, b, a);
          cur += 6;
          if ((eFlags & 1) !== 0 && cur + 2 <= pEnd) {
            cur = readString(cur).nextOffset;
          }
        }
      } else if ((chunkType === 0x0004 || chunkType === 0x0011) && palette.length === 0) {
        // Legacy Old Palette Chunk
        const packets = view.getUint16(pOff, true);
        let cur = pOff + 2;
        let colorIdx = 0;
        const scale6 = chunkType === 0x0011 ? 255 / 63 : 1;
        for (let pk = 0; pk < packets && cur + 2 <= pEnd; pk++) {
          colorIdx += bytes[cur];
          let count = bytes[cur + 1];
          if (count === 0) count = 256;
          cur += 2;
          for (let k = 0; k < count && cur + 3 <= pEnd; k++) {
            const r = Math.round(bytes[cur] * scale6);
            const g = Math.round(bytes[cur + 1] * scale6);
            const b = Math.round(bytes[cur + 2] * scale6);
            palette[colorIdx++] = packRGBA(r, g, b, 255);
            cur += 3;
          }
        }
      } else if (chunkType === 0x2004) {
        // Layer Chunk
        const lFlags = view.getUint16(pOff, true);
        const lType = view.getUint16(pOff + 2, true); // 0=image, 1=group, 2=tilemap
        const childLevel = view.getUint16(pOff + 4, true);
        const blendCode = view.getUint16(pOff + 10, true);
        const op255 = opacityValid ? bytes[pOff + 12] : 255;
        const { text: lName } = readString(pOff + 16);

        const id = `layer_${layers.length}_${Date.now()}`;
        const parentId = childLevel > 0 ? (groupStack[childLevel - 1] ?? null) : null;
        const isGroup = lType === 1;
        if (isGroup) {
          groupStack[childLevel] = id;
        }

        layers.push({
          id,
          name: lName || `Layer ${layers.length + 1}`,
          type: isGroup ? 'group' : 'layer',
          parentId,
          visible: (lFlags & 1) !== 0,
          locked: (lFlags & 2) === 0,
          alphaLock: false,
          clippingMask: false,
          opacity: Math.round((op255 / 255) * 100),
          blendMode: aseCodeToBlend(blendCode),
          collapsed: false,
        });
      } else if (chunkType === 0x2018) {
        // Tags Chunk
        const numTags = view.getUint16(pOff, true);
        let cur = pOff + 10;
        for (let t = 0; t < numTags && cur + 17 <= pEnd; t++) {
          const fromF = view.getUint16(cur, true);
          const toF = view.getUint16(cur + 2, true);
          const dirCode = bytes[cur + 4];
          const r = bytes[cur + 13];
          const g = bytes[cur + 14];
          const b = bytes[cur + 15];
          const strRes = readString(cur + 17);
          cur = strRes.nextOffset;

          const dir: LoopDirection =
            dirCode === 1 ? 'reverse' : dirCode === 2 ? 'pingpong' : 'forward';
          const hexColor =
            r === 0 && g === 0 && b === 0
              ? TAG_COLORS[tags.length % TAG_COLORS.length]
              : packedToHex(packRGBA(r, g, b, 255));

          tags.push({
            id: `tag_${t}_${Date.now()}`,
            name: strRes.text || `Tag ${t + 1}`,
            fromFrame: fromF,
            toFrame: toF,
            direction: dir,
            color: hexColor,
          });
        }
      } else if (chunkType === 0x2005) {
        // Cel Chunk
        const layerIndex = view.getUint16(pOff, true);
        const celX = view.getInt16(pOff + 2, true);
        const celY = view.getInt16(pOff + 4, true);
        const celOpacity = bytes[pOff + 6];
        const celType = view.getUint16(pOff + 7, true);
        const targetLayer = layers[layerIndex];

        if (targetLayer && targetLayer.type === 'layer') {
          if (!celMatrix[targetLayer.id]) celMatrix[targetLayer.id] = {};

          if (celType === 1 && pOff + 18 <= pEnd) {
            // Linked Cel!
            const linkedFrameIdx = view.getUint16(pOff + 16, true);
            const linkedFrame = frames[linkedFrameIdx];
            const existingCid = linkedFrame
              ? celMatrix[targetLayer.id]?.[linkedFrame.id]
              : undefined;
            if (existingCid) {
              celMatrix[targetLayer.id][frameId] = existingCid;
            }
          } else if ((celType === 0 || celType === 2) && pOff + 20 <= pEnd) {
            const cw = view.getUint16(pOff + 16, true);
            const ch = view.getUint16(pOff + 18, true);
            const rawSlice = bytes.subarray(pOff + 20, pEnd);
            const pixelBytes = celType === 2 ? await zlibDecompress(rawSlice) : rawSlice;

            const surf = new TiledSurface(width, height);
            const opScale = celOpacity / 255;

            if (colorDepth === 32) {
              for (let py = 0; py < ch; py++) {
                for (let px = 0; px < cw; px++) {
                  const idx = (py * cw + px) * 4;
                  if (idx + 3 >= pixelBytes.length) break;
                  const a = Math.round(pixelBytes[idx + 3] * opScale);
                  if (a > 0) {
                    surf.setPixel(
                      celX + px,
                      celY + py,
                      packRGBA(pixelBytes[idx], pixelBytes[idx + 1], pixelBytes[idx + 2], a)
                    );
                  }
                }
              }
            } else if (colorDepth === 16) {
              for (let py = 0; py < ch; py++) {
                for (let px = 0; px < cw; px++) {
                  const idx = (py * cw + px) * 2;
                  if (idx + 1 >= pixelBytes.length) break;
                  const v = pixelBytes[idx];
                  const a = Math.round(pixelBytes[idx + 1] * opScale);
                  if (a > 0) {
                    surf.setPixel(celX + px, celY + py, packRGBA(v, v, v, a));
                  }
                }
              }
            } else if (colorDepth === 8) {
              for (let py = 0; py < ch; py++) {
                for (let px = 0; px < cw; px++) {
                  const idx = py * cw + px;
                  if (idx >= pixelBytes.length) break;
                  const palIdx = pixelBytes[idx];
                  if (palIdx === transparentIndex) continue;
                  const col = palette[palIdx] ?? packRGBA(255, 255, 255, 255);
                  const u = unpackRGBA(col);
                  const a = Math.round(u.a * opScale);
                  if (a > 0) {
                    surf.setPixel(celX + px, celY + py, packRGBA(u.r, u.g, u.b, a));
                  }
                }
              }
            }

            const cid = `cel_${layerIndex}_${fIdx}_${Date.now()}`;
            celsMap.set(cid, surf);
            celMatrix[targetLayer.id][frameId] = cid;
          }
        }
      }

      cOff += Math.max(6, chunkSize);
    }

    offset += Math.max(16, frameBytes);
  }

  if (layers.length === 0) {
    layers.push({
      id: `layer_0_${Date.now()}`,
      name: 'Layer 1',
      type: 'layer',
      parentId: null,
      visible: true,
      locked: false,
      alphaLock: false,
      clippingMask: false,
      opacity: 100,
      blendMode: 'normal',
    });
  }

  // Fill empty cels for any (layer, frame) pairs without explicit cel chunks
  let emptyCounter = 0;
  for (const l of layers) {
    if (l.type !== 'layer') continue;
    if (!celMatrix[l.id]) celMatrix[l.id] = {};
    for (const f of frames) {
      if (!celMatrix[l.id][f.id]) {
        const cid = `cel_empty_${emptyCounter++}_${Date.now()}`;
        celsMap.set(cid, new TiledSurface(width, height));
        celMatrix[l.id][f.id] = cid;
      }
    }
  }

  const celsRecord: Record<string, ReturnType<typeof serializeSurface>> = {};
  for (const [cid, surf] of celsMap.entries()) {
    celsRecord[cid] = serializeSurface(surf);
  }

  const firstLeaf = layers.find((l) => l.type === 'layer')?.id ?? layers[0].id;
  return {
    format: 'pixelforge-pxl',
    version: 2,
    id: `proj_${Date.now()}`,
    name: filename.replace(/\.(aseprite|ase)$/i, ''),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    width,
    height,
    palette: palette.filter((c) => (c >>> 24) > 0),
    layers,
    activeLayerId: firstLeaf,
    frames,
    activeFrameIndex: 0,
    celMatrix,
    cels: celsRecord,
    tags,
  };
}
