import React, { useEffect, useRef, useState } from 'react';
import { RotateCw } from 'lucide-react';
import {
  OtioClip,
  OtioTimeline,
  computeEffectiveClipParams,
  findClipById,
} from '../core/otioSchema';
import { buildCompositorLayersAtFrame } from '../engine/frameEvaluator';
import { BrowserGpuCompositor } from '../engine/gpuCompositor';

interface ProgramMonitorProps {
  timeline: OtioTimeline;
  playheadFrame: number;
  selectedClipId: string | null;
  showTransformOverlay?: boolean;
  onUpdateTransform?: (clipId: string, patch: { positionX?: number; positionY?: number; scaleX?: number; scaleY?: number; rotation?: number }) => void;
  onScopePixels?: (pixels: Uint8ClampedArray) => void;
  className?: string;
  compact?: boolean;
}

export const ProgramMonitor: React.FC<ProgramMonitorProps> = ({
  timeline,
  playheadFrame,
  selectedClipId,
  showTransformOverlay = false,
  onUpdateTransform,
  onScopePixels,
  className = '',
  compact = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const compositorRef = useRef<BrowserGpuCompositor | null>(null);
  const onScopePixelsRef = useRef(onScopePixels);
  onScopePixelsRef.current = onScopePixels;

  const [dragMode, setDragMode] = useState<'move' | 'scale' | 'rotate' | null>(null);
  const dragStartRef = useRef<{
    x: number;
    y: number;
    posX: number;
    posY: number;
    scale: number;
    rot: number;
  } | null>(null);

  const settings = timeline.metadata['cutcraft.settings'];
  const aspectStyle =
    settings.aspectRatio === '9:16'
      ? '9 / 16'
      : settings.aspectRatio === '1:1'
      ? '1 / 1'
      : '16 / 9';

  // Mount WebGPU / WebGL2 / Canvas2D compositor once
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const comp = new BrowserGpuCompositor();
    compositorRef.current = comp;
    let active = true;

    void comp.initialize(canvas).then(() => {
      if (!active) return;
      comp.resize(settings.width, settings.height, settings.previewResolution);
      const layers = buildCompositorLayersAtFrame(timeline, playheadFrame, {
        width: settings.width,
        height: settings.height,
        useProxy: settings.useProxies,
      });
      comp.renderFrame(layers);
      if (onScopePixelsRef.current) {
        const px = comp.readPixelsForScopes();
        if (px) onScopePixelsRef.current(px);
      }
    });

    return () => {
      active = false;
      comp.dispose();
      compositorRef.current = null;
    };
    // Mount once for stable GPU context
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Render on timeline / playhead / resolution changes (on-demand — zero idle 60Hz spin!)
  useEffect(() => {
    const comp = compositorRef.current;
    if (!comp) return;
    comp.resize(settings.width, settings.height, settings.previewResolution);
    const layers = buildCompositorLayersAtFrame(timeline, playheadFrame, {
      width: settings.width,
      height: settings.height,
      useProxy: settings.useProxies,
    });
    comp.renderFrame(layers);
    if (onScopePixelsRef.current) {
      const px = comp.readPixelsForScopes();
      if (px) onScopePixelsRef.current(px);
    }
  }, [timeline, playheadFrame, settings.width, settings.height, settings.previewResolution, settings.useProxies]);

  const selectedEntry = selectedClipId ? findClipById(timeline, selectedClipId) : null;
  const activeTransformClip: OtioClip | null =
    selectedEntry && selectedEntry.track.kind === 'Video' ? selectedEntry.clip : null;
  const eff = activeTransformClip ? computeEffectiveClipParams(activeTransformClip, 0) : null;

  const beginDrag = (mode: 'move' | 'scale' | 'rotate', e: React.PointerEvent) => {
    if (!activeTransformClip || !eff || !onUpdateTransform) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDragMode(mode);
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      posX: eff.transform.positionX,
      posY: eff.transform.positionY,
      scale: eff.transform.scaleX,
      rot: eff.transform.rotation,
    };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragMode || !dragStartRef.current || !activeTransformClip || !onUpdateTransform || !containerRef.current) {
      return;
    }
    const rect = containerRef.current.getBoundingClientRect();
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;

    if (dragMode === 'move') {
      const nextX = Number(Math.max(-1, Math.min(1, dragStartRef.current.posX + (dx / rect.width) * 2)).toFixed(2));
      const nextY = Number(Math.max(-1, Math.min(1, dragStartRef.current.posY + (dy / rect.height) * 2)).toFixed(2));
      onUpdateTransform(activeTransformClip.id, { positionX: nextX, positionY: nextY });
    } else if (dragMode === 'scale') {
      const delta = (dx - dy) / Math.max(120, rect.width);
      const nextScale = Number(Math.max(0.25, Math.min(3, dragStartRef.current.scale + delta)).toFixed(2));
      onUpdateTransform(activeTransformClip.id, { scaleX: nextScale, scaleY: nextScale });
    } else if (dragMode === 'rotate') {
      const nextRot = Math.round(dragStartRef.current.rot + dx * 0.6);
      onUpdateTransform(activeTransformClip.id, { rotation: nextRot });
    }
  };

  const endDrag = () => {
    setDragMode(null);
    dragStartRef.current = null;
  };

  return (
    <div
      className={`relative flex items-center justify-center w-full h-full overflow-hidden select-none ${className}`}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div
        ref={containerRef}
        style={{ aspectRatio: aspectStyle }}
        className={`relative bg-[#0b0d11] shadow-2xl overflow-hidden border border-[#2a2f3d] ${
          settings.aspectRatio === '9:16'
            ? 'h-full max-h-full w-auto'
            : compact
            ? 'w-full max-h-full'
            : 'w-full max-w-full max-h-full'
        }`}
      >
        <canvas
          ref={canvasRef}
          data-testid="program-monitor-canvas"
          className="w-full h-full block object-contain"
        />

        {/* Interactive on-canvas Transform Bounding Box (matching Simple Mode reference) */}
        {showTransformOverlay && activeTransformClip && eff && (
          <div
            onPointerDown={(e) => beginDrag('move', e)}
            style={{
              left: `${50 + eff.transform.positionX * 25}%`,
              top: `${50 + eff.transform.positionY * 25}%`,
              width: `${Math.min(96, Math.max(24, eff.transform.scaleX * 82))}%`,
              height: `${Math.min(96, Math.max(24, eff.transform.scaleY * 82))}%`,
              transform: `translate(-50%, -50%) rotate(${eff.transform.rotation}deg)`,
            }}
            className="absolute border-[1.5px] border-[#4ea1ff] cursor-move pointer-events-auto"
          >
            {/* Inner safe-frame guide matching Simple reference */}
            <div className="absolute inset-[7%] border border-[#4ea1ff]/65 pointer-events-none" />

            {/* 8 Scale handles */}
            {[
              '-top-1.5 -left-1.5 cursor-nwse-resize',
              '-top-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize',
              '-top-1.5 -right-1.5 cursor-nesw-resize',
              'top-1/2 -left-1.5 -translate-y-1/2 cursor-ew-resize',
              'top-1/2 -right-1.5 -translate-y-1/2 cursor-ew-resize',
              '-bottom-1.5 -left-1.5 cursor-nesw-resize',
              '-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize',
              '-bottom-1.5 -right-1.5 cursor-nwse-resize',
            ].map((posClass, idx) => (
              <button
                key={idx}
                type="button"
                aria-label="Resize video frame"
                onPointerDown={(e) => beginDrag('scale', e)}
                className={`absolute w-3 h-3 rounded-[2px] bg-white border-[1.5px] border-[#3b82f6] shadow ${posClass}`}
              />
            ))}

            {/* Center rotation handle */}
            <button
              type="button"
              aria-label="Rotate video frame"
              onPointerDown={(e) => beginDrag('rotate', e)}
              className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-[#13151a]/75 border border-[#4ea1ff] flex items-center justify-center text-[#7cc0ff] hover:bg-[#1e2636] cursor-grab"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Social Safe-Zone Overlay Guides (9:16 Reels/TikTok/Shorts, 4:5 IG, 1:1 Square, 16:9 Broadcast) */}
        {settings.safeZoneOverlay && settings.safeZoneOverlay !== 'none' && (
          <div
            data-testid="safe-zone-overlay"
            className="absolute inset-0 pointer-events-none z-20"
          >
            {settings.safeZoneOverlay === '9:16' && (
              <>
                {/* Top status / camera notch safe bar */}
                <div className="absolute top-0 left-0 right-0 h-[11%] bg-rose-500/12 border-b border-dashed border-rose-400/70 flex items-end justify-center pb-0.5">
                  <span className="text-[9px] font-mono-tabular text-rose-200/90 uppercase tracking-wider">
                    Top UI Safe (11%)
                  </span>
                </div>
                {/* Right social action icons rail (Like / Comment / Share) */}
                <div className="absolute top-[38%] bottom-[22%] right-0 w-[15%] bg-rose-500/12 border-l border-dashed border-rose-400/70 flex items-center justify-center">
                  <span className="text-[8px] font-mono-tabular text-rose-200/90 -rotate-90 whitespace-nowrap">
                    Actions Rail
                  </span>
                </div>
                {/* Bottom caption & handle exclusion zone */}
                <div className="absolute bottom-0 left-0 right-0 h-[22%] bg-rose-500/15 border-t border-dashed border-rose-400/70 flex items-start justify-center pt-1">
                  <span className="text-[9px] font-mono-tabular text-rose-200/90 uppercase tracking-wider">
                    9:16 Reels / TikTok / Shorts Caption Safe
                  </span>
                </div>
              </>
            )}

            {settings.safeZoneOverlay === '4:5' && (
              <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 h-full aspect-[4/5] max-w-full border-x-2 border-dashed border-amber-400/80 bg-transparent">
                <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/70 text-[9px] font-mono-tabular text-amber-300">
                  4:5 IG Feed Safe
                </span>
              </div>
            )}

            {settings.safeZoneOverlay === '1:1' && (
              <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 h-full aspect-square max-w-full border-2 border-dashed border-cyan-400/80">
                <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/70 text-[9px] font-mono-tabular text-cyan-300">
                  1:1 Square Safe
                </span>
              </div>
            )}

            {settings.safeZoneOverlay === '16:9' && (
              <>
                <div className="absolute inset-[5%] border border-dashed border-sky-400/70" />
                <div className="absolute inset-[10%] border border-dashed border-emerald-400/80">
                  <span className="absolute top-1 left-1.5 px-1 py-0.5 rounded bg-black/70 text-[9px] font-mono-tabular text-emerald-300">
                    Title Safe (80%) · Action Safe (90%)
                  </span>
                </div>
              </>
            )}
          </div>
        )}

        {/* Subtle Proxy Mode indicator on monitor corner when enabled */}
        {settings.useProxies && (
          <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-[10px] font-mono-tabular font-medium text-amber-200 pointer-events-none z-30">
            PROXY ({settings.previewResolution})
          </div>
        )}
      </div>
    </div>
  );
};
