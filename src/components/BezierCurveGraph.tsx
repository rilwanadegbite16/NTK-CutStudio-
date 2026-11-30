import React, { useMemo, useState } from 'react';
import { Diamond, Plus, Trash2 } from 'lucide-react';
import { EasingMode, Keyframe, OtioClip, evaluateEasing } from '../core/otioSchema';

interface BezierCurveGraphProps {
  clip: OtioClip;
  localPlayheadFrame: number;
  onAddKeyframe: (property: string, frame: number, value: number, easing: EasingMode) => void;
  onUpdateEasing: (property: string, keyframeId: string, easing: EasingMode) => void;
  onRemoveKeyframe: (property: string, keyframeId: string) => void;
}

const TRACKABLE_PROPS: Array<{ key: string; label: string; min: number; max: number; defaultVal: number }> = [
  { key: 'scaleX', label: 'Scale', min: 0.4, max: 2.0, defaultVal: 1.0 },
  { key: 'opacity', label: 'Opacity', min: 0, max: 1, defaultVal: 1.0 },
  { key: 'positionX', label: 'Position X', min: -1, max: 1, defaultVal: 0 },
  { key: 'volume', label: 'Volume', min: 0, max: 1.5, defaultVal: 0.85 },
];

export const BezierCurveGraph: React.FC<BezierCurveGraphProps> = ({
  clip,
  localPlayheadFrame,
  onAddKeyframe,
  onUpdateEasing,
  onRemoveKeyframe,
}) => {
  const [selectedProp, setSelectedProp] = useState<string>('scaleX');
  const [selectedKfId, setSelectedKfId] = useState<string | null>(null);

  const propMeta = TRACKABLE_PROPS.find((p) => p.key === selectedProp) || TRACKABLE_PROPS[0];
  const duration = Math.max(1, clip.source_range.duration.value);
  const keyframes: Keyframe[] = useMemo(() => {
    const raw = clip.metadata['cutcraft.pro'].keyframes[selectedProp] || [];
    return [...raw].sort((a, b) => a.time.value - b.time.value);
  }, [clip, selectedProp]);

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
    if (keyframes.length === 0) {
      const y = toY(propMeta.defaultVal);
      return `M ${padX} ${y} L ${w - padX} ${y}`;
    }
    const pts: string[] = [];
    const steps = 48;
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
  }, [keyframes, duration, propMeta.min, propMeta.max]);

  const handleQuickAdd = () => {
    const clampedFrame = Math.max(0, Math.min(duration, Math.round(localPlayheadFrame)));
    const midVal = Number(
      (propMeta.min + (propMeta.max - propMeta.min) * (0.45 + ((clampedFrame % 30) / 80))).toFixed(2)
    );
    onAddKeyframe(selectedProp, clampedFrame, midVal, 'bezier');
  };

  return (
    <div className="pt-2 border-t border-[#262b38]">
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="text-[11px] font-semibold text-[#d2d7e3]">Bezier Keyframe Curve Graph</span>
        <button
          type="button"
          onClick={handleQuickAdd}
          aria-label="Add keyframe at playhead"
          className="inline-flex items-center gap-1 rounded bg-[#252b38] hover:bg-[#31394a] px-1.5 py-0.5 text-[10px] font-medium text-blue-300 transition-colors"
        >
          <Plus className="w-3 h-3" />
          <span>Key</span>
        </button>
      </div>

      {/* Property Selector */}
      <div className="flex items-center gap-1 mb-1.5 overflow-x-auto">
        {TRACKABLE_PROPS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setSelectedProp(p.key)}
            className={`px-2 py-0.5 rounded text-[10px] font-medium whitespace-nowrap transition-colors ${
              selectedProp === p.key
                ? 'bg-blue-600 text-white'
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
          {/* Grid lines */}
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
          <path d={curvePath} fill="none" stroke="#4f8df7" strokeWidth="1.75" />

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
                  fill={isSelected ? '#ffffff' : '#60a5fa'}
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
            <span>{activeKf.value.toFixed(2)}</span>
          </div>
          <div className="flex items-center gap-1">
            <select
              aria-label="Keyframe easing curve"
              value={activeKf.easing}
              onChange={(e) => onUpdateEasing(selectedProp, activeKf.id, e.target.value as EasingMode)}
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
              onClick={() => onRemoveKeyframe(selectedProp, activeKf.id)}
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
