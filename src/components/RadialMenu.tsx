import React from 'react';
import {
  Eraser,
  FlipHorizontal2,
  Maximize2,
  PaintBucket,
  Pencil,
  Pipette,
  Redo2,
  Undo2,
} from 'lucide-react';
import { useEditorStore } from '../store/editorStore';

export const RadialMenu: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const setTool = useEditorStore((s) => s.setTool);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const flipActiveTarget = useEditorStore((s) => s.flipActiveTarget);
  const prefs = useEditorStore((s) => s.prefs);
  const updatePrefs = useEditorStore((s) => s.updatePrefs);

  if (!open) return null;

  const items = [
    {
      label: 'Pencil',
      icon: <Pencil size={18} />,
      action: () => setTool('pencil'),
    },
    {
      label: 'Eraser',
      icon: <Eraser size={18} />,
      action: () => setTool('eraser'),
    },
    {
      label: 'Bucket',
      icon: <PaintBucket size={18} />,
      action: () => setTool('bucket'),
    },
    {
      label: 'Picker',
      icon: <Pipette size={18} />,
      action: () => setTool('eyedropper'),
    },
    {
      label: 'Undo',
      icon: <Undo2 size={18} />,
      action: () => undo(),
    },
    {
      label: 'Redo',
      icon: <Redo2 size={18} />,
      action: () => redo(),
    },
    {
      label: 'Flip H',
      icon: <FlipHorizontal2 size={18} />,
      action: () => flipActiveTarget('h'),
    },
    {
      label: prefs.focusMode ? 'Exit Focus' : 'Focus UI',
      icon: <Maximize2 size={18} />,
      action: () => updatePrefs({ focusMode: !prefs.focusMode }),
    },
  ];

  const radius = 104;

  return (
    <div className="radial-backdrop" onPointerDown={onClose}>
      <div className="radial-wheel" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" className="radial-center-btn" onClick={onClose}>
          Close
        </button>
        {items.map((item, index) => {
          const angle = (index / items.length) * Math.PI * 2 - Math.PI / 2;
          const x = Math.cos(angle) * radius;
          const y = Math.sin(angle) * radius;
          return (
            <button
              key={item.label}
              type="button"
              className="radial-item-btn"
              style={{
                transform: `translate(${x}px, ${y}px)`,
              }}
              onClick={() => {
                item.action();
                onClose();
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
