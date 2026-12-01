import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Captions,
  Eraser,
  Film,
  Images,
  Mic,
  Palette,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { ClipAttributeSnapshot, EditCommand } from '../core/commandStore';
import {
  AspectRatioPreset,
  MediaReference,
  OtioClip,
  OtioTimeline,
  SafeZonePreset,
  SimpleClipModifiers,
  computeEffectiveClipParams,
  findClipById,
  getTimelineDuration,
  getTimelineTracks,
  getTrackLayout,
} from '../core/otioSchema';
import { rationalTime, toTimecode } from '../core/rationalTime';
import { aiAccelerator } from '../engine/aiAccelerator';
import { getMediaThumbnailDataUrl } from '../engine/syntheticFootage';
import { PresetEffectsStudio } from './PresetEffectsStudio';
import { ProgramMonitor } from './ProgramMonitor';
import { SlideshowCreator } from './SlideshowCreator';
import { TextStyleEditor } from './TextStyleEditor';
import { WatermarkRemoverPanel } from './WatermarkRemoverPanel';

interface MobileWorkspaceProps {
  mode: 'simple' | 'pro';
  timeline: OtioTimeline;
  playheadFrame: number;
  isPlaying: boolean;
  selectedClipId: string | null;
  copiedAttributes: ClipAttributeSnapshot | null;
  onCopyAttributes: (clip: OtioClip) => void;
  onSelectClip: (clipId: string | null) => void;
  onSeekFrame: (frame: number) => void;
  onTogglePlay: () => void;
  onDispatch: (cmd: EditCommand) => boolean | void;
  onImportFiles: (files: FileList | null) => Promise<MediaReference[]>;
  onOpenExport: () => void;
}

type MobileTab = 'edit' | 'styles' | 'transitions' | 'clean' | 'media';

const MOBILE_STYLE_PRESETS: Array<{
  id: SimpleClipModifiers['stylePreset'];
  label: string;
  swatch: string;
}> = [
  { id: 'original', label: 'Original', swatch: 'from-zinc-600 to-zinc-800' },
  { id: 'cinematic', label: 'Cinema', swatch: 'from-amber-600 to-cyan-900' },
  { id: 'warm-vlog', label: 'Warm', swatch: 'from-orange-500 to-amber-700' },
  { id: 'noir', label: 'Noir', swatch: 'from-zinc-300 to-zinc-950' },
  { id: 'vivid', label: 'Vivid', swatch: 'from-pink-500 to-indigo-600' },
];

export const MobileWorkspace: React.FC<MobileWorkspaceProps> = ({
  mode,
  timeline,
  playheadFrame,
  isPlaying,
  selectedClipId,
  copiedAttributes,
  onCopyAttributes,
  onSelectClip,
  onSeekFrame,
  onTogglePlay,
  onDispatch,
  onImportFiles,
  onOpenExport,
}) => {
  const [activeTab, setActiveTab] = useState<MobileTab>('edit');
  const [mediaSubTab, setMediaSubTab] = useState<'bin' | 'slideshow'>('bin');
  const [aiStatus, setAiStatus] = useState<string | null>(null);

  const settings = timeline.metadata['cutcraft.settings'];
  const fps = settings.fps;
  const totalDuration = getTimelineDuration(timeline);
  const tracks = getTimelineTracks(timeline);
  const v1 = tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1')
    || tracks.find((t) => t.kind === 'Video');
  const v2 = tracks.find((t) => t.kind === 'Video' && t.id !== v1?.id);

  const activeClip: OtioClip | null = useMemo(() => {
    if (selectedClipId) {
      const f = findClipById(timeline, selectedClipId);
      if (f) return f.clip;
    }
    if (v1) {
      const first = v1.children.find((c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2');
      if (first) return first;
    }
    return null;
  }, [selectedClipId, timeline, v1]);

  const activeVideoClip: OtioClip | null = useMemo(() => {
    if (
      activeClip &&
      (activeClip.media_reference.media_kind === 'video' ||
        activeClip.media_reference.media_kind === 'image')
    ) {
      return activeClip;
    }
    if (v1) {
      const first = v1.children.find((c): c is OtioClip => c.OTIO_SCHEMA === 'Clip.2');
      if (first) return first;
    }
    return null;
  }, [activeClip, v1]);

  const eff = activeClip ? computeEffectiveClipParams(activeClip, 0) : null;
  const pro = activeClip?.metadata['cutcraft.pro'] || null;
  const pxPerSec = 26;
  const timelineWidth = Math.max(360, Math.ceil((totalDuration.value / fps) + 2) * pxPerSec);

  const handleSmartReframe = async (ratio: AspectRatioPreset) => {
    const res = await aiAccelerator.computeSmartReframe(timeline, ratio);
    onDispatch({ type: 'AI_SMART_REFRAME', aspectRatio: res.aspectRatio, offsets: res.clipOffsets });
  };

  const handleSplitAtPlayhead = () => {
    let targetTrackId: string | null = null;
    let targetClipId: string | null = null;

    if (activeClip) {
      const found = findClipById(timeline, activeClip.id);
      if (
        found &&
        !found.track.metadata['cutcraft.track'].locked &&
        playheadFrame > found.startFrame &&
        playheadFrame < found.startFrame + found.clip.source_range.duration.value
      ) {
        targetTrackId = found.track.id;
        targetClipId = found.clip.id;
      }
    }

    if (!targetClipId) {
      for (const track of tracks) {
        if (track.metadata['cutcraft.track'].locked) continue;
        const layout = getTrackLayout(track, fps);
        const hit = layout.find(
          (e) =>
            e.item.OTIO_SCHEMA === 'Clip.2' &&
            playheadFrame > e.start.value &&
            playheadFrame < e.start.value + e.duration.value
        );
        if (hit && hit.item.OTIO_SCHEMA === 'Clip.2') {
          targetTrackId = track.id;
          targetClipId = hit.item.id;
          break;
        }
      }
    }

    if (!targetTrackId || !targetClipId) {
      setAiStatus('Move the playhead inside a clip to split it.');
      return;
    }

    const ok = onDispatch({
      type: 'SPLIT_CLIP',
      trackId: targetTrackId,
      clipId: targetClipId,
      splitFrame: playheadFrame,
    });
    setAiStatus(ok === false ? 'Move playhead away from clip edge to split.' : 'Clip split at playhead.');
  };

  const handleTrimEnd = () => {
    if (!activeClip) return;
    const found = findClipById(timeline, activeClip.id);
    if (!found) return;
    const isPrimary = found.track.metadata['cutcraft.track'].code === 'V1';
    const ok = onDispatch({
      type: 'RIPPLE_TRIM',
      trackId: found.track.id,
      clipId: found.clip.id,
      edge: 'out',
      deltaFrames: -15,
      enforceSyncLock: isPrimary,
    });
    setAiStatus(ok === false ? 'Clip is already at minimum length.' : 'Trimmed clip end (-0.5s).');
  };

  const handleRippleDelete = () => {
    if (!activeClip) return;
    const found = findClipById(timeline, activeClip.id);
    if (!found) return;
    const isPrimary = found.track.metadata['cutcraft.track'].code === 'V1';
    const ok = onDispatch({
      type: 'REMOVE_CLIP',
      trackId: found.track.id,
      clipId: found.clip.id,
      ripple: isPrimary,
      enforceSyncLock: isPrimary,
    });
    if (ok !== false) {
      onSelectClip(null);
      setAiStatus('Deleted selected clip.');
    }
  };

  const handleAddTitle = () => {
    const target = v2 || v1;
    if (!target) return;
    onDispatch({
      type: 'ADD_CLIP',
      trackId: target.id,
      media: {
        OTIO_SCHEMA: 'GeneratorReference.1',
        id: `txt-${Date.now()}`,
        name: 'Title Card',
        target_url: 'generator://title',
        available_range: {
          start_time: rationalTime(0, fps),
          duration: rationalTime(fps * 5, fps),
        },
        media_kind: 'text',
        width: settings.width,
        height: settings.height,
        fps,
        binFolder: 'Graphics',
        metadata: {},
      },
      insertAtFrame: playheadFrame,
      role: 'overlay',
      textOverlayText: 'New Title Overlay',
    });
    setActiveTab('edit');
    setAiStatus('Added styled title overlay.');
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#13151a] text-[#e6e8ee] overflow-hidden">
      {/* Aspect-fitted Program Monitor */}
      <div className="h-[33vh] min-h-[200px] max-h-[280px] shrink-0 px-3 pt-2 pb-1 flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <div className="inline-flex rounded-md bg-[#1e212b] border border-[#2c3140] p-0.5">
              {(['16:9', '9:16', '1:1'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => void handleSmartReframe(r)}
                  className={`px-2 py-1 rounded text-[11px] font-semibold ${
                    settings.aspectRatio === r ? 'bg-[#464d5e] text-white' : 'text-[#9aa2b5]'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <select
              aria-label="Mobile Safe Zone Overlay"
              value={settings.safeZoneOverlay || 'none'}
              onChange={(e) =>
                onDispatch({
                  type: 'UPDATE_SETTINGS',
                  patch: { safeZoneOverlay: e.target.value as SafeZonePreset },
                })
              }
              className="rounded-md bg-[#1e212b] border border-[#2c3140] px-1.5 py-1 text-[10px] font-semibold text-[#c9d1e0]"
            >
              <option value="none">Safe Off</option>
              <option value="9:16">9:16</option>
              <option value="4:5">4:5</option>
              <option value="1:1">1:1</option>
              <option value="16:9">16:9</option>
            </select>
          </div>
          <span className="font-mono-tabular text-xs font-semibold text-red-400">
            {toTimecode(rationalTime(playheadFrame, fps), true)}
          </span>
        </div>

        <div className="flex-1 min-h-0">
          <ProgramMonitor
            timeline={timeline}
            playheadFrame={playheadFrame}
            selectedClipId={activeClip?.id || null}
            showTransformOverlay={mode === 'simple'}
            compact={true}
            onUpdateTransform={(clipId, patch) =>
              onDispatch({ type: 'UPDATE_PRO_CLIP', clipId, transform: patch })
            }
            onUpdateWatermarkRegion={(clipId, regionId, patch) =>
              onDispatch({ type: 'UPDATE_WATERMARK_REMOVAL', clipId, regionId, patch })
            }
            onImportFiles={(files) => void onImportFiles(files)}
          />
        </div>
      </div>

      {/* Compact Transport & Scrub Row */}
      <div className="px-3 py-1.5 border-y border-[#242834] bg-[#181b23] flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className="min-w-[44px] min-h-[40px] rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0"
        >
          {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
        </button>

        <input
          type="range"
          aria-label="Timeline playhead scrub"
          min={0}
          max={Math.max(1, totalDuration.value)}
          value={playheadFrame}
          onChange={(e) => onSeekFrame(Number(e.target.value))}
          className="nle-slider flex-1"
        />

        <button
          type="button"
          onClick={handleSplitAtPlayhead}
          aria-label="Split clip at playhead"
          className="min-w-[44px] min-h-[40px] rounded-lg bg-[#252a36] text-white flex items-center justify-center shrink-0"
        >
          <Scissors className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Middle Workspace: Touch Timeline + Active Tool Sheet */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-3">
        {/* Touch Timeline */}
        <div className="rounded-xl border border-[#262b38] bg-[#161820] p-2 overflow-x-auto">
          <div style={{ width: `${timelineWidth}px` }} className="relative space-y-1.5 py-1">
            {(mode === 'pro' ? tracks : tracks.slice(0, 3)).map((track) => {
              const layout = getTrackLayout(track, fps);
              const hdr = track.metadata['cutcraft.track'];
              return (
                <div key={track.id} className="relative h-8 flex items-center">
                  <span className="sticky left-0 z-10 w-7 text-[10px] font-mono-tabular font-semibold text-[#8f99ad] bg-[#161820]/95 pr-1">
                    {hdr.code}
                  </span>
                  <div className="relative flex-1 h-7">
                    {layout.map((entry) => {
                      if (entry.item.OTIO_SCHEMA === 'Transition.1') {
                        const left = (entry.start.value / fps) * pxPerSec;
                        const midpoint = entry.start.value + Math.round(entry.duration.value / 2);
                        return (
                          <button
                            key={entry.item.id}
                            type="button"
                            onClick={() => {
                              onSeekFrame(midpoint);
                              setActiveTab('transitions');
                            }}
                            style={{ left: `${left}px` }}
                            className="absolute top-0 z-10 h-7 px-1.5 rounded bg-[#695d36] border border-[#a18f54] text-[9px] font-semibold text-[#f4e8bf]"
                          >
                            FX
                          </button>
                        );
                      }
                      if (entry.item.OTIO_SCHEMA !== 'Clip.2') return null;
                      const clip = entry.item;
                      const left = (entry.start.value / fps) * pxPerSec;
                      const width = Math.max(42, (entry.duration.value / fps) * pxPerSec);
                      const isSel = activeClip?.id === clip.id;
                      const bg =
                        track.kind === 'Audio'
                          ? 'bg-[#3d7ce0] text-white'
                          : clip.metadata['cutcraft.pro'].textOverlay
                          ? 'bg-[#f1cd4b] text-[#171612]'
                          : 'bg-[#38b87c] text-[#082216]';
                      return (
                        <button
                          key={clip.id}
                          type="button"
                          onClick={() => onSelectClip(clip.id)}
                          style={{ left: `${left}px`, width: `${width}px` }}
                          className={`absolute top-0 h-7 rounded-md px-2 text-[10px] font-semibold truncate text-left ${bg} ${
                            isSel ? 'ring-2 ring-white' : ''
                          }`}
                        >
                          {clip.name.replace(/_/g, ' ')}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            {/* Mobile Playhead */}
            <div
              style={{ left: `${28 + (playheadFrame / fps) * pxPerSec}px` }}
              className="absolute top-0 bottom-0 w-[2px] bg-red-500 pointer-events-none"
            />
          </div>
        </div>

        {/* Active Drawer Section */}
        <div className="rounded-xl border border-[#262b38] bg-[#191c24] p-3">
          {activeTab === 'edit' && (
            <div className="space-y-3">
              {activeClip && eff && pro ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">
                        {activeClip.name.replace(/_/g, ' ')}
                      </div>
                      <div className="text-[10px] font-mono-tabular text-[#8e97ab]">
                        {mode === 'pro' ? 'Pro Keyframe Inspector' : 'Simple Non-Destructive Macros'}
                      </div>
                    </div>
                    {pro.hasProEdits && (
                      <button
                        type="button"
                        onClick={() => onDispatch({ type: 'RESET_PRO_EDITS', clipId: activeClip.id })}
                        className="inline-flex items-center gap-1 rounded-md border border-amber-400/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-medium text-amber-200"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reset Pro</span>
                      </button>
                    )}
                  </div>

                  {pro.textOverlay && (
                    <TextStyleEditor clip={activeClip} onDispatch={onDispatch} compact />
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleTrimEnd}
                      className="min-h-[44px] rounded-lg bg-[#242936] text-xs font-medium text-white px-3"
                    >
                      Trim End (-0.5s)
                    </button>
                    <button
                      type="button"
                      onClick={handleRippleDelete}
                      className="min-h-[44px] rounded-lg bg-red-500/15 border border-red-500/30 text-xs font-medium text-red-200 flex items-center justify-center gap-1.5 px-3"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Ripple Delete</span>
                    </button>
                  </div>

                  {/* Quick Volume & Glow Sliders */}
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-[#c8cedc]">Volume</span>
                        <span className="font-mono-tabular text-white">{Math.round(eff.volume * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Mobile Volume"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={eff.volume}
                        onChange={(e) => {
                          const val = parseFloat(e.target.value);
                          if (mode === 'pro') {
                            onDispatch({ type: 'UPDATE_PRO_CLIP', clipId: activeClip.id, audio: { volume: val } });
                          } else {
                            onDispatch({
                              type: 'UPDATE_SIMPLE_MACRO',
                              clipId: activeClip.id,
                              modifiers: { volumeOffset: Number((val - pro.audio.volume).toFixed(3)) },
                            });
                          }
                        }}
                        className="nle-slider w-full"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-[#c8cedc]">Glow</span>
                        <span className="font-mono-tabular text-white">{Math.round(eff.color.glow * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Mobile Glow"
                        min={0}
                        max={1}
                        step={0.05}
                        value={eff.color.glow}
                        onChange={(e) => {
                          const val = parseFloat(e.target.value);
                          if (mode === 'pro') {
                            onDispatch({ type: 'UPDATE_PRO_CLIP', clipId: activeClip.id, color: { glow: val } });
                          } else {
                            onDispatch({
                              type: 'UPDATE_SIMPLE_MACRO',
                              clipId: activeClip.id,
                              modifiers: { glowOffset: Number((val - pro.color.glow).toFixed(3)) },
                            });
                          }
                        }}
                        className="nle-slider w-full"
                      />
                    </div>
                  </div>
                </>
              ) : (
                <div className="text-xs text-[#9aa2b5] py-2">
                  Import videos or photos in the Media tab to start editing.
                </div>
              )}
              {aiStatus && <div className="text-[11px] text-blue-300">{aiStatus}</div>}
            </div>
          )}

          {activeTab === 'styles' && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-white">Quick Video Styles</div>
                <div className="grid grid-cols-5 gap-1.5">
                  {MOBILE_STYLE_PRESETS.map((st) => {
                    const current = activeVideoClip?.metadata['cutcraft.simple'].stylePreset || 'original';
                    return (
                      <button
                        key={st.id}
                        type="button"
                        disabled={!activeVideoClip}
                        onClick={() =>
                          activeVideoClip &&
                          onDispatch({
                            type: 'UPDATE_SIMPLE_MACRO',
                            clipId: activeVideoClip.id,
                            modifiers: { stylePreset: st.id },
                          })
                        }
                        className={`flex flex-col items-center gap-1 rounded-md p-1 border disabled:opacity-40 ${
                          current === st.id
                            ? 'border-blue-400 bg-blue-500/15 text-white'
                            : 'border-[#2c3140] bg-[#1e212b] text-[#9ea7ba]'
                        }`}
                      >
                        <span className={`w-full h-5 rounded-sm bg-gradient-to-br ${st.swatch}`} />
                        <span className="text-[9.5px] font-medium">{st.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <PresetEffectsStudio
                timeline={timeline}
                activeClip={activeClip}
                playheadFrame={playheadFrame}
                copiedAttributes={copiedAttributes}
                onCopyAttributes={onCopyAttributes}
                onDispatch={onDispatch}
                onSeekFrame={onSeekFrame}
                initialTab="trending"
                compact
              />
            </div>
          )}

          {activeTab === 'transitions' && (
            <PresetEffectsStudio
              timeline={timeline}
              activeClip={activeClip}
              playheadFrame={playheadFrame}
              copiedAttributes={copiedAttributes}
              onCopyAttributes={onCopyAttributes}
              onDispatch={onDispatch}
              onSeekFrame={onSeekFrame}
              initialTab="transitions"
              compact
            />
          )}

          {activeTab === 'clean' && (
            <div className="space-y-3">
              <WatermarkRemoverPanel targetClip={activeVideoClip} onDispatch={onDispatch} compact />
              <div className="pt-2 border-t border-[#262b38] space-y-2">
                <button
                  type="button"
                  onClick={async () => {
                    const segs = await aiAccelerator.generateCaptions(timeline);
                    onDispatch({ type: 'AI_APPLY_CAPTIONS', segments: segs });
                    setAiStatus(`Applied ${segs.length} auto-captions.`);
                  }}
                  className="w-full min-h-[42px] rounded-lg bg-[#242936] px-3 flex items-center justify-between text-xs font-medium text-white"
                >
                  <span className="flex items-center gap-2">
                    <Captions className="w-4 h-4 text-blue-400" />
                    Auto-Captions
                  </span>
                  <span className="text-[11px] text-blue-300">Run</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const sils = await aiAccelerator.detectSilences(timeline, -26, 0.5);
                    if (sils.length > 0 && v1) {
                      onDispatch({
                        type: 'AI_REMOVE_SILENCES',
                        trackId: v1.id,
                        silenceRanges: sils.map((s) => ({
                          startFrame: s.range.start_time.value,
                          endFrame: s.range.start_time.value + s.range.duration.value,
                        })),
                      });
                      setAiStatus(`Cut ${sils.length} silent pause regions.`);
                    } else {
                      setAiStatus('No silences found.');
                    }
                  }}
                  className="w-full min-h-[42px] rounded-lg bg-[#242936] px-3 flex items-center justify-between text-xs font-medium text-white"
                >
                  <span className="flex items-center gap-2">
                    <Mic className="w-4 h-4 text-emerald-400" />
                    Silence Remover
                  </span>
                  <span className="text-[11px] text-emerald-300">Scan</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSmartReframe('9:16')}
                  className="w-full min-h-[42px] rounded-lg bg-[#242936] px-3 flex items-center justify-between text-xs font-medium text-white"
                >
                  <span className="flex items-center gap-2">
                    <Wand2 className="w-4 h-4 text-amber-400" />
                    Smart Reframe 9:16
                  </span>
                  <span className="text-[11px] text-amber-300">Apply</span>
                </button>
                {aiStatus && <div className="text-[11px] text-blue-300 pt-1">{aiStatus}</div>}
              </div>
            </div>
          )}

          {activeTab === 'media' && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-1 bg-[#12151c] p-1 rounded-lg border border-[#2a3040]">
                <button
                  type="button"
                  onClick={() => setMediaSubTab('bin')}
                  className={`py-1.5 rounded-md text-xs font-semibold transition-colors ${
                    mediaSubTab === 'bin' ? 'bg-blue-600 text-white' : 'text-[#9aa4b8]'
                  }`}
                >
                  Media Bin
                </button>
                <button
                  type="button"
                  onClick={() => setMediaSubTab('slideshow')}
                  className={`py-1.5 rounded-md text-xs font-semibold flex items-center justify-center gap-1 transition-colors ${
                    mediaSubTab === 'slideshow' ? 'bg-blue-600 text-white' : 'text-[#9aa4b8]'
                  }`}
                >
                  <Images className="w-3.5 h-3.5" />
                  <span>Slideshow</span>
                </button>
              </div>

              {mediaSubTab === 'slideshow' ? (
                <SlideshowCreator
                  timeline={timeline}
                  onDispatch={onDispatch}
                  onImportFiles={onImportFiles}
                  onOpenExport={onOpenExport}
                  compact={true}
                />
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={handleAddTitle}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#242936] border border-[#32394a] px-2.5 py-1.5 text-xs font-medium text-white"
                    >
                      <Plus className="w-3.5 h-3.5 text-amber-300" />
                      <span>Add Title</span>
                    </button>
                    <label className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Import</span>
                      <input
                        type="file"
                        accept="video/*,audio/*,image/*"
                        multiple
                        onChange={(e) => void onImportFiles(e.target.files)}
                        className="hidden"
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {timeline.metadata['cutcraft.mediaBin']
                      .filter((m) => m.media_kind === 'video' || m.media_kind === 'image')
                      .slice(0, 9)
                      .map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            v1 && onDispatch({ type: 'ADD_CLIP', trackId: v1.id, media: m, role: 'primary' })
                          }
                          className="aspect-video rounded-md overflow-hidden border border-[#2f3545] bg-[#12141a]"
                        >
                          <img
                            src={getMediaThumbnailDataUrl(m)}
                            alt={m.name}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Ergonomic Thumb-Zone Bottom Tab Bar (Compact <= 56px to stay well under 15% mobile sticky cap) */}
      <nav
        aria-label="Mobile workspace tabs"
        className="h-14 pb-safe shrink-0 bg-[#171a22] border-t border-[#262b38] grid grid-cols-5 items-center"
      >
        {(
          [
            { id: 'edit', label: 'Edit', icon: Scissors },
            { id: 'styles', label: 'Styles', icon: Palette },
            { id: 'transitions', label: 'Trans', icon: ArrowLeftRight },
            { id: 'clean', label: 'Clean', icon: Eraser },
            { id: 'media', label: 'Media', icon: Film },
          ] as const
        ).map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                active ? 'text-blue-400' : 'text-[#8e97ab]'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
