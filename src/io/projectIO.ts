import { AnimationTag, CelMatrix, FrameInfo } from '../engine/animation';
import { LayerCompositor, LayerNode } from '../engine/compositor';
import { TILE_AREA, TiledSurface } from '../engine/TiledSurface';

export interface SerializedTile {
  k: number; // packed tile key
  d: string; // RLE-encoded base64 payload
}

export interface SerializedPxlProject {
  format: 'pixelforge-pxl';
  version: 1 | 2;
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  width: number;
  height: number;
  palette: number[];
  layers: LayerNode[];
  activeLayerId: string;
  // v1 legacy single-frame field (kept optional for backward compatibility)
  surfaces?: Record<string, SerializedTile[]>;
  // v2 multi-frame & linked-cel fields
  frames?: FrameInfo[];
  activeFrameIndex?: number;
  celMatrix?: CelMatrix;
  cels?: Record<string, SerializedTile[]>;
  tags?: AnimationTag[];
  thumbnailDataUrl?: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  width: number;
  height: number;
  updatedAt: number;
  createdAt: number;
  layerCount: number;
  frameCount: number;
  thumbnailDataUrl?: string;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Compresses a 64x64 Uint32 tile (4096 pixels) using 32-bit RLE: [countLo, countHi, r, g, b, a].
 */
export function encodeTileRLE(tile: Uint32Array): string {
  // Max possible runs = 4096 * 6 bytes = 24576 bytes
  const buf = new Uint8Array(TILE_AREA * 6);
  const view = new DataView(buf.buffer);
  let offset = 0;

  let i = 0;
  while (i < TILE_AREA) {
    const val = tile[i];
    let run = 1;
    while (i + run < TILE_AREA && tile[i + run] === val) {
      run++;
    }
    view.setUint16(offset, run, true);
    view.setUint32(offset + 2, val, true);
    offset += 6;
    i += run;
  }

  return uint8ToBase64(buf.subarray(0, offset));
}

export function decodeTileRLE(b64: string): Uint32Array {
  const bytes = base64ToUint8(b64);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Uint32Array(TILE_AREA);
  let outIdx = 0;

  for (let offset = 0; offset + 6 <= bytes.byteLength && outIdx < TILE_AREA; offset += 6) {
    const run = view.getUint16(offset, true);
    const val = view.getUint32(offset + 2, true);
    const end = Math.min(TILE_AREA, outIdx + run);
    out.fill(val, outIdx, end);
    outIdx = end;
  }

  return out;
}

export function serializeSurface(surface: TiledSurface): SerializedTile[] {
  surface.pruneAllEmptyTiles();
  const tiles: SerializedTile[] = [];
  for (const [key, data] of surface.tiles.entries()) {
    tiles.push({
      k: key,
      d: encodeTileRLE(data),
    });
  }
  return tiles;
}

export function deserializeSurface(
  width: number,
  height: number,
  tiles: SerializedTile[] | undefined
): TiledSurface {
  const surf = new TiledSurface(width, height);
  if (!tiles) return surf;
  for (const t of tiles) {
    surf.tiles.set(t.k, decodeTileRLE(t.d));
  }
  return surf;
}

/**
 * Generates a crisp nearest-neighbor thumbnail Data URL (max 160px) for the Project Gallery.
 */
export function generateThumbnailDataUrl(
  width: number,
  height: number,
  compositeBuffer32: Uint32Array
): string {
  if (typeof document === 'undefined') return '';
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const sctx = srcCanvas.getContext('2d');
  if (!sctx) return '';

  const imgData = sctx.createImageData(width, height);
  new Uint32Array(imgData.data.buffer).set(compositeBuffer32);
  sctx.putImageData(imgData, 0, 0);

  const maxDim = 160;
  const ratio = Math.min(maxDim / width, maxDim / height, 4);
  const tw = Math.max(1, Math.round(width * ratio));
  const th = Math.max(1, Math.round(height * ratio));

  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = tw;
  thumbCanvas.height = th;
  const tctx = thumbCanvas.getContext('2d');
  if (!tctx) return '';
  tctx.imageSmoothingEnabled = false;
  tctx.drawImage(srcCanvas, 0, 0, tw, th);
  return thumbCanvas.toDataURL('image/png');
}

/**
 * iOS Safari WebKit enforces a 16,777,216 pixel (4096x4096) max canvas area limit.
 */
export const IOS_SAFE_MAX_CANVAS_AREA = 16_777_216;

export function getMaxSafeExportScale(width: number, height: number): number {
  const area = width * height;
  if (area <= 0) return 1;
  return Math.max(1, Math.floor(Math.sqrt(IOS_SAFE_MAX_CANVAS_AREA / area)));
}

/**
 * Renders an integer-upscaled crisp PNG Blob from the current layer stack.
 */
export async function exportUpscaledPngBlob(
  width: number,
  height: number,
  layers: LayerNode[],
  getSurface: (id: string) => TiledSurface | undefined,
  scale: number,
  backgroundColorCss: string | null = null
): Promise<Blob> {
  const safeScale = Math.max(1, Math.min(scale, getMaxSafeExportScale(width, height)));
  const comp = new LayerCompositor(width, height);
  comp.markAllDirty();
  comp.compositeDirty(layers, getSurface);

  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = width;
  baseCanvas.height = height;
  const bctx = baseCanvas.getContext('2d');
  if (!bctx) throw new Error('Canvas 2D context unavailable');

  const imgData = bctx.createImageData(width, height);
  new Uint32Array(imgData.data.buffer).set(comp.buffer32);
  bctx.putImageData(imgData, 0, 0);

  const outW = width * safeScale;
  const outH = height * safeScale;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const octx = outCanvas.getContext('2d');
  if (!octx) throw new Error('Export canvas unavailable');

  octx.imageSmoothingEnabled = false;
  if (backgroundColorCss) {
    octx.fillStyle = backgroundColorCss;
    octx.fillRect(0, 0, outW, outH);
  }
  octx.drawImage(baseCanvas, 0, 0, outW, outH);

  return new Promise<Blob>((resolve, reject) => {
    outCanvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode PNG'));
    }, 'image/png');
  });
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export async function shareOrDownloadBlob(
  blob: Blob,
  filename: string,
  mimeType: string,
  preferShareSheet = false
): Promise<void> {
  if (preferShareSheet && typeof navigator !== 'undefined' && navigator.canShare) {
    try {
      const file = new File([blob], filename, { type: mimeType });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: filename,
        });
        return;
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
    }
  }
  triggerBlobDownload(blob, filename);
}
