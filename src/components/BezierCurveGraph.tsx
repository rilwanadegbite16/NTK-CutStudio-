import React, { useMemo, useState } from 'react';
import { Diamond, Plus, Trash2 } from 'lucide-react';
import { EasingMode, Keyframe, OtioClip, evaluateEasing } from '../core/otioSchema';
import { evaluateSpeedAtNormalizedTime } from '../core/speedRamp';

interface BezierCurveGraphProps {
  clip: OtioClip;
  localPlayheadFrame: number;
  onAddKeyframe: (property: string, frame: number, value: number, easing: EasingMode) => void;
  onUpdateEasing: (property: string, keyframeId: string, easing: EasingMode) => void;
  onRemoveKeyframe: (property: string, keyframeId: string) => void;
  onAddPresetKeyframe?: (
    itemId: string,
    paramKey: string,
    frame: number,
    value: number,
    easing: EasingMode
  ) => void;
  onUpdatePresetEasing?: (
    itemId: string,
    paramKey: string,
    keyframeId: string,
    easing: EasingMode
  ) => void;
  onRemovePresetKeyframe?: (itemId: string, paramKey: string, keyframeId: string) => void;
}

interface TrackablePropOption {
  key: string;
  label: string;
  min: number;
  max: number;
  defaultVal: number;
  kind: 'clip' | 'preset' | 'speed-ramp';
  presetItemId?: string;
  presetParamKey?: string;
}

const BASE_PROPS: TrackablePropOption[] = [
  { key: 'scaleX', label: 'Scale', min: 0.4, max: 2.0, defaultVal: 1.0, kind: 'clip' },
  { key: 'opacity', label: 'Opacity', min: 0, max: 1, defaultVal: 1.0, kind: 'clip' },
  { key: 'positionX', label: 'Pos X', min: -1, max: 1, defaultVal: 0, kind: 'clip' },
  { key: 'volume', label: 'Volume', min: 0, max: 1.5, defaultVal: 0.85, kind: 'clip' },
];

export const BezierCurveGraph: React.FC<BezierCurveGraphProps> = ({
  clip,
  localPlayheadFrame,
  onAddKeyframe,
  onUpdateEasing,
  onRemoveKeyframe,
  onAddPresetKeyframe,
  onUpdatePresetEasing,
  onRemovePresetKeyframe,
}) => {
  const [selectedProp, setSelectedProp] = useState<string>('scaleX');
  const [selectedKfId, setSelectedKfId] = useState<string | null>(null);

  const presetStack = clip.metadata['ntkcutstudio.presetStack'] || [];
  const speedRamp = clip.metadata['cutcraft.pro'].speedRamp;

  const trackableOptions: TrackablePropOption[] = useMemo(() => {
    const opts: TrackablePropOption[] = [...BASE_PROPS];
    if (speedRamp?.enabled) {
      opts.push({
        key: '__speed_ramp__',
        label: 'Speed Ramp',
        min: 0.15,
        max: 3.0,
        defaultVal: 1.0,
        kind: 'speed-ramp',
      });
    }
    for (const item of presetStack) {
      opts.push({
        key: `preset:${item.id}:intensity`,
        label: `FX: ${item.name.slice(0, 14)} %`,
        min: 0,
        max: 100,
        defaultVal: item.intensity,
        kind: 'preset',
        presetItemId: item.id,
        presetParamKey: 'intensity',
      });
      if (item.params.rgbSplit !== undefined) {
        opts.push({
          key: `preset:${item.id}:rgbSplit`,
          label: `${item.name.slice(0, 10)} RGB`,
          min: 0,
          max: 1,
          defaultVal: item.params.rgbSplit,
          kind: 'preset',
          presetItemId: item.id,
          presetParamKey: 'rgbSplit',
        });
      }
      if (item.params.vignette !== undefined) {
        opts.push({
          key: `preset:${item.id}:vignette`,
          label: `${item.name.slice(0, 10)} Vig`,
          min: 0,
          max: 1,
          defaultVal: item.params.vignette,
          kind: 'preset',
          presetItemId: item.id,
          presetParamKey: 'vignette',
        });
      }
    }
    return opts;
  }, [presetStack, speedRamp]);

  const propMeta =
    trackableOptions.find((p) => p.key === selectedProp) || trackableOptions[0];
  const duration = Math.max(1, clip.source_range.duration.value);

  const keyframes: Keyframe[] = useMemo(() => {
    if (propMeta.kind === 'speed-ramp') {
      return [];
    }
    if (propMeta.kind === 'preset' && propMeta.presetItemId && propMeta.presetParamKey) {
      const item = presetStack.find((s) => s.id === propMeta.presetItemId);
      const raw = (item?.keyframes?.[propMeta.presetParamKey] || []) as Keyframe[];
      return [...raw].sort((a, b) => a.time.value - b.time.value);
    }
    const raw = clip.metadata['cutcraft.pro'].keyframes[propMeta.key] || [];
    return [...raw].sort((a, b) => a.time.value - b.time.value);
  }, [clip, presetStack, propMeta]);

  const activeKf = keyframes.find((k) => k.id === selectedKfId) || keyframes[0] || null;

  const w = 240;
  const h = 92;
  const padX = 12;
  const padY = 10;

  const toX = (frame: number) =>
    padX + (Math.max(0, Math.min(duration, frame)) / duration) * (w - padX * 2);
  const toY = (val: number) => {
    const norm = (val - propMeta.min) / Math.max(0.001, propMeta.max - propMeta.min);
    return h - padY - Math.max(0, Math.min(1, norm)) * (h - padY * 2);
  };

  // Sample curve path cleanly across clip duration
  const curvePath = useMemo(() => {
    const steps = 48;
    if (propMeta.kind === 'speed-ramp' && speedRamp?.enabled) {
      const pts: string[] = [];
      for (let i = 0; i <= steps; i++) {
        const normT = i / steps;
        const spd = evaluateSpeedAtNormalizedTime(speedRamp, normT);
        pts.push(`${i === 0 ? 'M' : 'L'} ${toX(normT * duration).toFixed(1)} ${toY(spd).toFixed(1)}`);
      }
      return pts.join(' ');
    }
    if (keyframes.length === 0) {
      const y = toY(propMeta.defaultVal);
      return `M ${padX} ${y} L ${w - padX} ${y}`;
    }
    const pts: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const f = (i / steps) * duration;
      let val = keyframes[0].value;
      if (f >= keyframes[keyframes.length - 1].time.value) {
        val = keyframes[keyframes.length - 1].value;
      } else {
        for (let k = 0; k < keyframes.length - 1; k++) {
          const a = keyframes[k];
          const b = keyframes[k + 1];
          if (f >= a.time.value && f <= b.time.value) {
            const t = (f - a.time.value) / Math.max(1, b.time.value - a.time.value);
            val = a.value + (b.value - a.value) * evaluateEasing(t, a.easing, a.handles);
            break;
          }
        }
      }
      pts.push(`${i === 0 ? 'M' : 'L'} ${toX(f).toFixed(1)} ${toY(val).toFixed(1)}`);
    }
    return pts.join(' ');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyframes, duration, propMeta.min, propMeta.max, propMeta.kind, speedRamp]);

  const handleQuickAdd = () => {
    if (propMeta.kind === 'speed-ramp') return;
    const clampedFrame = Math.max(0, Math.min(duration, Math.round(localPlayheadFrame)));
    const ratio = 0.3 + ((clampedFrame % 40) / 60);
    const val = Number(
      (propMeta.min + (propMeta.max - propMeta.min) * Math.min(0.95, ratio)).toFixed(2)
    );
    if (
      propMeta.kind === 'preset' &&
      propMeta.presetItemId &&
      propMeta.presetParamKey &&
      onAddPresetKeyframe
    ) {
      onAddPresetKeyframe(propMeta.presetItemId, propMeta.presetParamKey, clampedFrame, val, 'bezier');
    } else {
      onAddKeyframe(propMeta.key, clampedFrame, val, 'bezier');
    }
  };

  return (
    <div className="pt-2 border-t border-[#262b38]">
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="text-[11px] font-semibold text-[#d2d7e3]">Bezier Keyframe Curve Graph</span>
        {propMeta.kind !== 'speed-ramp' && (
          <button
            type="button"
            onClick={handleQuickAdd}
            aria-label="Add keyframe at playhead"
            className="inline-flex items-center gap-1 rounded bg-[#252b38] hover:bg-[#31394a] px-1.5 py-0.5 text-[10px] font-medium text-blue-300 transition-colors"
          >
            <Plus className="w-3 h-3" />
            <span>Key</span>
          </button>
        )}
      </div>

      {/* Property Selector (Clip Transform + Stacked Preset Parameters + Speed Ramp) */}
      <div className="flex items-center gap-1 mb-1.5 overflow-x-auto pb-0.5">
        {trackableOptions.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setSelectedProp(p.key)}
            className={`px-2 py-0.5 rounded text-[10px] font-medium whitespace-nowrap transition-colors ${
              propMeta.key === p.key
                ? p.kind === 'preset'
                  ? 'bg-violet-600 text-white'
                  : p.kind === 'speed-ramp'
                  ? 'bg-cyan-600 text-white'
                  : 'bg-blue-600 text-white'
                : 'bg-[#1f232e] text-[#8d96aa] hover:text-white'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* SVG Curve Canvas */}
      <div className="rounded border border-[#282e3d] bg-[#101319] overflow-hidden">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[92px] block">
          {[0.25, 0.5, 0.75].map((r) => (
            <line
              key={r}
              x1={padX}
              x2={w - padX}
              y1={padY + r * (h - padY * 2)}
              y2={padY + r * (h - padY * 2)}
              stroke="#1f2533"
              strokeWidth="1"
            />
          ))}
          {[0.25, 0.5, 0.75].map((r) => (
            <line
              key={r}
              y1={padY}
              y2={h - padY}
              x1={padX + r * (w - padX * 2)}
              x2={padX + r * (w - padX * 2)}
              stroke="#1f2533"
              strokeWidth="1"
            />
          ))}

          {/* Playhead line inside clip */}
          <line
            x1={toX(localPlayheadFrame)}
            x2={toX(localPlayheadFrame)}
            y1={0}
            y2={h}
            stroke="rgba(239, 68, 68, 0.7)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />

          {/* Curve line */}
          <path
            d={curvePath}
            fill="none"
            stroke={
              propMeta.kind === 'preset'
                ? '#a78bfa'
                : propMeta.kind === 'speed-ramp'
                ? '#22d3ee'
                : '#4f8df7'
            }
            strokeWidth="1.75"
          />

          {/* Speed Ramp control points */}
          {propMeta.kind === 'speed-ramp' &&
            speedRamp?.points.map((pt, idx) => (
              <circle
                key={idx}
                cx={toX(pt.normalizedTime * duration)}
                cy={toY(pt.speed)}
                r="3.5"
                fill="#22d3ee"
                stroke="#083344"
                strokeWidth="1"
              />
            ))}

          {/* Keyframe diamonds & Bezier tangent handles */}
          {keyframes.map((kf) => {
            const x = toX(kf.time.value);
            const y = toY(kf.value);
            const isSelected = activeKf?.id === kf.id;
            return (
              <g
                key={kf.id}
                onClick={() => setSelectedKfId(kf.id)}
                className="cursor-pointer"
              >
                {isSelected && kf.easing === 'bezier' && (
                  <>
                    <line x1={x - 16} y1={y + 8} x2={x + 16} y2={y - 8} stroke="#60a5fa" strokeWidth="1" />
                    <circle cx={x - 16} cy={y + 8} r="2.5" fill="#93c5fd" />
                    <circle cx={x + 16} cy={y - 8} r="2.5" fill="#93c5fd" />
                  </>
                )}
                <polygon
                  points={`${x},${y - 4.5} ${x + 4.5},${y} ${x},${y + 4.5} ${x - 4.5},${y}`}
                  fill={isSelected ? '#ffffff' : propMeta.kind === 'preset' ? '#c4b5fd' : '#60a5fa'}
                  stroke="#1d4ed8"
                  strokeWidth="1"
                />
              </g>
            );
          })}
        </svg>
      </div>

      {/* Selected Keyframe Easing Controls */}
      {activeKf && (
        <div className="mt-1.5 flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1 text-[10px] text-[#9aa3b5] font-mono-tabular">
            <Diamond className="w-3 h-3 text-blue-400" />
            <span>f{activeKf.time.value}</span>
            <span>·</span>
            <span>{activeKf.value.toFixed(propMeta.max > 10 ? 0 : 2)}</span>
          </div>
          <div className="flex items-center gap-1">
            <select
              aria-label="Keyframe easing curve"
              value={activeKf.easing}
              onChange={(e) => {
                const nextEasing = e.target.value as EasingMode;
                if (
                  propMeta.kind === 'preset' &&
                  propMeta.presetItemId &&
                  propMeta.presetParamKey &&
                  onUpdatePresetEasing
                ) {
                  onUpdatePresetEasing(
                    propMeta.presetItemId,
                    propMeta.presetParamKey,
                    activeKf.id,
                    nextEasing
                  );
                } else {
                  onUpdateEasing(propMeta.key, activeKf.id, nextEasing);
                }
              }}
              className="rounded border border-[#2d3342] bg-[#1a1e28] px-1.5 py-0.5 text-[10px] text-[#dce1ec] focus:outline-none focus:border-blue-500"
            >
              <option value="linear">Linear</option>
              <option value="ease-in">Ease In</option>
              <option value="ease-out">Ease Out</option>
              <option value="ease-in-out">Ease In-Out</option>
              <option value="bezier">Bezier</option>
            </select>
            <button
              type="button"
              onClick={() => {
                if (
                  propMeta.kind === 'preset' &&
                  propMeta.presetItemId &&
                  propMeta.presetParamKey &&
                  onRemovePresetKeyframe
                ) {
                  onRemovePresetKeyframe(propMeta.presetItemId, propMeta.presetParamKey, activeKf.id);
                } else {
                  onRemoveKeyframe(propMeta.key, activeKf.id);
                }
              }}
              aria-label="Delete selected keyframe"
              className="p-1 rounded text-[#8c95a8] hover:text-red-400 hover:bg-[#252a36]"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
