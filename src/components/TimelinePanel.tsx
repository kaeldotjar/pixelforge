import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Film,
  Layers2,
  Link2,
  Pause,
  Play,
  Plus,
  Repeat,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Tag,
  Trash2,
  Unlink2,
} from 'lucide-react';
import { LoopDirection, TAG_COLORS } from '../engine/animation';
import { runtimeCels, useEditorStore } from '../store/editorStore';

export const TimelinePanel: React.FC = () => {
  const layers = useEditorStore((s) => s.layers);
  const activeLayerId = useEditorStore((s) => s.activeLayerId);
  const frames = useEditorStore((s) => s.frames);
  const activeFrameIndex = useEditorStore((s) => s.activeFrameIndex);
  const celMatrix = useEditorStore((s) => s.celMatrix);
  const tags = useEditorStore((s) => s.tags);
  const activeTagId = useEditorStore((s) => s.activeTagId);
  const loopTagOnly = useEditorStore((s) => s.loopTagOnly);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const onionSkin = useEditorStore((s) => s.onionSkin);
  const timelineOpen = useEditorStore((s) => s.timelineOpen);
  const previewWindowOpen = useEditorStore((s) => s.previewWindowOpen);
  // Subscribe to renderRevision so cel empty/filled dots update immediately after drawing
  useEditorStore((s) => s.renderRevision);

  const setActiveFrame = useEditorStore((s) => s.setActiveFrame);
  const stepFrame = useEditorStore((s) => s.stepFrame);
  const togglePlayback = useEditorStore((s) => s.togglePlayback);
  const addBlankFrame = useEditorStore((s) => s.addBlankFrame);
  const duplicateFrame = useEditorStore((s) => s.duplicateFrame);
  const deleteFrame = useEditorStore((s) => s.deleteFrame);
  const setFrameDuration = useEditorStore((s) => s.setFrameDuration);
  const selectCel = useEditorStore((s) => s.selectCel);
  const linkCelToPrevious = useEditorStore((s) => s.linkCelToPrevious);
  const linkLayerAcrossAllFrames = useEditorStore((s) => s.linkLayerAcrossAllFrames);
  const unlinkCel = useEditorStore((s) => s.unlinkCel);
  const addTag = useEditorStore((s) => s.addTag);
  const deleteTag = useEditorStore((s) => s.deleteTag);
  const setActiveTag = useEditorStore((s) => s.setActiveTag);
  const setLoopTagOnly = useEditorStore((s) => s.setLoopTagOnly);
  const updateOnionSkin = useEditorStore((s) => s.updateOnionSkin);
  const updateLayerProps = useEditorStore((s) => s.updateLayerProps);
  const setTimelineOpen = useEditorStore((s) => s.setTimelineOpen);
  const setPreviewWindowOpen = useEditorStore((s) => s.setPreviewWindowOpen);

  const [onionConfigOpen, setOnionConfigOpen] = useState(false);
  const [tagModalOpen, setTagModalOpen] = useState(false);
  const [tagName, setTagName] = useState('Idle');
  const [tagFrom, setTagFrom] = useState(1);
  const [tagTo, setTagTo] = useState(1);
  const [tagDir, setTagDir] = useState<LoopDirection>('forward');
  const [tagColor, setTagColor] = useState(TAG_COLORS[0]);

  const activeFrame = frames[activeFrameIndex];
  const leafLayersTopDown = [...layers].reverse().filter((l) => l.type === 'layer');

  const activeCid = activeFrame ? celMatrix[activeLayerId]?.[activeFrame.id] : undefined;
  const activeCidCount =
    activeCid && frames.length > 1
      ? frames.filter((f) => celMatrix[activeLayerId]?.[f.id] === activeCid).length
      : 1;

  return (
    <section className={`timeline-dock ${timelineOpen ? 'expanded' : 'collapsed'}`}>
      {/* Timeline Top Transport & Action Bar */}
      <div className="timeline-toolbar">
        <div className="tl-group">
          <button
            type="button"
            className="tl-collapse-btn"
            onClick={() => setTimelineOpen(!timelineOpen)}
            title={timelineOpen ? 'Collapse Timeline' : 'Expand Timeline'}
          >
            {timelineOpen ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
            <span>TIMELINE</span>
          </button>

          <button
            type="button"
            className="icon-btn-sm"
            onClick={() => stepFrame(-1)}
            title="Previous Frame (<)"
          >
            <SkipBack size={13} />
          </button>
          <button
            type="button"
            className={`icon-btn-sm ${isPlaying ? 'active-play' : ''}`}
            onClick={togglePlayback}
            title="Play / Pause Animation (Enter)"
          >
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <button
            type="button"
            className="icon-btn-sm"
            onClick={() => stepFrame(1)}
            title="Next Frame (>)"
          >
            <SkipForward size={13} />
          </button>

          <span className="tl-frame-counter">
            F{activeFrameIndex + 1}/{frames.length}
          </span>

          <button
            type="button"
            className="chip-btn accent"
            onClick={addBlankFrame}
            title="Insert Blank Frame"
          >
            <Plus size={13} /> Frame
          </button>
          <button
            type="button"
            className="chip-btn"
            onClick={() => duplicateFrame(false)}
            title="Duplicate Active Frame"
          >
            <Copy size={12} /> Dup
          </button>
        </div>

        <div className="tl-group tl-scroll-actions">
          <button
            type="button"
            className="icon-btn-sm danger"
            onClick={() => deleteFrame()}
            title="Delete Active Frame"
          >
            <Trash2 size={13} />
          </button>

          <div className="tl-sep" />

          {/* Per-Frame Duration (ms) */}
          {activeFrame && (
            <div className="tl-duration-box" title="Frame Duration in Milliseconds">
              <input
                type="number"
                min={16}
                max={5000}
                step={10}
                value={activeFrame.durationMs}
                onChange={(e) => setFrameDuration(activeFrameIndex, Number(e.target.value), false)}
                aria-label="Frame Duration ms"
              />
              <span>ms</span>
              {frames.length > 1 && (
                <button
                  type="button"
                  className="text-btn-xs"
                  onClick={() =>
                    setFrameDuration(activeFrameIndex, activeFrame.durationMs, true)
                  }
                  title="Apply this duration to all frames"
                >
                  All
                </button>
              )}
            </div>
          )}

          <div className="tl-sep" />

          {/* Linked Cels Controls */}
          <button
            type="button"
            className="chip-btn"
            onClick={() => linkCelToPrevious()}
            disabled={activeFrameIndex === 0}
            title="Link this Cel with previous frame (shares memory & edits)"
          >
            <Link2 size={13} /> Link Prev
          </button>
          <button
            type="button"
            className="chip-btn"
            onClick={() => linkLayerAcrossAllFrames()}
            disabled={frames.length <= 1}
            title="Link active layer across ALL frames (ideal for 1024×1024 static backgrounds!)"
          >
            <Link2 size={13} /> Link All
          </button>
          {activeCidCount > 1 && (
            <button
              type="button"
              className="chip-btn accent"
              onClick={() => unlinkCel()}
              title="Unlink this Cel into an independent copy"
            >
              <Unlink2 size={13} /> Unlink
            </button>
          )}

          <div className="tl-sep" />

          {/* Colored Onion Skin Toggle + Settings Popover Trigger */}
          <button
            type="button"
            className={`chip-btn ${onionSkin.enabled ? 'active' : ''}`}
            onClick={() => updateOnionSkin({ enabled: !onionSkin.enabled })}
            title="Toggle Colored Onion Skin (Red = Previous, Cyan = Next)"
          >
            <Layers2 size={13} /> Onion
          </button>
          <button
            type="button"
            className={`icon-btn-sm ${onionConfigOpen ? 'active' : ''}`}
            onClick={() => {
              setOnionConfigOpen((v) => !v);
              setTagModalOpen(false);
            }}
            title="Onion Skin Options"
          >
            <SlidersHorizontal size={13} />
          </button>

          {/* Tags & Loop Tag */}
          <button
            type="button"
            className={`chip-btn ${tagModalOpen ? 'active' : ''}`}
            onClick={() => {
              setTagFrom(activeFrameIndex + 1);
              setTagTo(frames.length);
              setTagModalOpen((v) => !v);
              setOnionConfigOpen(false);
            }}
            title="Create / Manage Animation Cycle Tags (Idle, Walk, Ping-Pong)"
          >
            <Tag size={12} /> +Tag
          </button>

          {tags.length > 0 && (
            <button
              type="button"
              className={`chip-btn ${loopTagOnly && activeTagId ? 'active' : ''}`}
              onClick={() => {
                if (!activeTagId && tags[0]) setActiveTag(tags[0].id);
                setLoopTagOnly(!loopTagOnly);
              }}
              title="Loop Active Tag Only"
            >
              <Repeat size={12} /> Loop Tag
            </button>
          )}

          {/* Live Floating Preview Window Toggle */}
          <button
            type="button"
            className={`chip-btn ${previewWindowOpen ? 'active' : ''}`}
            onClick={() => setPreviewWindowOpen(!previewWindowOpen)}
            title="Toggle Live Floating Animation Preview Window"
          >
            <Film size={13} /> Preview
          </button>
        </div>
      </div>

      {/* Onion Skin Popover Strip */}
      {onionConfigOpen && (
        <div className="tl-subbar">
          <span className="opt-label">Onion Skin:</span>
          <label className="tl-inline-field">
            Prev (Red)
            <select
              className="studio-select-sm"
              value={onionSkin.prevCount}
              onChange={(e) =>
                updateOnionSkin({ prevCount: Number(e.target.value) as 1 | 2 | 3 })
              }
            >
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
            </select>
          </label>
          <label className="tl-inline-field">
            Next (Cyan)
            <select
              className="studio-select-sm"
              value={onionSkin.nextCount}
              onChange={(e) =>
                updateOnionSkin({ nextCount: Number(e.target.value) as 1 | 2 | 3 })
              }
            >
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
            </select>
          </label>
          <button
            type="button"
            className={`chip-btn ${onionSkin.tintMode === 'colored' ? 'active' : ''}`}
            onClick={() =>
              updateOnionSkin({
                tintMode: onionSkin.tintMode === 'colored' ? 'trueColor' : 'colored',
              })
            }
          >
            {onionSkin.tintMode === 'colored' ? 'Red/Cyan Tint' : 'True Color'}
          </button>
          <button
            type="button"
            className={`chip-btn ${onionSkin.position === 'above' ? 'active' : ''}`}
            onClick={() =>
              updateOnionSkin({
                position: onionSkin.position === 'above' ? 'below' : 'above',
              })
            }
          >
            {onionSkin.position === 'above' ? 'On Top' : 'Below Art'}
          </button>
          <label className="tl-inline-field">
            Opacity
            <input
              type="range"
              min={12}
              max={80}
              value={onionSkin.opacity}
              onChange={(e) => updateOnionSkin({ opacity: Number(e.target.value) })}
            />
            <span>{onionSkin.opacity}%</span>
          </label>
          <label className="tl-inline-field">
            <input
              type="checkbox"
              checked={onionSkin.ignoreBottomLayer}
              onChange={(e) => updateOnionSkin({ ignoreBottomLayer: e.target.checked })}
            />
            Exclude Bottom BG
          </label>
        </div>
      )}

      {/* Animation Tag Creation / Management Strip */}
      {tagModalOpen && (
        <div className="tl-subbar">
          <span className="opt-label">New Tag:</span>
          <input
            type="text"
            value={tagName}
            onChange={(e) => setTagName(e.target.value)}
            placeholder="Tag name (e.g. Walk)"
            className="tl-tag-input"
          />
          <label className="tl-inline-field">
            From
            <input
              type="number"
              min={1}
              max={frames.length}
              value={tagFrom}
              onChange={(e) => setTagFrom(Number(e.target.value))}
              className="tl-num-sm"
            />
          </label>
          <label className="tl-inline-field">
            To
            <input
              type="number"
              min={1}
              max={frames.length}
              value={tagTo}
              onChange={(e) => setTagTo(Number(e.target.value))}
              className="tl-num-sm"
            />
          </label>
          <select
            className="studio-select-sm"
            value={tagDir}
            onChange={(e) => setTagDir(e.target.value as LoopDirection)}
          >
            <option value="forward">Forward →</option>
            <option value="pingpong">Ping-Pong ↔</option>
            <option value="reverse">Reverse ←</option>
          </select>
          <div className="tl-color-dots">
            {TAG_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`tl-color-dot ${tagColor === c ? 'selected' : ''}`}
                style={{ backgroundColor: c }}
                onClick={() => setTagColor(c)}
              />
            ))}
          </div>
          <button
            type="button"
            className="chip-btn accent"
            onClick={() => {
              addTag(tagName, tagFrom - 1, tagTo - 1, tagDir, tagColor);
              setLoopTagOnly(true);
              setTagModalOpen(false);
            }}
          >
            Create
          </button>
        </div>
      )}

      {/* Aseprite-Grade Layers x Frames Matrix Grid */}
      {timelineOpen && (
        <div className="tl-matrix-scroll">
          <table className="tl-matrix-table">
            <thead>
              {/* Optional Animation Tags Header Row */}
              {tags.length > 0 && (
                <tr className="tl-tags-row">
                  <th className="tl-layer-sticky-header">TAGS</th>
                  {frames.map((_, fIdx) => {
                    const startingTags = tags.filter((t) => t.fromFrame === fIdx);
                    return (
                      <th key={`tag-col-${fIdx}`} className="tl-tag-cell">
                        {startingTags.map((t) => {
                          const span = t.toFrame - t.fromFrame + 1;
                          const isSelected = activeTagId === t.id;
                          return (
                            <div
                              key={t.id}
                              className={`tl-tag-banner ${isSelected ? 'selected' : ''}`}
                              style={{
                                backgroundColor: t.color,
                                width: `calc(${span * 100}% + ${(span - 1) * 2}px)`,
                              }}
                              onClick={() => {
                                setActiveTag(t.id);
                                setActiveFrame(t.fromFrame);
                              }}
                              title={`${t.name} (F${t.fromFrame + 1}–F${t.toFrame + 1}, ${t.direction})`}
                            >
                              <span>
                                {t.name}{' '}
                                {t.direction === 'pingpong'
                                  ? '↔'
                                  : t.direction === 'reverse'
                                    ? '←'
                                    : '→'}
                              </span>
                              <button
                                type="button"
                                className="tl-tag-del"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  deleteTag(t.id);
                                }}
                                title="Delete Tag"
                              >
                                ×
                              </button>
                            </div>
                          );
                        })}
                      </th>
                    );
                  })}
                  <th className="tl-tag-cell" />
                </tr>
              )}

              {/* Frame Number Headers */}
              <tr>
                <th className="tl-layer-sticky-header">LAYER / FRAME</th>
                {frames.map((frame, fIdx) => {
                  const isCur = fIdx === activeFrameIndex;
                  return (
                    <th
                      key={frame.id}
                      className={`tl-frame-th ${isCur ? 'active' : ''}`}
                      onClick={() => setActiveFrame(fIdx)}
                    >
                      <div className="tl-fnum">{fIdx + 1}</div>
                      <div className="tl-fms">{frame.durationMs}ms</div>
                    </th>
                  );
                })}
                <th className="tl-add-frame-th">
                  <button
                    type="button"
                    className="tl-inline-add-btn"
                    onClick={addBlankFrame}
                    title="Add New Blank Frame"
                  >
                    <Plus size={14} />
                  </button>
                </th>
              </tr>
            </thead>

            <tbody>
              {leafLayersTopDown.map((layer) => {
                const isLayerActive = layer.id === activeLayerId;
                return (
                  <tr
                    key={layer.id}
                    className={`tl-matrix-row ${isLayerActive ? 'active-row' : ''}`}
                  >
                    <td
                      className="tl-layer-sticky-cell"
                      onClick={() => selectCel(layer.id, activeFrameIndex)}
                    >
                      <button
                        type="button"
                        className="layer-vis-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateLayerProps(layer.id, { visible: !layer.visible });
                        }}
                      >
                        {layer.visible ? (
                          <Eye size={12} />
                        ) : (
                          <EyeOff size={12} className="muted" />
                        )}
                      </button>
                      <span className="tl-layer-label">{layer.name}</span>
                    </td>

                    {frames.map((frame, fIdx) => {
                      const cid = celMatrix[layer.id]?.[frame.id];
                      const surf = cid ? runtimeCels.get(cid) : undefined;
                      const hasPixels = (surf?.tiles.size ?? 0) > 0;
                      const isSelectedCel =
                        isLayerActive && fIdx === activeFrameIndex;

                      const prevCid =
                        fIdx > 0 ? celMatrix[layer.id]?.[frames[fIdx - 1].id] : undefined;
                      const nextCid =
                        fIdx + 1 < frames.length
                          ? celMatrix[layer.id]?.[frames[fIdx + 1].id]
                          : undefined;
                      const linkedLeft = Boolean(cid && prevCid === cid);
                      const linkedRight = Boolean(cid && nextCid === cid);

                      return (
                        <td
                          key={frame.id}
                          className={`tl-cel-td ${isSelectedCel ? 'selected-cel' : ''} ${
                            fIdx === activeFrameIndex ? 'active-col' : ''
                          }`}
                          onClick={() => selectCel(layer.id, fIdx)}
                        >
                          <div className="tl-cel-inner">
                            {linkedLeft && <span className="tl-link-line left" />}
                            <span
                              className={`tl-cel-dot ${hasPixels ? 'filled' : 'empty'} ${
                                linkedLeft || linkedRight ? 'linked' : ''
                              }`}
                            />
                            {linkedRight && <span className="tl-link-line right" />}
                          </div>
                        </td>
                      );
                    })}
                    <td className="tl-add-frame-spacer" onClick={addBlankFrame} title="Tap to Add Frame" />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
