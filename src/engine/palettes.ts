import { hexToPacked, packRGBA } from './color';

export interface PalettePreset {
  id: string;
  name: string;
  author: string;
  colors: number[];
}

function fromHexList(list: string[]): number[] {
  return list.map((h) => hexToPacked(h));
}

export const BUILTIN_PALETTES: PalettePreset[] = [
  {
    id: 'endesga-32',
    name: 'Endesga 32',
    author: 'ENDESGA',
    colors: fromHexList([
      '#be4a2f', '#d77643', '#ead4aa', '#e4a672', '#b86f50', '#733e39', '#3e2731', '#a22633',
      '#e43b44', '#f77622', '#feae34', '#fee761', '#63c74d', '#3e8948', '#265c42', '#193c3e',
      '#124e89', '#0099db', '#2ce8f5', '#ffffff', '#c0cbdc', '#8b9bb4', '#5a6988', '#3a4466',
      '#262b44', '#181425', '#ff0044', '#68386c', '#b55088', '#f6757a', '#e8b796', '#c28569',
    ]),
  },
  {
    id: 'sweetie-16',
    name: 'Sweetie 16',
    author: 'GrafxKid',
    colors: fromHexList([
      '#1a1c2c', '#5d275d', '#b13e53', '#ef7d57', '#ffcd75', '#a7f070', '#38b764', '#257179',
      '#29366f', '#3b5dc9', '#41a6f6', '#73eff7', '#f4f4f4', '#94b0c2', '#566c86', '#333c57',
    ]),
  },
  {
    id: 'pico-8',
    name: 'PICO-8',
    author: 'Lexaloffle',
    colors: fromHexList([
      '#000000', '#1d2b53', '#7e2553', '#008751', '#ab5236', '#5f574f', '#c2c3c7', '#fff1e8',
      '#ff004d', '#ffa300', '#ffec27', '#00e436', '#29adff', '#83769c', '#ff77a8', '#ffccaa',
    ]),
  },
  {
    id: 'apollo',
    name: 'Apollo 42',
    author: 'AdamCYounis',
    colors: fromHexList([
      '#172038', '#253a5e', '#3c5e8b', '#4f8fba', '#73bed3', '#a4dddb',
      '#19332d', '#25562e', '#468232', '#75a743', '#a8ca58', '#d0da91',
      '#4d2b32', '#7a4841', '#ad7757', '#c09473', '#d7b594', '#e7d5b3',
      '#341c27', '#602c2c', '#884b2b', '#be772b', '#de9e41', '#e8c170',
      '#241527', '#411d31', '#752438', '#a53030', '#cf573c', '#da863e',
      '#1e1d39', '#402751', '#7a367b', '#a23e8c', '#c65197', '#df84a5',
      '#090a14', '#10141f', '#151d28', '#202e37', '#394a50', '#577277',
      '#819796', '#a8b5b2', '#c7cfcc', '#ebede9',
    ]),
  },
  {
    id: 'resurrect-64',
    name: 'Resurrect 64',
    author: 'Kerrie Lake',
    colors: fromHexList([
      '#2e222f', '#3e3546', '#625565', '#966c6c', '#ab947a', '#694f62', '#7f708a', '#9babb2',
      '#c7dcd0', '#ffffff', '#6e2727', '#b33831', '#ea4f36', '#f57d4a', '#ae2334', '#e83b3b',
      '#fb6b1d', '#f79617', '#f9c22b', '#7a3045', '#9e4539', '#cd683d', '#e6904e', '#fbb954',
      '#4c3e24', '#676633', '#a2a947', '#d5e04b', '#fbff86', '#165a4c', '#239063', '#1ebc73',
      '#91db69', '#cddf6c', '#313638', '#374e4a', '#547e64', '#92a984', '#b2ba90', '#0b5e65',
      '#0b8a8f', '#0eaf9b', '#30e1b9', '#8ff8e2', '#323353', '#484a77', '#4d65b4', '#4d9be6',
      '#8fd3ff', '#45293f', '#6b3e75', '#905ea9', '#a884f3', '#eaaded', '#753c54', '#a24b6f',
      '#cf657f', '#ed8099', '#831c5d', '#c32454', '#f04f78', '#f68181', '#fca790', '#fdcbb0',
    ]),
  },
  {
    id: 'gameboy-dmg',
    name: 'GameBoy DMG',
    author: 'Nintendo Classic',
    colors: fromHexList(['#0f380f', '#306230', '#8bac0f', '#9bbc0f']),
  },
];

/**
 * Parses .hex or .gpl text files into an array of packed 32-bit colors.
 */
export function parsePaletteText(content: string): number[] {
  const colors: number[] = [];
  const seen = new Set<number>();
  const lines = content.split(/\r?\n/);

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('//') || line.startsWith('GIMP')) continue;

    // Match 6-digit hex (with or without leading #)
    const hexMatch = line.match(/^#?([0-9a-fA-F]{6})\b/);
    if (hexMatch) {
      const c = hexToPacked(hexMatch[1]);
      if (!seen.has(c)) {
        seen.add(c);
        colors.push(c);
      }
      continue;
    }

    // Match GPL RGB format: "R G B Name"
    const rgbMatch = line.match(/^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})\b/);
    if (rgbMatch) {
      const r = Math.min(255, parseInt(rgbMatch[1], 10));
      const g = Math.min(255, parseInt(rgbMatch[2], 10));
      const b = Math.min(255, parseInt(rgbMatch[3], 10));
      const c = packRGBA(r, g, b, 255);
      if (!seen.has(c)) {
        seen.add(c);
        colors.push(c);
      }
    }
  }

  return colors;
}

/**
 * Extracts up to maxColors unique opaque colors from an ImageData buffer.
 */
export function extractPaletteFromImageData(data: Uint8ClampedArray, maxColors = 128): number[] {
  const freq = new Map<number, number>();
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 32) continue;
    const c = packRGBA(data[i], data[i + 1], data[i + 2], 255);
    freq.set(c, (freq.get(c) ?? 0) + 1);
  }

  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxColors)
    .map((entry) => entry[0]);
}
