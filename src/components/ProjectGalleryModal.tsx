import React, { useEffect, useRef, useState } from 'react';
import { FolderOpen, HardDrive, Plus, Share2, Trash2, Upload, X } from 'lucide-react';
import { packRGBA } from '../engine/color';
import { extractPaletteFromImageData } from '../engine/palettes';
import { TiledSurface } from '../engine/TiledSurface';
import { importAsepriteBinary } from '../io/asepriteIO';
import { loadProjectFromDB } from '../io/db';
import { SerializedPxlProject, serializeSurface, shareOrDownloadBlob } from '../io/projectIO';
import { importLayeredPsdBinary } from '../io/psdIO';
import { useEditorStore } from '../store/editorStore';

const CANVAS_PRESETS = [
  { label: '16×16', sub: 'Micro Icon', w: 16, h: 16 },
  { label: '32×32', sub: 'Classic Sprite', w: 32, h: 32 },
  { label: '64×64', sub: 'Character', w: 64, h: 64 },
  { label: '128×128', sub: 'Detailed Sprite', w: 128, h: 128 },
  { label: '320×180', sub: '16:9 Retro Scene', w: 320, h: 180 },
  { label: '512×512', sub: 'Large Scene', w: 512, h: 512 },
  { label: '1024×1024', sub: 'HD Illustration', w: 1024, h: 1024 },
];

export const ProjectGalleryModal: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const galleryProjects = useEditorStore((s) => s.galleryProjects);
  const storagePersisted = useEditorStore((s) => s.storagePersisted);
  const currentProjectId = useEditorStore((s) => s.projectId);

  const initGallery = useEditorStore((s) => s.initGallery);
  const createNewProject = useEditorStore((s) => s.createNewProject);
  const openProjectById = useEditorStore((s) => s.openProjectById);
  const deleteProjectById = useEditorStore((s) => s.deleteProjectById);
  const importSerializedProject = useEditorStore((s) => s.importSerializedProject);
  const showToast = useEditorStore((s) => s.showToast);

  const [newName, setNewName] = useState('New Artwork');
  const [customW, setCustomW] = useState(64);
  const [customH, setCustomH] = useState(64);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      void initGallery();
    }
  }, [open, initGallery]);

  if (!open) return null;

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const lowerName = file.name.toLowerCase();

      if (lowerName.endsWith('.ase') || lowerName.endsWith('.aseprite')) {
        const ab = await file.arrayBuffer();
        const proj = await importAsepriteBinary(ab, file.name);
        await importSerializedProject(proj);
        showToast(
          `Imported Aseprite "${proj.name}" (${proj.width}×${proj.height}, ${proj.frames?.length ?? 1}F)`
        );
        onClose();
        return;
      }

      if (lowerName.endsWith('.psd')) {
        const ab = await file.arrayBuffer();
        const proj = importLayeredPsdBinary(ab, file.name);
        await importSerializedProject(proj);
        showToast(
          `Imported PSD "${proj.name}" (${proj.layers.length} layers)`
        );
        onClose();
        return;
      }

      if (lowerName.endsWith('.pxl') || file.type === 'application/json') {
        const text = await file.text();
        const parsed = JSON.parse(text) as SerializedPxlProject;
        if (parsed.format !== 'pixelforge-pxl' || !parsed.width || !parsed.height) {
          showToast('Invalid .pxl project file');
          return;
        }
        await importSerializedProject(parsed);
        showToast(`Opened "${parsed.name}"`);
        onClose();
        return;
      }

      if (file.type.startsWith('image/') || file.name.toLowerCase().endsWith('.png')) {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = async () => {
          const w = Math.min(2048, img.width);
          const h = Math.min(2048, img.height);
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          const ctx = c.getContext('2d');
          if (ctx) {
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(img, 0, 0, w, h);
            const imgData = ctx.getImageData(0, 0, w, h);
            const surf = new TiledSurface(w, h);
            const d = imgData.data;
            for (let y = 0; y < h; y++) {
              for (let x = 0; x < w; x++) {
                const idx = (y * w + x) * 4;
                const a = d[idx + 3];
                if (a > 0) {
                  surf.setPixel(x, y, packRGBA(d[idx], d[idx + 1], d[idx + 2], a));
                }
              }
            }
            const extractedPal = extractPaletteFromImageData(d, 64);
            const layerId = `layer_${Date.now()}`;
            const proj: SerializedPxlProject = {
              format: 'pixelforge-pxl',
              version: 1,
              id: `proj_${Date.now()}`,
              name: file.name.replace(/\.[^.]+$/, ''),
              createdAt: Date.now(),
              updatedAt: Date.now(),
              width: w,
              height: h,
              palette: extractedPal,
              layers: [
                {
                  id: layerId,
                  name: 'Imported PNG',
                  type: 'layer',
                  parentId: null,
                  visible: true,
                  locked: false,
                  alphaLock: false,
                  clippingMask: false,
                  opacity: 100,
                  blendMode: 'normal',
                },
              ],
              activeLayerId: layerId,
              surfaces: {
                [layerId]: serializeSurface(surf),
              },
              thumbnailDataUrl: c.toDataURL('image/png'),
            };
            await importSerializedProject(proj);
            showToast(`Imported PNG (${w}×${h})`);
            onClose();
          }
          URL.revokeObjectURL(url);
        };
        img.src = url;
      }
    } catch {
      showToast('Failed to import file');
    }
  };

  const handleShareSavedProject = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const proj = await loadProjectFromDB(id);
    if (!proj) return;
    const blob = new Blob([JSON.stringify(proj)], { type: 'application/json' });
    const safeName = proj.name.replace(/[^a-zA-Z0-9_-]/g, '_') || 'artwork';
    await shareOrDownloadBlob(blob, `${safeName}.pxl`, 'application/octet-stream', true);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2>PixelForge Studio — Local Projects</h2>
            <p className="modal-sub">
              <HardDrive size={12} /> 100% Offline Device Storage{' '}
              {storagePersisted ? '(Protected)' : '(IndexedDB)'}
            </p>
          </div>
          <div className="modal-header-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => importInputRef.current?.click()}
            >
              <Upload size={15} />
              <span>Import .pxl / .ase / .psd / .png</span>
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept=".pxl,.ase,.aseprite,.psd,.json,.png,image/png"
              style={{ display: 'none' }}
              onChange={handleImportFile}
            />
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          {/* New Canvas Section */}
          <div className="gallery-new-box">
            <div className="new-canvas-form">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Project name..."
                className="studio-input"
              />
              <div className="dim-inputs">
                <label>
                  W
                  <input
                    type="number"
                    min={4}
                    max={2048}
                    value={customW}
                    onChange={(e) => setCustomW(Number(e.target.value))}
                  />
                </label>
                <span>×</span>
                <label>
                  H
                  <input
                    type="number"
                    min={4}
                    max={2048}
                    value={customH}
                    onChange={(e) => setCustomH(Number(e.target.value))}
                  />
                </label>
              </div>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  createNewProject(newName, customW, customH);
                  onClose();
                }}
              >
                <Plus size={16} /> Create Canvas
              </button>
            </div>

            <div className="preset-pills">
              {CANVAS_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className={`preset-card ${customW === p.w && customH === p.h ? 'selected' : ''}`}
                  onClick={() => {
                    setCustomW(p.w);
                    setCustomH(p.h);
                  }}
                  onDoubleClick={() => {
                    createNewProject(newName, p.w, p.h);
                    onClose();
                  }}
                >
                  <strong>{p.label}</strong>
                  <span>{p.sub}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Saved Projects Grid */}
          <h3 className="section-heading">Saved on This Device ({galleryProjects.length})</h3>
          {galleryProjects.length === 0 ? (
            <div className="empty-gallery">
              <FolderOpen size={28} />
              <p>No saved projects yet. Your drawings auto-save locally while you work.</p>
            </div>
          ) : (
            <div className="gallery-grid">
              {galleryProjects.map((proj) => (
                <div
                  key={proj.id}
                  className={`gallery-item ${proj.id === currentProjectId ? 'current' : ''}`}
                  onClick={async () => {
                    await openProjectById(proj.id);
                    onClose();
                  }}
                >
                  <div className="gallery-thumb-wrap">
                    {proj.thumbnailDataUrl ? (
                      <img src={proj.thumbnailDataUrl} alt={proj.name} className="gallery-thumb" />
                    ) : (
                      <span className="no-thumb">
                        {proj.width}×{proj.height}
                      </span>
                    )}
                  </div>
                  <div className="gallery-info">
                    <strong>{proj.name}</strong>
                    <span>
                      {proj.width}×{proj.height} · {proj.layerCount}L · {proj.frameCount ?? 1}F ·{' '}
                      {new Date(proj.updatedAt).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="gallery-actions">
                    <button
                      type="button"
                      className="icon-btn-sm"
                      onClick={(e) => handleShareSavedProject(proj.id, e)}
                      title="Export / Share .pxl Project File"
                    >
                      <Share2 size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn-sm danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteProjectById(proj.id);
                      }}
                      title="Delete Project"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
