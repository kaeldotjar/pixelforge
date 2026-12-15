import { AnimationTag, FrameInfo } from '../engine/animation';
import { LayerCompositor, LayerNode } from '../engine/compositor';
import { TiledSurface } from '../engine/TiledSurface';
import { getMaxSafeExportScale } from './projectIO';

export type SheetLayout = 'grid' | 'horizontal' | 'vertical';

export interface SpritesheetMetadata {
  frames: Record<
    string,
    {
      frame: { x: number; y: number; w: number; h: number };
      rotated: false;
      trimmed: false;
      spriteSourceSize: { x: 0; y: 0; w: number; h: number };
      sourceSize: { w: number; h: number };
      duration: number;
    }
  >;
  meta: {
    app: 'PixelForge Studio';
    version: '1.0';
    image: string;
    format: 'RGBA8888';
    size: { w: number; h: number };
    scale: string;
    frameTags: Array<{
      name: string;
      from: number;
      to: number;
      direction: string;
    }>;
  };
}

export async function exportSpritesheetAndJson(
  projectName: string,
  width: number,
  height: number,
  layers: LayerNode[],
  frames: FrameInfo[],
  tags: AnimationTag[],
  getSurfaceAt: (layerId: string, frameIndex: number) => TiledSurface | undefined,
  layout: SheetLayout = 'grid',
  scale = 1,
  padding = 0
): Promise<{ pngBlob: Blob; jsonString: string; sheetWidth: number; sheetHeight: number }> {
  const frameCount = Math.max(1, frames.length);
  const cols =
    layout === 'horizontal'
      ? frameCount
      : layout === 'vertical'
        ? 1
        : Math.ceil(Math.sqrt(frameCount));
  const rows = Math.ceil(frameCount / cols);

  const maxScale = getMaxSafeExportScale(cols * (width + padding), rows * (height + padding));
  const s = Math.max(1, Math.min(scale, maxScale));

  const cellW = width * s;
  const cellH = height * s;
  const padPx = padding * s;
  const sheetW = cols * cellW + Math.max(0, cols - 1) * padPx;
  const sheetH = rows * cellH + Math.max(0, rows - 1) * padPx;

  const sheetCanvas = document.createElement('canvas');
  sheetCanvas.width = sheetW;
  sheetCanvas.height = sheetH;
  const sctx = sheetCanvas.getContext('2d');
  if (!sctx) throw new Error('Spritesheet canvas context unavailable');
  sctx.imageSmoothingEnabled = false;

  const frameCanvas = document.createElement('canvas');
  frameCanvas.width = width;
  frameCanvas.height = height;
  const fctx = frameCanvas.getContext('2d');
  if (!fctx) throw new Error('Frame canvas context unavailable');

  const comp = new LayerCompositor(width, height);
  const safeBase = projectName.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'sprite';

  const framesJson: SpritesheetMetadata['frames'] = {};

  for (let i = 0; i < frameCount; i++) {
    comp.markAllDirty();
    comp.compositeDirty(layers, (lid) => getSurfaceAt(lid, i));

    const imgData = fctx.createImageData(width, height);
    new Uint32Array(imgData.data.buffer).set(comp.buffer32);
    fctx.putImageData(imgData, 0, 0);

    const col = i % cols;
    const row = Math.floor(i / cols);
    const dx = col * (cellW + padPx);
    const dy = row * (cellH + padPx);

    sctx.drawImage(frameCanvas, 0, 0, width, height, dx, dy, cellW, cellH);

    framesJson[`${safeBase}_${i}.png`] = {
      frame: { x: dx, y: dy, w: cellW, h: cellH },
      rotated: false,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: cellW, h: cellH },
      sourceSize: { w: cellW, h: cellH },
      duration: frames[i]?.durationMs ?? 100,
    };
  }

  const metadata: SpritesheetMetadata = {
    frames: framesJson,
    meta: {
      app: 'PixelForge Studio',
      version: '1.0',
      image: `${safeBase}_sheet.png`,
      format: 'RGBA8888',
      size: { w: sheetW, h: sheetH },
      scale: String(s),
      frameTags: tags.map((t) => ({
        name: t.name,
        from: t.fromFrame,
        to: t.toFrame,
        direction: t.direction,
      })),
    },
  };

  const pngBlob = await new Promise<Blob>((resolve, reject) => {
    sheetCanvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode Spritesheet PNG'));
    }, 'image/png');
  });

  return {
    pngBlob,
    jsonString: JSON.stringify(metadata, null, 2),
    sheetWidth: sheetW,
    sheetHeight: sheetH,
  };
}
