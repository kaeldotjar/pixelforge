import { LayerCompositor, LayerNode } from './compositor';
import { TiledSurface } from './TiledSurface';

export interface FrameInfo {
  id: string;
  durationMs: number;
}

export type LoopDirection = 'forward' | 'reverse' | 'pingpong';

export interface AnimationTag {
  id: string;
  name: string;
  fromFrame: number; // 0-based inclusive
  toFrame: number;   // 0-based inclusive
  direction: LoopDirection;
  color: string;
}

/**
 * Maps layerId -> frameId -> celId.
 * When multiple frames on the same layer map to the same celId, they form a Linked Cel.
 */
export type CelMatrix = Record<string, Record<string, string>>;

export interface OnionSkinSettings {
  enabled: boolean;
  prevCount: 1 | 2 | 3;
  nextCount: 1 | 2 | 3;
  tintMode: 'colored' | 'trueColor';
  position: 'above' | 'below';
  opacity: number; // 10..80
  ignoreBottomLayer: boolean;
}

export const TAG_COLORS = ['#7c5cff', '#36d399', '#f43f5e', '#fbbf24', '#38bdf8', '#ec4899'];

/**
 * Steps playback by one frame respecting active tag bounds and loop direction (forward, reverse, pingpong).
 */
export function computeNextPlaybackFrame(
  currentIndex: number,
  pingPongDir: 1 | -1,
  totalFrames: number,
  tag: AnimationTag | null
): { nextIndex: number; nextDir: 1 | -1 } {
  if (totalFrames <= 1) return { nextIndex: 0, nextDir: 1 };

  const minF = tag ? Math.max(0, Math.min(totalFrames - 1, tag.fromFrame)) : 0;
  const maxF = tag ? Math.max(minF, Math.min(totalFrames - 1, tag.toFrame)) : totalFrames - 1;
  const dirMode: LoopDirection = tag ? tag.direction : 'forward';

  if (minF === maxF) return { nextIndex: minF, nextDir: 1 };

  if (currentIndex < minF || currentIndex > maxF) {
    return {
      nextIndex: dirMode === 'reverse' ? maxF : minF,
      nextDir: dirMode === 'reverse' ? -1 : 1,
    };
  }

  if (dirMode === 'forward') {
    const next = currentIndex + 1 > maxF ? minF : currentIndex + 1;
    return { nextIndex: next, nextDir: 1 };
  }

  if (dirMode === 'reverse') {
    const next = currentIndex - 1 < minF ? maxF : currentIndex - 1;
    return { nextIndex: next, nextDir: -1 };
  }

  // Ping-pong
  let next = currentIndex + pingPongDir;
  let nextDir = pingPongDir;
  if (next > maxF) {
    next = maxF - 1;
    nextDir = -1;
  } else if (next < minF) {
    next = minF + 1;
    nextDir = 1;
  }
  return { nextIndex: Math.max(minF, Math.min(maxF, next)), nextDir };
}

/**
 * Builds a composited RGBA Uint32Array of Onion Skin ghost frames around activeFrameIndex.
 * Automatically skips Linked Cels identical to the active frame and optionally skips the bottom background layer.
 */
export function renderOnionSkinBuffer(
  width: number,
  height: number,
  layers: LayerNode[],
  frames: FrameInfo[],
  activeFrameIndex: number,
  celMatrix: CelMatrix,
  cels: Map<string, TiledSurface>,
  settings: OnionSkinSettings
): Uint32Array | null {
  if (!settings.enabled || frames.length <= 1) return null;
  const activeFrame = frames[activeFrameIndex];
  if (!activeFrame) return null;

  const leafLayers = layers.filter((l) => l.type === 'layer' && l.visible);
  const bottomLeafId =
    settings.ignoreBottomLayer && leafLayers.length >= 2 ? leafLayers[0].id : null;

  const candidateFrames: Array<{ frameIndex: number; kind: 'prev' | 'next'; distance: number }> = [];

  for (let d = settings.prevCount; d >= 1; d--) {
    const idx = activeFrameIndex - d;
    if (idx >= 0) candidateFrames.push({ frameIndex: idx, kind: 'prev', distance: d });
  }
  for (let d = settings.nextCount; d >= 1; d--) {
    const idx = activeFrameIndex + d;
    if (idx < frames.length) candidateFrames.push({ frameIndex: idx, kind: 'next', distance: d });
  }

  if (candidateFrames.length === 0) return null;

  const out = new Uint32Array(width * height);
  const tempComp = new LayerCompositor(width, height);
  const baseAlphaScale = Math.max(0.08, Math.min(0.85, settings.opacity / 100));

  for (const cand of candidateFrames) {
    const targetFrame = frames[cand.frameIndex];
    if (!targetFrame) continue;

    // Filter out bottom background layer, explicit excluded layers, and linked cels unchanged from activeFrame
    const filteredLayers = layers.filter((l) => {
      if (l.type === 'group') return true;
      if (l.id === bottomLeafId || l.excludeOnionSkin) return false;
      const candCelId = celMatrix[l.id]?.[targetFrame.id];
      const activeCelId = celMatrix[l.id]?.[activeFrame.id];
      if (!candCelId || candCelId === activeCelId) return false;
      return true;
    });

    tempComp.markAllDirty();
    tempComp.compositeDirty(filteredLayers, (layerId) => {
      const cid = celMatrix[layerId]?.[targetFrame.id];
      return cid ? cels.get(cid) : undefined;
    });

    // Falloff by frame distance: distance 1 = 100%, distance 2 = 60%, distance 3 = 36%
    const falloff = cand.distance === 1 ? 1.0 : cand.distance === 2 ? 0.6 : 0.36;
    const frameAlphaFactor = baseAlphaScale * falloff;

    // Rose/Red tint for previous frames (#ff3b6b), Cyan/Sky tint for next frames (#2ce8f5)
    const tintR = cand.kind === 'prev' ? 255 : 44;
    const tintG = cand.kind === 'prev' ? 68 : 220;
    const tintB = cand.kind === 'prev' ? 108 : 255;

    const buf = tempComp.buffer32;
    for (let i = 0; i < buf.length; i++) {
      const px = buf[i];
      const rawA = (px >>> 24) & 0xff;
      if (rawA === 0) continue;

      const sa = Math.max(1, Math.round(rawA * frameAlphaFactor));
      let sr = px & 0xff;
      let sg = (px >>> 8) & 0xff;
      let sb = (px >>> 16) & 0xff;

      if (settings.tintMode === 'colored') {
        // Blend 68% tint color + 32% original pixel luminance/hue so shading details remain readable!
        sr = ((tintR * 174 + sr * 81) / 255) | 0;
        sg = ((tintG * 174 + sg * 81) / 255) | 0;
        sb = ((tintB * 174 + sb * 81) / 255) | 0;
      }

      const dst = out[i];
      const da = (dst >>> 24) & 0xff;
      if (da === 0) {
        out[i] = (((sa & 0xff) << 24) | (sb << 16) | (sg << 8) | sr) >>> 0;
      } else {
        const dr = dst & 0xff;
        const dg = (dst >>> 8) & 0xff;
        const db = (dst >>> 16) & 0xff;
        const invSa = 255 - sa;
        const outA = sa + (((da * invSa + 127) / 255) | 0);
        const outR = Math.min(255, ((sr * sa + (((dr * da * invSa) / 255) | 0)) / outA) | 0);
        const outG = Math.min(255, ((sg * sa + (((dg * da * invSa) / 255) | 0)) / outA) | 0);
        const outB = Math.min(255, ((sb * sa + (((db * da * invSa) / 255) | 0)) / outA) | 0);
        out[i] = (((outA & 0xff) << 24) | (outB << 16) | (outG << 8) | outR) >>> 0;
      }
    }
  }

  return out;
}
