import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Compass,
  Crosshair,
  Grid,
  Moon,
  Palette as PaletteIcon,
  Plus,
  Replace,
  Sparkles,
  Sun,
  Upload,
} from 'lucide-react';
import {
  generateHueShiftRamp,
  hexToPacked,
  hsvToRgb,
  packedToCss,
  packedToHex,
  packRGBA,
  rgbToHsv,
  unpackRGBA,
} from '../engine/color';
import {
  generateDynamic2DMatrix,
  generateHarmonyGroups,
  HARMONY_MODES,
  HarmonyMode,
  LIGHTING_PRESETS,
} from '../engine/colorHarmony';
import {
  BUILTIN_PALETTES,
  extractPaletteFromImageData,
  parsePaletteText,
} from '../engine/palettes';
import { useEditorStore } from '../store/editorStore';

type ColorStudioTab = 'picker' | 'dynamic' | 'harmony';

export const ColorPalettePanel: React.FC = () => {
  const primaryColor = useEditorStore((s) => s.primaryColor);
  const secondaryColor = useEditorStore((s) => s.secondaryColor);
  const palette = useEditorStore((s) => s.palette);
  const activePaletteName = useEditorStore((s) => s.activePaletteName);
  const recentColors = useEditorStore((s) => s.recentColors);

  const setPrimaryColor = useEditorStore((s) => s.setPrimaryColor);
  const swapColors = useEditorStore((s) => s.swapColors);
  const loadPalettePreset = useEditorStore((s) => s.loadPalettePreset);
  const setCustomPalette = useEditorStore((s) => s.setCustomPalette);
  const addColorToPalette = useEditorStore((s) => s.addColorToPalette);
  const removePaletteColorAt = useEditorStore((s) => s.removePaletteColorAt);
  const replaceColorInLayer = useEditorStore((s) => s.replaceColorInLayer);
  const showToast = useEditorStore((s) => s.showToast);

  const [studioTab, setStudioTab] = useState<ColorStudioTab>('dynamic');

  // Anchor color for Dynamic 2D Matrix & Harmony Wheel (stays steady when tapping derived shade cells!)
  const [anchorColor, setAnchorColor] = useState<number>(primaryColor);
  const pickingDerivedRef = useRef<boolean>(false);

  // Global Scene Lighting Pins (Key Light & Ambient Shadow)
  const [lightingPresetId, setLightingPresetId] = useState<string>('daylight');
  const [lightPin, setLightPin] = useState<number>(() =>
    hexToPacked(LIGHTING_PRESETS[0].lightHex)
  );
  const [shadowPin, setShadowPin] = useState<number>(() =>
    hexToPacked(LIGHTING_PRESETS[0].shadowHex)
  );
  const [harmonyMode, setHarmonyMode] = useState<HarmonyMode>('splitComp');

  const initRgb = unpackRGBA(primaryColor);
  const initHsv = rgbToHsv(initRgb.r, initRgb.g, initRgb.b);
  const [hsv, setHsv] = useState(initHsv);
  const [hexInput, setHexInput] = useState(packedToHex(primaryColor));

  const svBoxRef = useRef<HTMLDivElement | null>(null);
  const wheelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wheelBackdropRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Sync HSV & Hex when primaryColor changes externally (e.g. Eyedropper on canvas!)
  useEffect(() => {
    const { r, g, b } = unpackRGBA(primaryColor);
    const next = rgbToHsv(r, g, b);
    setHsv((prev) => ({
      h: next.s === 0 ? prev.h : next.h,
      s: next.s,
      v: next.v,
    }));
    setHexInput(packedToHex(primaryColor).toUpperCase());

    if (!pickingDerivedRef.current) {
      setAnchorColor(primaryColor);
    }
    pickingDerivedRef.current = false;
  }, [primaryColor]);

  const selectDerivedShade = (packed: number) => {
    pickingDerivedRef.current = true;
    setPrimaryColor(packed);
  };

  const selectBaseAndAnchor = (packed: number) => {
    pickingDerivedRef.current = false;
    setAnchorColor(packed);
    setPrimaryColor(packed);
  };

  const applyHsv = (h: number, s: number, v: number) => {
    setHsv({ h, s, v });
    const rgb = hsvToRgb(h, s, v);
    const packed = packRGBA(rgb.r, rgb.g, rgb.b, 255);
    selectBaseAndAnchor(packed);
  };

  const handleSvPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = svBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const s = Math.max(0, Math.min(100, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
    const v = Math.max(
      0,
      Math.min(100, Math.round((1 - (e.clientY - rect.top) / rect.height) * 100))
    );
    applyHsv(hsv.h, s, v);
  };

  // Pre-render static HSV Color Wheel backdrop once, and overlay harmony chord lines dynamically
  const anchorRgb = unpackRGBA(anchorColor);
  const anchorHsv = rgbToHsv(anchorRgb.r, anchorRgb.g, anchorRgb.b);
  const harmonyGroups = generateHarmonyGroups(anchorColor, harmonyMode, lightPin, shadowPin);

  useEffect(() => {
    if (studioTab !== 'harmony') return;
    const canvas = wheelCanvasRef.current;
    if (!canvas) return;
    const size = 148;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pxSize = Math.round(size * dpr);

    if (!wheelBackdropRef.current || wheelBackdropRef.current.width !== pxSize) {
      const bg = document.createElement('canvas');
      bg.width = pxSize;
      bg.height = pxSize;
      const bctx = bg.getContext('2d');
      if (bctx) {
        const img = bctx.createImageData(pxSize, pxSize);
        const d32 = new Uint32Array(img.data.buffer);
        const cx = pxSize / 2;
        const cy = pxSize / 2;
        const radius = pxSize / 2 - 4 * dpr;

        for (let y = 0; y < pxSize; y++) {
          for (let x = 0; x < pxSize; x++) {
            const dx = x - cx;
            const dy = y - cy;
            const dist = Math.hypot(dx, dy);
            if (dist <= radius) {
              const angle = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
              const sat = (dist / radius) * 100;
              const rgb = hsvToRgb(angle, sat, 92);
              // Smooth 1px anti-alias at outer rim
              const edgeAlpha = Math.min(1, Math.max(0, radius - dist + 0.5));
              d32[y * pxSize + x] = packRGBA(
                rgb.r,
                rgb.g,
                rgb.b,
                Math.round(edgeAlpha * 255)
              );
            }
          }
        }
        bctx.putImageData(img, 0, 0);
      }
      wheelBackdropRef.current = bg;
    }

    canvas.width = pxSize;
    canvas.height = pxSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, pxSize, pxSize);
    ctx.drawImage(wheelBackdropRef.current, 0, 0);

    ctx.save();
    ctx.scale(dpr, dpr);
    const cx = size / 2;
    const cy = size / 2;
    const radius = size / 2 - 4;

    // Compute node positions for harmony chord
    const nodes = harmonyGroups.map((g, idx) => {
      const gRgb = unpackRGBA(g.baseColor);
      const gHsv = rgbToHsv(gRgb.r, gRgb.g, gRgb.b);
      const rad = (g.hue * Math.PI) / 180;
      const r = (Math.min(100, gHsv.s) / 100) * radius;
      return {
        x: cx + Math.cos(rad) * r,
        y: cy + Math.sin(rad) * r,
        color: g.baseColor,
        isPrimary: idx === 0,
      };
    });

    // Draw geometric chord lines connecting harmony points
    if (nodes.length > 1) {
      ctx.strokeStyle = 'rgba(20, 20, 23, 0.72)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      nodes.forEach((n, i) => {
        if (i === 0) ctx.moveTo(n.x, n.y);
        else ctx.lineTo(n.x, n.y);
      });
      if (nodes.length >= 3) ctx.closePath();
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // Draw harmony node handles
    for (const n of nodes) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.isPrimary ? 7 : 5, 0, Math.PI * 2);
      ctx.fillStyle = packedToCss(n.color);
      ctx.fill();
      ctx.lineWidth = n.isPrimary ? 2.2 : 1.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }

    ctx.restore();
  }, [studioTab, anchorColor, harmonyMode, lightPin, shadowPin, harmonyGroups]);

  const handleWheelPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = wheelCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const radius = rect.width / 2 - 4;
    const dx = e.clientX - rect.left - cx;
    const dy = e.clientY - rect.top - cy;
    const angle = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
    const sat = Math.min(100, Math.round((Math.hypot(dx, dy) / radius) * 100));
    const val = Math.max(30, anchorHsv.v);
    applyHsv(Math.round(angle), sat, val);
  };

  const hueRgb = hsvToRgb(hsv.h, 100, 100);
  const hueCss = `rgb(${hueRgb.r}, ${hueRgb.g}, ${hueRgb.b})`;
  const classicRamp = generateHueShiftRamp(primaryColor, 5);
  const dynamicMatrix = generateDynamic2DMatrix(anchorColor, lightPin, shadowPin);

  const handleImportPaletteFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.type.startsWith('image/') || file.name.toLowerCase().endsWith('.png')) {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          const data = ctx.getImageData(0, 0, img.width, img.height).data;
          const extracted = extractPaletteFromImageData(data, 64);
          if (extracted.length > 0) {
            setCustomPalette(file.name.replace(/\.[^.]+$/, ''), extracted);
            showToast(`Extracted ${extracted.length} colors from PNG`);
          }
        }
        URL.revokeObjectURL(url);
      };
      img.src = url;
      return;
    }

    const text = await file.text();
    const parsed = parsePaletteText(text);
    if (parsed.length > 0) {
      setCustomPalette(file.name.replace(/\.[^.]+$/, ''), parsed);
      showToast(`Imported ${parsed.length} palette colors`);
    } else {
      showToast('No valid colors found in file');
    }
  };

  return (
    <div className="panel-section">
      {/* Header + Active Primary / Secondary Swatches */}
      <div className="panel-header-row">
        <span className="panel-title">COLOR STUDIO</span>
        <div className="active-swatches">
          <button
            type="button"
            className="swatch-dual-primary"
            style={{ backgroundColor: packedToCss(primaryColor) }}
            onClick={() => setAnchorColor(primaryColor)}
            title="Primary Color (Tap to center Dynamic Grid)"
          />
          <button
            type="button"
            className="swatch-dual-secondary"
            style={{ backgroundColor: packedToCss(secondaryColor) }}
            onClick={swapColors}
            title="Secondary Color (Tap to Swap)"
          />
          <button
            type="button"
            className="icon-btn-sm"
            onClick={swapColors}
            title="Swap Primary / Secondary (X)"
          >
            <ArrowLeftRight size={14} />
          </button>
        </div>
      </div>

      {/* Mode Switcher: Classic Picker | Dynamic 2D Pad (Toolbox) | Harmony Wheel */}
      <div className="color-mode-tabs">
        <button
          type="button"
          className={`color-mode-tab ${studioTab === 'dynamic' ? 'active' : ''}`}
          onClick={() => setStudioTab('dynamic')}
          title="Toolbox Dynamic 2D Shading Matrix & Scene Lighting"
        >
          <Grid size={12} /> Dynamic
        </button>
        <button
          type="button"
          className={`color-mode-tab ${studioTab === 'harmony' ? 'active' : ''}`}
          onClick={() => setStudioTab('harmony')}
          title="Color Wheel & Sprite Harmony Chords"
        >
          <Compass size={12} /> Harmony
        </button>
        <button
          type="button"
          className={`color-mode-tab ${studioTab === 'picker' ? 'active' : ''}`}
          onClick={() => setStudioTab('picker')}
          title="Classic HSV Box Picker"
        >
          <PaletteIcon size={12} /> HSV
        </button>
      </div>

      {/* =====================================================================
          MODE 1: CLASSIC HSV PICKER
          ===================================================================== */}
      {studioTab === 'picker' && (
        <>
          <div
            ref={svBoxRef}
            className="sv-picker-box"
            style={{ backgroundColor: hueCss }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              handleSvPointer(e);
            }}
            onPointerMove={(e) => {
              if (e.buttons > 0) handleSvPointer(e);
            }}
          >
            <div className="sv-white-grad" />
            <div className="sv-black-grad" />
            <div
              className="sv-knob"
              style={{
                left: `${hsv.s}%`,
                top: `${100 - hsv.v}%`,
                backgroundColor: packedToCss(primaryColor),
              }}
            />
          </div>

          <input
            type="range"
            min={0}
            max={359}
            value={hsv.h}
            onChange={(e) => applyHsv(Number(e.target.value), hsv.s, hsv.v)}
            className="hue-slider"
            aria-label="Hue"
          />

          <div className="ramp-strip-wrap">
            <div className="ramp-header">
              <span className="sub-label">
                <Sparkles size={11} /> Quick Hue-Shift Ramp
              </span>
              <button
                type="button"
                className="text-btn-xs"
                onClick={() => {
                  for (const c of classicRamp) addColorToPalette(c);
                  showToast('Added 5-step ramp to palette');
                }}
              >
                + Add Ramp
              </button>
            </div>
            <div className="ramp-swatches">
              {classicRamp.map((c, idx) => (
                <button
                  key={idx}
                  type="button"
                  className={`ramp-cell ${c === primaryColor ? 'active' : ''}`}
                  style={{ backgroundColor: packedToCss(c) }}
                  onClick={() => selectDerivedShade(c)}
                  title={packedToHex(c)}
                />
              ))}
            </div>
          </div>
        </>
      )}

      {/* =====================================================================
          MODE 2: DYNAMIC COLOR PICKER (TOOLBOX 5x5 MATRIX + SCENE LIGHTING)
          ===================================================================== */}
      {studioTab === 'dynamic' && (
        <div className="dynamic-studio-box">
          {/* Scene Lighting Environment Bar (Light Pin & Shadow Pin) */}
          <div className="lighting-env-bar">
            <select
              className="studio-select-sm lighting-select"
              value={lightingPresetId}
              onChange={(e) => {
                const val = e.target.value;
                setLightingPresetId(val);
                const found = LIGHTING_PRESETS.find((p) => p.id === val);
                if (found) {
                  setLightPin(hexToPacked(found.lightHex));
                  setShadowPin(hexToPacked(found.shadowHex));
                }
              }}
              title="Scene Lighting Atmosphere"
            >
              {LIGHTING_PRESETS.map((lp) => (
                <option key={lp.id} value={lp.id}>
                  {lp.name}
                </option>
              ))}
              {lightingPresetId === 'custom' && <option value="custom">Custom Pins</option>}
            </select>

            <button
              type="button"
              className="pin-swatch-btn"
              onClick={() => {
                setLightPin(primaryColor);
                setLightingPresetId('custom');
                showToast('Pinned active color as Scene Key Light');
              }}
              title="Tap to pin current color as Scene Key Light"
            >
              <Sun size={11} />
              <span className="pin-dot" style={{ backgroundColor: packedToCss(lightPin) }} />
            </button>

            <button
              type="button"
              className="pin-swatch-btn"
              onClick={() => {
                setShadowPin(primaryColor);
                setLightingPresetId('custom');
                showToast('Pinned active color as Ambient Shadow');
              }}
              title="Tap to pin current color as Scene Ambient Shadow"
            >
              <Moon size={11} />
              <span className="pin-dot" style={{ backgroundColor: packedToCss(shadowPin) }} />
            </button>
          </div>

          {/* Base Material Hue & Anchor Bar */}
          <div className="dynamic-anchor-bar">
            <div className="anchor-info">
              <span
                className="anchor-chip"
                style={{ backgroundColor: packedToCss(anchorColor) }}
              />
              <span className="sub-label">Material Base</span>
            </div>
            <div className="anchor-actions">
              {anchorColor !== primaryColor && (
                <button
                  type="button"
                  className="text-btn-xs"
                  onClick={() => setAnchorColor(primaryColor)}
                  title="Re-center 5×5 shading pad onto current active color"
                >
                  <Crosshair size={11} /> Re-Anchor
                </button>
              )}
              <button
                type="button"
                className="text-btn-xs"
                onClick={() => {
                  // Add balanced center column (Highlight -> Outline) into palette
                  for (let r = dynamicMatrix.rows.length - 1; r >= 0; r--) {
                    addColorToPalette(dynamicMatrix.rows[r][2]);
                  }
                  showToast('Added 5-tone material ramp to palette');
                }}
              >
                + Add Ramp
              </button>
            </div>
          </div>

          {/* Quick Material Hue Slider */}
          <input
            type="range"
            min={0}
            max={359}
            value={anchorHsv.h}
            onChange={(e) =>
              applyHsv(
                Number(e.target.value),
                Math.max(18, anchorHsv.s),
                Math.max(25, Math.min(90, anchorHsv.v))
              )
            }
            className="hue-slider compact-hue"
            aria-label="Material Base Hue"
          />

          {/* 5x5 Dynamic Shading Pad (Muted <-> Vivid x Highlight <-> Outline) */}
          <div className="dynamic-grid-header">
            <span>Muted</span>
            <span>Balanced</span>
            <span>Vivid</span>
          </div>
          <div className="dynamic-matrix-wrap">
            {dynamicMatrix.rows.map((rowColors, rIdx) => (
              <div key={rIdx} className="dynamic-matrix-row">
                <span className="dyn-row-label">{dynamicMatrix.rowLabels[rIdx]}</span>
                <div className="dyn-row-cells">
                  {rowColors.map((col, cIdx) => {
                    const isCurrent = col === primaryColor;
                    const isCenterAnchor = rIdx === 2 && cIdx === 2;
                    return (
                      <button
                        key={cIdx}
                        type="button"
                        className={`dyn-cell ${isCurrent ? 'selected' : ''} ${
                          isCenterAnchor ? 'anchor-center' : ''
                        }`}
                        style={{ backgroundColor: packedToCss(col) }}
                        onClick={() => selectDerivedShade(col)}
                        onDoubleClick={() => selectBaseAndAnchor(col)}
                        title={`${dynamicMatrix.rowLabels[rIdx]} ${packedToHex(col)} (Double-tap to re-anchor)`}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* =====================================================================
          MODE 3: SPRITE HARMONY WHEEL & CHORD BUILDER
          ===================================================================== */}
      {studioTab === 'harmony' && (
        <div className="harmony-studio-box">
          <div className="harmony-mode-pills">
            {HARMONY_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`harmony-pill ${harmonyMode === m.id ? 'active' : ''}`}
                onClick={() => setHarmonyMode(m.id)}
                title={m.desc}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="harmony-wheel-row">
            <canvas
              ref={wheelCanvasRef}
              className="harmony-wheel-canvas"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                handleWheelPointer(e);
              }}
              onPointerMove={(e) => {
                if (e.buttons > 0) handleWheelPointer(e);
              }}
            />

            <div className="harmony-chords-col">
              {harmonyGroups.map((grp) => (
                <div key={grp.role} className="harmony-group-item">
                  <div className="harmony-role-header">
                    <span>{grp.role}</span>
                  </div>
                  <div className="harmony-mini-ramp">
                    {grp.ramp.map((rc, i) => (
                      <button
                        key={i}
                        type="button"
                        className={`harmony-swatch ${rc === primaryColor ? 'selected' : ''}`}
                        style={{ backgroundColor: packedToCss(rc) }}
                        onClick={() => selectDerivedShade(rc)}
                        title={`${grp.role} (${packedToHex(rc)})`}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <button
            type="button"
            className="btn-build-sprite-pal"
            onClick={() => {
              const allHarmonyColors: number[] = [];
              for (const g of harmonyGroups) {
                for (const c of g.ramp) {
                  if (!allHarmonyColors.includes(c)) allHarmonyColors.push(c);
                }
              }
              setCustomPalette(
                `Sprite ${HARMONY_MODES.find((m) => m.id === harmonyMode)?.label ?? 'Harmony'}`,
                allHarmonyColors
              );
              showToast(`Generated ${allHarmonyColors.length}-color cohesive sprite palette!`);
            }}
          >
            <Sparkles size={13} /> Build Cohesive Sprite Palette
          </button>
        </div>
      )}

      {/* Hex Input + Replace Color Action */}
      <div className="hex-action-row" style={{ marginTop: 8 }}>
        <input
          type="text"
          value={hexInput}
          onChange={(e) => {
            setHexInput(e.target.value);
            if (/^#?[0-9a-fA-F]{6}$/.test(e.target.value.trim())) {
              selectBaseAndAnchor(hexToPacked(e.target.value.trim()));
            }
          }}
          className="hex-input"
          maxLength={7}
          aria-label="Hex Color"
        />
        <button
          type="button"
          className="chip-btn"
          onClick={() => replaceColorInLayer(secondaryColor, primaryColor)}
          title="Replace Secondary Color with Primary Color on active cel"
        >
          <Replace size={13} />
          <span>2nd→1st</span>
        </button>
      </div>

      {/* Recent Colors */}
      {recentColors.length > 0 && (
        <div className="recent-row">
          {recentColors.slice(0, 8).map((c, i) => (
            <button
              key={`${c}-${i}`}
              type="button"
              className="swatch-mini"
              style={{ backgroundColor: packedToCss(c) }}
              onClick={() => selectDerivedShade(c)}
              onDoubleClick={() => selectBaseAndAnchor(c)}
              title={`${packedToHex(c)} (Double-tap to anchor)`}
            />
          ))}
        </div>
      )}

      {/* Saved / Preset Palette Swatches */}
      <div className="palette-header-row">
        <select
          className="studio-select"
          value={
            BUILTIN_PALETTES.find((p) => p.name === activePaletteName)?.id ?? '__custom__'
          }
          onChange={(e) => {
            if (e.target.value !== '__custom__') {
              loadPalettePreset(e.target.value);
            }
          }}
          aria-label="Palette Preset"
        >
          {!BUILTIN_PALETTES.some((p) => p.name === activePaletteName) && (
            <option value="__custom__">{activePaletteName}</option>
          )}
          {BUILTIN_PALETTES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.colors.length})
            </option>
          ))}
        </select>

        <button
          type="button"
          className="icon-btn-sm"
          onClick={() => addColorToPalette(primaryColor)}
          title="Add Primary Color to Palette"
        >
          <Plus size={15} />
        </button>

        <button
          type="button"
          className="icon-btn-sm"
          onClick={() => fileInputRef.current?.click()}
          title="Import .hex, .gpl, or .png Palette"
        >
          <Upload size={14} />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".hex,.gpl,.pal,.txt,.png,image/png"
          style={{ display: 'none' }}
          onChange={handleImportPaletteFile}
        />
      </div>

      <div className="palette-grid">
        {palette.map((c, idx) => (
          <button
            key={`${idx}-${c}`}
            type="button"
            className={`palette-swatch ${c === primaryColor ? 'selected' : ''}`}
            style={{ backgroundColor: packedToCss(c) }}
            onClick={() => selectBaseAndAnchor(c)}
            onContextMenu={(e) => {
              e.preventDefault();
              removePaletteColorAt(idx);
            }}
            title={`${packedToHex(c)} (Tap to pick & anchor Dynamic Grid; Hold/Right-click to remove)`}
          />
        ))}
      </div>
    </div>
  );
};
