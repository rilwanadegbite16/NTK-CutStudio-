import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  ClipboardCopy,
  ClipboardPaste,
  Diamond,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  Gauge,
  Keyboard,
  Layers,
  Mic,
  Play,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { ClipAttributeSnapshot, EditCommand } from '../core/commandStore';
import { detectBeatMarkersFromPcm, detectBeatMarkersFromPeaks } from '../core/beatDetect';
import { parseCubeLut } from '../core/cubeLut';
import {
  OtioClip,
  OtioTimeline,
  OtioTransition,
  findClipById,
  getTimelineTracks,
  getTrackLayout,
} from '../core/otioSchema';
import {
  BUILT_IN_PRESETS,
  BUILT_IN_TRANSITIONS,
  PresetBlendMode,
  PresetCategory,
  PresetDefinition,
  PresetStackItem,
  SHORTCUT_PROFILES,
  ShortcutProfileId,
  TransitionPresetDefinition,
  parsePresetBundle,
  serializePresetBundle,
} from '../core/presetRegistry';
import {
  SPEED_RAMP_PRESETS,
  SpeedRampPresetId,
  createSpeedRampFromPreset,
} from '../core/speedRamp';
import { getImportedAudioBuffer } from '../engine/audioEngine';

export type PresetBrowserTab =
  | 'trending'
  | 'cinematic'
  | 'color'
  | 'transitions'
  | 'motion'
  | 'text'
  | 'audio'
  | 'custom';

interface PresetEffectsStudioProps {
  timeline: OtioTimeline;
  activeClip: OtioClip | null;
  playheadFrame: number;
  copiedAttributes: ClipAttributeSnapshot | null;
  onCopyAttributes: (clip: OtioClip) => void;
  onDispatch: (cmd: EditCommand) => boolean | void;
  onSeekFrame?: (frame: number) => void;
  initialTab?: PresetBrowserTab;
  /** Compact mode fits smoothly inside Pro Inspector or Mobile drawer */
  compact?: boolean;
}

type BrowserTab = PresetBrowserTab;

const CATEGORY_TABS: Array<{ id: BrowserTab; label: string }> = [
  { id: 'trending', label: 'Trending' },
  { id: 'cinematic', label: 'Cinematic' },
  { id: 'color', label: 'Color & FX' },
  { id: 'transitions', label: 'Transitions' },
  { id: 'motion', label: 'Motion' },
  { id: 'text', label: 'Text' },
  { id: 'audio', label: 'Audio' },
  { id: 'custom', label: 'My Presets' },
];

const BLEND_MODES: Array<{ id: PresetBlendMode; label: string }> = [
  { id: 'normal', label: 'Normal' },
  { id: 'screen', label: 'Screen' },
  { id: 'multiply', label: 'Multiply' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'soft-light', label: 'Soft Light' },
];

export const PresetEffectsStudio: React.FC<PresetEffectsStudioProps> = ({
  timeline,
  activeClip,
  playheadFrame,
  copiedAttributes,
  onCopyAttributes,
  onDispatch,
  onSeekFrame,
  initialTab,
  compact = false,
}) => {
  const [activeCat, setActiveCat] = useState<BrowserTab>(initialTab || 'trending');
  const [searchQuery, setSearchQuery] = useState('');
  const [showTip, setShowTip] = useState(true);
  const [showProTools, setShowProTools] = useState(true);
  const [customName, setCustomName] = useState('');
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (initialTab) {
      setActiveCat(initialTab);
    }
  }, [initialTab]);

  const settings = timeline.metadata['cutcraft.settings'];
  const customPresets = (timeline.metadata['ntkcutstudio.customPresets'] || []) as PresetDefinition[];
  const shortcutProfile = (timeline.metadata['ntkcutstudio.shortcutProfile'] ||
    'default') as ShortcutProfileId;

  const v1Track = useMemo(
    () =>
      getTimelineTracks(timeline).find(
        (t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1'
      ) || getTimelineTracks(timeline).find((t) => t.kind === 'Video'),
    [timeline]
  );

  const clipStack: PresetStackItem[] = activeClip?.metadata['ntkcutstudio.presetStack'] || [];
  const allPresets = useMemo(
    () => [...customPresets, ...BUILT_IN_PRESETS],
    [customPresets]
  );

  const filteredPresets = useMemo(() => {
    if (activeCat === 'transitions') return [];
    const q = searchQuery.trim().toLowerCase();
    return allPresets.filter((p) => {
      const catMatch =
        activeCat === 'custom'
          ? Boolean(p.isUserCustom)
          : p.category === (activeCat as Exclude<PresetCategory, 'transitions'>);
      if (!q) return catMatch;
      return (
        p.name.toLowerCase().includes(q) ||
        p.shortDesc.toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [allPresets, activeCat, searchQuery]);

  const filteredTransitions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (activeCat !== 'transitions' && !q) return [];
    return BUILT_IN_TRANSITIONS.filter((tr) => {
      if (!q) return activeCat === 'transitions';
      return (
        tr.name.toLowerCase().includes(q) ||
        tr.shortDesc.toLowerCase().includes(q) ||
        tr.category.toLowerCase().includes(q)
      );
    });
  }, [activeCat, searchQuery]);

  const activeV1Transitions = useMemo(() => {
    if (!v1Track) return [];
    const layout = getTrackLayout(v1Track, settings.fps);
    return layout
      .filter((e) => e.item.OTIO_SCHEMA === 'Transition.1')
      .map((e) => {
        const tr = e.item as OtioTransition;
        const totalFrames = Math.max(1, tr.in_offset.value + tr.out_offset.value);
        const midFrame = Math.round(e.start.value + totalFrames / 2);
        return {
          transition: tr,
          durationSec: Number((totalFrames / settings.fps).toFixed(2)),
          midFrame,
        };
      });
  }, [v1Track, settings.fps]);

  const handleApplyPreset = (preset: PresetDefinition) => {
    if (!activeClip) {
      setFeedback({
        kind: 'error',
        text: 'Select a clip on the timeline (or add an Adjustment Layer) to stack this preset.',
      });
      return;
    }
    const applied = onDispatch({
      type: 'ADD_PRESET_TO_STACK',
      clipId: activeClip.id,
      preset,
      playheadFrame,
    });
    if (applied === false) {
      setFeedback({
        kind: 'error',
        text: 'Track is locked or clip could not be updated.',
      });
      return;
    }
    setFeedback({
      kind: 'info',
      text:
        preset.category === 'text'
          ? `Applied text style "${preset.name}" to title overlay on V2.`
          : `Stacked "${preset.name}" onto ${activeClip.name.replace(/_/g, ' ')}.`,
    });
  };

  const handleApplyTransition = (tr: TransitionPresetDefinition) => {
    if (!v1Track) return;
    const v1Clips = v1Track.children.filter((c) => c.OTIO_SCHEMA === 'Clip.2');
    if (v1Clips.length < 2) {
      setFeedback({
        kind: 'error',
        text: 'Transitions blend between 2 clips. Add another clip or Split your clip first!',
      });
      return;
    }
    const applied = onDispatch({
      type: 'APPLY_TRANSITION_PRESET',
      trackId: v1Track.id,
      afterClipId: activeClip?.id,
      transitionType: tr.transitionType,
      name: tr.name,
      durationSec: tr.defaultDurationSec,
      audioSweep: tr.audioSweep,
    });
    if (applied === false) {
      setFeedback({
        kind: 'error',
        text: 'Place two clips back-to-back on V1 (no gap between them) to apply a transition.',
      });
      return;
    }

    // Auto-seek playhead right onto the cut midpoint so the user sees the transition live immediately!
    const layout = getTrackLayout(v1Track, settings.fps);
    const clipEntries = layout.filter((e) => e.item.OTIO_SCHEMA === 'Clip.2');
    const selectedIdx = activeClip
      ? clipEntries.findIndex((e) => e.item.id === activeClip.id)
      : -1;
    const cutClip =
      selectedIdx >= 0 && selectedIdx < clipEntries.length - 1
        ? clipEntries[selectedIdx]
        : clipEntries[0];
    if (cutClip && onSeekFrame) {
      onSeekFrame(Math.max(0, cutClip.end.value - 2));
    }

    setFeedback({
      kind: 'info',
      text: `Applied "${tr.name}" (${tr.defaultDurationSec}s) & jumped playhead to cut preview.`,
    });
  };

  const handleDetectBeats = () => {
    const fps = settings.fps;
    const tracks = getTimelineTracks(timeline);
    const audioTracks = tracks.filter((t) => t.kind === 'Audio');
    let targetClip: OtioClip | null = null;
    let clipStartFrame = 0;

    // Prefer selected audio clip or first clip on A2/A1
    if (activeClip && activeClip.media_reference.media_kind === 'audio') {
      const found = findClipById(timeline, activeClip.id);
      if (found) {
        targetClip = found.clip;
        clipStartFrame = found.startFrame;
      }
    }
    if (!targetClip) {
      for (const t of audioTracks) {
        const layout = getTrackLayout(t, fps);
        const first = layout.find((e) => e.item.OTIO_SCHEMA === 'Clip.2');
        if (first && first.item.OTIO_SCHEMA === 'Clip.2') {
          targetClip = first.item;
          clipStartFrame = first.start.value;
          break;
        }
      }
    }

    if (!targetClip) {
      setFeedback({ kind: 'error', text: 'Add an audio or music clip to detect beat markers.' });
      return;
    }

    const decodedBuf = getImportedAudioBuffer(targetClip.media_reference.id);
    const result = decodedBuf
      ? detectBeatMarkersFromPcm(
          decodedBuf.getChannelData(0),
          decodedBuf.sampleRate,
          clipStartFrame,
          fps
        )
      : detectBeatMarkersFromPeaks(
          targetClip.media_reference.waveformPeaks || [0.3, 0.85, 0.35, 0.9, 0.4, 0.88, 0.32, 0.92],
          clipStartFrame,
          targetClip.source_range.duration.value,
          fps
        );

    onDispatch({
      type: 'APPLY_BEAT_MARKERS',
      markers: result.markers,
      clearPreviousBeats: true,
    });
    setFeedback({
      kind: 'info',
      text: `Detected ${result.markers.length} snap-friendly beat markers (~${result.estimatedBpm} BPM) on timeline.`,
    });
  };

  const handleApplySpeedRamp = (presetId: Exclude<SpeedRampPresetId, 'custom'> | 'off') => {
    if (!activeClip) {
      setFeedback({ kind: 'error', text: 'Select a video clip on the timeline to apply a Speed Ramp.' });
      return;
    }
    if (presetId === 'off') {
      onDispatch({ type: 'SET_CLIP_SPEED_RAMP', clipId: activeClip.id, speedRamp: null });
      setFeedback({ kind: 'info', text: `Cleared Speed Ramp on "${activeClip.name.replace(/_/g, ' ')}".` });
      return;
    }
    const ramp = createSpeedRampFromPreset(presetId, true);
    onDispatch({ type: 'SET_CLIP_SPEED_RAMP', clipId: activeClip.id, speedRamp: ramp });
    setFeedback({
      kind: 'info',
      text: `Applied "${presetId}" Speed Ramp (pitch-preserved) to "${activeClip.name.replace(/_/g, ' ')}".`,
    });
  };

  const handleVoiceClean = () => {
    const voicePreset = BUILT_IN_PRESETS.find((p) => p.id === 'preset-audio-voice-level-denoise');
    if (!voicePreset) return;
    const target =
      activeClip ||
      (() => {
        const aTrack = getTimelineTracks(timeline).find((t) => t.kind === 'Audio');
        const c = aTrack?.children.find((ch) => ch.OTIO_SCHEMA === 'Clip.2');
        return c && c.OTIO_SCHEMA === 'Clip.2' ? c : null;
      })();
    if (!target) {
      setFeedback({ kind: 'error', text: 'Select a clip to apply Voice Level + De-Noise + Duck.' });
      return;
    }
    onDispatch({ type: 'ADD_PRESET_TO_STACK', clipId: target.id, preset: voicePreset });
    setFeedback({
      kind: 'info',
      text: `Applied One-Click Voice Level + De-Noise + Duck to "${target.name.replace(/_/g, ' ')}".`,
    });
  };

  const handleSaveCustomPreset = () => {
    if (!activeClip) return;
    const label = customName.trim() || `${activeClip.name.slice(0, 14)} Mix`;
    const pro = activeClip.metadata['cutcraft.pro'];

    const newPreset: PresetDefinition = {
      id: `user-preset-${Date.now().toString(36)}`,
      name: label,
      shortDesc:
        clipStack.length > 0
          ? `Custom ${clipStack.length}-layer stack + clip color & audio mix.`
          : 'Custom saved clip grade & audio parameters.',
      category: 'custom',
      tags: ['custom', 'user', 'mix'],
      previewGradient: 'linear-gradient(135deg, #2563eb 0%, #8b5cf6 50%, #ec4899 100%)',
      accentHex: '#a78bfa',
      defaultIntensity: 100,
      defaultBlendMode: 'normal',
      isUserCustom: true,
      params: {
        exposure: pro.color.exposure,
        contrast: pro.color.contrast - 1,
        saturation: pro.color.saturation - 1,
        temperature: pro.color.temperature,
        glow: pro.color.glow,
      },
      bundledStack: clipStack.length > 0 ? JSON.parse(JSON.stringify(clipStack)) : undefined,
    };

    onDispatch({ type: 'SAVE_CUSTOM_PRESET', preset: newPreset });
    setCustomName('');
    setActiveCat('custom');
    setFeedback({ kind: 'info', text: `Saved "${label}" to My Presets.` });
  };

  const handleImportCubeLut = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseCubeLut(text, file.name);
      if (!parsed.ok) {
        setFeedback({ kind: 'error', text: parsed.error });
        return;
      }
      const lutPreset: PresetDefinition = {
        id: `cube-${Date.now().toString(36)}`,
        name: `${parsed.lut.title} (.cube)`,
        shortDesc: `Imported ${parsed.lut.dimension} LUT (${parsed.lut.size}${
          parsed.lut.dimension === '3D' ? '³' : ''
        } points).`,
        category: 'custom',
        tags: ['lut', 'cube', 'imported'],
        previewGradient: 'linear-gradient(135deg, #0ea5e9 0%, #f59e0b 60%, #7c3aed 100%)',
        accentHex: '#38bdf8',
        defaultIntensity: 90,
        defaultBlendMode: 'normal',
        isUserCustom: true,
        params: {},
        customLut: parsed.lut,
      };
      onDispatch({ type: 'SAVE_CUSTOM_PRESET', preset: lutPreset });
      if (activeClip) {
        onDispatch({ type: 'ADD_PRESET_TO_STACK', clipId: activeClip.id, preset: lutPreset });
      }
      setActiveCat('custom');
      setFeedback({
        kind: 'info',
        text: `Imported .cube LUT "${parsed.lut.title}" (${parsed.lut.size}³)${
          activeClip ? ' and stacked onto active clip.' : '.'
        }`,
      });
    } catch {
      setFeedback({ kind: 'error', text: 'Failed to read .cube LUT file.' });
    }
  };

  const handleImportPresetJson = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const result = parsePresetBundle(text);
      if (!result.ok) {
        setFeedback({ kind: 'error', text: result.error });
        return;
      }
      onDispatch({
        type: 'IMPORT_PRESET_BUNDLE',
        presets: result.bundle.presets,
        shortcutProfile: result.bundle.shortcutProfile,
      });
      setActiveCat('custom');
      setFeedback({
        kind: 'info',
        text: `Imported ${result.bundle.presets.length} preset${
          result.bundle.presets.length === 1 ? '' : 's'
        } from "${result.bundle.name}".`,
      });
    } catch {
      setFeedback({ kind: 'error', text: 'Could not read preset bundle file.' });
    }
  };

  const handleExportPresetBundle = () => {
    const toExport = customPresets.length > 0 ? customPresets : BUILT_IN_PRESETS.slice(0, 4);
    const json = serializePresetBundle(toExport, `${timeline.name} Preset Pack`, shortcutProfile);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ntkcutstudio-presets.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    setFeedback({
      kind: 'info',
      text: `Exported ${toExport.length} presets + "${SHORTCUT_PROFILES[shortcutProfile].name}" shortcuts as JSON.`,
    });
  };

  return (
    <div className="flex flex-col gap-2.5 text-[#e4e8f0]" data-testid="preset-effects-studio">
      {/* Dismissible Concise Tip (Never a Blocking Modal) */}
      {showTip && (
        <div className="rounded-lg bg-[#151b28] border border-[#2a354d] px-2.5 py-2 text-[10px] text-[#b4c2dc] flex items-start justify-between gap-2">
          <p className="leading-snug">
            <span className="font-semibold text-blue-300">Mix &amp; Stack:</span> Click any preset to layer it on your clip, tweak 0–100% strength &amp; blend modes below, or drop an Adjustment Layer across multiple clips.
          </p>
          <button
            type="button"
            aria-label="Dismiss effects tip"
            onClick={() => setShowTip(false)}
            className="text-[#7c89a3] hover:text-white shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Search + Quick Actions Bar */}
      <div className="space-y-1.5">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#7a8499] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            aria-label="Search presets and transitions"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search LUTs, transitions, film grain, voice..."
            className="w-full rounded-lg bg-[#12151c] border border-[#2c3242] pl-8 pr-2.5 py-1.5 text-[11px] text-white placeholder-[#707a90] focus:outline-none focus:border-blue-500"
          />
        </div>

        {/* Category Filter Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
          {CATEGORY_TABS.map((cat) => {
            const active = activeCat === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setActiveCat(cat.id)}
                className={`px-2 py-1 rounded-md text-[10px] font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'bg-[#20242e] text-[#98a2b7] hover:text-white hover:bg-[#282d3a]'
                }`}
              >
                {cat.label}
                {cat.id === 'custom' && customPresets.length > 0 ? ` (${customPresets.length})` : ''}
              </button>
            );
          })}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`rounded-md px-2.5 py-1.5 text-[10px] flex items-center justify-between gap-2 border ${
            feedback.kind === 'error'
              ? 'bg-red-500/15 border-red-500/40 text-red-200'
              : 'bg-blue-500/15 border-blue-500/35 text-blue-200'
          }`}
        >
          <span className="leading-snug">{feedback.text}</span>
          <button
            type="button"
            aria-label="Clear status message"
            onClick={() => setFeedback(null)}
            className="shrink-0 opacity-75 hover:opacity-100"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* TRANSITIONS GRID */}
      {filteredTransitions.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] text-[#8f99ad]">
            <span className="font-semibold text-[#cbd2e2]">
              Transitions ({filteredTransitions.length})
            </span>
            <span>Auto-fit cut duration</span>
          </div>
          <div className={`grid ${compact ? 'grid-cols-1' : 'grid-cols-2'} gap-1.5 max-h-[210px] overflow-y-auto pr-0.5`}>
            {filteredTransitions.map((tr) => (
              <button
                key={tr.id}
                type="button"
                onClick={() => handleApplyTransition(tr)}
                className="group rounded-lg border border-[#2d3343] bg-[#1e222d] hover:border-blue-400 p-1.5 text-left transition-colors"
              >
                <div
                  className="h-9 rounded-md mb-1.5 relative overflow-hidden border border-white/10 flex items-end justify-between px-1.5 py-0.5"
                  style={{ background: tr.previewGradient }}
                >
                  <span className="text-[9px] font-semibold text-white bg-black/50 px-1 rounded">
                    {tr.category}
                  </span>
                  <span className="font-mono-tabular text-[9px] text-white bg-black/50 px-1 rounded">
                    {tr.defaultDurationSec}s
                  </span>
                </div>
                <div className="text-[11px] font-semibold text-white truncate">{tr.name}</div>
                <div className="text-[9.5px] text-[#929cb0] line-clamp-2 leading-tight mt-0.5">
                  {tr.shortDesc}
                </div>
              </button>
            ))}
          </div>

          {/* Active Transitions on V1: Preview, Adjust Duration, or Remove */}
          {v1Track && activeV1Transitions.length > 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-[#191d26] p-2 space-y-1.5">
              <div className="text-[10px] font-semibold text-amber-300">
                Active Transitions on Timeline ({activeV1Transitions.length})
              </div>
              {activeV1Transitions.map(({ transition, durationSec, midFrame }) => (
                <div
                  key={transition.id}
                  className="flex flex-col gap-1 rounded border border-[#2a3142] bg-[#12161f] p-1.5"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-[10.5px] font-medium text-white">
                      {transition.name}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {onSeekFrame && (
                        <button
                          type="button"
                          onClick={() => onSeekFrame(midFrame)}
                          title="Jump playhead to preview this transition"
                          className="inline-flex items-center gap-0.5 rounded bg-blue-600/25 px-1.5 py-0.5 text-[9.5px] font-medium text-blue-200 hover:bg-blue-600/40"
                        >
                          <Play className="w-2.5 h-2.5" /> Preview
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Remove ${transition.name} transition`}
                        onClick={() =>
                          onDispatch({
                            type: 'REMOVE_TRANSITION',
                            trackId: v1Track.id,
                            transitionId: transition.id,
                          })
                        }
                        className="rounded p-0.5 text-[#8d96aa] hover:text-red-400"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[9.5px] text-[#909bb0] shrink-0">Duration</span>
                    <input
                      type="range"
                      aria-label={`${transition.name} duration`}
                      min={0.2}
                      max={2.0}
                      step={0.1}
                      value={Math.min(2.0, Math.max(0.2, durationSec))}
                      onChange={(e) =>
                        onDispatch({
                          type: 'UPDATE_TRANSITION_DURATION',
                          trackId: v1Track.id,
                          transitionId: transition.id,
                          durationSec: parseFloat(e.target.value),
                        })
                      }
                      className="nle-slider flex-1"
                    />
                    <span className="font-mono-tabular text-[9.5px] text-amber-200 w-7 text-right">
                      {durationSec.toFixed(1)}s
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PRESETS GRID */}
      {activeCat !== 'transitions' && (
        <div className="space-y-1.5">
          {filteredPresets.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#303748] bg-[#161922] p-3 text-center text-[10px] text-[#8d96aa] space-y-1">
              <div className="font-medium text-[#cfd5e4]">
                {activeCat === 'custom'
                  ? 'No custom presets saved yet.'
                  : 'No matching presets found.'}
              </div>
              <div>
                {activeCat === 'custom'
                  ? 'Stack effects below and click "Save Mix", or import a .cube LUT / JSON preset pack.'
                  : 'Try clearing your search or switching categories.'}
              </div>
            </div>
          ) : (
            <div className={`grid ${compact ? 'grid-cols-1' : 'grid-cols-2'} gap-1.5 max-h-[210px] overflow-y-auto pr-0.5`}>
              {filteredPresets.map((preset) => (
                <div
                  key={preset.id}
                  className="rounded-lg border border-[#2d3343] bg-[#1e222d] hover:border-blue-400 p-1.5 transition-colors flex flex-col justify-between"
                >
                  <button
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className="text-left w-full"
                  >
                    <div
                      className="h-9 rounded-md mb-1.5 border border-white/10 flex items-end justify-between px-1.5 py-0.5"
                      style={{ background: preset.previewGradient }}
                    >
                      <span className="text-[9px] font-semibold text-white bg-black/50 px-1 rounded capitalize">
                        {preset.customLut || preset.params.builtInLutStyle
                          ? '3D LUT'
                          : preset.bundledStack
                          ? `${preset.bundledStack.length}x Stack`
                          : preset.category}
                      </span>
                      <span className="text-[9px] font-medium text-white bg-black/55 px-1 rounded">
                        + Stack
                      </span>
                    </div>
                    <div className="text-[11px] font-semibold text-white truncate">
                      {preset.name}
                    </div>
                    <div className="text-[9.5px] text-[#929cb0] line-clamp-2 leading-tight mt-0.5">
                      {preset.shortDesc}
                    </div>
                  </button>
                  {preset.isUserCustom && (
                    <div className="mt-1 pt-1 border-t border-[#2a3040] flex justify-end">
                      <button
                        type="button"
                        aria-label={`Delete custom preset ${preset.name}`}
                        onClick={() =>
                          onDispatch({ type: 'DELETE_CUSTOM_PRESET', presetId: preset.id })
                        }
                        className="text-[9px] text-[#8d96aa] hover:text-red-400 inline-flex items-center gap-0.5"
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                        Remove
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* INLINE COMPOSABLE PRESET STACK MIXER (Premiere + DaVinci + Filmora Power) */}
      <div className="rounded-lg bg-[#161922] border border-[#2b3142] p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowProTools((v) => !v)}
            className="flex items-center gap-1.5 text-[11px] font-semibold text-white"
          >
            <Layers className="w-3.5 h-3.5 text-blue-400" />
            <span>
              Preset Stack ({clipStack.length})
            </span>
          </button>
          <div className="flex items-center gap-1">
            {activeClip && (
              <button
                type="button"
                title="Copy clip preset stack, color & audio attributes"
                onClick={() => {
                  onCopyAttributes(activeClip);
                  setFeedback({
                    kind: 'info',
                    text: `Copied attributes from "${activeClip.name.replace(/_/g, ' ')}".`,
                  });
                }}
                className="p-1 rounded bg-[#232836] hover:bg-[#2e3548] text-[#c5cee0] hover:text-white"
                aria-label="Copy clip attributes"
              >
                <ClipboardCopy className="w-3 h-3" />
              </button>
            )}
            {activeClip && copiedAttributes && (
              <button
                type="button"
                title={`Paste attributes from ${copiedAttributes.sourceClipName}`}
                onClick={() => {
                  onDispatch({
                    type: 'PASTE_CLIP_ATTRIBUTES',
                    targetClipId: activeClip.id,
                    snapshot: copiedAttributes,
                  });
                  setFeedback({
                    kind: 'info',
                    text: `Pasted attributes onto "${activeClip.name.replace(/_/g, ' ')}".`,
                  });
                }}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-blue-600/30 border border-blue-500/40 text-[9.5px] font-medium text-blue-200 hover:bg-blue-600/45"
                aria-label="Paste clip attributes"
              >
                <ClipboardPaste className="w-3 h-3" />
                Paste
              </button>
            )}
            <button
              type="button"
              title="Add a non-destructive Adjustment Layer on V2 above clips"
              onClick={() => {
                onDispatch({
                  type: 'ADD_ADJUSTMENT_LAYER',
                  startFrame: playheadFrame,
                  durationFrames: settings.fps * 5,
                  initialPreset: BUILT_IN_PRESETS[3], // Cinema Teal & Orange default
                });
                setFeedback({
                  kind: 'info',
                  text: 'Added 5s Adjustment Layer on V2 (select it on the timeline to edit its stack).',
                });
              }}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-purple-600/25 border border-purple-500/40 text-[9.5px] font-medium text-purple-200 hover:bg-purple-600/40"
            >
              <Sparkles className="w-2.5 h-2.5" />
              + Adj Layer
            </button>
          </div>
        </div>

        {showProTools && (
          <div className="space-y-2">
            {clipStack.length === 0 ? (
              <div className="text-[10px] text-[#848ea4] py-1">
                {activeClip
                  ? `No stacked presets on "${activeClip.name.replace(/_/g, ' ')}" yet. Click any look, LUT, grain, or motion preset above to stack.`
                  : 'Select a clip on the timeline to inspect and mix its preset stack.'}
              </div>
            ) : (
              <div className="space-y-1.5 max-h-[190px] overflow-y-auto pr-0.5">
                {clipStack.map((item, idx) => (
                  <div
                    key={item.id}
                    className={`rounded-md border p-2 space-y-1.5 ${
                      item.enabled
                        ? 'bg-[#1f2430] border-[#31384a]'
                        : 'bg-[#151820] border-[#252a36] opacity-65'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <button
                          type="button"
                          aria-label={`Toggle ${item.name}`}
                          onClick={() =>
                            activeClip &&
                            onDispatch({
                              type: 'UPDATE_PRESET_STACK_ITEM',
                              clipId: activeClip.id,
                              itemId: item.id,
                              patch: { enabled: !item.enabled },
                            })
                          }
                          className="text-blue-400 hover:text-white shrink-0"
                        >
                          {item.enabled ? (
                            <Eye className="w-3.5 h-3.5" />
                          ) : (
                            <EyeOff className="w-3.5 h-3.5 text-[#6e778b]" />
                          )}
                        </button>
                        <span className="text-[11px] font-medium text-white truncate">
                          {idx + 1}. {item.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          aria-label={`Move ${item.name} up`}
                          disabled={idx === 0}
                          onClick={() =>
                            activeClip &&
                            onDispatch({
                              type: 'REORDER_PRESET_STACK',
                              clipId: activeClip.id,
                              fromIndex: idx,
                              toIndex: idx - 1,
                            })
                          }
                          className="p-0.5 rounded text-[#8d96aa] hover:text-white disabled:opacity-30"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${item.name} down`}
                          disabled={idx === clipStack.length - 1}
                          onClick={() =>
                            activeClip &&
                            onDispatch({
                              type: 'REORDER_PRESET_STACK',
                              clipId: activeClip.id,
                              fromIndex: idx,
                              toIndex: idx + 1,
                            })
                          }
                          className="p-0.5 rounded text-[#8d96aa] hover:text-white disabled:opacity-30"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${item.name} from stack`}
                          onClick={() =>
                            activeClip &&
                            onDispatch({
                              type: 'REMOVE_PRESET_FROM_STACK',
                              clipId: activeClip.id,
                              itemId: item.id,
                            })
                          }
                          className="p-0.5 rounded text-[#8d96aa] hover:text-red-400"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {/* Intensity 0..100% + Per-Preset Keyframe Diamond + Blend Mode */}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        title="Add/update Bezier keyframe for this preset's intensity at playhead"
                        aria-label={`Keyframe ${item.name} intensity`}
                        onClick={() => {
                          if (!activeClip) return;
                          const found = findClipById(timeline, activeClip.id);
                          const localF = found
                            ? Math.max(0, playheadFrame - found.startFrame)
                            : 0;
                          onDispatch({
                            type: 'SET_PRESET_KEYFRAME',
                            clipId: activeClip.id,
                            itemId: item.id,
                            paramKey: 'intensity',
                            frame: localF,
                            value: item.intensity,
                            easing: 'bezier',
                          });
                          setFeedback({
                            kind: 'info',
                            text: `Keyframed "${item.name}" intensity (${item.intensity}%) at f${localF}. Open Bezier Graph to sculpt curve.`,
                          });
                        }}
                        className={`inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[9px] font-mono-tabular border transition-colors shrink-0 ${
                          (item.keyframes?.intensity?.length ?? 0) > 0
                            ? 'bg-violet-600/30 border-violet-400/60 text-violet-200'
                            : 'bg-[#121620] border-[#2d3446] text-[#8f99ad] hover:text-violet-300'
                        }`}
                      >
                        <Diamond className="w-2.5 h-2.5" />
                        {(item.keyframes?.intensity?.length ?? 0) > 0 && (
                          <span>{item.keyframes!.intensity!.length}</span>
                        )}
                      </button>
                      <span className="text-[9.5px] text-[#98a3b8] w-8 shrink-0 font-mono-tabular">
                        {item.intensity}%
                      </span>
                      <input
                        type="range"
                        aria-label={`${item.name} intensity`}
                        min={0}
                        max={100}
                        step={1}
                        value={item.intensity}
                        onChange={(e) =>
                          activeClip &&
                          onDispatch({
                            type: 'UPDATE_PRESET_STACK_ITEM',
                            clipId: activeClip.id,
                            itemId: item.id,
                            patch: { intensity: parseInt(e.target.value, 10) },
                          })
                        }
                        className="nle-slider flex-1"
                      />
                      <select
                        aria-label={`${item.name} blend mode`}
                        value={item.blendMode}
                        onChange={(e) =>
                          activeClip &&
                          onDispatch({
                            type: 'UPDATE_PRESET_STACK_ITEM',
                            clipId: activeClip.id,
                            itemId: item.id,
                            patch: { blendMode: e.target.value as PresetBlendMode },
                          })
                        }
                        className="rounded bg-[#101319] border border-[#2d3344] px-1 py-0.5 text-[9.5px] text-[#dce2f0]"
                      >
                        {BLEND_MODES.map((bm) => (
                          <option key={bm.id} value={bm.id}>
                            {bm.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Save Current Stack as Custom Preset */}
            <div className="flex items-center gap-1.5 pt-1 border-t border-[#262c3a]">
              <input
                type="text"
                aria-label="Custom preset name"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Save stack as custom preset..."
                className="flex-1 min-w-0 rounded bg-[#10131a] border border-[#2b3142] px-2 py-1 text-[10px] text-white placeholder-[#6f798f] focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                disabled={!activeClip}
                onClick={handleSaveCustomPreset}
                className="shrink-0 inline-flex items-center gap-1 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-40 px-2 py-1 text-[10px] font-semibold text-white"
              >
                <BookmarkPlus className="w-3 h-3" />
                Save Mix
              </button>
            </div>
          </div>
        )}
      </div>

      {/* CREATOR WORKFLOWS: SPEED RAMP + BEAT DETECTION + VOICE CLEANUP */}
      <div className="rounded-lg bg-[#151822] border border-[#283042] p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-1.5">
          <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[#dbe2f0]">
            <Gauge className="w-3.5 h-3.5 text-cyan-400" />
            Speed Ramp &amp; Rhythm
          </span>
          {activeClip?.metadata['cutcraft.pro'].speedRamp?.enabled && (
            <button
              type="button"
              onClick={() => handleApplySpeedRamp('off')}
              className="text-[9.5px] text-rose-300 hover:text-rose-200 underline"
            >
              Reset Ramp
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {SPEED_RAMP_PRESETS.map((sr) => {
            const isCurrent =
              activeClip?.metadata['cutcraft.pro'].speedRamp?.enabled &&
              activeClip.metadata['cutcraft.pro'].speedRamp.presetId === sr.id;
            return (
              <button
                key={sr.id}
                type="button"
                title={sr.shortDesc}
                onClick={() => handleApplySpeedRamp(sr.id)}
                className={`px-2 py-1 rounded text-[9.5px] font-medium transition-colors ${
                  isCurrent
                    ? 'bg-cyan-600 text-white'
                    : 'bg-[#202534] text-[#b8c2d6] hover:bg-[#2a3145] hover:text-white'
                }`}
              >
                {sr.name}
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-[#242a3a]">
          <button
            type="button"
            onClick={handleDetectBeats}
            className="rounded bg-[#1e2636] hover:bg-[#273247] border border-cyan-500/35 px-2 py-1.5 flex items-center justify-center gap-1.5 text-[10px] font-medium text-cyan-200 transition-colors"
          >
            <Activity className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>Detect Beats</span>
          </button>
          <button
            type="button"
            onClick={handleVoiceClean}
            className="rounded bg-[#1a2925] hover:bg-[#213630] border border-emerald-500/35 px-2 py-1.5 flex items-center justify-center gap-1.5 text-[10px] font-medium text-emerald-200 transition-colors"
          >
            <Mic className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Voice Clean</span>
          </button>
        </div>
      </div>

      {/* EXTERNAL OPEN FORMATS (.cube 3D LUT + JSON Preset Bundles) & KEYBOARD SHORTCUTS */}
      <div className="rounded-lg bg-[#141720] border border-[#272d3d] p-2.5 space-y-2">
        <div className="grid grid-cols-3 gap-1">
          <label className="rounded bg-[#222735] hover:bg-[#2c3345] border border-[#32394d] px-1.5 py-1.5 flex items-center justify-center gap-1 text-[9.5px] font-medium text-[#dce2f0] cursor-pointer text-center">
            <Wand2 className="w-3 h-3 text-amber-400 shrink-0" />
            <span>Import .cube</span>
            <input
              type="file"
              accept=".cube,.CUBE"
              onChange={(e) => {
                void handleImportCubeLut(e.target.files);
                e.target.value = '';
              }}
              className="hidden"
              aria-label="Import .cube 3D LUT file"
            />
          </label>
          <label className="rounded bg-[#222735] hover:bg-[#2c3345] border border-[#32394d] px-1.5 py-1.5 flex items-center justify-center gap-1 text-[9.5px] font-medium text-[#dce2f0] cursor-pointer text-center">
            <Upload className="w-3 h-3 text-blue-400 shrink-0" />
            <span>Import JSON</span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => {
                void handleImportPresetJson(e.target.files);
                e.target.value = '';
              }}
              className="hidden"
              aria-label="Import JSON preset bundle"
            />
          </label>
          <button
            type="button"
            onClick={handleExportPresetBundle}
            className="rounded bg-[#222735] hover:bg-[#2c3345] border border-[#32394d] px-1.5 py-1.5 flex items-center justify-center gap-1 text-[9.5px] font-medium text-[#dce2f0]"
          >
            <Download className="w-3 h-3 text-emerald-400 shrink-0" />
            <span>Export Pack</span>
          </button>
        </div>

        {/* Keyboard Shortcut Mapping Profile */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#242938]">
          <span className="inline-flex items-center gap-1 text-[10px] text-[#9aa4b8]">
            <Keyboard className="w-3 h-3 text-blue-400" />
            Keymap
          </span>
          <select
            aria-label="Keyboard shortcut profile"
            value={shortcutProfile}
            onChange={(e) =>
              onDispatch({
                type: 'SET_SHORTCUT_PROFILE',
                profile: e.target.value as ShortcutProfileId,
              })
            }
            className="rounded bg-[#10131a] border border-[#2d3446] px-2 py-0.5 text-[10px] text-white"
          >
            {(Object.keys(SHORTCUT_PROFILES) as ShortcutProfileId[]).map((pid) => (
              <option key={pid} value={pid}>
                {SHORTCUT_PROFILES[pid].name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-start gap-1.5 text-[9.5px] text-[#7f899f] leading-snug">
          <FileCode2 className="w-3 h-3 shrink-0 mt-0.5 text-[#8c97b0]" />
          <span>
            Open <strong className="text-[#aeb7ca]">.cube</strong> 3D LUTs &amp; JSON preset/shortcut bundles import directly. Proprietary binary files from closed commercial editors can be converted to open JSON presets or <strong className="text-[#aeb7ca]">.cube</strong> LUTs.
          </span>
        </div>
      </div>
    </div>
  );
};
