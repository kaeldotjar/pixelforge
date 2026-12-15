import { hsvToRgb, packRGBA, rgbToHsv, unpackRGBA } from './color';

export type HarmonyMode =
  | 'splitComp'
  | 'triadic'
  | 'analogous'
  | 'complementary'
  | 'tetradic';

export interface HarmonyGroup {
  role: string;
  hue: number;
  baseColor: number;
  ramp: number[]; // [Deep/Outline, Shadow, Base, Highlight]
}

export const HARMONY_MODES: { id: HarmonyMode; label: string; desc: string }[] = [
  {
    id: 'splitComp',
    label: 'Split-Comp',
    desc: 'Base + two vibrant counter-accents (±150°) — ideal for character sprites',
  },
  {
    id: 'triadic',
    label: 'Triadic',
    desc: 'Three balanced 120° pillars (Primary, Secondary, Accent)',
  },
  {
    id: 'analogous',
    label: 'Analogous',
    desc: 'Neighboring hues (±28°) for cohesive natural materials & environments',
  },
  {
    id: 'complementary',
    label: 'Complement',
    desc: 'Direct 180° opposition for maximum focal contrast & VFX',
  },
  {
    id: 'tetradic',
    label: 'Tetradic',
    desc: 'Four-corner chord for full scenes (Hero, Bg, Light, Accent)',
  },
];

export const LIGHTING_PRESETS: {
  id: string;
  name: string;
  lightHex: string;
  shadowHex: string;
}[] = [
  { id: 'daylight', name: 'Daylight Sky', lightHex: '#fff3b0', shadowHex: '#2f245c' },
  { id: 'torch', name: 'Dungeon Torch', lightHex: '#ffb347', shadowHex: '#2b133d' },
  { id: 'moonlight', name: 'Cyan Moonlight', lightHex: '#7ef9ff', shadowHex: '#18204a' },
  { id: 'forest', name: 'Forest Canopy', lightHex: '#e9ff85', shadowHex: '#153b38' },
  { id: 'sunset', name: 'Crimson Sunset', lightHex: '#ffd166', shadowHex: '#4a153b' },
];

function shortestHueDelta(fromHue: number, toHue: number): number {
  return ((toHue - fromHue + 540) % 360) - 180;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Computes a single shaded/lit pixel-art color from a base HSV color steered toward
 * a global Scene Light pin (for t > 0) or Scene Shadow pin (for t < 0).
 *
 * @param t -1.0 (deepest outline/shadow) .. 0.0 (base) .. +1.0 (brightest highlight)
 * @param satOffset -1.0 (muted/ambient) .. 0.0 (normal) .. +1.0 (hyper-vibrant)
 */
export function computeDynamicShade(
  basePacked: number,
  lightPinPacked: number,
  shadowPinPacked: number,
  t: number,
  satOffset = 0
): number {
  const baseRgb = unpackRGBA(basePacked);
  const base = rgbToHsv(baseRgb.r, baseRgb.g, baseRgb.b);

  const lightRgb = unpackRGBA(lightPinPacked);
  const light = rgbToHsv(lightRgb.r, lightRgb.g, lightRgb.b);

  const shadowRgb = unpackRGBA(shadowPinPacked);
  const shadow = rgbToHsv(shadowRgb.r, shadowRgb.g, shadowRgb.b);

  const absT = Math.abs(t);
  const targetPin = t < 0 ? shadow : light;

  // Hue shifting: stronger pull toward shadow/light hue as t approaches ±1
  const pullStrength = t < 0 ? 0.42 * absT : 0.35 * absT;
  // If base color is near-grayscale (s < 8), adopt the pin's hue more directly for colored outlines/highlights
  const effectiveBaseHue = base.s < 6 ? targetPin.h : base.h;
  const dHue = shortestHueDelta(effectiveBaseHue, targetPin.h) * pullStrength;
  const h = (effectiveBaseHue + dHue + 360) % 360;

  // Value curve: keep clean separation between steps so pixel clusters read distinctly
  let v = base.v;
  if (t < 0) {
    const floorV = Math.max(8, shadow.v * 0.45);
    v = base.v - (base.v - floorV) * Math.pow(absT, 0.88);
  } else if (t > 0) {
    const ceilV = Math.min(99, Math.max(base.v + 12, light.v));
    v = base.v + (ceilV - base.v) * Math.pow(absT, 0.85);
  }

  // Saturation bell-curve: pixel art shadows gain richness mid-way, highlights desaturate slightly at peak brightness
  let s = base.s;
  if (t < 0) {
    const shadowSatBoost = 16 * Math.sin(absT * Math.PI * 0.75) + (shadow.s - base.s) * 0.22 * absT;
    s = base.s + shadowSatBoost;
  } else if (t > 0) {
    const lightSatShift = -22 * Math.pow(absT, 1.15) + (light.s - base.s) * 0.15 * absT;
    s = base.s + lightSatShift;
  }

  // Apply horizontal axis (Muted <-> Vibrant) from Dynamic 2D Pad
  s = clamp(s + satOffset * 28, 3, 98);
  v = clamp(v - satOffset * 3, 6, 99);

  const out = hsvToRgb(h, s, v);
  return packRGBA(out.r, out.g, out.b, 255);
}

/**
 * Builds a 5x5 2D Dynamic Color Picker Grid (Toolbox style):
 * Rows (0..4): Highlight (+0.85), Lit (+0.42), Base (0), Shadow (-0.45), Deep Outline (-0.85)
 * Cols (0..4): Muted (-0.85), Soft (-0.42), Balanced (0), Vivid (+0.42), Hyper (+0.85)
 */
export function generateDynamic2DMatrix(
  basePacked: number,
  lightPinPacked: number,
  shadowPinPacked: number
): { rowLabels: string[]; rows: number[][] } {
  const rowT = [0.85, 0.42, 0, -0.45, -0.85];
  const rowLabels = ['Hi', 'Lit', 'Base', 'Shd', 'Out'];
  const colSat = [-0.85, -0.42, 0, 0.42, 0.85];

  const rows = rowT.map((t) =>
    colSat.map((sOff) => {
      if (t === 0 && sOff === 0) return basePacked;
      return computeDynamicShade(basePacked, lightPinPacked, shadowPinPacked, t, sOff);
    })
  );

  return { rowLabels, rows };
}

/**
 * Generates cohesive Sprite Harmony Groups (each with its own 4-step scene-lit pixel ramp).
 */
export function generateHarmonyGroups(
  basePacked: number,
  mode: HarmonyMode,
  lightPinPacked: number,
  shadowPinPacked: number
): HarmonyGroup[] {
  const { r, g, b } = unpackRGBA(basePacked);
  const baseHsv = rgbToHsv(r, g, b);
  const effectiveSat = Math.max(24, baseHsv.s);
  const effectiveVal = clamp(baseHsv.v, 32, 88);

  const specs: Array<{ role: string; offset: number; satScale: number; valOffset: number }> =
    mode === 'complementary'
      ? [
          { role: 'Primary', offset: 0, satScale: 1, valOffset: 0 },
          { role: 'Accent', offset: 180, satScale: 0.95, valOffset: 4 },
        ]
      : mode === 'splitComp'
        ? [
            { role: 'Primary', offset: 0, satScale: 1, valOffset: 0 },
            { role: 'Secondary', offset: 150, satScale: 0.88, valOffset: -4 },
            { role: 'Accent', offset: -150, satScale: 0.96, valOffset: 6 },
          ]
        : mode === 'triadic'
          ? [
              { role: 'Primary', offset: 0, satScale: 1, valOffset: 0 },
              { role: 'Secondary', offset: 120, satScale: 0.85, valOffset: -4 },
              { role: 'Accent', offset: -120, satScale: 0.95, valOffset: 5 },
            ]
          : mode === 'analogous'
            ? [
                { role: 'Cool Neighbor', offset: -28, satScale: 0.92, valOffset: -5 },
                { role: 'Core Base', offset: 0, satScale: 1, valOffset: 0 },
                { role: 'Warm Neighbor', offset: 28, satScale: 0.94, valOffset: 5 },
              ]
            : [
                { role: 'Primary', offset: 0, satScale: 1, valOffset: 0 },
                { role: 'Support', offset: 90, satScale: 0.82, valOffset: -6 },
                { role: 'Contrast', offset: 180, satScale: 0.92, valOffset: 4 },
                { role: 'Highlight Accent', offset: -90, satScale: 0.9, valOffset: 6 },
              ];

  return specs.map((sp, idx) => {
    const hue = (baseHsv.h + sp.offset + 360) % 360;
    const colRgb =
      idx === 0 && sp.offset === 0
        ? { r, g, b }
        : hsvToRgb(
            hue,
            clamp(effectiveSat * sp.satScale, 12, 96),
            clamp(effectiveVal + sp.valOffset, 22, 94)
          );
    const groupBase = packRGBA(colRgb.r, colRgb.g, colRgb.b, 255);

    const ramp = [
      computeDynamicShade(groupBase, lightPinPacked, shadowPinPacked, -0.82, -0.1), // Outline / Deep
      computeDynamicShade(groupBase, lightPinPacked, shadowPinPacked, -0.42, 0.08), // Core Shadow
      groupBase, // Base Midtone
      computeDynamicShade(groupBase, lightPinPacked, shadowPinPacked, 0.65, -0.12), // Lit Highlight
    ];

    return {
      role: sp.role,
      hue,
      baseColor: groupBase,
      ramp,
    };
  });
}
