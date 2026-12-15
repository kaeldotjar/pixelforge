import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownRight,
  Eye,
  EyeOff,
  FolderPlus,
  Grid,
  Link2,
  Lock,
  Merge,
  PencilLine,
  Plus,
  Trash2,
  Unlock,
} from 'lucide-react';
import { BlendMode } from '../engine/blend';
import { LayerNode } from '../engine/compositor';
import { renderLayerThumbnail } from '../engine/thumbnail';
import { getActiveSurface, useEditorStore } from '../store/editorStore';

const BLEND_MODES: { value: BlendMode; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'add', label: 'Add (Glow)' },
  { value: 'darken', label: 'Darken' },
  { value: 'lighten', label: 'Lighten' },
  { value: 'difference', label: 'Difference' },
];

const LayerThumbnail: React.FC<{
  layer: LayerNode;
  allLayers: LayerNode[];
  docWidth: number;
  docHeight: number;
  renderRevision: number;
  activeFrameIndex: number;
}> = ({ layer, allLayers, docWidth, docHeight, renderRevision, activeFrameIndex }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (layer.type === 'layer') {
      const surf = getActiveSurface(layer.id);
      renderLayerThumbnail(
        canvas,
        docWidth,
        docHeight,
        surf ? [{ surface: surf, opacity: 100 }] : [],
        36
      );
    } else {
      // Group thumbnail: composite visible child layers belonging to this group
      const children = allLayers.filter(
        (l) => l.type === 'layer' && l.parentId === layer.id && l.visible
      );
      const list = children
        .map((c) => {
          const s = getActiveSurface(c.id);
          return s ? { surface: s, opacity: c.opacity } : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      renderLayerThumbnail(canvas, docWidth, docHeight, list, 36);
    }
  }, [layer, allLayers, docWidth, docHeight, renderRevision, activeFrameIndex]);

  return (
    <div className="layer-thumb-box" title="Layer Preview">
      <canvas ref={canvasRef} className="layer-thumb-canvas" />
    </div>
  );
};

export const LayersPanel: React.FC = () => {
  const layers = useEditorStore((s) => s.layers);
  const activeLayerId = useEditorStore((s) => s.activeLayerId);
  const width = useEditorStore((s) => s.width);
  const height = useEditorStore((s) => s.height);
  const renderRevision = useEditorStore((s) => s.renderRevision);
  const activeFrameIndex = useEditorStore((s) => s.activeFrameIndex);
  const frames = useEditorStore((s) => s.frames);
  const celMatrix = useEditorStore((s) => s.celMatrix);

  const addLayer = useEditorStore((s) => s.addLayer);
  const addGroup = useEditorStore((s) => s.addGroup);
  const duplicateLayer = useEditorStore((s) => s.duplicateLayer);
  const deleteLayer = useEditorStore((s) => s.deleteLayer);
  const mergeLayerDown = useEditorStore((s) => s.mergeLayerDown);
  const moveLayerOrder = useEditorStore((s) => s.moveLayerOrder);
  const setActiveLayer = useEditorStore((s) => s.setActiveLayer);
  const updateLayerProps = useEditorStore((s) => s.updateLayerProps);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const activeLayer = layers.find((l) => l.id === activeLayerId);
  const activeFrame = frames[activeFrameIndex];
  const displayLayers = [...layers].reverse();

  const collapsedGroups = new Set(
    layers.filter((l) => l.type === 'group' && l.collapsed).map((l) => l.id)
  );

  return (
    <div className="panel-section layers-panel">
      <div className="panel-header-row">
        <span className="panel-title">LAYERS ({layers.filter((l) => l.type === 'layer').length})</span>
        <div className="layer-toolbar">
          <button type="button" className="icon-btn-sm" onClick={() => addLayer()} title="New Layer">
            <Plus size={15} />
          </button>
          <button type="button" className="icon-btn-sm" onClick={() => addGroup()} title="New Group">
            <FolderPlus size={14} />
          </button>
          {activeLayer && activeLayer.type === 'layer' && (
            <>
              <button
                type="button"
                className="icon-btn-sm"
                onClick={() => duplicateLayer(activeLayer.id)}
                title="Duplicate Layer"
              >
                <Copy size={13} />
              </button>
              <button
                type="button"
                className="icon-btn-sm"
                onClick={() => mergeLayerDown(activeLayer.id)}
                title="Merge Down"
              >
                <Merge size={14} />
              </button>
            </>
          )}
          {activeLayer && (
            <button
              type="button"
              className="icon-btn-sm danger"
              onClick={() => deleteLayer(activeLayer.id)}
              title="Delete Active Layer"
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Active Layer Blend Mode, Opacity, Alpha Lock & Clipping Mask Controls */}
      {activeLayer && (
        <div className="layer-props-box">
          <div className="layer-blend-row">
            <select
              className="studio-select"
              value={activeLayer.blendMode}
              onChange={(e) =>
                updateLayerProps(activeLayer.id, { blendMode: e.target.value as BlendMode })
              }
              disabled={activeLayer.type === 'group'}
              aria-label="Blend Mode"
            >
              {BLEND_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>

            <div className="opacity-control">
              <input
                type="range"
                min={0}
                max={100}
                value={activeLayer.opacity}
                onChange={(e) =>
                  updateLayerProps(activeLayer.id, { opacity: Number(e.target.value) })
                }
                aria-label="Layer Opacity"
              />
              <span>{activeLayer.opacity}%</span>
            </div>
          </div>

          {activeLayer.type === 'layer' && (
            <div className="layer-flags-row">
              <button
                type="button"
                className={`chip-btn ${activeLayer.alphaLock ? 'active' : ''}`}
                onClick={() =>
                  updateLayerProps(activeLayer.id, { alphaLock: !activeLayer.alphaLock })
                }
                title="Alpha Lock: Paint only on existing opaque pixels"
              >
                <Grid size={12} />
                <span>Alpha Lock</span>
              </button>

              <button
                type="button"
                className={`chip-btn ${activeLayer.clippingMask ? 'active' : ''}`}
                onClick={() =>
                  updateLayerProps(activeLayer.id, { clippingMask: !activeLayer.clippingMask })
                }
                title="Clipping Mask: Clip this layer to the base layer below"
              >
                <CornerDownRight size={12} />
                <span>Clip Mask</span>
              </button>

              <div className="layer-order-btns">
                <button
                  type="button"
                  className="icon-btn-xs"
                  onClick={() => moveLayerOrder(activeLayer.id, 'up')}
                  title="Move Layer Up"
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  type="button"
                  className="icon-btn-xs"
                  onClick={() => moveLayerOrder(activeLayer.id, 'down')}
                  title="Move Layer Down"
                >
                  <ArrowDown size={13} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Layer Stack List with Procreate/Photoshop Thumbnail Previews */}
      <div className="layer-list">
        {displayLayers.map((layer) => {
          if (layer.parentId && collapsedGroups.has(layer.parentId)) {
            return null;
          }
          const isActive = layer.id === activeLayerId;
          const isRenaming = renamingId === layer.id;

          let isCelLinked = false;
          if (layer.type === 'layer' && activeFrame && frames.length > 1) {
            const cid = celMatrix[layer.id]?.[activeFrame.id];
            if (cid) {
              const count = frames.filter((f) => celMatrix[layer.id]?.[f.id] === cid).length;
              isCelLinked = count > 1;
            }
          }

          return (
            <div
              key={layer.id}
              className={`layer-row ${isActive ? 'active' : ''} ${layer.parentId ? 'indented' : ''}`}
              onClick={() => setActiveLayer(layer.id)}
            >
              <button
                type="button"
                className="layer-vis-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  updateLayerProps(layer.id, { visible: !layer.visible });
                }}
                title={layer.visible ? 'Hide Layer' : 'Show Layer'}
              >
                {layer.visible ? <Eye size={14} /> : <EyeOff size={14} className="muted" />}
              </button>

              {layer.type === 'group' && (
                <button
                  type="button"
                  className="icon-btn-xs"
                  onClick={(e) => {
                    e.stopPropagation();
                    updateLayerProps(layer.id, { collapsed: !layer.collapsed });
                  }}
                >
                  {layer.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </button>
              )}

              {layer.clippingMask && (
                <CornerDownRight size={12} className="clip-indicator" />
              )}

              {/* Live Procreate / Photoshop Layer Preview Thumbnail */}
              <LayerThumbnail
                layer={layer}
                allLayers={layers}
                docWidth={width}
                docHeight={height}
                renderRevision={renderRevision}
                activeFrameIndex={activeFrameIndex}
              />

              {isRenaming ? (
                <form
                  className="rename-inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (renameDraft.trim()) {
                      updateLayerProps(layer.id, { name: renameDraft.trim() });
                    }
                    setRenamingId(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <input
                    type="text"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    autoFocus
                    onBlur={() => {
                      if (renameDraft.trim()) {
                        updateLayerProps(layer.id, { name: renameDraft.trim() });
                      }
                      setRenamingId(null);
                    }}
                  />
                  <button type="submit" className="icon-btn-xs">
                    <Check size={12} />
                  </button>
                </form>
              ) : (
                <div className="layer-name-wrap">
                  <span className="layer-name">{layer.name}</span>
                  <span className="layer-meta">
                    {layer.blendMode !== 'normal' ? `${layer.blendMode} · ` : ''}
                    {layer.opacity < 100 ? `${layer.opacity}%` : '100%'}
                    {layer.alphaLock ? ' · α' : ''}
                    {isCelLinked ? ' · 🔗 Linked' : ''}
                  </span>
                </div>
              )}

              {isCelLinked && !isRenaming && (
                <span title="Linked Cel across multiple frames" className="linked-badge-icon">
                  <Link2 size={12} />
                </span>
              )}

              <button
                type="button"
                className="icon-btn-xs"
                onClick={(e) => {
                  e.stopPropagation();
                  setRenamingId(layer.id);
                  setRenameDraft(layer.name);
                }}
                title="Rename Layer"
              >
                <PencilLine size={12} />
              </button>

              <button
                type="button"
                className="icon-btn-xs"
                onClick={(e) => {
                  e.stopPropagation();
                  updateLayerProps(layer.id, { locked: !layer.locked });
                }}
                title={layer.locked ? 'Unlock Layer' : 'Lock Layer'}
              >
                {layer.locked ? (
                  <Lock size={13} className="accent-warn" />
                ) : (
                  <Unlock size={13} className="muted" />
                )}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
