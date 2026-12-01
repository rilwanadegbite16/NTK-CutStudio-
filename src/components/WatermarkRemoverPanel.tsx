/**
 * Non-Destructive Watermark & Logo Remover Panel.
 * Shared across Simple Mode, Pro Mode, and Mobile PWA.
 * Supports one-click corner presets, 3 real pixel algorithms
 * (Smart Inpaint, Soft Blur, Adjacent Patch Clone), Before/After toggle,
 * and direct interactive drag/resize on the Program Monitor.
 */

import React from 'react';
import { Eraser, Eye, EyeOff, Plus, Trash2, Sparkles } from 'lucide-react';
import { EditCommand } from '../core/commandStore';
import { OtioClip } from '../core/otioSchema';
import {
  WATERMARK_CORNER_PRESETS,
  WatermarkCornerPreset,
  WatermarkRemovalMode,
  WatermarkRemovalRegion,
  createWatermarkRegion,
} from '../core/watermarkRemoval';

interface WatermarkRemoverPanelProps {
  targetClip: OtioClip | null;
  onDispatch: (cmd: EditCommand) => boolean | void;
  compact?: boolean;
}

const MODE_OPTIONS: Array<{ id: WatermarkRemovalMode; label: string; hint: string }> = [
  { id: 'inpaint', label: 'Smart Inpaint', hint: 'Fills seamlessly from clean surrounding pixels' },
  { id: 'blur', label: 'Soft Blur', hint: 'Smooth privacy & logo blur over the box' },
  { id: 'clone', label: 'Patch Clone', hint: 'Copies adjacent clean texture onto the logo' },
];

export const WatermarkRemoverPanel: React.FC<WatermarkRemoverPanelProps> = ({
  targetClip,
  onDispatch,
  compact = false,
}) => {
  if (!targetClip) {
    return (
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-xs text-zinc-400">
        Import or select a video clip on the timeline to remove watermarks or corner logos.
      </div>
    );
  }

  const regions: WatermarkRemovalRegion[] =
    targetClip.metadata['cutcraft.pro'].watermarkRemovals || [];

  const handleAddCorner = (preset: WatermarkCornerPreset) => {
    const region = createWatermarkRegion(preset);
    onDispatch({
      type: 'ADD_WATERMARK_REMOVAL',
      clipId: targetClip.id,
      region,
    });
  };

  const handleUpdate = (regionId: string, patch: Partial<WatermarkRemovalRegion>) => {
    onDispatch({
      type: 'UPDATE_WATERMARK_REMOVAL',
      clipId: targetClip.id,
      regionId,
      patch,
    });
  };

  const handleRemove = (regionId: string) => {
    onDispatch({
      type: 'REMOVE_WATERMARK_REMOVAL',
      clipId: targetClip.id,
      regionId,
    });
  };

  const handleClearAll = () => {
    onDispatch({
      type: 'CLEAR_WATERMARK_REMOVALS',
      clipId: targetClip.id,
    });
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Eraser className="h-3.5 w-3.5 text-cyan-400" />
          <span className="text-xs font-semibold text-zinc-100">Watermark & Logo Remover</span>
        </div>
        {regions.length > 0 && (
          <button
            type="button"
            onClick={handleClearAll}
            className="text-[11px] font-medium text-zinc-400 hover:text-red-400"
          >
            Clear All
          </button>
        )}
      </div>

      <p className="text-[11px] leading-snug text-zinc-400">
        Pick a corner below to erase a watermark on{' '}
        <span className="font-medium text-zinc-200">{targetClip.name}</span>. Drag or resize the
        cyan box right on the preview.
      </p>

      {/* One-click corner presets */}
      <div className={`grid gap-1.5 ${compact ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {WATERMARK_CORNER_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => handleAddCorner(preset.id)}
            className="flex items-center justify-center gap-1 rounded-md border border-zinc-700/90 bg-zinc-900 px-2 py-1.5 text-[11px] font-medium text-zinc-200 transition hover:border-cyan-500/70 hover:bg-cyan-950/30 hover:text-white"
          >
            <Plus className="h-3 w-3 text-cyan-400" />
            <span>{preset.label}</span>
          </button>
        ))}
      </div>

      {/* Active watermark removal boxes */}
      {regions.length === 0 ? (
        <div className="rounded-md border border-dashed border-zinc-800 bg-zinc-950/50 px-3 py-2.5 text-[11px] text-zinc-500">
          No watermark areas added yet. Click any corner preset above to cover and erase a logo in
          both preview and export.
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {regions.map((reg, index) => (
            <div
              key={reg.id}
              className="flex flex-col gap-2 rounded-lg border border-zinc-800 bg-[#181c24] p-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Sparkles className="h-3 w-3 shrink-0 text-cyan-400" />
                  <span className="truncate text-[11px] font-semibold text-zinc-100">
                    {reg.label || `Area ${index + 1}`}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleUpdate(reg.id, { enabled: !reg.enabled })}
                    title={reg.enabled ? 'Hide (Before)' : 'Show (After)'}
                    aria-label={
                      reg.enabled
                        ? `Hide ${reg.label || `Area ${index + 1}`}`
                        : `Show ${reg.label || `Area ${index + 1}`}`
                    }
                    className={`rounded px-1.5 py-1 text-[10px] font-medium transition ${
                      reg.enabled
                        ? 'bg-cyan-500/20 text-cyan-300 hover:bg-cyan-500/30'
                        : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {reg.enabled ? (
                      <span className="flex items-center gap-1">
                        <Eye className="h-3 w-3" /> Active
                      </span>
                    ) : (
                      <span className="flex items-center gap-1">
                        <EyeOff className="h-3 w-3" /> Bypass
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemove(reg.id)}
                    title="Remove area"
                    aria-label={`Delete ${reg.label || `Area ${index + 1}`}`}
                    className="rounded p-1 text-zinc-400 hover:bg-red-950/60 hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Removal mode selector */}
              <div className="grid grid-cols-3 gap-1">
                {MODE_OPTIONS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    title={m.hint}
                    onClick={() => handleUpdate(reg.id, { mode: m.id })}
                    className={`rounded py-1 text-[10px] font-medium transition ${
                      reg.mode === m.id
                        ? 'bg-[#3B82F6] text-white'
                        : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {/* Position & Size controls */}
              <div className="grid grid-cols-2 gap-x-2.5 gap-y-1.5">
                <label className="flex flex-col gap-0.5">
                  <div className="flex justify-between text-[10px] text-zinc-400">
                    <span>Left (X)</span>
                    <span className="font-mono text-zinc-300">{Math.round(reg.x * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={96}
                    value={Math.round(reg.x * 100)}
                    onChange={(e) => handleUpdate(reg.id, { x: Number(e.target.value) / 100 })}
                    className="h-1.5 w-full accent-cyan-400"
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <div className="flex justify-between text-[10px] text-zinc-400">
                    <span>Top (Y)</span>
                    <span className="font-mono text-zinc-300">{Math.round(reg.y * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={96}
                    value={Math.round(reg.y * 100)}
                    onChange={(e) => handleUpdate(reg.id, { y: Number(e.target.value) / 100 })}
                    className="h-1.5 w-full accent-cyan-400"
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <div className="flex justify-between text-[10px] text-zinc-400">
                    <span>Width</span>
                    <span className="font-mono text-zinc-300">{Math.round(reg.width * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={4}
                    max={75}
                    value={Math.round(reg.width * 100)}
                    onChange={(e) => handleUpdate(reg.id, { width: Number(e.target.value) / 100 })}
                    className="h-1.5 w-full accent-cyan-400"
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <div className="flex justify-between text-[10px] text-zinc-400">
                    <span>Height</span>
                    <span className="font-mono text-zinc-300">{Math.round(reg.height * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={4}
                    max={75}
                    value={Math.round(reg.height * 100)}
                    onChange={(e) => handleUpdate(reg.id, { height: Number(e.target.value) / 100 })}
                    className="h-1.5 w-full accent-cyan-400"
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <div className="flex justify-between text-[10px] text-zinc-400">
                    <span>Feather</span>
                    <span className="font-mono text-zinc-300">
                      {Math.round(reg.feather * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(reg.feather * 100)}
                    onChange={(e) =>
                      handleUpdate(reg.id, { feather: Number(e.target.value) / 100 })
                    }
                    className="h-1.5 w-full accent-[#3B82F6]"
                  />
                </label>

                <label className="flex flex-col gap-0.5">
                  <div className="flex justify-between text-[10px] text-zinc-400">
                    <span>Strength</span>
                    <span className="font-mono text-zinc-300">
                      {Math.round(reg.strength * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    value={Math.round(reg.strength * 100)}
                    onChange={(e) =>
                      handleUpdate(reg.id, { strength: Number(e.target.value) / 100 })
                    }
                    className="h-1.5 w-full accent-[#3B82F6]"
                  />
                </label>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
