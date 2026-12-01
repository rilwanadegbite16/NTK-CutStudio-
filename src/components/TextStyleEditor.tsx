/**
 * Live Text Overlay & Style Editor.
 * Lets users edit title/caption copy, apply one-click typography style presets,
 * customize font size, text color, background box, and vertical position across
 * Simple Mode, Pro Mode, and Mobile PWA.
 */

import React from 'react';
import { Plus, Type } from 'lucide-react';
import { EditCommand } from '../core/commandStore';
import { OtioClip, TextOverlayStyle } from '../core/otioSchema';

interface TextStyleEditorProps {
  clip: OtioClip | null;
  onDispatch: (cmd: EditCommand) => boolean | void;
  onAddNewTitle?: () => void;
  compact?: boolean;
}

const QUICK_TEXT_STYLES: Array<{
  id: string;
  label: string;
  patch: Partial<TextOverlayStyle>;
  previewColor: string;
  previewBg: string;
}> = [
  {
    id: 'bold-social',
    label: 'Bold Social',
    patch: {
      fontSize: 58,
      color: '#fde047',
      backgroundColor: 'rgba(15, 23, 42, 0.82)',
      positionY: 0.78,
      fontWeight: 800,
    },
    previewColor: '#fde047',
    previewBg: '#0f172a',
  },
  {
    id: 'cinematic-gold',
    label: 'Cinema Gold',
    patch: {
      fontSize: 48,
      color: '#fef3c7',
      backgroundColor: 'rgba(0, 0, 0, 0.45)',
      positionY: 0.84,
      fontWeight: 700,
    },
    previewColor: '#fef3c7',
    previewBg: '#1c1917',
  },
  {
    id: 'clean-pill',
    label: 'Clean Pill',
    patch: {
      fontSize: 42,
      color: '#ffffff',
      backgroundColor: 'rgba(59, 130, 246, 0.88)',
      positionY: 0.82,
      fontWeight: 700,
    },
    previewColor: '#ffffff',
    previewBg: '#2563eb',
  },
  {
    id: 'minimal-clear',
    label: 'Minimal Clear',
    patch: {
      fontSize: 50,
      color: '#ffffff',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      positionY: 0.5,
      fontWeight: 700,
    },
    previewColor: '#ffffff',
    previewBg: '#27272a',
  },
];

const COLOR_SWATCHES = ['#ffffff', '#fde047', '#38bdf8', '#fb7185', '#4ade80', '#111827'];
const BG_SWATCHES = [
  { label: 'None', value: 'rgba(0, 0, 0, 0)' },
  { label: 'Dark', value: 'rgba(15, 23, 42, 0.78)' },
  { label: 'Blue', value: 'rgba(37, 99, 235, 0.88)' },
  { label: 'Amber', value: 'rgba(217, 119, 6, 0.88)' },
  { label: 'White', value: 'rgba(255, 255, 255, 0.92)' },
];

export const TextStyleEditor: React.FC<TextStyleEditorProps> = ({
  clip,
  onDispatch,
  onAddNewTitle,
  compact = false,
}) => {
  const overlay = clip?.metadata['cutcraft.pro'].textOverlay;

  if (!clip || !overlay) {
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-zinc-800 bg-[#181c24] p-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
          <Type className="h-3.5 w-3.5 text-amber-400" />
          <span>Title & Text Styles</span>
        </div>
        <p className="text-[11px] text-zinc-400">
          Select a text clip on the timeline to customize its text & style, or add a new styled
          title at the playhead.
        </p>
        {onAddNewTitle && (
          <button
            type="button"
            onClick={onAddNewTitle}
            className="flex items-center justify-center gap-1.5 rounded-md bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/30"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Styled Title at Playhead</span>
          </button>
        )}
      </div>
    );
  }

  const update = (patch: Partial<TextOverlayStyle>) => {
    onDispatch({
      type: 'UPDATE_TEXT_OVERLAY',
      clipId: clip.id,
      patch,
    });
  };

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-amber-500/30 bg-[#181c24] p-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
          <Type className="h-3.5 w-3.5" />
          <span>Text & Style Editor</span>
        </div>
        {onAddNewTitle && (
          <button
            type="button"
            onClick={onAddNewTitle}
            className="rounded bg-zinc-800 px-2 py-0.5 text-[10px] font-medium text-zinc-200 hover:bg-zinc-700"
          >
            + New Title
          </button>
        )}
      </div>

      {/* Text input */}
      <label className="flex flex-col gap-1">
        <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-400">
          Title Text
        </span>
        <input
          type="text"
          value={overlay.text}
          onChange={(e) => update({ text: e.target.value })}
          className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-amber-400"
        />
      </label>

      {/* One-click text style presets */}
      <div>
        <span className="mb-1 block text-[10px] font-medium uppercase tracking-wider text-zinc-400">
          Quick Text Styles
        </span>
        <div className={`grid gap-1.5 ${compact ? 'grid-cols-2' : 'grid-cols-2'}`}>
          {QUICK_TEXT_STYLES.map((st) => (
            <button
              key={st.id}
              type="button"
              onClick={() => update(st.patch)}
              className="flex items-center justify-between rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-[11px] font-medium text-zinc-200 hover:border-amber-400/70"
            >
              <span>{st.label}</span>
              <span
                className="rounded px-1.5 py-0.5 text-[10px] font-bold"
                style={{ color: st.previewColor, backgroundColor: st.previewBg }}
              >
                Aa
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Size & vertical position */}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-0.5">
          <div className="flex justify-between text-[10px] text-zinc-400">
            <span>Size</span>
            <span className="font-mono text-zinc-300">{overlay.fontSize}px</span>
          </div>
          <input
            type="range"
            min={20}
            max={96}
            value={overlay.fontSize}
            onChange={(e) => update({ fontSize: Number(e.target.value) })}
            className="h-1.5 w-full accent-amber-400"
          />
        </label>

        <label className="flex flex-col gap-0.5">
          <div className="flex justify-between text-[10px] text-zinc-400">
            <span>Vertical Pos</span>
            <span className="font-mono text-zinc-300">{Math.round(overlay.positionY * 100)}%</span>
          </div>
          <input
            type="range"
            min={12}
            max={92}
            value={Math.round(overlay.positionY * 100)}
            onChange={(e) => update({ positionY: Number(e.target.value) / 100 })}
            className="h-1.5 w-full accent-amber-400"
          />
        </label>
      </div>

      {/* Text color & background */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-zinc-400">Text Color</span>
          <div className="flex items-center gap-1">
            {COLOR_SWATCHES.map((hex) => (
              <button
                key={hex}
                type="button"
                aria-label={`Set text color ${hex}`}
                onClick={() => update({ color: hex })}
                className={`h-4 w-4 rounded-full border ${
                  overlay.color.toLowerCase() === hex
                    ? 'scale-110 border-amber-400 ring-1 ring-amber-400'
                    : 'border-zinc-600'
                }`}
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-[10px] text-zinc-400">Backdrop</span>
          <div className="flex flex-wrap items-center gap-1">
            {BG_SWATCHES.map((bg) => (
              <button
                key={bg.label}
                type="button"
                onClick={() => update({ backgroundColor: bg.value })}
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  overlay.backgroundColor === bg.value
                    ? 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/60'
                    : 'bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {bg.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
