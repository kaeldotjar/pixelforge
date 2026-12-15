import { FrameInfo } from '../engine/animation';
import { LayerCompositor, LayerNode } from '../engine/compositor';
import { TiledSurface } from '../engine/TiledSurface';

/**
 * Exports a crisp nearest-neighbor upscaled MP4 (iPadOS Safari / Chrome H.264) or WebM video
 * ready for Instagram, WhatsApp, TikTok, and X without blurry compression artifacts.
 */
export async function exportAnimationVideoBlob(
  width: number,
  height: number,
  layers: LayerNode[],
  frames: FrameInfo[],
  getSurfaceAt: (layerId: string, frameIndex: number) => TiledSurface | undefined,
  scale = 4,
  loops = 3,
  backgroundCss = '#141417'
): Promise<{ blob: Blob; extension: 'mp4' | 'webm'; mimeType: string }> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Video recording is not supported in this browser');
  }

  // Pick MP4 (native on iOS/iPadOS Safari & modern Chromium) first, fallback to WebM
  const candidates: Array<{ mime: string; ext: 'mp4' | 'webm' }> = [
    { mime: 'video/mp4;codecs=avc1', ext: 'mp4' },
    { mime: 'video/mp4', ext: 'mp4' },
    { mime: 'video/webm;codecs=vp9', ext: 'webm' },
    { mime: 'video/webm;codecs=vp8', ext: 'webm' },
    { mime: 'video/webm', ext: 'webm' },
  ];

  const chosen =
    candidates.find((c) => MediaRecorder.isTypeSupported(c.mime)) ?? candidates[candidates.length - 1];

  // H.264 requires even pixel dimensions and reasonable bounds (<= 1920px)
  const maxVideoScale = Math.max(1, Math.floor(1920 / Math.max(width, height)));
  const s = Math.max(1, Math.min(scale, maxVideoScale));
  const outW = Math.max(64, (width * s) & ~1);
  const outH = Math.max(64, (height * s) & ~1);

  const recCanvas = document.createElement('canvas');
  recCanvas.width = outW;
  recCanvas.height = outH;
  const rctx = recCanvas.getContext('2d');
  if (!rctx) throw new Error('Video canvas context unavailable');
  rctx.imageSmoothingEnabled = false;

  // Pre-render all frames to lightweight offscreen canvases so real-time playback timing is exact
  const comp = new LayerCompositor(width, height);
  const frameCanvases: HTMLCanvasElement[] = frames.map((_, idx) => {
    comp.markAllDirty();
    comp.compositeDirty(layers, (lid) => getSurfaceAt(lid, idx));
    const fc = document.createElement('canvas');
    fc.width = width;
    fc.height = height;
    const fctx = fc.getContext('2d')!;
    const idata = fctx.createImageData(width, height);
    new Uint32Array(idata.data.buffer).set(comp.buffer32);
    fctx.putImageData(idata, 0, 0);
    return fc;
  });

  const paintFrame = (idx: number) => {
    rctx.fillStyle = backgroundCss;
    rctx.fillRect(0, 0, outW, outH);
    rctx.imageSmoothingEnabled = false;
    rctx.drawImage(frameCanvases[idx], 0, 0, outW, outH);
  };

  paintFrame(0);

  const stream = recCanvas.captureStream(60);
  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType: chosen.mime,
    videoBitsPerSecond: 8_000_000, // High bitrate preserves sharp pixel edges
  });

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const donePromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: chosen.mime }));
    };
    recorder.onerror = () => reject(new Error('MediaRecorder failed'));
  });

  recorder.start();

  const totalLoops = Math.max(1, Math.min(10, loops));
  for (let l = 0; l < totalLoops; l++) {
    for (let i = 0; i < frames.length; i++) {
      paintFrame(i);
      const dur = Math.max(20, frames[i]?.durationMs ?? 100);
      await new Promise((r) => setTimeout(r, dur));
    }
  }

  recorder.stop();
  for (const track of stream.getTracks()) {
    track.stop();
  }

  const blob = await donePromise;
  return {
    blob,
    extension: chosen.ext,
    mimeType: chosen.mime.split(';')[0],
  };
}
