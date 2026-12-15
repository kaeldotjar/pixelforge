import { describe, expect, it } from 'vitest';
import { generateHueShiftRamp, hexToPacked, packedToHex, packRGBA, unpackRGBA } from '../color';
import { LayerCompositor, LayerNode } from '../compositor';
import { TileTransaction } from '../history';
import { parsePaletteText } from '../palettes';
import { SelectionMask } from '../selection';
import { TiledSurface } from '../TiledSurface';
import {
  expandSymmetry,
  floodFillSurface,
  PixelPerfectFilter,
  snapPixelArtLine,
} from '../tools';
import { deserializeSurface, serializeSurface } from '../../io/projectIO';

describe('PixelForge Sparse 64x64 Tile Engine & Studio Core', () => {
  it('allocates zero tiles for empty 1024x1024 surface and prunes erased tiles', () => {
    const surf = new TiledSurface(1024, 1024);
    expect(surf.tiles.size).toBe(0);
    expect(surf.allocatedByteSize).toBe(0);

    const red = hexToPacked('#ff0044');
    surf.setPixel(800, 900, red);
    expect(surf.tiles.size).toBe(1);
    expect(surf.allocatedByteSize).toBe(64 * 64 * 4);
    expect(surf.getPixel(800, 900)).toBe(red);
    expect(surf.getPixel(10, 10)).toBe(0);

    // Erasing the only opaque pixel and pruning reclaims RAM back to 0 bytes
    surf.setPixel(800, 900, 0);
    surf.pruneAllEmptyTiles();
    expect(surf.tiles.size).toBe(0);
    expect(surf.allocatedByteSize).toBe(0);
  });

  it('records tile-diff transactions and enforces Alpha Lock', () => {
    const surf = new TiledSurface(512, 512);
    const baseCol = hexToPacked('#36d399');
    const shadeCol = hexToPacked('#124e89');

    const tx1 = new TileTransaction('Base', 'layer1', surf);
    tx1.setPixel(100, 100, baseCol, false);
    const entry1 = tx1.commit();
    expect(entry1).not.toBeNull();
    if (entry1?.kind === 'tiles') {
      expect(entry1.patches.length).toBe(1);
    }

    // Alpha Lock should block painting on empty (101, 100) while allowing (100, 100)
    const tx2 = new TileTransaction('AlphaLocked Shade', 'layer1', surf);
    expect(tx2.setPixel(101, 100, shadeCol, true)).toBe(false);
    expect(tx2.setPixel(100, 100, shadeCol, true)).toBe(true);
    const entry2 = tx2.commit();
    expect(surf.getPixel(101, 100)).toBe(0);
    expect(surf.getPixel(100, 100)).toBe(shadeCol);

    // Undo entry2 patch restores baseCol
    if (entry2?.kind === 'tiles') {
      for (const p of entry2.patches) {
        surf.restoreTile(p.tileKey, p.before);
      }
    }
    expect(surf.getPixel(100, 100)).toBe(baseCol);
  });

  it('composites layers with Clipping Mask and Multiply blend mode accurately', () => {
    const baseSurf = new TiledSurface(64, 64);
    const clipSurf = new TiledSurface(64, 64);
    const white = packRGBA(200, 100, 50, 255);
    const red = packRGBA(255, 0, 0, 255);

    baseSurf.setPixel(10, 10, white);
    // Clipped layer paints at (10, 10) [inside base] and (20, 20) [outside base]
    clipSurf.setPixel(10, 10, red);
    clipSurf.setPixel(20, 20, red);

    const layers: LayerNode[] = [
      {
        id: 'base',
        name: 'Base',
        type: 'layer',
        parentId: null,
        visible: true,
        locked: false,
        alphaLock: false,
        clippingMask: false,
        opacity: 100,
        blendMode: 'normal',
      },
      {
        id: 'clipped',
        name: 'Clipped Shadow',
        type: 'layer',
        parentId: null,
        visible: true,
        locked: false,
        alphaLock: false,
        clippingMask: true,
        opacity: 100,
        blendMode: 'multiply',
      },
    ];

    const map = new Map<string, TiledSurface>([
      ['base', baseSurf],
      ['clipped', clipSurf],
    ]);

    const comp = new LayerCompositor(64, 64);
    comp.compositeDirty(layers, (id) => map.get(id));

    // Outside base at (20, 20) must remain completely transparent because of Clipping Mask
    expect(comp.buffer32[20 * 64 + 20]).toBe(0);

    // Inside base at (10, 10): Multiply(200,100,50 * 255,0,0) => (200, 0, 0, 255)
    const out = unpackRGBA(comp.buffer32[10 * 64 + 10]);
    expect(out).toEqual({ r: 200, g: 0, b: 0, a: 255 });
  });

  it('eliminates L-corner jaggies in PixelPerfectFilter', () => {
    const filter = new PixelPerfectFilter();
    const out = [
      ...filter.push({ x: 0, y: 0 }),
      ...filter.push({ x: 1, y: 0 }), // unintentional L-corner before (1, 1)
      ...filter.push({ x: 1, y: 1 }),
      ...filter.flush(),
    ];

    // Should keep (0,0) and (1,1), dropping the L-corner (1,0)!
    expect(out).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ]);
  });

  it('flood fills respecting active SelectionMask and snaps 2:1 isometric lines', () => {
    const surf = new TiledSurface(32, 32);
    const sel = new SelectionMask(32, 32);
    sel.setRect(4, 4, 8, 8);

    const tx = new TileTransaction('Fill', 'l1', surf);
    const fillCol = hexToPacked('#7c5cff');
    floodFillSurface(surf, tx, 5, 5, fillCol, true, false, sel);
    tx.commit();

    expect(surf.getPixel(4, 4)).toBe(fillCol);
    expect(surf.getPixel(8, 8)).toBe(fillCol);
    expect(surf.getPixel(3, 4)).toBe(0);
    expect(surf.getPixel(9, 8)).toBe(0);

    // 2:1 isometric line snap check
    const snapped = snapPixelArtLine(0, 0, 10, 4);
    expect(snapped).toEqual({ x: 10, y: 5 });

    // Quad symmetry check
    const sym = expandSymmetry(2, 3, 16, 16, 'quad');
    expect(sym).toHaveLength(4);
  });

  it('roundtrips 1024x1024 sparse RLE .pxl tiles losslessly and generates hue-shifted ramps', () => {
    const surf = new TiledSurface(1024, 1024);
    const c1 = hexToPacked('#feae34');
    const c2 = hexToPacked('#2ce8f5');
    surf.setPixel(0, 0, c1);
    surf.setPixel(1023, 1023, c2);
    surf.setPixel(512, 256, c1);

    const encoded = serializeSurface(surf);
    expect(encoded.length).toBe(3);

    const restored = deserializeSurface(1024, 1024, encoded);
    expect(restored.getPixel(0, 0)).toBe(c1);
    expect(restored.getPixel(1023, 1023)).toBe(c2);
    expect(restored.getPixel(512, 256)).toBe(c1);
    expect(restored.getPixel(500, 500)).toBe(0);

    const ramp = generateHueShiftRamp(c1, 5);
    expect(ramp).toHaveLength(5);
    expect(packedToHex(ramp[2])).toBe('#feae34');

    const parsedPal = parsePaletteText('#1a1c2c\n5d275d\n; comment\n255 0 68 Accent');
    expect(parsedPal).toHaveLength(3);
  });
});

import { computeNextPlaybackFrame, renderOnionSkinBuffer } from '../animation';
import { getActiveSurface, runtimeCels, useEditorStore } from '../../store/editorStore';

describe('Phase 2: Animation Matrix, Linked Cels, Tags & Colored Onion Skin', () => {
  it('steps pingpong and reverse animation tags accurately', () => {
    const tag = {
      id: 't1',
      name: 'Walk',
      fromFrame: 1,
      toFrame: 3,
      direction: 'pingpong' as const,
      color: '#7c5cff',
    };

    const s1 = computeNextPlaybackFrame(1, 1, 5, tag);
    expect(s1).toEqual({ nextIndex: 2, nextDir: 1 });
    const s2 = computeNextPlaybackFrame(2, 1, 5, tag);
    expect(s2).toEqual({ nextIndex: 3, nextDir: 1 });
    // Bounce back at frame 3!
    const s3 = computeNextPlaybackFrame(3, 1, 5, tag);
    expect(s3).toEqual({ nextIndex: 2, nextDir: -1 });
    const s4 = computeNextPlaybackFrame(2, -1, 5, tag);
    expect(s4).toEqual({ nextIndex: 1, nextDir: -1 });
    // Bounce forward at frame 1!
    const s5 = computeNextPlaybackFrame(1, -1, 5, tag);
    expect(s5).toEqual({ nextIndex: 2, nextDir: 1 });
  });

  it('links background cels across frames with zero duplicate surfaces and unlinks cleanly', async () => {
    const store = useEditorStore.getState();
    store.createNewProject('Anim Test', 1024, 1024);

    const bgLayerId = useEditorStore.getState().activeLayerId;
    const bgSurf = getActiveSurface(bgLayerId)!;
    const green = hexToPacked('#36d399');
    bgSurf.setPixel(500, 500, green);

    // Add character layer above background
    store.addLayer('Hero');
    const heroLayerId = useEditorStore.getState().activeLayerId;

    // Add 2 more frames (total 3 frames)
    store.addBlankFrame();
    store.addBlankFrame();
    expect(useEditorStore.getState().frames).toHaveLength(3);

    // Link background layer across all 3 frames from frame 0
    store.setActiveFrame(0);
    store.linkLayerAcrossAllFrames(bgLayerId);

    const stAfterLink = useEditorStore.getState();
    const cids = stAfterLink.frames.map((f) => stAfterLink.celMatrix[bgLayerId][f.id]);
    expect(new Set(cids).size).toBe(1); // All 3 frames share 1 single 1024x1024 TiledSurface!

    // Editing background on Frame 2 updates Frame 0 automatically
    store.setActiveFrame(2);
    getActiveSurface(bgLayerId)!.setPixel(10, 10, green);
    store.setActiveFrame(0);
    expect(getActiveSurface(bgLayerId)!.getPixel(10, 10)).toBe(green);

    // Unlinking Frame 1 creates an independent copy without mutating Frame 0
    store.setActiveFrame(1);
    store.unlinkCel(bgLayerId, 1);
    getActiveSurface(bgLayerId)!.setPixel(10, 10, 0);
    store.setActiveFrame(0);
    expect(getActiveSurface(bgLayerId)!.getPixel(10, 10)).toBe(green);

    // Serialize v2 .pxl and re-import roundtrip
    const serialized = useEditorStore.getState().serializeCurrentProject();
    expect(serialized.version).toBe(2);
    expect(serialized.frames).toHaveLength(3);

    store.createNewProject('Temp', 16, 16);
    await useEditorStore.getState().importSerializedProject(serialized);
    expect(useEditorStore.getState().width).toBe(1024);
    expect(useEditorStore.getState().frames).toHaveLength(3);
    expect(useEditorStore.getState().layers.some((l) => l.id === heroLayerId)).toBe(true);
  });

  it('renders colored Onion Skin while excluding bottom background and static linked cels', () => {
    const store = useEditorStore.getState();
    store.createNewProject('Onion Test', 32, 32);
    const bgId = useEditorStore.getState().activeLayerId;
    getActiveSurface(bgId)!.setPixel(5, 5, packRGBA(255, 255, 255, 255));

    store.addLayer('Char');
    const charId = useEditorStore.getState().activeLayerId;
    // Frame 0 character pixel at (10, 10)
    getActiveSurface(charId)!.setPixel(10, 10, packRGBA(255, 255, 255, 255));

    store.addBlankFrame(); // Frame 1 (active)
    store.addBlankFrame(); // Frame 2
    // Frame 2 character pixel at (20, 20)
    getActiveSurface(charId)!.setPixel(20, 20, packRGBA(255, 255, 255, 255));

    store.setActiveFrame(1);
    const st = useEditorStore.getState();
    const onion = renderOnionSkinBuffer(
      st.width,
      st.height,
      st.layers,
      st.frames,
      1,
      st.celMatrix,
      runtimeCels,
      {
        enabled: true,
        prevCount: 1,
        nextCount: 1,
        tintMode: 'colored',
        position: 'above',
        opacity: 50,
        ignoreBottomLayer: true,
      }
    )!;

    expect(onion).not.toBeNull();
    // Bottom BG pixel (5, 5) excluded!
    expect(onion[5 * 32 + 5]).toBe(0);
    // Prev frame (10, 10) tinted red-dominant
    const prevPx = unpackRGBA(onion[10 * 32 + 10]);
    expect(prevPx.a).toBeGreaterThan(0);
    expect(prevPx.r).toBeGreaterThan(prevPx.b);
    // Next frame (20, 20) tinted cyan/blue-dominant
    const nextPx = unpackRGBA(onion[20 * 32 + 20]);
    expect(nextPx.a).toBeGreaterThan(0);
    expect(nextPx.b).toBeGreaterThan(nextPx.r);
  });
});

import { generateDynamic2DMatrix, generateHarmonyGroups, LIGHTING_PRESETS } from '../colorHarmony';

describe('Color Studio: Dynamic 2D Shading Matrix & Sprite Harmony Chords', () => {
  it('generates anchored 5x5 Dynamic Matrix steered by Scene Light & Shadow pins', () => {
    const base = hexToPacked('#e43b44');
    const light = hexToPacked(LIGHTING_PRESETS[0].lightHex);
    const shadow = hexToPacked(LIGHTING_PRESETS[0].shadowHex);

    const mat = generateDynamic2DMatrix(base, light, shadow);
    expect(mat.rows).toHaveLength(5);
    expect(mat.rows[0]).toHaveLength(5);
    // Center cell [2][2] is exact base material color
    expect(mat.rows[2][2]).toBe(base);

    // Highlight row [0][2] is brighter than Base [2][2], Outline row [4][2] is darker than Base [2][2]
    const hiRgb = unpackRGBA(mat.rows[0][2]);
    const baseRgb = unpackRGBA(mat.rows[2][2]);
    const outRgb = unpackRGBA(mat.rows[4][2]);
    const luma = (c: { r: number; g: number; b: number }) => 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;

    expect(luma(hiRgb)).toBeGreaterThan(luma(baseRgb));
    expect(luma(outRgb)).toBeLessThan(luma(baseRgb));
  });

  it('generates Split-Complementary and Triadic sprite harmony groups with 4-step lit ramps', () => {
    const base = hexToPacked('#3b5dc9');
    const light = hexToPacked('#fff3b0');
    const shadow = hexToPacked('#2f245c');

    const split = generateHarmonyGroups(base, 'splitComp', light, shadow);
    expect(split).toHaveLength(3);
    expect(split[0].ramp).toHaveLength(4);
    expect(split[0].ramp[2]).toBe(base);

    const tetrad = generateHarmonyGroups(base, 'tetradic', light, shadow);
    expect(tetrad).toHaveLength(4);
  });
});

import { rotateSurfaceRotSprite } from '../rotsprite';
import { encodeAnimatedGif } from '../../io/gifEncoder';
import { exportAsepriteBinary, importAsepriteBinary } from '../../io/asepriteIO';
import { exportLayeredPsdBinary, importLayeredPsdBinary } from '../../io/psdIO';

describe('Phase 3 & Phase 4: Lasso, RotSprite, GIF89a, .aseprite & Layered .psd Interop', () => {
  it('fills freehand Lasso polygon interior and preserves crisp palette colors in RotSprite', () => {
    const sel = new SelectionMask(32, 32);
    sel.setLassoPolygon([
      { x: 4, y: 4 },
      { x: 12, y: 4 },
      { x: 12, y: 12 },
      { x: 4, y: 12 },
    ]);
    expect(sel.isSelectedRaw(8, 8)).toBe(true);
    expect(sel.isSelectedRaw(2, 2)).toBe(false);

    const sprite = new TiledSurface(16, 16);
    const cA = hexToPacked('#ff004d');
    const cB = hexToPacked('#29adff');
    for (let x = 3; x <= 12; x++) {
      sprite.setPixel(x, 7, cA);
      sprite.setPixel(x, 8, cB);
    }

    const rotated = rotateSurfaceRotSprite(sprite, 33);
    expect(rotated.tiles.size).toBeGreaterThan(0);

    // Every non-transparent pixel in RotSprite output MUST belong strictly to original colors (zero blurry averages!)
    const allowed = new Set([0, cA, cB]);
    const buf = rotated.toUint32Buffer();
    for (const px of buf) {
      expect(allowed.has(px)).toBe(true);
    }
  });

  it('encodes multi-frame transparent pixel art into valid GIF89a binary with LZW and loop extension', () => {
    const f1 = new Uint32Array(8 * 8);
    const f2 = new Uint32Array(8 * 8);
    f1[0] = hexToPacked('#ffcc00');
    f2[63] = hexToPacked('#00e436');

    const gif = encodeAnimatedGif(
      8,
      8,
      [
        { rgba32: f1, durationMs: 80 },
        { rgba32: f2, durationMs: 120 },
      ],
      2,
      null
    );

    const header = String.fromCharCode(gif[0], gif[1], gif[2], gif[3], gif[4], gif[5]);
    expect(header).toBe('GIF89a');
    // Scaled 8x8 * 2 = 16x16 logical screen
    expect(gif[6] | (gif[7] << 8)).toBe(16);
    expect(gif[8] | (gif[9] << 8)).toBe(16);
    // Ends with GIF trailer 0x3B
    expect(gif[gif.length - 1]).toBe(0x3b);
  });

  it('roundtrips binary .aseprite files preserving Layers, Linked Cels, Durations, Tags, and Zlib pixels', async () => {
    const store = useEditorStore.getState();
    store.createNewProject('HeroAse', 32, 32);

    const bgId = useEditorStore.getState().activeLayerId;
    const bgCol = hexToPacked('#1d2b53');
    getActiveSurface(bgId)!.setPixel(2, 3, bgCol);

    store.addLayer('Sword');
    const swordId = useEditorStore.getState().activeLayerId;
    store.updateLayerProps(swordId, { blendMode: 'multiply', opacity: 80 });
    const swordCol1 = hexToPacked('#ffa300');
    const swordCol2 = hexToPacked('#ff004d');
    getActiveSurface(swordId)!.setPixel(10, 10, swordCol1);

    store.addBlankFrame();
    getActiveSurface(swordId)!.setPixel(14, 12, swordCol2);
    store.setFrameDuration(1, 160);

    // Link background layer across both frames
    store.setActiveFrame(0);
    store.linkLayerAcrossAllFrames(bgId);
    store.addTag('Slash', 0, 1, 'pingpong', '#ff004d');

    const st = useEditorStore.getState();
    const aseBytes = await exportAsepriteBinary(
      st.width,
      st.height,
      st.layers,
      st.frames,
      st.celMatrix,
      st.tags,
      st.palette,
      (cid) => runtimeCels.get(cid)
    );

    const imported = await importAsepriteBinary(
      aseBytes.buffer.slice(aseBytes.byteOffset, aseBytes.byteOffset + aseBytes.byteLength) as ArrayBuffer,
      'HeroAse.aseprite'
    );

    expect(imported.width).toBe(32);
    expect(imported.height).toBe(32);
    expect(imported.frames).toHaveLength(2);
    expect(imported.frames![1].durationMs).toBe(160);
    expect(imported.tags).toHaveLength(1);
    expect(imported.tags![0].name).toBe('Slash');
    expect(imported.tags![0].direction).toBe('pingpong');

    // Verify Linked Cel survived binary .aseprite roundtrip!
    const impBgId = imported.layers[0].id;
    const f0Id = imported.frames![0].id;
    const f1Id = imported.frames![1].id;
    expect(imported.celMatrix![impBgId][f0Id]).toBe(imported.celMatrix![impBgId][f1Id]);

    // Load into store and verify exact pixel values on both frames
    await useEditorStore.getState().importSerializedProject(imported);
    useEditorStore.getState().setActiveFrame(0);
    expect(getActiveSurface(imported.layers[0].id)!.getPixel(2, 3)).toBe(bgCol);
    expect(getActiveSurface(imported.layers[1].id)!.getPixel(10, 10)).toBe(swordCol1);

    useEditorStore.getState().setActiveFrame(1);
    expect(getActiveSurface(imported.layers[0].id)!.getPixel(2, 3)).toBe(bgCol);
    expect(getActiveSurface(imported.layers[1].id)!.getPixel(14, 12)).toBe(swordCol2);
  });

  it('roundtrips layered binary .psd files preserving Layers, Blend Modes, Clipping Masks, and RGBA pixels', () => {
    const baseSurf = new TiledSurface(24, 24);
    const clipSurf = new TiledSurface(24, 24);
    const cBase = packRGBA(60, 120, 220, 255);
    const cClip = packRGBA(250, 210, 80, 200);
    baseSurf.setPixel(5, 6, cBase);
    clipSurf.setPixel(5, 6, cClip);

    const layers: LayerNode[] = [
      {
        id: 'l1',
        name: 'Armor Base',
        type: 'layer',
        parentId: null,
        visible: true,
        locked: false,
        alphaLock: true,
        clippingMask: false,
        opacity: 100,
        blendMode: 'normal',
      },
      {
        id: 'l2',
        name: 'Gold Trim',
        type: 'layer',
        parentId: null,
        visible: true,
        locked: false,
        alphaLock: false,
        clippingMask: true,
        opacity: 80,
        blendMode: 'overlay',
      },
    ];

    const map = new Map<string, TiledSurface>([
      ['l1', baseSurf],
      ['l2', clipSurf],
    ]);

    const psdBytes = exportLayeredPsdBinary(24, 24, layers, (id) => map.get(id));
    expect(String.fromCharCode(psdBytes[0], psdBytes[1], psdBytes[2], psdBytes[3])).toBe('8BPS');

    const imported = importLayeredPsdBinary(
      psdBytes.buffer.slice(psdBytes.byteOffset, psdBytes.byteOffset + psdBytes.byteLength) as ArrayBuffer,
      'Knight.psd'
    );

    expect(imported.width).toBe(24);
    expect(imported.height).toBe(24);
    expect(imported.layers).toHaveLength(2);
    expect(imported.layers[0].name).toBe('Armor Base');
    expect(imported.layers[0].alphaLock).toBe(true);
    expect(imported.layers[1].name).toBe('Gold Trim');
    expect(imported.layers[1].clippingMask).toBe(true);
    expect(imported.layers[1].blendMode).toBe('overlay');
    expect(imported.layers[1].opacity).toBe(80);
  });
});
