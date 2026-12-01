import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Captions,
  Eraser,
  Film,
  Images,
  Mic,
  Music,
  Palette,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
  Type,
  Upload,
  Video,
  Volume2,
  Wand2,
} from 'lucide-react';
import { SilenceRegion } from '../core/adapters';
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

interface SimpleWorkspaceProps {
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

type LeftTab = 'media' | 'styles' | 'transitions' | 'clean' | 'captions' | 'slideshow' | 'music';

const SIMPLE_STYLE_PRESETS: Array<{
  id: SimpleClipModifiers['stylePreset'];
  label: string;
  swatch: string;
}> = [
  { id: 'original', label: 'Original', swatch: 'from-zinc-600 to-zinc-800' },
  { id: 'cinematic', label: 'Cinematic', swatch: 'from-amber-600 to-cyan-900' },
  { id: 'warm-vlog', label: 'Warm Vlog', swatch: 'from-orange-500 to-amber-700' },
  { id: 'noir', label: 'Film Noir', swatch: 'from-zinc-300 to-zinc-950' },
  { id: 'vivid', label: 'Vivid Pop', swatch: 'from-pink-500 to-indigo-600' },
];

export const SimpleWorkspace: React.FC<SimpleWorkspaceProps> = ({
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
  const [leftTab, setLeftTab] = useState<LeftTab>('media');
  const [zoomPxPerSec, setZoomPxPerSec] = useState<number>(42);
  const [autoCaptionBusy, setAutoCaptionBusy] = useState(false);
  const [silenceBusy, setSilenceBusy] = useState(false);
  const [detectedSilences, setDetectedSilences] = useState<SilenceRegion[]>([]);
  const [aiStatusText, setAiStatusText] = useState<string | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);

  const settings = timeline.metadata['cutcraft.settings'];
  const fps = settings.fps;
  const totalDuration = getTimelineDuration(timeline);
  const totalSeconds = Math.max(20, Math.ceil(totalDuration.value / fps) + 4);
  const timelineWidthPx = Math.max(760, totalSeconds * zoomPxPerSec);

  const tracks = getTimelineTracks(timeline);
  const v1 = tracks.find((t) => t.kind === 'Video' && t.metadata['cutcraft.track'].code === 'V1')
    || tracks.find((t) => t.kind === 'Video');
  const v2 = tracks.find((t) => t.kind === 'Video' && t.id !== v1?.id);
  const a1 = tracks.find((t) => t.kind === 'Audio' && t.metadata['cutcraft.track'].code === 'A1')
    || tracks.find((t) => t.kind === 'Audio');

  const v1Layout = useMemo(() => (v1 ? getTrackLayout(v1, fps) : []), [v1, fps]);
  const v2Layout = useMemo(() => (v2 ? getTrackLayout(v2, fps) : []), [v2, fps]);
  const a1Layout = useMemo(() => (a1 ? getTrackLayout(a1, fps) : []), [a1, fps]);

  // Active clip for Macro Inspector Bar (defaults to first V1 clip so controls are always live)
  const activeClip: OtioClip | null = useMemo(() => {
    if (selectedClipId) {
      const found = findClipById(timeline, selectedClipId);
      if (found) return found.clip;
    }
    const firstV1 = v1Layout.find((e) => e.item.OTIO_SCHEMA === 'Clip.2');
    return firstV1 && firstV1.item.OTIO_SCHEMA === 'Clip.2' ? firstV1.item : null;
  }, [selectedClipId, timeline, v1Layout]);

  const activeClipEff = activeClip ? computeEffectiveClipParams(activeClip, 0) : null;
  const activeClipPro = activeClip?.metadata['cutcraft.pro'] || null;
  const activeClipSimple = activeClip?.metadata['cutcraft.simple'] || null;

  // Target video clip for Watermark Remover & Quick Video Styles (prefers selected video/image clip, else V1 under playhead)
  const activeVideoClip: OtioClip | null = useMemo(() => {
    if (
      activeClip &&
      (activeClip.media_reference.media_kind === 'video' ||
        activeClip.media_reference.media_kind === 'image')
    ) {
      return activeClip;
    }
    const underPlayhead = v1Layout.find(
      (e) =>
        e.item.OTIO_SCHEMA === 'Clip.2' &&
        playheadFrame >= e.start.value &&
        playheadFrame < e.start.value + e.duration.value
    );
    if (underPlayhead && underPlayhead.item.OTIO_SCHEMA === 'Clip.2') {
      return underPlayhead.item;
    }
    const firstV1 = v1Layout.find((e) => e.item.OTIO_SCHEMA === 'Clip.2');
    return firstV1 && firstV1.item.OTIO_SCHEMA === 'Clip.2' ? firstV1.item : null;
  }, [activeClip, v1Layout, playheadFrame]);

  // Target text overlay clip for Text & Style Editor
  const activeTextClip: OtioClip | null = useMemo(() => {
    if (activeClip?.metadata['cutcraft.pro'].textOverlay) {
      return activeClip;
    }
    const underPlayhead = v2Layout.find(
      (e) =>
        e.item.OTIO_SCHEMA === 'Clip.2' &&
        Boolean(e.item.metadata['cutcraft.pro'].textOverlay) &&
        playheadFrame >= e.start.value &&
        playheadFrame < e.start.value + e.duration.value
    );
    if (underPlayhead && underPlayhead.item.OTIO_SCHEMA === 'Clip.2') {
      return underPlayhead.item;
    }
    const firstText = v2Layout.find(
      (e) => e.item.OTIO_SCHEMA === 'Clip.2' && Boolean(e.item.metadata['cutcraft.pro'].textOverlay)
    );
    return firstText && firstText.item.OTIO_SCHEMA === 'Clip.2' ? firstText.item : null;
  }, [activeClip, v2Layout, playheadFrame]);

  const activeWatermarkCount =
    activeVideoClip?.metadata['cutcraft.pro'].watermarkRemovals?.length || 0;

  const mediaBin = timeline.metadata['cutcraft.mediaBin'];
  const videoMedia = mediaBin.filter((m) => m.media_kind === 'video' || m.media_kind === 'image');
  const audioMedia = mediaBin.filter((m) => m.media_kind === 'audio');
  const transcript = timeline.metadata['cutcraft.transcript'];

  const handleRulerPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = rulerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    const frame = Math.round((x / zoomPxPerSec) * fps);
    onSeekFrame(Math.max(0, Math.min(totalDuration.value + fps * 2, frame)));
  };

  const handleAddMediaToPrimary = (media: MediaReference) => {
    if (media.media_kind === 'audio' && a1) {
      onDispatch({
        type: 'ADD_CLIP',
        trackId: a1.id,
        media,
        insertAtFrame: playheadFrame,
        role: 'music',
      });
    } else if (v1) {
      onDispatch({
        type: 'ADD_CLIP',
        trackId: v1.id,
        media,
        role: 'primary',
      });
    }
  };

  const handleRunAutoCaptions = async () => {
    setAutoCaptionBusy(true);
    setAiStatusText('Transcribing speech tracks...');
    const segs = await aiAccelerator.generateCaptions(timeline);
    onDispatch({ type: 'AI_APPLY_CAPTIONS', segments: segs });
    setAutoCaptionBusy(false);
    setAiStatusText(`Generated ${segs.length} synced captions on overlay lane.`);
  };

  const handleRunSilenceRemover = async () => {
    setSilenceBusy(true);
    setAiStatusText('Scanning audio RMS levels...');
    const regions = await aiAccelerator.detectSilences(timeline, -26, 0.5);
    setDetectedSilences(regions);
    if (regions.length > 0 && v1) {
      onDispatch({
        type: 'AI_REMOVE_SILENCES',
        trackId: v1.id,
        silenceRanges: regions.map((r) => ({
          startFrame: r.range.start_time.value,
          endFrame: r.range.start_time.value + r.range.duration.value,
        })),
      });
      setAiStatusText(`Removed ${regions.length} silent pause${regions.length > 1 ? 's' : ''} with Sync-Lock.`);
    } else {
      setAiStatusText('No silent pauses detected below -26 dBFS.');
    }
    setSilenceBusy(false);
  };

  const handleSmartReframe = async (aspect: AspectRatioPreset) => {
    const result = await aiAccelerator.computeSmartReframe(timeline, aspect);
    onDispatch({
      type: 'AI_SMART_REFRAME',
      aspectRatio: result.aspectRatio,
      offsets: result.clipOffsets,
    });
  };

  const handleSimpleVolumeChange = (nextEffectiveVol: number) => {
    if (!activeClip || !activeClipPro) return;
    const offset = Number((nextEffectiveVol - activeClipPro.audio.volume).toFixed(3));
    onDispatch({
      type: 'UPDATE_SIMPLE_MACRO',
      clipId: activeClip.id,
      modifiers: { volumeOffset: offset },
    });
  };

  const handleSimpleGlowChange = (nextEffectiveGlow: number) => {
    if (!activeClip || !activeClipPro) return;
    const offset = Number((nextEffectiveGlow - activeClipPro.color.glow).toFixed(3));
    onDispatch({
      type: 'UPDATE_SIMPLE_MACRO',
      clipId: activeClip.id,
      modifiers: { glowOffset: offset },
    });
  };

  const handleSimpleSpeedChange = (nextEffectiveSpeed: number) => {
    if (!activeClip || !activeClipPro) return;
    const mult = Number((nextEffectiveSpeed / Math.max(0.25, activeClipPro.speed)).toFixed(2));
    onDispatch({
      type: 'UPDATE_SIMPLE_MACRO',
      clipId: activeClip.id,
      modifiers: { speedMultiplier: mult },
    });
  };

  const handleAddStyledTitle = () => {
    const targetTrack = v2 || v1;
    if (!targetTrack) return;
    onDispatch({
      type: 'ADD_CLIP',
      trackId: targetTrack.id,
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
    setAiStatusText('Added styled title overlay at playhead.');
  };

  const handleSplitAtPlayhead = () => {
    // Prefer the selected clip if the playhead lies strictly inside it; otherwise find the clip under the playhead
    let targetTrackId: string | null = null;
    let targetClipId: string | null = null;
    let targetName = '';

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
        targetName = found.clip.name;
      }
    }

    if (!targetClipId) {
      const orderedTracks = [v1, v2, a1, ...tracks].filter(
        (t, idx, arr): t is NonNullable<typeof t> => Boolean(t) && arr.indexOf(t) === idx
      );
      for (const track of orderedTracks) {
        if (track.metadata['cutcraft.track'].locked) continue;
        const layout = getTrackLayout(track, fps);
        const match = layout.find(
          (e) =>
            e.item.OTIO_SCHEMA === 'Clip.2' &&
            playheadFrame > e.start.value &&
            playheadFrame < e.start.value + e.duration.value
        );
        if (match && match.item.OTIO_SCHEMA === 'Clip.2') {
          targetTrackId = track.id;
          targetClipId = match.item.id;
          targetName = match.item.name;
          break;
        }
      }
    }

    if (!targetTrackId || !targetClipId) {
      setAiStatusText('Move the red playhead inside a clip to split it.');
      return;
    }

    const ok = onDispatch({
      type: 'SPLIT_CLIP',
      trackId: targetTrackId,
      clipId: targetClipId,
      splitFrame: playheadFrame,
    });
    if (ok === false) {
      setAiStatusText('Could not split — move the playhead away from the clip edge.');
    } else {
      setAiStatusText(`Split ${targetName.replace(/_/g, ' ')} at ${toTimecode(rationalTime(playheadFrame, fps), true)}.`);
    }
  };

  const handleRippleDeleteSelected = () => {
    if (!activeClip) {
      setAiStatusText('Select a clip on the timeline first.');
      return;
    }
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
    if (ok === false) {
      setAiStatusText('Track is locked — unlock it in Pro Mode to delete.');
    } else {
      onSelectClip(null);
      setAiStatusText(
        `${isPrimary ? 'Ripple deleted' : 'Removed'} ${found.clip.name.replace(/_/g, ' ')}.`
      );
    }
  };

  const playheadPx = (playheadFrame / fps) * zoomPxPerSec;

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#141519] text-[#e5e7ef] overflow-hidden">
      {/* UPPER STAGE: Left Media/AI Sidebar + Right Program Monitor & Macro Bar */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Vertical Icon Rail */}
        <nav
          aria-label="Simple Mode tool categories"
          className="w-[70px] shrink-0 bg-[#18191e] border-r border-[#262933] flex flex-col items-center py-2 gap-1 overflow-y-auto"
        >
          {(
            [
              { id: 'media', label: 'Media', icon: Film },
              { id: 'styles', label: 'Styles', icon: Palette },
              { id: 'transitions', label: 'Transitions', icon: ArrowLeftRight },
              { id: 'clean', label: 'Clean', icon: Eraser },
              { id: 'captions', label: 'Text', icon: Type },
              { id: 'slideshow', label: 'Slideshow', icon: Images },
              { id: 'music', label: 'Music', icon: Music },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = leftTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setLeftTab(id)}
                className={`relative w-[60px] py-1.5 rounded-lg flex flex-col items-center gap-0.5 text-[9.5px] leading-tight font-medium transition-colors ${
                  active
                    ? 'bg-[#252833] text-white'
                    : 'text-[#8e95a6] hover:text-white hover:bg-[#20222b]'
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r bg-blue-500" />
                )}
                <Icon className="w-4 h-4" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        {/* Left Media / Styles / Transitions / Clean / Text / Slideshow / Music Drawer + AI Tools */}
        <aside className="w-[310px] lg:w-[348px] shrink-0 bg-[#1c1e24] border-r border-[#272a35] flex flex-col min-h-0 overflow-hidden">
          {/* Active Drawer Section Header */}
          <div className="flex items-center justify-between px-3 py-2.5 border-b border-[#272b36]">
            <h2 className="text-xs font-semibold text-white tracking-tight">
              {leftTab === 'media'
                ? 'Media Library'
                : leftTab === 'styles'
                ? 'Video Styles & Presets'
                : leftTab === 'transitions'
                ? 'Transitions Library'
                : leftTab === 'clean'
                ? 'Watermark & Cleanup'
                : leftTab === 'captions'
                ? 'Text, Titles & Captions'
                : leftTab === 'slideshow'
                ? 'Slideshow Creator'
                : 'Music & Audio'}
            </h2>
            <label
              title="Import local video, image, or audio file"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#272b37] hover:bg-[#323848] text-[11px] font-medium text-[#e2e7f4] cursor-pointer transition-colors shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import</span>
              <input
                type="file"
                accept="video/*,audio/*,image/*"
                multiple
                onChange={(e) => void onImportFiles(e.target.files)}
                className="hidden"
                aria-label="Import media files"
              />
            </label>
          </div>

          {/* Drawer Content */}
          <div className="flex-1 overflow-y-auto p-3 space-y-4 min-h-0">
            {leftTab === 'slideshow' && (
              <SlideshowCreator
                timeline={timeline}
                onDispatch={onDispatch}
                onImportFiles={onImportFiles}
                onOpenExport={onOpenExport}
              />
            )}

            {leftTab === 'media' && (
              <div className="grid grid-cols-3 gap-2">
                {videoMedia.map((m) => {
                  const thumb = getMediaThumbnailDataUrl(m);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => handleAddMediaToPrimary(m)}
                      title={`Add ${m.name} to magnetic timeline`}
                      className="group relative aspect-video rounded-md overflow-hidden bg-[#12141a] border border-[#2d3240] hover:border-blue-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    >
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={m.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-150"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-[10px] text-[#8d96aa]">
                          {m.name}
                        </div>
                      )}
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-1 py-0.5 text-left">
                        <span className="block text-[9px] font-medium text-white truncate">
                          {m.name.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <span className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 rounded bg-blue-600 p-0.5 text-white transition-opacity">
                        <Plus className="w-2.5 h-2.5" />
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {leftTab === 'captions' && (
              <div className="space-y-3">
                <TextStyleEditor
                  clip={activeTextClip}
                  onDispatch={onDispatch}
                  onAddNewTitle={handleAddStyledTitle}
                />

                <div className="space-y-2 pt-2 border-t border-[#282c38]">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">Transcript &amp; Captions</span>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatch({
                          type: 'ADD_CAPTION_BLOCK',
                          startFrame: playheadFrame,
                          durationFrames: fps * 3,
                          text: 'New caption line',
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-md bg-[#232836] hover:bg-[#2d3345] border border-[#343c50] px-2 py-1 text-[11px] font-medium text-white"
                    >
                      <Plus className="w-3 h-3 text-cyan-300" />
                      <span>Caption</span>
                    </button>
                  </div>
                  {transcript.map((seg) => (
                    <div
                      key={seg.id}
                      className="rounded-lg bg-[#232630] border border-[#2f3443] p-2 space-y-1"
                    >
                      <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[#8e97ab]">
                        <button
                          type="button"
                          onClick={() => onSeekFrame(seg.start.value)}
                          className="text-blue-400 hover:underline"
                        >
                          {toTimecode(seg.start, true)} → {toTimecode(seg.end, true)}
                        </button>
                        <div className="flex items-center gap-1.5">
                          <span>{Math.round(seg.confidence * 100)}%</span>
                          <button
                            type="button"
                            aria-label={`Delete caption ${seg.id}`}
                            onClick={() =>
                              onDispatch({ type: 'DELETE_CAPTION_BLOCK', segmentId: seg.id })
                            }
                            className="text-[#8e97ab] hover:text-red-400"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                      <input
                        type="text"
                        aria-label={`Edit caption at ${toTimecode(seg.start, true)}`}
                        value={seg.text}
                        onChange={(e) =>
                          onDispatch({
                            type: 'AI_UPDATE_TRANSCRIPT_SEGMENT',
                            segmentId: seg.id,
                            text: e.target.value,
                          })
                        }
                        className="w-full rounded bg-[#16181f] border border-[#2d3240] px-2 py-1 text-xs text-white focus:outline-none focus:border-blue-500"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {leftTab === 'music' && (
              <div className="space-y-2">
                {audioMedia.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-[#232630] border border-[#2f3443] p-2.5"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate">
                        {m.name.replace(/_/g, ' ')}
                      </div>
                      <div className="text-[10px] font-mono-tabular text-[#8b93a5]">
                        {toTimecode(m.available_range.duration, true)} · 48kHz Stereo
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAddMediaToPrimary(m)}
                      className="shrink-0 rounded-md bg-blue-600 hover:bg-blue-500 px-2.5 py-1 text-[11px] font-medium text-white"
                    >
                      Add
                    </button>
                  </div>
                ))}
              </div>
            )}

            {leftTab === 'styles' && (
              <div className="space-y-3">
                {/* One-Click Quick Video Styles */}
                <div className="rounded-lg border border-[#2c3140] bg-[#161820] p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                      <Palette className="w-3.5 h-3.5 text-amber-400" />
                      Quick Video Styles
                    </span>
                    <span className="text-[10px] text-[#8d96aa]">
                      {activeVideoClip ? activeVideoClip.name.replace(/_/g, ' ') : 'No clip'}
                    </span>
                  </div>
                  <div className="grid grid-cols-5 gap-1.5">
                    {SIMPLE_STYLE_PRESETS.map((st) => {
                      const current = activeVideoClip?.metadata['cutcraft.simple'].stylePreset || 'original';
                      const isActive = current === st.id;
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
                          className={`flex flex-col items-center gap-1 rounded-md p-1 border transition-colors disabled:opacity-40 ${
                            isActive
                              ? 'border-blue-400 bg-blue-500/15 text-white'
                              : 'border-[#2c3140] bg-[#1e212b] text-[#9ea7ba] hover:text-white'
                          }`}
                        >
                          <span className={`w-full h-5 rounded-sm bg-gradient-to-br ${st.swatch}`} />
                          <span className="text-[9.5px] font-medium leading-none truncate w-full text-center">
                            {st.label.split(' ')[0]}
                          </span>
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
                />
              </div>
            )}

            {leftTab === 'transitions' && (
              <PresetEffectsStudio
                timeline={timeline}
                activeClip={activeClip}
                playheadFrame={playheadFrame}
                copiedAttributes={copiedAttributes}
                onCopyAttributes={onCopyAttributes}
                onDispatch={onDispatch}
                onSeekFrame={onSeekFrame}
                initialTab="transitions"
              />
            )}

            {leftTab === 'clean' && (
              <div className="space-y-3">
                <WatermarkRemoverPanel targetClip={activeVideoClip} onDispatch={onDispatch} />
              </div>
            )}

            {/* AI Tools Section */}
            <div className="pt-3 border-t border-[#282c38] space-y-2">
              <div className="text-xs font-semibold text-[#c9d0df]">AI &amp; Cleanup Tools</div>

              <button
                type="button"
                onClick={() => setLeftTab('clean')}
                className={`w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  leftTab === 'clean'
                    ? 'bg-cyan-500/15 border-cyan-400/50 text-white'
                    : 'bg-[#252833] hover:bg-[#2d3140] border-[#323746] text-white'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Eraser className="w-4 h-4 text-cyan-400 shrink-0" />
                  <span className="text-xs font-medium whitespace-nowrap">
                    Watermark &amp; Logo Remover
                  </span>
                </div>
                <span className="text-[10px] font-mono-tabular text-cyan-300 shrink-0">
                  {activeWatermarkCount > 0 ? `${activeWatermarkCount} active` : 'Open'}
                </span>
              </button>

              <button
                type="button"
                disabled={autoCaptionBusy}
                onClick={() => void handleRunAutoCaptions()}
                className="w-full flex items-center justify-between gap-2 rounded-lg bg-[#252833] hover:bg-[#2d3140] border border-[#323746] px-3 py-2.5 text-left transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Captions className="w-4 h-4 text-[#b4bfd6] shrink-0" />
                  <span className="text-xs font-medium text-white whitespace-nowrap">
                    Auto-Captions
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="w-16 h-1.5 rounded-full bg-[#15171d] overflow-hidden">
                    <div
                      className={`h-full bg-blue-500 transition-all ${
                        autoCaptionBusy ? 'w-2/3 animate-pulse' : 'w-4/5'
                      }`}
                    />
                  </div>
                </div>
              </button>

              <button
                type="button"
                disabled={silenceBusy}
                onClick={() => void handleRunSilenceRemover()}
                className="w-full flex items-center justify-between gap-2 rounded-lg bg-[#252833] hover:bg-[#2d3140] border border-[#323746] px-3 py-2.5 text-left transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Mic className="w-4 h-4 text-[#b4bfd6]" />
                  <span className="text-xs font-medium text-white">Silence Remover</span>
                </div>
                {detectedSilences.length > 0 && (
                  <span className="text-[10px] font-mono-tabular text-emerald-400">
                    -{detectedSilences.length} cuts
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  void handleSmartReframe(settings.aspectRatio === '16:9' ? '9:16' : '16:9')
                }
                className="w-full flex items-center justify-between gap-2 rounded-lg bg-[#252833] hover:bg-[#2d3140] border border-[#323746] px-3 py-2.5 text-left transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Wand2 className="w-4 h-4 text-[#b4bfd6]" />
                  <span className="text-xs font-medium text-white">Smart Reframe</span>
                </div>
                <span className="text-[10px] font-mono-tabular text-[#9099ad]">
                  {settings.aspectRatio === '16:9' ? '→ 9:16' : '→ 16:9'}
                </span>
              </button>

              {aiStatusText && (
                <div className="text-[11px] text-blue-300 px-1 pt-0.5 leading-snug">
                  {aiStatusText}
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* Center/Right Program Monitor + Aspect Ratio Switcher + Macro Inspector Bar */}
        <section className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#141518] px-5 py-3 gap-3 overflow-hidden">
          {/* Aspect Ratio Segmented Switcher + Safe-Zone Guide Selector */}
          <div className="flex items-center justify-center gap-3 shrink-0">
            <div
              role="group"
              aria-label="Aspect Ratio Presets"
              className="inline-flex items-center rounded-lg bg-[#202229] border border-[#2c303c] p-0.5"
            >
              {(['16:9', '9:16', '1:1'] as const).map((ratio) => (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => void handleSmartReframe(ratio)}
                  className={`px-3.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                    settings.aspectRatio === ratio
                      ? 'bg-[#4b5160] text-white shadow-xs'
                      : 'text-[#9aa2b4] hover:text-white'
                  }`}
                >
                  {ratio}
                </button>
              ))}
            </div>

            <select
              aria-label="Simple Safe Zone Overlay"
              value={settings.safeZoneOverlay || 'none'}
              onChange={(e) =>
                onDispatch({
                  type: 'UPDATE_SETTINGS',
                  patch: { safeZoneOverlay: e.target.value as SafeZonePreset },
                })
              }
              title="Toggle Social Safe-Zone Guides (9:16 Reels/TikTok, 4:5 Feed, 1:1, 16:9)"
              className={`rounded-lg bg-[#202229] border px-2.5 py-1 text-xs font-semibold transition-colors ${
                settings.safeZoneOverlay && settings.safeZoneOverlay !== 'none'
                  ? 'border-cyan-400/60 text-cyan-200'
                  : 'border-[#2c303c] text-[#9aa2b4]'
              }`}
            >
              <option value="none">Safe Zones: Off</option>
              <option value="9:16">Safe: 9:16 Social</option>
              <option value="4:5">Safe: 4:5 Feed</option>
              <option value="1:1">Safe: 1:1 Square</option>
              <option value="16:9">Safe: 16:9 Title</option>
            </select>
          </div>

          {/* Program Monitor Viewport */}
          <div className="flex-1 min-h-0 w-full flex items-center justify-center overflow-hidden">
            <ProgramMonitor
              timeline={timeline}
              playheadFrame={playheadFrame}
              selectedClipId={activeClip?.id || null}
              showTransformOverlay={true}
              onUpdateTransform={(clipId, patch) =>
                onDispatch({ type: 'UPDATE_PRO_CLIP', clipId, transform: patch })
              }
              onUpdateWatermarkRegion={(clipId, regionId, patch) =>
                onDispatch({ type: 'UPDATE_WATERMARK_REMOVAL', clipId, regionId, patch })
              }
              onImportFiles={(files) => void onImportFiles(files)}
            />
          </div>

          {/* Macro Inspector Bar (matching reference 1 bottom of monitor) */}
          <div className="shrink-0 flex flex-wrap items-center justify-center gap-4 rounded-xl bg-[#202229] border border-[#2c303d] px-4 py-2.5">
            {activeClip && activeClipEff && activeClipPro ? (
              <>
                {/* Volume Slider */}
                <div className="flex items-center gap-2.5 min-w-[145px]">
                  <div className="flex flex-col w-full">
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="text-[#c8cedc]">Volume</span>
                      <span className="font-mono-tabular text-white">
                        {Math.round(activeClipEff.volume * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="Simple Macro Volume"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={activeClipEff.volume}
                      onChange={(e) => handleSimpleVolumeChange(parseFloat(e.target.value))}
                      className="nle-slider w-full"
                    />
                  </div>
                </div>

                {/* Glow Slider */}
                <div className="flex items-center gap-2.5 min-w-[145px]">
                  <div className="flex flex-col w-full">
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="text-[#c8cedc]">Glow</span>
                      <span className="font-mono-tabular text-white">
                        {Math.round(activeClipEff.color.glow * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="Simple Macro Glow"
                      min={0}
                      max={1}
                      step={0.05}
                      value={activeClipEff.color.glow}
                      onChange={(e) => handleSimpleGlowChange(parseFloat(e.target.value))}
                      className="nle-slider w-full"
                    />
                  </div>
                </div>

                {/* Speed Slider */}
                <div className="flex items-center gap-2.5 min-w-[145px]">
                  <div className="flex flex-col w-full">
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="text-[#c8cedc]">Speed</span>
                      <span className="font-mono-tabular text-white">
                        {activeClipEff.speed.toFixed(1).replace(/\.0$/, '')}x
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="Simple Macro Speed"
                      min={0.5}
                      max={2.5}
                      step={0.1}
                      value={activeClipEff.speed}
                      onChange={(e) => handleSimpleSpeedChange(parseFloat(e.target.value))}
                      className="nle-slider w-full"
                    />
                  </div>
                </div>

                {/* Auto-Duck Toggle */}
                <button
                  type="button"
                  onClick={() =>
                    onDispatch({
                      type: 'UPDATE_SIMPLE_MACRO',
                      clipId: activeClip.id,
                      modifiers: { autoDuckOverride: !activeClipEff.autoDuck },
                    })
                  }
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                    activeClipEff.autoDuck
                      ? 'bg-blue-600 border-blue-500 text-white'
                      : 'bg-[#2c303b] border-[#3a404f] text-[#dce1ec] hover:bg-[#353a48]'
                  }`}
                >
                  Auto-Duck
                </button>

                {/* Quick Edit Text Style shortcut when a text clip is selected */}
                {activeClipPro.textOverlay && (
                  <button
                    type="button"
                    onClick={() => setLeftTab('captions')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500/20 border border-amber-400/40 text-amber-200 hover:bg-amber-500/30 transition-colors whitespace-nowrap"
                  >
                    <Type className="w-3.5 h-3.5" />
                    <span>Edit Text Style</span>
                  </button>
                )}

                {/* Non-Destructive "Edited in Pro" Indicator + Reset Option */}
                {activeClipPro.hasProEdits && (
                  <div
                    data-testid="edited-in-pro-indicator"
                    className="flex items-center gap-2 pl-3 border-l border-[#353b4a]"
                  >
                    <span className="text-[11px] font-medium text-amber-300 whitespace-nowrap">
                      Edited in Pro
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onDispatch({ type: 'RESET_PRO_EDITS', clipId: activeClip.id })
                      }
                      aria-label="Reset Pro edits on selected clip"
                      className="inline-flex items-center gap-1 rounded-md border border-amber-400/35 bg-amber-500/15 hover:bg-amber-500/25 px-2 py-1 text-[11px] font-medium text-amber-200 transition-colors whitespace-nowrap"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset Pro</span>
                    </button>
                  </div>
                )}
              </>
            ) : (
              <span className="text-xs text-[#8f98ab]">Import or add a clip to begin editing</span>
            )}
          </div>
        </section>
      </div>

      {/* BOTTOM MAGNETIC TIMELINE (matching reference 1) */}
      <section
        aria-label="Magnetic Timeline"
        className="h-[255px] shrink-0 bg-[#17181d] border-t border-[#282b36] flex flex-col select-none"
      >
        {/* Timeline Overview & Transport Bar */}
        <div className="h-10 px-3 border-b border-[#252833] bg-[#1b1c22] flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause playback' : 'Play timeline'}
            className="w-8 h-8 rounded-md bg-[#262934] hover:bg-[#323645] flex items-center justify-center text-white transition-colors shrink-0"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>

          {/* Timeline Overview Scrubber Bar */}
          <div
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
              onSeekFrame(Math.round(ratio * Math.max(1, totalDuration.value)));
            }}
            className="relative flex-1 h-5 rounded-md bg-[#232734] border border-[#313748] overflow-hidden cursor-pointer"
          >
            <div className="absolute inset-y-0 left-0 w-full bg-gradient-to-r from-[#2c4069]/70 via-[#38538a]/70 to-[#2c4069]/70" />
            <div
              style={{
                left: `${Math.min(100, (playheadFrame / Math.max(1, totalDuration.value)) * 100)}%`,
              }}
              className="absolute top-0 bottom-0 w-1 bg-white rounded-full shadow"
            />
          </div>

          {/* Quick Magnetic Actions */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleSplitAtPlayhead}
              title="Split clip at playhead"
              className="inline-flex items-center gap-1 rounded-md bg-[#262934] hover:bg-[#333847] px-2.5 py-1.5 text-[11px] font-medium text-[#dce1ec]"
            >
              <Scissors className="w-3.5 h-3.5" />
              <span>Split</span>
            </button>
            <button
              type="button"
              onClick={handleRippleDeleteSelected}
              title="Delete selected clip (ripple syncs primary track)"
              className="inline-flex items-center gap-1 rounded-md bg-[#262934] hover:bg-red-500/25 hover:text-red-300 px-2.5 py-1.5 text-[11px] font-medium text-[#dce1ec]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Ripple Delete</span>
            </button>
            <input
              type="range"
              aria-label="Timeline zoom"
              min={22}
              max={90}
              value={zoomPxPerSec}
              onChange={(e) => setZoomPxPerSec(Number(e.target.value))}
              className="nle-slider w-20 ml-1"
            />
          </div>
        </div>

        {/* Magnetic Lanes Body */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Left Track Icons Rail */}
          <div className="w-12 shrink-0 bg-[#18191f] border-r border-[#252833] flex flex-col justify-end pb-4 items-center gap-6">
            <div className="w-8 h-8 rounded-lg bg-[#252834] flex items-center justify-center text-[#c5ccdc]" title="Primary Magnetic Video Track">
              <Video className="w-4 h-4" />
            </div>
            <div className="w-8 h-8 rounded-lg bg-[#20232d] flex items-center justify-center text-[#9aa3b8]" title="Linked Audio Track (Sync-Locked)">
              <Volume2 className="w-4 h-4" />
            </div>
          </div>

          {/* Scrollable Magnetic Canvas */}
          <div className="flex-1 overflow-x-auto overflow-y-hidden relative bg-[#15161b]">
            <div style={{ width: `${timelineWidthPx}px` }} className="relative h-full flex flex-col">
              {/* Timecode Ruler */}
              <div
                ref={rulerRef}
                onPointerDown={handleRulerPointer}
                className="h-7 border-b border-[#252833] relative cursor-ew-resize shrink-0"
              >
                {Array.from({ length: Math.ceil(totalSeconds / 4) + 1 }).map((_, i) => {
                  const sec = i * 4;
                  const x = sec * zoomPxPerSec;
                  return (
                    <div
                      key={sec}
                      style={{ left: `${x}px` }}
                      className="absolute top-1.5 text-[10px] font-mono-tabular text-[#7d8597] pl-1 border-l border-[#2c303e] h-4"
                    >
                      {toTimecode(rationalTime(sec * fps, fps), true)}
                    </div>
                  );
                })}
                {/* Beat & Timeline Markers on Simple Ruler */}
                {timeline.metadata['cutcraft.markers'].map((mk) => {
                  const isBeat = Boolean(mk.metadata?.isBeat);
                  return (
                    <button
                      key={mk.id}
                      type="button"
                      title={mk.name}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSeekFrame(mk.marked_range.start_time.value);
                      }}
                      style={{
                        left: `${(mk.marked_range.start_time.value / fps) * zoomPxPerSec}px`,
                      }}
                      className={
                        isBeat
                          ? 'absolute bottom-0.5 -translate-x-1/2 w-2 h-2 rotate-45 bg-cyan-300 border border-cyan-950'
                          : 'absolute bottom-0.5 -translate-x-1/2 w-2 h-2 rotate-45 bg-amber-400 border border-black'
                      }
                    />
                  );
                })}
              </div>

              {/* 3 Magnetic Lanes */}
              <div className="flex-1 relative py-2.5 flex flex-col justify-between">
                {/* Lane 1: Synced Text Overlay & B-Roll Clips (Warm Amber #e8c547) */}
                <div className="relative h-8">
                  {v2Layout.map((entry) => {
                    if (entry.item.OTIO_SCHEMA !== 'Clip.2') return null;
                    const clip = entry.item;
                    const left = (entry.start.value / fps) * zoomPxPerSec;
                    const width = Math.max(44, (entry.duration.value / fps) * zoomPxPerSec);
                    const isSelected = selectedClipId === clip.id;
                    return (
                      <button
                        key={clip.id}
                        type="button"
                        onClick={() => onSelectClip(clip.id)}
                        style={{ left: `${left}px`, width: `${width}px` }}
                        className={`absolute top-0 h-7 rounded-md px-2.5 flex items-center justify-between text-[11px] font-semibold truncate transition-shadow ${
                          clip.metadata['cutcraft.pro'].textOverlay
                            ? 'bg-[#f1cd4b] text-[#1a1812]'
                            : 'bg-[#4f8df7] text-white'
                        } ${isSelected ? 'ring-2 ring-white shadow-lg' : ''}`}
                      >
                        <span className="truncate">
                          {clip.metadata['cutcraft.pro'].textOverlay?.text || clip.name}
                        </span>
                        {/* Magnetic sync pin notch */}
                        <span className="absolute -bottom-1.5 right-6 w-2 h-2 rotate-45 bg-inherit" />
                      </button>
                    );
                  })}
                </div>

                {/* Lane 2: Primary Magnetic Video Track (Emerald #3ec282 + Interactive Transitions) */}
                <div className="relative h-12">
                  {v1Layout.map((entry) => {
                    if (entry.item.OTIO_SCHEMA === 'Transition.1') {
                      const left = (entry.start.value / fps) * zoomPxPerSec;
                      const midpoint = entry.start.value + Math.round(entry.duration.value / 2);
                      return (
                        <button
                          key={entry.item.id}
                          type="button"
                          title={`Click to preview or edit transition: ${entry.item.name}`}
                          onClick={() => {
                            onSeekFrame(midpoint);
                            setLeftTab('transitions');
                          }}
                          style={{ left: `${left}px` }}
                          className="absolute top-0.5 z-10 h-11 px-2.5 rounded-lg bg-[#695d36]/95 hover:bg-[#7d6f42] border border-[#a18f54] flex items-center justify-center text-[10.5px] font-semibold text-[#f4e8bf] shadow whitespace-nowrap transition-colors"
                        >
                          {entry.item.name}
                        </button>
                      );
                    }
                    if (entry.item.OTIO_SCHEMA !== 'Clip.2') return null;
                    const clip = entry.item;
                    const left = (entry.start.value / fps) * zoomPxPerSec;
                    const width = Math.max(56, (entry.duration.value / fps) * zoomPxPerSec);
                    const isSelected = activeClip?.id === clip.id;
                    const hasPro = clip.metadata['cutcraft.pro'].hasProEdits;

                    return (
                      <div
                        key={clip.id}
                        style={{ left: `${left}px`, width: `${width}px` }}
                        onClick={() => onSelectClip(clip.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => e.key === 'Enter' && onSelectClip(clip.id)}
                        className={`absolute top-0.5 h-11 rounded-xl bg-gradient-to-r from-[#38b87c] to-[#43c888] px-3 flex items-center justify-between cursor-pointer transition-shadow ${
                          isSelected ? 'ring-2 ring-white shadow-lg' : 'border border-[#55d999]/40'
                        }`}
                      >
                        {/* Left Magnetic Ripple Trim Button */}
                        <button
                          type="button"
                          title="Ripple trim in-point (+15f) with Sync-Lock"
                          aria-label={`Ripple trim start of ${clip.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!v1) return;
                            onDispatch({
                              type: 'RIPPLE_TRIM',
                              trackId: v1.id,
                              clipId: clip.id,
                              edge: 'in',
                              deltaFrames: 15,
                              enforceSyncLock: true,
                            });
                          }}
                          className="w-2 h-6 rounded-full bg-black/25 hover:bg-white/80 transition-colors shrink-0 mr-2"
                        />
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span className="text-xs font-semibold text-[#0b2317] truncate">
                            {clip.name.replace(/_/g, ' ')}
                          </span>
                          {hasPro && (
                            <span className="text-[10px] font-semibold text-[#0c2719] bg-amber-300/90 px-1.5 py-0.5 rounded shrink-0">
                              Pro
                            </span>
                          )}
                        </div>
                        {/* Right Magnetic Ripple Trim Button */}
                        <button
                          type="button"
                          title="Ripple trim out-point (-15f) with Sync-Lock"
                          aria-label={`Ripple trim end of ${clip.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!v1) return;
                            onDispatch({
                              type: 'RIPPLE_TRIM',
                              trackId: v1.id,
                              clipId: clip.id,
                              edge: 'out',
                              deltaFrames: -15,
                              enforceSyncLock: true,
                            });
                          }}
                          className="w-2 h-6 rounded-full bg-black/25 hover:bg-white/80 transition-colors shrink-0 ml-2"
                        />
                      </div>
                    );
                  })}
                </div>

                {/* Lane 3: Sync-Locked Linked Audio Track (Blue #4a89f3 with waveform) */}
                <div className="relative h-9">
                  {a1Layout.map((entry) => {
                    if (entry.item.OTIO_SCHEMA !== 'Clip.2') return null;
                    const clip = entry.item;
                    const left = (entry.start.value / fps) * zoomPxPerSec;
                    const width = Math.max(64, (entry.duration.value / fps) * zoomPxPerSec);
                    const isSelected = selectedClipId === clip.id;
                    const peaks = clip.media_reference.waveformPeaks || [];

                    return (
                      <button
                        key={clip.id}
                        type="button"
                        onClick={() => onSelectClip(clip.id)}
                        style={{ left: `${left}px`, width: `${width}px` }}
                        className={`absolute top-0 h-8 rounded-lg bg-[#4987f2] px-2.5 flex items-center gap-2 overflow-hidden text-white ${
                          isSelected ? 'ring-2 ring-white shadow-lg' : ''
                        }`}
                      >
                        <Volume2 className="w-3.5 h-3.5 shrink-0" />
                        <span className="text-[11px] font-medium shrink-0">Audio linked</span>
                        {/* Crisp SVG Waveform */}
                        <svg
                          viewBox="0 0 180 24"
                          preserveAspectRatio="none"
                          className="flex-1 h-5 opacity-85"
                        >
                          {peaks.slice(0, 90).map((p, idx) => {
                            const h = Math.max(2, p * 20);
                            return (
                              <rect
                                key={idx}
                                x={idx * 2}
                                y={(24 - h) / 2}
                                width="1.3"
                                height={h}
                                rx="0.6"
                                fill="#dbeafe"
                              />
                            );
                          })}
                        </svg>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Crimson Red Playhead & Timecode Badge (matching reference 1) */}
              <div
                style={{ left: `${playheadPx}px` }}
                className="absolute top-0 bottom-0 z-20 pointer-events-none"
              >
                <div className="-translate-x-1/2 rounded bg-[#ef4444] px-1.5 py-0.5 text-[10px] font-mono-tabular font-semibold text-white shadow">
                  {toTimecode(rationalTime(playheadFrame, fps), true)}
                </div>
                <div className="w-[1.5px] h-full bg-[#ef4444] -translate-x-1/2" />
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
